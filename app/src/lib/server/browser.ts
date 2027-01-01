import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { selectImages } from '../render/validate';
import type { Composition } from '../model/types';

export interface RenderPoolStats {
	browserLaunches: number;
	pageNavigations: number;
	slidesRendered: number;
	totalRenderMs: number;
	active: boolean;
}

export interface PooledRenderResult {
	pngBytes: Uint8Array;
	width: number;
	height: number;
	renderMs: number;
	browserLaunches: number;
	pageNavigations: number;
}

function findCachedPlaywrightExecutable(cacheDir: string): string | null {
	if (!fs.existsSync(cacheDir)) return null;
	let entries: string[];
	try {
		entries = fs.readdirSync(cacheDir);
	} catch {
		return null;
	}

	const preferredPrefixes = ['chromium_headless_shell-', 'chromium-'];
	const relCandidates =
		process.platform === 'win32'
			? [
					'chrome-headless-shell-win64/chrome-headless-shell.exe',
					'chrome-win64/chrome.exe',
					'chrome-win/chrome.exe'
				]
			: process.platform === 'darwin'
				? [
						'chrome-headless-shell-mac-arm64/chrome-headless-shell',
						'chrome-headless-shell-mac-x64/chrome-headless-shell',
						'chrome-mac/Chromium.app/Contents/MacOS/Chromium'
					]
				: [
						'chrome-headless-shell-linux64/chrome-headless-shell',
						'chrome-linux/chrome',
						'chrome-linux64/chrome'
					];

	for (const prefix of preferredPrefixes) {
		const matches = entries
			.filter((name) => name.startsWith(prefix))
			.sort()
			.reverse();
		for (const dirName of matches) {
			for (const rel of relCandidates) {
				const candidate = path.join(cacheDir, dirName, rel);
				if (fs.existsSync(candidate)) return candidate;
			}
		}
	}
	return null;
}

/**
 * Resolves a local Chromium / Headless Shell executable strictly offline,
 * preferring explicit env vars, then Playwright's default, then any cached
 * ms-playwright headless shell, then installed system browsers.
 */
export function resolveChromiumExecutable(defaultExecutablePath?: string): string | undefined {
	const envCandidates = [
		process.env.APPSHOT_CHROME_PATH,
		process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
	];
	for (const candidate of envCandidates) {
		if (candidate && fs.existsSync(candidate)) return candidate;
	}

	if (defaultExecutablePath && fs.existsSync(defaultExecutablePath)) {
		return defaultExecutablePath;
	}

	const cacheDirs = [
		process.env.PLAYWRIGHT_BROWSERS_PATH,
		process.platform === 'win32'
			? path.join(
					process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
					'ms-playwright'
				)
			: process.platform === 'darwin'
				? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
				: path.join(os.homedir(), '.cache', 'ms-playwright')
	].filter((d): d is string => Boolean(d));

	for (const dir of cacheDirs) {
		const found = findCachedPlaywrightExecutable(dir);
		if (found) return found;
	}

	const systemCandidates =
		process.platform === 'win32'
			? [
					'C:/Program Files/Google/Chrome/Application/chrome.exe',
					'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
					'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
				]
			: process.platform === 'darwin'
				? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
				: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];

	for (const candidate of systemCandidates) {
		if (fs.existsSync(candidate)) return candidate;
	}

	return undefined;
}

function assertLoopbackOrigin(origin: string): string {
	const parsed = new URL(origin);
	const host = parsed.hostname.toLowerCase();
	if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
		throw new Error(`Refusing non-loopback render harness origin: ${host}`);
	}
	return parsed.origin;
}

const IDLE_SHUTDOWN_MS = 60_000;

interface HarnessRenderOutput {
	base64: string;
	width: number;
	height: number;
}

class PooledChromiumRenderer {
	private browser: Browser | null = null;
	private page: Page | null = null;
	private loadedOrigin: string | null = null;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private queue: Promise<unknown> = Promise.resolve();
	private readonly stats: Omit<RenderPoolStats, 'active'> = {
		browserLaunches: 0,
		pageNavigations: 0,
		slidesRendered: 0,
		totalRenderMs: 0
	};

	private discardPage(page: Page) {
		if (this.page !== page) return;
		this.page = null;
		this.loadedOrigin = null;
		void page.close().catch(() => undefined);
	}

