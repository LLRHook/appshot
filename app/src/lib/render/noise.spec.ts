import { describe, it, expect, beforeEach } from 'vitest';
import {
	generateDeterministicNoiseRgba,
	getCachedNoiseRgba,
	getNoiseMetrics,
	NOISE_TILE_SIZE,
	resetNoiseCacheAndMetrics
} from './noise';

describe('deterministic noise tile cache', () => {
	beforeEach(() => {
		resetNoiseCacheAndMetrics();
	});

	it('produces byte-identical RGBA tiles for the same intensity across invocations', () => {
		const a = generateDeterministicNoiseRgba(24);
		const b = generateDeterministicNoiseRgba(24);
		expect(a.length).toBe(NOISE_TILE_SIZE * NOISE_TILE_SIZE * 4);
		expect(a).toEqual(b);
	});

	it('serves repeated renders from bounded cache with zero extra pixel generation', () => {
		const first = getCachedNoiseRgba(16);
		for (let i = 0; i < 5; i++) {
			const next = getCachedNoiseRgba(16);
			expect(next).toBe(first);
		}
		const m = getNoiseMetrics();
		expect(m.tileGenerations).toBe(1);
		expect(m.tileCacheHits).toBe(5);
		expect(m.pixelsGenerated).toBe(NOISE_TILE_SIZE * NOISE_TILE_SIZE);
	});
});
