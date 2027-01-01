export const NOISE_TILE_SIZE = 128;
const MAX_CACHED_TILES = 32;

export interface NoiseMetrics {
	tileGenerations: number;
	tileCacheHits: number;
	pixelsGenerated: number;
}

const metrics: NoiseMetrics = {
	tileGenerations: 0,
	tileCacheHits: 0,
	pixelsGenerated: 0
};

/**
 * Deterministic Mulberry32 PRNG so background film grain is 100% reproducible
 * across preview and server export runs (never uses Math.random).
 */
export function createMulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Generates deterministic 128x128 RGBA tile bytes for a given noise intensity (1..100).
 * Using a tileable 128x128 pattern cuts per-render pixel generation from ~3.8M pixels
 * to 16,384 pixels (and 0 pixels on cache hit) while remaining pixel-deterministic.
 */
export function generateDeterministicNoiseRgba(
	intensity: number,
	size = NOISE_TILE_SIZE
): Uint8ClampedArray {
	const clamped = Math.max(0, Math.min(100, Math.round(intensity)));
	const seed = 0x51a7c0de ^ Math.imul(clamped, 0x9e3779b1);
	const rand = createMulberry32(seed);
	const alphaMax = Math.round((clamped / 100) * 44);
	const pixels = new Uint8ClampedArray(size * size * 4);

	for (let i = 0; i < size * size; i++) {
		const lum = rand() > 0.5 ? 255 : 0;
		const a = Math.round(rand() * alphaMax);
		const idx = i * 4;
		pixels[idx] = lum;
		pixels[idx + 1] = lum;
		pixels[idx + 2] = lum;
		pixels[idx + 3] = a;
	}
	metrics.tileGenerations++;
	metrics.pixelsGenerated += size * size;
	return pixels;
}

const tileCache = new Map<number, Uint8ClampedArray>();

export function getCachedNoiseRgba(intensity: number): Uint8ClampedArray {
	const key = Math.max(0, Math.min(100, Math.round(intensity)));
	const hit = tileCache.get(key);
	if (hit) {
		// Refresh LRU order
		tileCache.delete(key);
		tileCache.set(key, hit);
		metrics.tileCacheHits++;
		return hit;
	}
	const generated = generateDeterministicNoiseRgba(key, NOISE_TILE_SIZE);
	if (tileCache.size >= MAX_CACHED_TILES) {
		const oldestKey = tileCache.keys().next().value;
		if (oldestKey !== undefined) tileCache.delete(oldestKey);
	}
	tileCache.set(key, generated);
	return generated;
}

export function getNoiseMetrics(): NoiseMetrics {
	return { ...metrics };
}

export function resetNoiseCacheAndMetrics(): void {
	tileCache.clear();
	metrics.tileGenerations = 0;
	metrics.tileCacheHits = 0;
	metrics.pixelsGenerated = 0;
}
