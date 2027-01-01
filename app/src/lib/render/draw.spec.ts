import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageDecodeCache } from './draw';

const a = 'data:image/png;base64,AAAA';
const b = 'data:image/png;base64,BBBB';

describe('decoded image leases', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('coalesces concurrent requests and closes only after the last release', async () => {
		const close = vi.fn();
		const decode = vi.fn(async () => ({ width: 10, height: 10, close }));
		vi.stubGlobal('createImageBitmap', decode);
		const cache = new ImageDecodeCache();
		const pending = [cache.acquire(a), cache.acquire(a), cache.acquire(a)];
		cache.clear();
		const leases = await Promise.all(pending);
		expect(decode).toHaveBeenCalledTimes(1);
		leases[0].release();
		leases[1].release();
		expect(close).not.toHaveBeenCalled();
		leases[2].release();
		expect(close).toHaveBeenCalledTimes(1);
	});

	it.each([
		[1, 1000],
		[24, 150]
	])('evicts by entry or pixel budget without closing active images', async (entries, pixels) => {
		const close = vi.fn();
		vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close }));
		const cache = new ImageDecodeCache(entries, pixels);
		const [first, second] = await Promise.all([cache.acquire(a), cache.acquire(b)]);
		expect(close).not.toHaveBeenCalled();
		first.release();
		expect(close).toHaveBeenCalledTimes(1);
		second.release();
		expect(cache.getMetrics().evictions).toBe(1);
		cache.clear();
		expect(close).toHaveBeenCalledTimes(2);
	});

	it('drops failed promises for retry and checks decoded dimensions', async () => {
		const close = vi.fn();
		const decode = vi
			.fn()
			.mockResolvedValueOnce({ width: 5000, height: 5000, close })
			.mockResolvedValueOnce({ width: 1, height: 1, close });
		vi.stubGlobal('createImageBitmap', decode);
		const cache = new ImageDecodeCache();
		await expect(cache.acquire(a)).rejects.toThrow(/megapixels/);
		expect(close).toHaveBeenCalledOnce();
		(await cache.acquire(a)).release();
		cache.clear();
		expect(close).toHaveBeenCalledTimes(2);
	});
});
