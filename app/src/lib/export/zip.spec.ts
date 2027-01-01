import { describe, it, expect } from 'vitest';
import { encodeRgbaToPng, parsePngHeader } from '../render/png';
import { createDeterministicZip, parseZipEntries } from './zip';

describe('deterministic ZIP export', () => {
	it('produces byte-identical ZIP archives with CRC-verified PNG entries', () => {
		const png1 = encodeRgbaToPng(8, 8, new Uint8Array(8 * 8 * 4).fill(120));
		const png2 = encodeRgbaToPng(12, 6, new Uint8Array(12 * 6 * 4).fill(210));

		const entries = [
			{ name: 'iphone-6.9/01-slide.png', data: png1 },
			{ name: 'ipad-13/02-slide.png', data: png2 }
		];

		const zipA = createDeterministicZip(entries);
		const zipB = createDeterministicZip(entries);
		expect(zipA).toEqual(zipB);

		const parsed = parseZipEntries(zipA);
		expect(parsed).toHaveLength(2);
		expect(parsed[0].name).toBe('iphone-6.9/01-slide.png');
		expect(parsed[0].data).toEqual(png1);
		expect(parsePngHeader(parsed[0].data).width).toBe(8);

		expect(parsed[1].name).toBe('ipad-13/02-slide.png');
		expect(parsed[1].data).toEqual(png2);
		expect(parsePngHeader(parsed[1].data).width).toBe(12);
	});

	it('throws on corrupted payload CRC', () => {
		const zip = createDeterministicZip([
			{ name: 'sample.bin', data: new Uint8Array([1, 2, 3, 4, 5]) }
		]);
		const corrupted = zip.slice();
		// Flip one byte in the stored payload right after the 30-byte header + 10-byte filename
		corrupted[41] ^= 0xff;
		expect(() => parseZipEntries(corrupted)).toThrow(/CRC mismatch/);
	});
});
