import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { dataUrlToBytes, parsePngHeader } from './png';
import { createSyntheticDemoBundle, generateDemoArtwork, type DemoArtwork } from './synthetic';
import { editorDefines } from '../../../starter';

function rows(url: string) {
	const bytes = Buffer.from(dataUrlToBytes(url));
	const header = parsePngHeader(bytes);
	expect(header.validCrcs).toBe(true);
	expect(header.colorType).toBe(6);
	expect(header.bitDepth).toBe(8);
	const parts = [];
	for (let i = 8; i < bytes.length;) {
		const length = bytes.readUInt32BE(i);
		if (bytes.toString('ascii', i + 4, i + 8) === 'IDAT')
			parts.push(bytes.subarray(i + 8, i + 8 + length));
		i += 12 + length;
	}
	return inflateSync(Buffer.concat(parts));
}

describe('editor artwork', () => {
	const raw = generateDemoArtwork();
	const flags = editorDefines(false);
	const built: DemoArtwork = JSON.parse(flags.__APPSHOT_ART__);

	for (const name of Object.keys(raw) as Array<keyof DemoArtwork>) {
		it('keeps every channel, row and reference for ' + name, () => {
			expect(built[name].ref).toEqual(raw[name].ref);
			const reference = rows(raw[name].dataUrl);
			expect(rows(built[name].dataUrl).equals(reference)).toBe(true);
		});
	}

	it('keeps the deck layout while reducing the cost of each new project', () => {
		const initial = createSyntheticDemoBundle(raw);
		const compact = createSyntheticDemoBundle(built);
		expect(initial.composition).toEqual(compact.composition);
		expect(Object.keys(compact.images)).toEqual(Object.keys(initial.images));
		expect(JSON.stringify(compact.images).length).toBeLessThan(
			JSON.stringify(initial.images).length / 100
		);
	});

	it('uses the same sample in both editions and leaves the server export online only', () => {
		const portable = editorDefines(true);
		expect(portable.__APPSHOT_ART__).toEqual(flags.__APPSHOT_ART__);
		expect(portable.__APPSHOT_PORTABLE__).toBe('true');
		expect(flags.__APPSHOT_PORTABLE__).toBe('false');
	});
});
