import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSyntheticDemoBundle } from '../render/synthetic';
import { getRenderPool } from './browser';

const { browser, page } = vi.hoisted(() => {
	const page = {
		isClosed: () => false,
		goto: vi.fn(),
		waitForFunction: vi.fn(),
		once: vi.fn(),
		evaluate: vi.fn(),
		close: vi.fn(async () => {})
	};
	const browser = {
		isConnected: () => true,
		newPage: vi.fn(async () => page),
		close: vi.fn(async () => {})
	};
	return { browser, page };
});

vi.mock('playwright-core', () => ({
	chromium: { executablePath: () => '', launch: async () => browser }
}));

const { composition, images } = createSyntheticDemoBundle();
const render = (signal?: AbortSignal) =>
	getRenderPool().renderSlide('http://127.0.0.1:4173', composition, 0, images, signal);
const result = { base64: 'AA==', width: 1320, height: 2868 };

beforeEach(() => {
	vi.useFakeTimers();
	page.evaluate.mockResolvedValue(result);
});
afterEach(async () => {
	await getRenderPool().close();
	vi.clearAllMocks();
	vi.useRealTimers();
});

it('replaces a crashed page even when isClosed stays false, and retries on a new page after evaluation errors', async () => {
	await render();
	const [event, crash] = page.once.mock.calls[0];
	expect(event).toBe('crash');
	crash();
	await render();
	page.evaluate.mockRejectedValueOnce(new Error('decode failed'));
	await expect(render()).rejects.toThrow('decode failed');
	await expect(render()).resolves.toMatchObject({ width: 1320 });
	expect(browser.newPage).toHaveBeenCalledTimes(3);
	expect(page.close).toHaveBeenCalledTimes(2);
});

it('does not shut down while rendering across the previous idle deadline', async () => {
	await render();
	await vi.advanceTimersByTimeAsync(59_700);
	page.evaluate.mockImplementationOnce(
		() => new Promise((resolve) => setTimeout(() => resolve(result), 500))
	);
	const active = render();
	await vi.advanceTimersByTimeAsync(500);
	await active;
	expect(browser.close).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(browser.close).toHaveBeenCalledOnce();
});

it('bounds a hung evaluation, skips cancelled work and resumes the queue', async () => {
	const controller = new AbortController();
	page.evaluate.mockImplementationOnce(() => new Promise(() => {}));
	const timedOut = expect(render()).rejects.toThrow('timed out');
	const cancelled = expect(render(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
	const next = render();
	controller.abort();
	await vi.advanceTimersByTimeAsync(30_001);
	await Promise.all([timedOut, cancelled]);
	await expect(next).resolves.toMatchObject({ width: 1320 });
	expect(page.evaluate).toHaveBeenCalledTimes(2);
	expect(browser.newPage).toHaveBeenCalledTimes(2);
});