	private bumpIdleTimer(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => {
			void this.close();
		}, IDLE_SHUTDOWN_MS);
		if (typeof this.idleTimer.unref === 'function') {
			this.idleTimer.unref();
		}
	}

	private async ensureWarmPage(origin: string): Promise<Page> {
		const safeOrigin = assertLoopbackOrigin(origin);

		if (this.browser && !this.browser.isConnected()) {
			this.browser = null;
			this.page = null;
			this.loadedOrigin = null;
		}

		if (!this.browser) {
			const pw = await import('playwright-core');
			const executablePath = resolveChromiumExecutable(pw.chromium.executablePath());
			this.browser = await pw.chromium.launch({
				headless: true,
				executablePath,
				args: [
					'--disable-background-networking',
					'--disable-component-update',
					'--disable-default-apps',
					'--no-first-run'
				]
			});
			this.stats.browserLaunches++;
		}

		if (!this.page || this.page.isClosed()) {
			const page = await this.browser.newPage({
				viewport: { width: 1320, height: 2868 },
				deviceScaleFactor: 1
			});
			this.page = page;
			page.once('crash', () => this.discardPage(page));
			this.loadedOrigin = null;
		}

		if (this.loadedOrigin !== safeOrigin) {
			await this.page.goto(`${safeOrigin}/render-harness`, {
				waitUntil: 'domcontentloaded',
				timeout: 15_000
			});
			await this.page.waitForFunction(
				() =>
					typeof (window as unknown as { __appshotRenderPng?: unknown }).__appshotRenderPng ===
					'function',
				undefined,
				{ timeout: 15_000 }
			);
			this.loadedOrigin = safeOrigin;
			this.stats.pageNavigations++;
		}

		return this.page;
	}

	renderSlide(
		origin: string,
		composition: Composition,
		slideIndex: number,
		images: Record<string, string>,
		signal?: AbortSignal
	): Promise<PooledRenderResult> {
		const task = this.queue.then(async (): Promise<PooledRenderResult> => {
			signal?.throwIfAborted();
			if (this.idleTimer) clearTimeout(this.idleTimer);
			this.idleTimer = null;
			const t0 = performance.now();
			let deadline: ReturnType<typeof setTimeout> | undefined;
			try {
				const page = await this.ensureWarmPage(origin);
				signal?.throwIfAborted();
				const output = await Promise.race([
					page.evaluate(
						async (payload: {
							composition: Composition;
							slideIndex: number;
							images: Record<string, string>;
						}) => {
							const fn = (
								window as unknown as {
									__appshotRenderPng: (p: typeof payload) => Promise<HarnessRenderOutput>;
								}
							).__appshotRenderPng;
							return await fn(payload);
						},
						{ composition, slideIndex, images: selectImages(composition, images, [slideIndex]) }
					),
					new Promise<never>((_, reject) => {
						deadline = setTimeout(() => reject(new Error('Slide render timed out')), 30_000);
					})
				]);
				const renderMs = Math.round((performance.now() - t0) * 100) / 100;
				this.stats.slidesRendered++;
				this.stats.totalRenderMs += renderMs;

				return {
					pngBytes: new Uint8Array(Buffer.from(output.base64, 'base64')),
					width: output.width,
					height: output.height,
					renderMs,
					browserLaunches: this.stats.browserLaunches,
					pageNavigations: this.stats.pageNavigations
				};
			} catch (error) {
				if (this.page && error !== signal?.reason) this.discardPage(this.page);
				throw error;
			} finally {
				clearTimeout(deadline);
				if (this.browser) this.bumpIdleTimer();
			}
		});

		// Keep queue advancing even if one render rejects
		this.queue = task.catch(() => undefined);
		return task;
	}

	getStats(): RenderPoolStats {
		return {
			...this.stats,
			active: Boolean(this.browser?.isConnected())
		};
	}

	async close(): Promise<void> {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		const browser = this.browser;
		this.browser = null;
		this.page = null;
		this.loadedOrigin = null;
		if (browser) {
			try {
				await browser.close();
			} catch {
				// Ignore close errors during shutdown
			}
		}
	}
}

const singletonPool = new PooledChromiumRenderer();

export function getRenderPool(): PooledChromiumRenderer {
	return singletonPool;
}

export async function closeRenderPool(): Promise<void> {
	await singletonPool.close();
}
