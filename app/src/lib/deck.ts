import type { Composition, ImageRef } from './model/types';
import { ImageDecodeCache } from './render/draw';
import { base64ToBytes } from './render/png';
import {
	MAX_IMAGE_PIXELS,
	MAX_TOTAL_IMAGE_BYTES,
	validateComposition,
	validateImagesMap
} from './render/validate';

export const MAX_DECK_BYTES = MAX_TOTAL_IMAGE_BYTES + 1024 * 1024;

export interface Draft {
	composition: Composition;
	images: Record<string, string>;
	selectedIndex: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

// The render API tolerates extra fields and strips blob URLs. A saved document
// must round-trip without dropping fields or silently normalizing values.
function unchanged(input: unknown, checked: unknown): boolean {
	if (input === checked) return true;
	if (Array.isArray(input))
		return (
			Array.isArray(checked) &&
			input.length === checked.length &&
			input.every((v, i) => unchanged(v, checked[i]))
		);
	return (
		isRecord(input) &&
		isRecord(checked) &&
		Object.keys(input).every(
			(key) => Object.hasOwn(checked, key) && unchanged(input[key], checked[key])
		)
	);
}

function imageRefs(composition: Composition) {
	const refs = new Map<string, ImageRef>();
	const { slides } = composition;
	const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
	for (const [i, slide] of slides.entries()) {
		const { incoming, outgoing, inset } = slide.continuity;
		if (
			!idPattern.test(slide.id) ||
			slide.device !== composition.device ||
			![...slide.background.colors, slide.typography.fontColor].every((c) =>
				/^#[0-9a-f]{6}$/i.test(c)
			) ||
			/[\r\n]/.test(slide.typography.headline + (slide.typography.subtitle ?? '')) ||
			Math.abs(slide.background.angle ?? 0) > 360
		)
			throw new Error('Unsupported slide settings.');
		if (
			incoming?.id !== slides[i - 1]?.continuity.outgoing?.id ||
			outgoing?.id !== slides[i + 1]?.continuity.incoming?.id ||
			(incoming && inset !== slides[i - 1].continuity.inset) ||
			((incoming || outgoing) && composition.continuityMode !== 'paired')
		)
			throw new Error('Inconsistent seam links.');

		for (const ref of [slide.primaryImage, incoming, outgoing]) {
			if (!ref) continue;
			const prev = refs.get(ref.id);
			if (
				!idPattern.test(ref.id) ||
				(prev &&
					(prev.naturalWidth !== ref.naturalWidth || prev.naturalHeight !== ref.naturalHeight))
			)
				throw new Error('Invalid image reference.');
			refs.set(ref.id, ref);
		}
	}
	return refs;
}

// Inspect encoded dimensions before allocating a bitmap. A file can declare a
// tiny image in the deck while embedding a much larger compressed raster.
function rasterSize(mime: string, body: string): [number, number] {
	const bytes = base64ToBytes(mime === 'image/jpeg' ? body : body.slice(0, 44));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	const header = String.fromCharCode(...bytes.subarray(0, 32));
	if (mime === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')) {
		return [view.getUint32(16), view.getUint32(20)];
	}
	if (
		mime === 'image/webp' &&
		bytes.length >= 30 &&
		header.startsWith('RIFF') &&
		header.slice(8, 12) === 'WEBP'
	) {
		switch (header.slice(12, 16)) {
			case 'VP8 ':
				return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
			case 'VP8L': {
				const packed = view.getUint32(21, true);
				return [1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff)];
			}
			case 'VP8X':
				return [
					1 + view.getUint16(24, true) + bytes[26] * 65536,
					1 + view.getUint16(27, true) + bytes[29] * 65536
				];
		}
	}
	if (mime === 'image/jpeg' && header.startsWith('\xff\xd8')) {
		// Skip metadata and quantization tables until the start-of-frame marker.
		let pos = 2;
		while (pos + 8 < bytes.length && bytes[pos] === 0xff) {
			while (bytes[pos] === 0xff) pos++;
			const marker = bytes[pos++];
			if (pos + 7 > bytes.length || marker === 0xda || marker === 0xd9) break;
			const length = view.getUint16(pos);
			if (length < 2 || pos + length > bytes.length) break;
			if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
				return [view.getUint16(pos + 5), view.getUint16(pos + 3)];
			pos += length;
		}
	}
	throw new Error('Could not decode image format.');
}

