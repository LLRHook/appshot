import { describe, it, expect } from 'vitest';
import { DEVICES, type DeviceId, type FrameStyle, type LayoutId } from '../model';
import { computeCoverCrop, computeSlideLayout, wrapTextLines } from './layout';
import { createSyntheticDemoBundle } from './synthetic';
import { adaptCompositionToDevice } from './validate';

describe('computeCoverCrop', () => {
	it('crops symmetrically left/right when source is wider than screen', () => {
		const crop = computeCoverCrop(1000, 1000, 100, 200, 400, 800);
		expect(crop.sw).toBeCloseTo(500, 5);
		expect(crop.sh).toBeCloseTo(1000, 5);
		expect(crop.sx).toBeCloseTo(250, 5);
		expect(crop.sy).toBe(0);
		expect(crop.dw).toBe(400);
		expect(crop.dh).toBe(800);
	});

	it('preserves aspect ratio when source is taller than screen', () => {
		const crop = computeCoverCrop(400, 1200, 0, 0, 400, 600);
		expect(crop.sw).toBe(400);
		expect(crop.sh).toBe(600);
		expect(crop.sx).toBe(0);
		expect(crop.sy).toBe(150);
	});

	it('returns zero source crop safely for non-positive dimensions', () => {
		const crop = computeCoverCrop(0, 800, 10, 20, 300, 600);
		expect(crop.sw).toBe(0);
		expect(crop.sh).toBe(0);
	});
});

describe('wrapTextLines', () => {
	it('wraps multi-word headlines within maxWidth and maxLines deterministically', () => {
		const lines = wrapTextLines(
			'Ship Pixel Perfect App Store Screenshots Every Single Release',
			420,
			40,
			2
		);
		expect(lines.length).toBe(2);
		expect(lines[1].endsWith('…')).toBe(true);
	});

	it.each([
		'Donaudampfschifffahrtsgesellschaftskapitän',
		'毎日をもっと楽しくするアプリケーション',
		'👨‍👩‍👧‍👦é'.repeat(6)
	])('fits grapheme clusters for %s', (text) => {
		const split = (line: string) =>
			Array.from(new Intl.Segmenter().segment(line), (s) => s.segment);
		const count = (line: string) => split(line).length;
		const wrapped = wrapTextLines(text, 5, 10, 20, count);
		expect(wrapped.flatMap(split)).toEqual(split(text));
		expect(wrapped.every((line) => count(line) <= 5)).toBe(true);
		const limited = wrapTextLines(text, 5, 10, 2, count);
		expect(limited).toHaveLength(2);
		expect(limited[1].endsWith('…')).toBe(true);
		expect(count(limited[1])).toBeLessThanOrEqual(5);
	});

	it('omits an ellipsis when even that cannot fit', () => {
		expect(wrapTextLines('語', 1, 40, 1)).toEqual([]);
	});

	it('returns empty array for blank input', () => {
		expect(wrapTextLines('   ', 500, 48, 3)).toEqual([]);
	});
});

describe('computeSlideLayout', () => {
	const devices: DeviceId[] = ['iphone-6.9', 'iphone-6.7', 'ipad-13'];
	const layouts: LayoutId[] = [
		'text-above',
		'text-below',
		'text-left',
		'text-right',
		'centered',
		'split'
	];
	const frames: FrameStyle[] = ['bezel', 'clay', 'wireframe', 'none'];

	it('produces exact App Store pixel bounds and in-canvas boxes across all devices, layouts and frames', () => {
		const { composition } = createSyntheticDemoBundle();

		for (const device of devices) {
			const adapted = adaptCompositionToDevice(composition, device);
			const expected = DEVICES[device];

			for (const layout of layouts) {
				for (const frame of frames) {
					adapted.slides[0] = { ...adapted.slides[0], layout, frame };
					const result = computeSlideLayout(adapted, 0);

					const t = result.text;
					expect(
						t.maxHeadlineLines * t.headlineLineHeight +
							t.headlineGap +
							t.maxSubtitleLines * t.subtitleLineHeight
					).toBeLessThanOrEqual(t.box.height);
					expect(result.width).toBe(expected.width);
					expect(result.height).toBe(expected.height);
					expect(result.frame.outerBox.x).toBeGreaterThanOrEqual(0);
					expect(result.frame.outerBox.y).toBeGreaterThanOrEqual(0);
					expect(result.frame.outerBox.x + result.frame.outerBox.width).toBeLessThanOrEqual(
						expected.width
					);
					expect(result.frame.outerBox.y + result.frame.outerBox.height).toBeLessThanOrEqual(
						expected.height
					);
					expect(result.frame.screenBox.width).toBeGreaterThan(0);
					expect(result.frame.screenBox.height).toBeGreaterThan(0);

					if (device === 'ipad-13') {
						expect(result.frame.dynamicIsland).toBeNull();
					} else if (frame === 'bezel' || frame === 'clay') {
						expect(result.frame.dynamicIsland).not.toBeNull();
					} else {
						expect(result.frame.dynamicIsland).toBeNull();
					}
				}
			}
		}
	});

	it('places paired continuity seams with exact rightX === leftX - deviceWidth invariant', () => {
		const { composition } = createSyntheticDemoBundle();
		const leftLayout = computeSlideLayout(composition, 0);
		const rightLayout = computeSlideLayout(composition, 1);

		const outgoing = leftLayout.seams.find((s) => s.direction === 'outgoing');
		const incoming = rightLayout.seams.find((s) => s.direction === 'incoming');

		expect(outgoing).toBeDefined();
		expect(incoming).toBeDefined();
		expect(outgoing!.imageId).toBe(incoming!.imageId);
		expect(outgoing!.y).toBe(incoming!.y);
		expect(incoming!.x).toBe(outgoing!.x - DEVICES['iphone-6.9'].width);
		composition.continuityMode = 'none';
		expect(computeSlideLayout(composition, 0).seams).toEqual([]);
		expect(computeSlideLayout(composition, 1).seams).toEqual([]);
	});
});
