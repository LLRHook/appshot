const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

export function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
	let a = 1;
	let b = 0;
	const MOD = 65521;
	for (let i = 0; i < bytes.length; i++) {
		a = (a + bytes[i]) % MOD;
		b = (b + a) % MOD;
	}
	return ((b << 16) | a) >>> 0;
}

export interface PngHeaderInfo {
	width: number;
	height: number;
	bitDepth: number;
	colorType: number;
	chunkCount: number;
	validCrcs: boolean;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
	return (
		((bytes[offset] << 24) |
			(bytes[offset + 1] << 16) |
			(bytes[offset + 2] << 8) |
			bytes[offset + 3]) >>>
		0
	);
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
	target[offset] = (value >>> 24) & 0xff;
	target[offset + 1] = (value >>> 16) & 0xff;
	target[offset + 2] = (value >>> 8) & 0xff;
	target[offset + 3] = value & 0xff;
}

/**
 * Validates PNG magic bytes, IHDR metadata, and every chunk's CRC-32 checksum.
 * Works identically in Node and browser environments with zero external dependencies.
 */
export function parsePngHeader(bytes: Uint8Array): PngHeaderInfo {
	if (bytes.length < 33) {
		throw new Error('PNG buffer too short');
	}
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== PNG_SIGNATURE[i]) {
			throw new Error('Invalid PNG signature');
		}
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let sawIhdr = false;
	let sawIend = false;
	let chunkCount = 0;
	let validCrcs = true;

	while (offset + 12 <= bytes.length) {
		const length = readUint32BE(bytes, offset);
		const chunkEnd = offset + 12 + length;
		if (chunkEnd > bytes.length) {
			throw new Error('Truncated PNG chunk');
		}
		const typeBytes = bytes.subarray(offset + 4, offset + 8);
		const type = String.fromCharCode(typeBytes[0], typeBytes[1], typeBytes[2], typeBytes[3]);
		const dataStart = offset + 8;
		const storedCrc = readUint32BE(bytes, dataStart + length);
		const computedCrc = crc32(bytes.subarray(offset + 4, dataStart + length));
		if (storedCrc !== computedCrc) {
			validCrcs = false;
		}
		chunkCount++;

		if (type === 'IHDR') {
			if (length !== 13) throw new Error('Invalid IHDR length');
			width = readUint32BE(bytes, dataStart);
			height = readUint32BE(bytes, dataStart + 4);
			bitDepth = bytes[dataStart + 8];
			colorType = bytes[dataStart + 9];
			sawIhdr = true;
		} else if (type === 'IEND') {
			sawIend = true;
			break;
		}
		offset = chunkEnd;
	}

	if (!sawIhdr || !sawIend) {
		throw new Error('PNG missing IHDR or IEND chunk');
	}

	return { width, height, bitDepth, colorType, chunkCount, validCrcs };
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	writeUint32BE(out, 0, data.length);
	for (let i = 0; i < 4; i++) {
		out[4 + i] = type.charCodeAt(i);
	}
	out.set(data, 8);
	const checksum = crc32(out.subarray(4, 8 + data.length));
	writeUint32BE(out, 8 + data.length, checksum);
	return out;
}

export type Deflater = (rows: Uint8Array) => Uint8Array;

function storeRows(raw: Uint8Array): Uint8Array {
	// Wrap raw scanlines in valid zlib stream with stored (non-compressed) deflate blocks
	const maxBlock = 65535;
	const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
	const zlibBytes = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
	zlibBytes[0] = 0x78; // CMF: deflate, 32K window
	zlibBytes[1] = 0x01; // FLG: no preset dict, FCHECK valid (0x7801 % 31 === 0)

	let zPos = 2;
	let rPos = 0;
	for (let b = 0; b < blockCount; b++) {
		const len = Math.min(maxBlock, raw.length - rPos);
		const isFinal = b === blockCount - 1 ? 1 : 0;
		zlibBytes[zPos++] = isFinal; // BFINAL + BTYPE=00 (stored)
		zlibBytes[zPos++] = len & 0xff;
		zlibBytes[zPos++] = (len >>> 8) & 0xff;
		const nlen = ~len & 0xffff;
		zlibBytes[zPos++] = nlen & 0xff;
		zlibBytes[zPos++] = (nlen >>> 8) & 0xff;
		zlibBytes.set(raw.subarray(rPos, rPos + len), zPos);
		zPos += len;
		rPos += len;
	}
	writeUint32BE(zlibBytes, zPos, adler32(raw));
	return zlibBytes;
}

/** Deterministic RGBA PNG. A build may supply compression for static artwork. */
export function encodeRgbaToPng(
	width: number,
	height: number,
	rgba: Uint8Array,
	deflate: Deflater = storeRows
): Uint8Array {
	if (width <= 0 || height <= 0 || !Number.isInteger(width) || !Number.isInteger(height)) {
		throw new Error('PNG dimensions must be positive integers');
	}
	if (rgba.length !== width * height * 4) {
		throw new Error('RGBA buffer length does not match width * height * 4');
	}

	// Build raw scanlines with filter byte 0 (None) per row
	const stride = width * 4;
	const raw = new Uint8Array(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		raw[rowOffset] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOffset + 1);
	}

	const zlibBytes = deflate(raw);
	const ihdrData = new Uint8Array(13);
	writeUint32BE(ihdrData, 0, width);
	writeUint32BE(ihdrData, 4, height);
	ihdrData[8] = 8; // 8-bit depth
	ihdrData[9] = 6; // RGBA
	ihdrData[10] = 0;
	ihdrData[11] = 0;
	ihdrData[12] = 0;

	const ihdr = makeChunk('IHDR', ihdrData);
	const idat = makeChunk('IDAT', zlibBytes);
	const iend = makeChunk('IEND', new Uint8Array(0));

	const result = new Uint8Array(PNG_SIGNATURE.length + ihdr.length + idat.length + iend.length);
	let offset = 0;
	result.set(PNG_SIGNATURE, offset);
	offset += PNG_SIGNATURE.length;
	result.set(ihdr, offset);
	offset += ihdr.length;
	result.set(idat, offset);
	offset += idat.length;
	result.set(iend, offset);
	return result;
}

export function bytesToBase64(bytes: Uint8Array): string {
	if (typeof Buffer !== 'undefined') {
		return Buffer.from(bytes).toString('base64');
	}
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
	if (typeof Buffer !== 'undefined') {
		return new Uint8Array(Buffer.from(base64, 'base64'));
	}
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
	const comma = dataUrl.indexOf(',');
	if (comma === -1) throw new Error('Invalid data URL');
	return base64ToBytes(dataUrl.slice(comma + 1));
}