// The data URL allowlist runs first. Confirm the actual format as well.
export function checkRasterHeader(url: string, ref?: ImageRef) {
	const mime = url.slice(5, url.indexOf(';'));
	const body = url.slice(url.indexOf(',') + 1);
	if (body.length < 32 || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body))
		throw new Error('Could not decode image data.');
	const [width, height] = rasterSize(mime, body);
	if (!width || !height || width > 16384 || height > 16384 || width * height > MAX_IMAGE_PIXELS)
		throw new Error('Invalid or oversized image.');
	// EXIF rotation can swap axes. Verify exact oriented dimensions after decoding.
	if (ref && width * height !== ref.naturalWidth * ref.naturalHeight)
		throw new Error('Image dimensions do not match.');
}

export function validateDeck(value: unknown) {
	if (isRecord(value) && value.version === 2 && Array.isArray(value.targets) && value.assets)
		throw new Error('Open this Studio copy in Appshot Studio. Choose a v1 deck to edit here.');
	if (!isRecord(value) || value.format !== 'appshot' || value.version !== 1)
		throw new Error('Expected an Appshot v1 deck.');
	const composition = validateComposition(value.composition);
	if (!composition.ok) throw new Error(composition.error);
	const { selectedIndex } = value;
	if (
		Object.keys(value).length !== 5 ||
		value.images === undefined ||
		typeof selectedIndex !== 'number' ||
		!Number.isInteger(selectedIndex) ||
		selectedIndex < 0 ||
		selectedIndex >= composition.value.slides.length ||
		!unchanged(value.composition, composition.value)
	)
		throw new Error('Invalid deck fields.');
	const assets = validateImagesMap(value.images);
	if (!assets.ok) throw new Error('Use embedded PNG, JPEG or WebP images within deck limits.');
	const refs = imageRefs(composition.value);
	if (Object.keys(assets.value).length !== refs.size)
		throw new Error('Unexpected or missing images.');
	for (const [id, ref] of refs) {
		if (!Object.hasOwn(assets.value, id)) throw new Error('Missing image.');
		checkRasterHeader(assets.value[id], ref);
	}
	return { draft: { composition: composition.value, images: assets.value, selectedIndex }, refs };
}

export function saveDeck(draft: Draft): Blob {
	const envelope = { format: 'appshot', version: 1, ...draft };
	validateDeck(envelope);
	const file = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
	if (file.size > MAX_DECK_BYTES) throw new Error('Deck exceeds 65 MiB.');
	return file;
}

export async function readDeck(file: Blob, signal?: AbortSignal): Promise<Draft> {
	if (file.size > MAX_DECK_BYTES) throw new Error('Deck exceeds 65 MiB.');
	let value: unknown;
	try {
		const bytes = await file.arrayBuffer();
		signal?.throwIfAborted();
		value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch {
		throw new Error('Choose a valid JSON deck.');
	}
	const { draft, refs } = validateDeck(value);
	// Use the actual renderer decoder, one image at a time. Do not evict
	// preview assets or retain decoded bitmaps from a rejected document.
	const decoder = new ImageDecodeCache(0);
	for (const [id, ref] of refs) {
		signal?.throwIfAborted();
		const lease = await decoder.acquire(draft.images[id]).catch(() => {
			throw new Error('Could not decode an embedded image.');
		});
		try {
			if (lease.image.width !== ref.naturalWidth || lease.image.height !== ref.naturalHeight)
				throw new Error('Image dimensions do not match.');
		} finally {
			lease.release();
		}
	}
	return draft;
}
