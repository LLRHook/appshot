import { describe, expect, it, vi } from 'vitest';
import { checkRasterHeader, MAX_DECK_BYTES, readDeck, saveDeck, validateDeck } from './deck';
import { createSyntheticDemoBundle } from './render/synthetic';

const demo = createSyntheticDemoBundle();
function fixture() {
	return {
		format: 'appshot',
		version: 1,
		selectedIndex: 1,
		composition: structuredClone(demo.composition),
		images: { ...demo.images }
	};
}

describe('Appshot v1 documents', () => {
	it('stores one copy per referenced asset and preserves linked positioning', async () => {
		const { composition, images, selectedIndex } = fixture();
		composition.slides[0].continuity.inset = composition.slides[1].continuity.inset = -36;
		const file = saveDeck({ composition, images, selectedIndex });
		const value = JSON.parse(await file.text());
		expect(value.version).toBe(1);
		const { draft, refs } = validateDeck(value);
		expect(refs.size).toBe(4);
		expect(draft.composition).toEqual(composition);
		expect(draft.images).toEqual(images);
		expect(draft.selectedIndex).toBe(1);
	});

	it('round-trips a text-only slide with no decoder', async () => {
		const { composition } = fixture();
		composition.slides = composition.slides.slice(2);
		delete composition.slides[0].primaryImage;
		const draft = { composition, images: {}, selectedIndex: 0 };
		expect(await readDeck(saveDeck(draft))).toEqual(draft);
	});

	it('checks file size before reading and rejects invalid UTF-8', async () => {
		const file = new Blob();
		Object.defineProperty(file, 'size', { value: MAX_DECK_BYTES + 1 });
		const read = vi.spyOn(file, 'arrayBuffer');
		await expect(readDeck(file)).rejects.toThrow(/65 MiB/);
		expect(read).not.toHaveBeenCalled();
		await expect(readDeck(new Blob([Uint8Array.of(34, 255, 34)]))).rejects.toThrow(/JSON/);
	});

	it('rejects unsupported envelopes, extra fields, invalid selections and malformed slides', () => {
		const data = fixture();
		for (const invalid of [
			null,
			[],
			{ ...data, format: 'other' },
			{ ...data, version: 2 },
			{ ...data, other: true },
			{ ...data, selectedIndex: 3 },
			{ ...data, selectedIndex: 0.5 },
			{ ...data, images: undefined },
			{ ...data, composition: { ...data.composition, slides: [] } }
		])
			expect(() => validateDeck(invalid)).toThrow();
		Object.assign(data.composition.slides[1].effects, { url: 'file:///asset.png' });
		expect(() => validateDeck(data)).toThrow(/fields/);
	});

	it('rejects incomplete or inconsistent links and dimensions even for equal-area images', () => {
		const data = fixture();
		const [first, second] = data.composition.slides;
		second.continuity.inset = 2;
		expect(() => validateDeck(data)).toThrow(/seam/);
		second.continuity.inset = 0;
		second.continuity.incoming = {
			...first.continuity.outgoing!,
			naturalWidth: 360,
			naturalHeight: 640
		};
		expect(() => validateDeck(data)).toThrow(/reference/);
		delete second.continuity.incoming;
		expect(() => validateDeck(data)).toThrow(/seam/);
	});

	it('checks raster size before decode even if a document claims a smaller size', () => {
		const bytes = Buffer.from(Object.values(demo.images)[0].split(',')[1], 'base64');
		bytes.writeUInt32BE(5000, 16);
		bytes.writeUInt32BE(5000, 20);
		const oversized = 'data:image/png;base64,' + bytes.toString('base64');
		expect(() => checkRasterHeader(oversized)).toThrow(/oversized/);
		const jpeg = Buffer.alloc(40);
		jpeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]);
		expect(() => checkRasterHeader('data:image/jpeg;base64,' + jpeg.toString('base64'))).toThrow(
			/decode/
		);
		for (const kind of ['VP8 ', 'VP8L', 'VP8X']) {
			const webp = Buffer.alloc(40, 0xff);
			webp.write('RIFF....WEBP' + kind);
			expect(() => checkRasterHeader('data:image/webp;base64,' + webp.toString('base64'))).toThrow(
				/oversized/
			);
		}
	});

	it('rejects foreign URLs, disguised types, mismatched dimensions and unused images', () => {
		const data = fixture();
		const ref = data.composition.slides[0].primaryImage!;
		const src = data.images[ref.id];
		for (const url of [
			'file:///a',
			'blob:abc',
			'https://example.invalid',
			'data:image/svg+xml;base64,AAAA',
			src.replace('image/png', 'image/jpeg'),
			src.slice(0, 50) + '=AA=AA'
		]) {
			data.images[ref.id] = url;
			expect(() => validateDeck(data)).toThrow();
		}
		delete data.images[ref.id];
		expect(() => validateDeck(data)).toThrow(/missing/);
		data.images[ref.id] = src;
		expect(() => validateDeck({ ...data, images: { ...data.images, extra: src } })).toThrow(
			/Unexpected/
		);
		ref.naturalWidth++;
		expect(() => validateDeck(data)).toThrow(/dimensions/);
		ref.naturalWidth = 5000;
		ref.naturalHeight = 5000;
		expect(() => validateDeck(data)).toThrow(/megapixels/);
	});
});
