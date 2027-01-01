import { describe, it, expect } from 'vitest';
import { DEVICES } from '../model';
import { createSyntheticDemoBundle } from './synthetic';
import {
	adaptCompositionToDevice,
	isSafeColor,
	isSafeImageDataUrl,
	validateBatchRenderRequest,
	validateRenderRequest
} from './validate';

describe('validateRenderRequest', () => {
	it('accepts a valid synthetic demo render payload', () => {
		const { composition, images } = createSyntheticDemoBundle();
		const res = validateRenderRequest({ composition, slideIndex: 0, images });
		expect(res.ok).toBe(true);
	});

	it('requires referenced images, enforces decode budgets and strips duplicate image bodies', () => {
		const { composition, images } = createSyntheticDemoBundle();
		const payload = { composition, images, slideIndex: 0 };
		expect(validateRenderRequest({ ...payload, images: {} }).ok).toBe(false);
		const ref = composition.slides[0].primaryImage!;
		ref.blobUrl = images[ref.id];
		const result = validateRenderRequest(payload);
		expect(result.ok && result.value.composition.slides[0].primaryImage?.blobUrl).toBe('');
		expect(result.ok && Object.keys(result.value.images).length).toBe(2);
		ref.naturalWidth = ref.naturalHeight = 5000;
		expect(validateRenderRequest(payload).ok).toBe(false);
		ref.naturalWidth = ref.naturalHeight = 4000;
		composition.slides = Array.from({ length: 7 }, (_, i) => ({
			...composition.slides[0],
			id: String(i),
			primaryImage: { ...ref, id: String(i) }
		}));
		expect(validateRenderRequest(payload)).toMatchObject({
			ok: false,
			error: 'Deck exceeds 96 megapixels'
		});
	});

	it('rejects out-of-range or non-integer slideIndex', () => {
		const { composition, images } = createSyntheticDemoBundle();
		expect(validateRenderRequest({ composition, slideIndex: -1, images }).ok).toBe(false);
		expect(validateRenderRequest({ composition, slideIndex: 99, images }).ok).toBe(false);
		expect(validateRenderRequest({ composition, slideIndex: 1.5, images }).ok).toBe(false);
	});

	it('rejects remote URLs and file:// paths in images to enforce offline SSRF safety', () => {
		const { composition } = createSyntheticDemoBundle();
		const httpRes = validateRenderRequest({
			composition,
			slideIndex: 0,
			images: { bad: 'https://example.com/evil.png' }
		});
		const fileRes = validateRenderRequest({
			composition,
			slideIndex: 0,
			images: { bad: 'file:///etc/passwd' }
		});
		const svgRes = validateRenderRequest({
			composition,
			slideIndex: 0,
			images: { bad: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }
		});
		expect(httpRes.ok).toBe(false);
		expect(fileRes.ok).toBe(false);
		expect(svgRes.ok).toBe(false);
	});

	it('validates safe color syntax and rejects unsafe strings', () => {
		expect(isSafeColor('#0f172a')).toBe(true);
		expect(isSafeColor('rgba(15, 23, 42, 0.5)')).toBe(true);
		expect(isSafeColor('url(https://evil.test/x)')).toBe(false);
		expect(isSafeImageDataUrl('data:image/png;base64,AAAA')).toBe(true);
		expect(isSafeImageDataUrl('http://localhost/a.png')).toBe(false);
	});
});

describe('validateBatchRenderRequest & adaptCompositionToDevice', () => {
	it('validates multi-device batch requests and deduplicates device list', () => {
		const { composition, images } = createSyntheticDemoBundle();
		const res = validateBatchRenderRequest({
			composition,
			images,
			devices: ['iphone-6.9', 'ipad-13', 'iphone-6.9'],
			slideIndices: [0, 1]
		});
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.value.devices).toEqual(['iphone-6.9', 'ipad-13']);
			expect(res.value.slideIndices).toEqual([0, 1]);
		}
	});

	it('scales continuity inset proportionally when adapting composition to iPad 13"', () => {
		const { composition } = createSyntheticDemoBundle();
		composition.slides[0].continuity.inset = 100;
		composition.slides[1].continuity.inset = 100;

		const adapted = adaptCompositionToDevice(composition, 'ipad-13');
		const expectedInset = Math.round(
			100 * (DEVICES['ipad-13'].width / DEVICES['iphone-6.9'].width)
		);
		expect(adapted.device).toBe('ipad-13');
		expect(adapted.slides[0].device).toBe('ipad-13');
		expect(adapted.slides[0].continuity.inset).toBe(expectedInset);
		expect(adapted.slides[1].continuity.inset).toBe(expectedInset);
	});
});
