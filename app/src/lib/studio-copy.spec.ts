import { describe, expect, it } from 'vitest';
import { saveDeck, validateDeck } from './deck';
import { DEVICES, type DeviceId } from './model/devices';
import { createSyntheticDemoBundle } from './render/synthetic';
import { adaptCompositionToDevice } from './render/validate';
import { saveStudioCopy } from './studio-copy';

const demo = createSyntheticDemoBundle();
function fixture(device: DeviceId = 'iphone-6.9') {
	return {
		composition: adaptCompositionToDevice(structuredClone(demo.composition), device),
		images: { ...demo.images },
		selectedIndex: 1
	};
}

describe('Studio copy', () => {
	it.each(Object.keys(DEVICES) as DeviceId[])(
		'exports editable text, normalized effects and both halves of the paired art on %s',
		async (device) => {
			const draft = fixture(device);
			const { slides } = draft.composition;
			slides[0].continuity.inset = slides[1].continuity.inset = 43;
			slides[0].typography.headline = 'Premiers pas · 試作';
			const original = saveDeck(draft);
			const version = JSON.parse(await saveStudioCopy(draft).text());
			expect(version.targets).toEqual([device]);
			expect(version.version).toBe(2);
			expect(version.slides[0].typography).toEqual(slides[0].typography);
			expect(version.slides[0].background.noise).toBe(0.16);
			expect(version.slides[0].effects.glow).toBe(0.38);
			expect(version.campaignId).toBeUndefined();
			expect(version.selectedIndex).toBeUndefined();
			expect(Object.keys(version.assets)).toHaveLength(4);
			for (const [id, url] of Object.entries(demo.images)) {
				const asset = version.assets[id];
				expect(asset.url === url).toBe(true);
				expect(asset.provenance.synthetic).toBe(true);
				expect(asset.byteLength).toBe(Buffer.byteLength(url.split(',')[1], 'base64'));
			}
			const a = version.slides[0].variants[device];
			const b = version.slides[1].variants[device];
			expect(a.source.asset).toBe(slides[0].primaryImage!.id);
			const left = a.layers[0];
			const right = b.layers[0];
			expect(left.image).toBe(right.image);
			expect(left.x + left.crop.width).toBe(DEVICES[device].width);
			expect(right.x).toBe(0);
			expect(left.y).toBe(right.y);
			expect(left.crop.x + left.crop.width).toBe(right.crop.x);
			expect(left.crop.width + right.crop.width).toBe(640);
			expect((await saveDeck(draft).text()) === (await original.text())).toBe(true);
			expect(() => validateDeck(version)).toThrow('Appshot Studio');
		}
	);

	it('can carry a text-only slide and never truncates a headline', async () => {
		const { composition } = fixture();
		const slide = composition.slides[2];
		delete slide.primaryImage;
		composition.slides = [slide];
		composition.continuityMode = 'none';
		const draft = { composition, images: {}, selectedIndex: 0 };
		slide.typography.headline = 'a'.repeat(180);
		const project = JSON.parse(await saveStudioCopy(draft).text());
		expect(project.slides[0].variants).toBeUndefined();
		expect(project.assets).toEqual({});
		slide.typography.headline += 'b';
		expect(() => saveStudioCopy(draft)).toThrow('180 characters');
		expect(saveDeck(draft).size).toBeGreaterThan(0);
	});

	it('enforces deck colors and angle limits before writing any Studio copy', () => {
		const draft = fixture();
		const slide = draft.composition.slides[1];
		slide.background.angle = -450;
		expect(() => saveStudioCopy(draft)).toThrow('Unsupported slide');
		slide.background.angle = 0;
		slide.typography.fontColor = '#1234567f';
		expect(() => saveStudioCopy(draft)).toThrow('Unsupported slide');
		expect(() => saveDeck(draft)).toThrow('Unsupported slide');
	});

	it('refuses an invisible image half and never silently drops frames', () => {
		const draft = fixture();
		const slides = draft.composition.slides;
		slides[0].continuity.inset = slides[1].continuity.inset = -600;
		expect(() => saveStudioCopy(draft)).toThrow('off the slide');
		for (let i = 3; i < 11; i++) slides.push({ ...slides[2], id: 'extra-' + i });
		expect(() => saveStudioCopy(draft)).toThrow('10 slides');
	});
});
