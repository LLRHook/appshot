import { describe, it, expect } from 'vitest';
import { dataUrlToBytes, encodeRgbaToPng, parsePngHeader } from './png';
import { generateSyntheticAppScreen, generateSyntheticSeamRibbon } from './synthetic';

describe('png encoder & parser', () => {
	it('encodes deterministic RGBA buffers with valid PNG signature, dimensions and CRCs', () => {
		const w = 16;
		const h = 12;
		const rgba = new Uint8Array(w * h * 4);
		for (let i = 0; i < rgba.length; i += 4) {
			rgba[i] = (i * 7) & 0xff;
			rgba[i + 1] = (i * 13) & 0xff;
			rgba[i + 2] = 200;
			rgba[i + 3] = 255;
		}
		const a = encodeRgbaToPng(w, h, rgba);
		const b = encodeRgbaToPng(w, h, rgba);
		expect(a).toEqual(b);

		const info = parsePngHeader(a);
		expect(info.width).toBe(w);
		expect(info.height).toBe(h);
		expect(info.bitDepth).toBe(8);
		expect(info.colorType).toBe(6);
		expect(info.validCrcs).toBe(true);
	});

	it('detects corrupted CRC bytes', () => {
		const png = encodeRgbaToPng(4, 4, new Uint8Array(4 * 4 * 4));
		const tampered = png.slice();
		tampered[tampered.length - 1] ^= 0xff;
		expect(parsePngHeader(tampered).validCrcs).toBe(false);
	});

	it('generates valid synthetic app screens and seam ribbons deterministically', () => {
		const screenA = generateSyntheticAppScreen('focusflow', 120, 260);
		const screenB = generateSyntheticAppScreen('focusflow', 120, 260);
		expect(screenA.dataUrl).toBe(screenB.dataUrl);

		const screenInfo = parsePngHeader(dataUrlToBytes(screenA.dataUrl));
		expect(screenInfo.width).toBe(120);
		expect(screenInfo.height).toBe(260);
		expect(screenInfo.validCrcs).toBe(true);

		const seam = generateSyntheticSeamRibbon(320, 180);
		const seamInfo = parsePngHeader(dataUrlToBytes(seam.dataUrl));
		expect(seamInfo.width).toBe(320);
		expect(seamInfo.height).toBe(180);
		expect(seamInfo.validCrcs).toBe(true);
	});
});
