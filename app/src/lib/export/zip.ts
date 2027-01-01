import { crc32 } from '../render/png';

export interface ZipEntryInput {
	name: string;
	data: Uint8Array;
}

export interface ParsedZipEntry {
	name: string;
	crc32: number;
	compressedSize: number;
	uncompressedSize: number;
	data: Uint8Array;
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

// Deterministic DOS timestamp: 1980-01-01 00:00:00 so archives are byte-identical
const DETERMINISTIC_DOS_TIME = 0x0000;
const DETERMINISTIC_DOS_DATE = 0x0021;

function writeUint16LE(view: DataView, offset: number, value: number): void {
	view.setUint16(offset, value & 0xffff, true);
}

function writeUint32LE(view: DataView, offset: number, value: number): void {
	view.setUint32(offset, value >>> 0, true);
}

/** STORE writer. Emit each local header and PNG immediately. Retain only directory records. */
export class ZipWriter {
	private offset = 0;
	private records: Uint8Array<ArrayBuffer>[] = [];

	add({ name, data }: ZipEntryInput): Uint8Array<ArrayBuffer> {
		const filename = UTF8_ENCODER.encode(name.replace(/^\/+/, '').replace(/\\/g, '/'));
		if (filename.length > 0xffff || this.offset + 30 + filename.length + data.length > 0xffffffff) {
			throw new Error('ZIP entry exceeds ZIP32 limits');
		}
		const header = new Uint8Array(30 + filename.length);
		const local = new DataView(header.buffer);
		writeUint32LE(local, 0, 0x04034b50);
		writeUint16LE(local, 4, 20);
		writeUint16LE(local, 6, 0x0800); // UTF-8
		writeUint16LE(local, 8, 0); // STORE
		writeUint16LE(local, 10, DETERMINISTIC_DOS_TIME);
		writeUint16LE(local, 12, DETERMINISTIC_DOS_DATE);
		writeUint32LE(local, 14, crc32(data));
		writeUint32LE(local, 18, data.length);
		writeUint32LE(local, 22, data.length);
		writeUint16LE(local, 26, filename.length);
		header.set(filename, 30);

		const record = new Uint8Array(46 + filename.length);
		const central = new DataView(record.buffer);
		writeUint32LE(central, 0, 0x02014b50);
		writeUint16LE(central, 4, 20);
		record.set(header.subarray(4, 30), 6);
		writeUint32LE(central, 42, this.offset);
		record.set(filename, 46);
		this.records.push(record);
		this.offset += header.length + data.length;
		return header;
	}

	finish(): Uint8Array<ArrayBuffer> {
		const size = this.records.reduce((total, record) => total + record.length, 0);
		if (this.records.length > 0xffff || this.offset + size > 0xffffffff)
			throw new Error('Archive exceeds ZIP32 limits');
		const directory = new Uint8Array(size + 22);
		let offset = 0;
		for (const record of this.records) {
			directory.set(record, offset);
			offset += record.length;
		}
		const end = new DataView(directory.buffer, size);
		writeUint32LE(end, 0, 0x06054b50);
		writeUint16LE(end, 8, this.records.length);
		writeUint16LE(end, 10, this.records.length);
		writeUint32LE(end, 12, size);
		writeUint32LE(end, 16, this.offset);
		return directory;
	}
}

export function createDeterministicZip(entries: ZipEntryInput[]): Uint8Array {
	const writer = new ZipWriter();
	const parts = entries.flatMap((entry) => [writer.add(entry), entry.data]);
	parts.push(writer.finish());
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export function pngFilename(id: string, index: number, device: string, multiDevice = false) {
	const stem = String(index + 1).padStart(2, '0') + '-' + id.replace(/[^a-zA-Z0-9_-]/g, '-');
	return multiDevice ? device + '/' + stem + '.png' : stem + '-' + device + '.png';
}

/**
 * Parses and CRC-verifies a STORE-mode ZIP archive (used for offline verification).
 */
export function parseZipEntries(zipBytes: Uint8Array): ParsedZipEntry[] {
	const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
	let eocdOffset = -1;
	for (let i = zipBytes.length - 22; i >= Math.max(0, zipBytes.length - 65557); i--) {
		if (view.getUint32(i, true) === 0x06054b50) {
			eocdOffset = i;
			break;
		}
	}
	if (eocdOffset === -1) {
		throw new Error('Invalid ZIP: EOCD record not found');
	}

	const entryCount = view.getUint16(eocdOffset + 10, true);
	let cdOffset = view.getUint32(eocdOffset + 16, true);
	const results: ParsedZipEntry[] = [];

	for (let i = 0; i < entryCount; i++) {
		if (view.getUint32(cdOffset, true) !== 0x02014b50) {
			throw new Error(`Invalid ZIP central directory header at index ${i}`);
		}
		const method = view.getUint16(cdOffset + 10, true);
		if (method !== 0) {
			throw new Error(`Unsupported ZIP compression method ${method}`);
		}
		const expectedCrc = view.getUint32(cdOffset + 16, true);
		const compressedSize = view.getUint32(cdOffset + 20, true);
		const uncompressedSize = view.getUint32(cdOffset + 24, true);
		const nameLen = view.getUint16(cdOffset + 28, true);
		const extraLen = view.getUint16(cdOffset + 30, true);
		const commentLen = view.getUint16(cdOffset + 32, true);
		const localHeaderOffset = view.getUint32(cdOffset + 42, true);
		const name = UTF8_DECODER.decode(zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

		if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
			throw new Error(`Invalid local header for entry "${name}"`);
		}
		const localNameLen = view.getUint16(localHeaderOffset + 26, true);
		const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
		const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
		const data = zipBytes.slice(dataStart, dataStart + compressedSize);
		const actualCrc = crc32(data);
		if (actualCrc !== expectedCrc) {
			throw new Error(`CRC mismatch for ZIP entry "${name}"`);
		}

		results.push({
			name,
			crc32: expectedCrc,
			compressedSize,
			uncompressedSize,
			data
		});

		cdOffset += 46 + nameLen + extraLen + commentLen;
	}

	return results;
}
