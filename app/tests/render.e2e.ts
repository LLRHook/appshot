import crypto from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';
import { DEVICES, type DeviceId } from '../src/lib/model/devices';
import { createSyntheticDemoBundle } from '../src/lib/render/synthetic';
import { parsePngHeader } from '../src/lib/render/png';
import { adaptCompositionToDevice } from '../src/lib/render/validate';
import { computeSeamGeometry } from '../src/lib/stitch/seam';
import { parseZipEntries } from '../src/lib/export/zip';

function sha256(bytes: Uint8Array): string {
	return crypto.createHash('sha256').update(bytes).digest('hex');
}

// Use the same lossless RGB encoder as the download path. Chromium's
// synchronous toDataURL encoder always adds an alpha channel.
async function previewPng(canvas: Locator) {
	await expect(canvas).toHaveAttribute('data-state', 'ready');
	return canvas.evaluate(async (el: HTMLCanvasElement) => {
		const blob = await new Promise<Blob>((resolve, reject) =>
			el.toBlob((b) => (b ? resolve(b) : reject(new Error('No PNG'))), 'image/png')
		);
		const reader = new FileReader();
		const b64 = await new Promise<string>((resolve, reject) => {
			reader.onload = () => resolve(String(reader.result).split(',')[1]);
			reader.onerror = reject;
			reader.readAsDataURL(blob);
		});
		return { w: el.width, h: el.height, b64 };
	});
}

test.describe('Appshot deterministic render, scaling and export', () => {
	test('editor renders exact App Store dimensions with zero external network calls', async ({
		page
	}) => {
		const externalRequests: string[] = [];
		const consoleErrors: string[] = [];

		page.on('request', (req) => {
			const url = req.url();
			if (
				!url.startsWith('http://127.0.0.1:') &&
				!url.startsWith('http://localhost:') &&
				!url.startsWith('data:') &&
				!url.startsWith('blob:')
			) {
				externalRequests.push(url);
			}
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') consoleErrors.push(msg.text());
		});

		await page.goto('/');
		const canvas = page.getByTestId('active-slide-canvas');
		await expect(canvas).toBeVisible();
		await expect(page.getByTestId('status-bar')).toContainText('Preview render:');

		const initialDims = await canvas.evaluate((el: HTMLCanvasElement) => ({
			w: el.width,
			h: el.height
		}));
		expect(initialDims).toEqual({ w: 1320, h: 2868 });

		// Switch deck to iPad 13" and confirm exact backing pixel adaptation
		await page.getByTestId('device-ipad-13').click();
		await expect
			.poll(() => canvas.evaluate((el: HTMLCanvasElement) => ({ w: el.width, h: el.height })))
			.toEqual({ w: 2064, h: 2752 });

		expect(externalRequests).toEqual([]);
		expect(consoleErrors).toEqual([]);
	});

	test('preview canvas and /api/render PNG are byte-identical across all 3 App Store devices', async ({
		page,
		request
	}) => {
		await page.goto('/');
		const canvas = page.getByTestId('active-slide-canvas');
		await expect(canvas).toBeVisible();

		const demo = createSyntheticDemoBundle();
		const devices: DeviceId[] = ['iphone-6.9', 'iphone-6.7', 'ipad-13'];

		for (const device of devices) {
			await page.getByTestId(`device-${device}`).click();
			const expected = DEVICES[device];

			await expect
				.poll(() => canvas.evaluate((el: HTMLCanvasElement) => ({ w: el.width, h: el.height })))
				.toEqual({ w: expected.width, h: expected.height });

			const { b64: previewBase64 } = await previewPng(canvas);
			const previewBytes = new Uint8Array(Buffer.from(previewBase64, 'base64'));

			const adapted = adaptCompositionToDevice(demo.composition, device);
			const res = await request.post('/api/render', {
				data: {
					composition: adapted,
					slideIndex: 0,
					images: demo.images
				}
			});
			expect(res.status()).toBe(200);
			expect(res.headers()['content-type']).toContain('image/png');
			expect(Number(res.headers()['x-appshot-width'])).toBe(expected.width);
			expect(Number(res.headers()['x-appshot-height'])).toBe(expected.height);

			const serverBytes = new Uint8Array(await res.body());
			const header = parsePngHeader(serverBytes);
			expect(header.width).toBe(expected.width);
			expect(header.height).toBe(expected.height);
			expect(header.validCrcs).toBe(true);
			expect(header.colorType).toBe(2);

			// Core contract: Preview PNG and /api/render PNG are byte-for-byte identical
			expect(sha256(serverBytes)).toBe(sha256(previewBytes));
		}
	});

	test('exported PNG dimensions and bytes are invariant across deviceScaleFactor 1 and 2', async ({
		browser
	}) => {
		const hashes: string[] = [];

		for (const scaleFactor of [1, 2]) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 900 },
				deviceScaleFactor: scaleFactor
			});
			const p = await context.newPage();
			await p.goto('/');
			const canvas = p.getByTestId('active-slide-canvas');
			await expect(canvas).toBeVisible();
			const data = await previewPng(canvas);
			expect(data.w).toBe(1320);
			expect(data.h).toBe(2868);
			const bytes = new Uint8Array(Buffer.from(data.b64, 'base64'));
			const header = parsePngHeader(bytes);
			expect(header.width).toBe(1320);
			expect(header.height).toBe(2868);
			hashes.push(sha256(bytes));
			await context.close();
		}

		expect(hashes[0]).toBe(hashes[1]);
	});

	test('paired continuity seam matches pixel-for-pixel across exported adjacent slide edges', async ({
		page,
		request
	}) => {
		const demo = createSyntheticDemoBundle();
		const res0 = await request.post('/api/render', {
			data: { composition: demo.composition, slideIndex: 0, images: demo.images }
		});
		const res1 = await request.post('/api/render', {
			data: { composition: demo.composition, slideIndex: 1, images: demo.images }
		});
		expect(res0.status()).toBe(200);
		expect(res1.status()).toBe(200);

		const png0B64 = Buffer.from(await res0.body()).toString('base64');
		const png1B64 = Buffer.from(await res1.body()).toString('base64');
		const anchors = computeSeamGeometry(demo.composition.slides[0], demo.composition.slides[1], 0)!;

		await page.goto('/render-harness');
		const diff = await page.evaluate(
			async ({ b0, b1, seamY, seamH }) => {
				async function decode(b64: string): Promise<ImageData> {
					const img = new Image();
					await new Promise<void>((resolve, reject) => {
						img.onload = () => resolve();
						img.onerror = () => reject(new Error('decode failed'));
						img.src = `data:image/png;base64,${b64}`;
					});
					const c = document.createElement('canvas');
					c.width = img.naturalWidth;
					c.height = img.naturalHeight;
					const ctx = c.getContext('2d')!;
					ctx.drawImage(img, 0, 0);
					return ctx.getImageData(0, 0, c.width, c.height);
				}

				const d0 = await decode(b0);
				const d1 = await decode(b1);
				let maxChannelDiff = 0;
				let rowsChecked = 0;

				// Compare right edge (x = W-1) of slide 0 against left edge (x = 0) of slide 1
				// over the continuity ribbon vertical range
				for (let y = seamY + 4; y < seamY + seamH - 4; y++) {
					const i0 = (y * d0.width + (d0.width - 1)) * 4;
					const i1 = (y * d1.width + 0) * 4;
					for (let ch = 0; ch < 3; ch++) {
						const delta = Math.abs(d0.data[i0 + ch] - d1.data[i1 + ch]);
						if (delta > maxChannelDiff) maxChannelDiff = delta;
					}
					rowsChecked++;
				}
				return { maxChannelDiff, rowsChecked };
			},
			{ b0: png0B64, b1: png1B64, seamY: anchors.y, seamH: anchors.imageHeight }
		);

		expect(diff.rowsChecked).toBeGreaterThan(300);
		// Adjacent columns on a smooth 640px ribbon differ by at most 1 RGB step (0-1), never a seam break
		expect(diff.maxChannelDiff).toBeLessThanOrEqual(2);
	});

	test('batch multi-device ZIP export reuses one pooled browser and emits CRC-valid exact PNGs', async ({
		request
	}) => {
		const demo = createSyntheticDemoBundle();
		const res = await request.post('/api/render/batch', {
			data: {
				composition: demo.composition,
				images: demo.images,
				devices: ['iphone-6.9', 'iphone-6.7', 'ipad-13'],
				slideIndices: [0, 1]
			}
		});
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('application/zip');
		expect(Number(res.headers()['x-appshot-slide-count'])).toBe(6);
		expect(Number(res.headers()['x-appshot-browser-launches'])).toBe(1);
		expect(Number(res.headers()['x-appshot-page-navigations'])).toBe(1);

		const zipBytes = new Uint8Array(await res.body());
		const entries = parseZipEntries(zipBytes);
		expect(entries).toHaveLength(6);

		const expectedDims: Record<string, [number, number]> = {
			'iphone-6.9': [1320, 2868],
			'iphone-6.7': [1284, 2778],
			'ipad-13': [2064, 2752]
		};

		for (const entry of entries) {
			const [deviceFolder] = entry.name.split('/');
			const [w, h] = expectedDims[deviceFolder];
			const info = parsePngHeader(entry.data);
			expect(info.width).toBe(w);
			expect(info.height).toBe(h);
			expect(info.validCrcs).toBe(true);
			expect(info.colorType).toBe(2);
		}
	});

	test('rejects invalid payloads and non-data image URLs with HTTP 400', async ({ request }) => {
		const demo = createSyntheticDemoBundle();

		const remoteRes = await request.post('/api/render', {
			data: {
				composition: demo.composition,
				slideIndex: 0,
				images: { ...demo.images, bad: 'https://example.com/pixel.png' }
			}
		});
		expect(remoteRes.status()).toBe(400);

		const oobRes = await request.post('/api/render', {
			data: {
				composition: demo.composition,
				slideIndex: 42,
				images: demo.images
			}
		});
		expect(oobRes.status()).toBe(400);
	});
});

test('continuity none removes seam pixels and translucent backgrounds flatten to RGB', async ({
	request
}) => {
	const { composition, images } = createSyntheticDemoBundle();
	composition.slides[0].background = { kind: 'solid', colors: ['#ff000080'] };
	const data = { composition, images, slideIndex: 0 };
	const paired = await request.post('/api/render', { data });
	expect(paired.status()).toBe(200);
	composition.continuityMode = 'none';
	const plain = await request.post('/api/render', { data });
	expect(plain.status()).toBe(200);
	expect(parsePngHeader(await plain.body())).toMatchObject({ colorType: 2, validCrcs: true });
	expect(sha256(await plain.body())).not.toBe(sha256(await paired.body()));
});

test('cancelling the streamed ZIP stops the batch and frees the queue', async ({
	request,
	baseURL
}) => {
	const { composition, images } = createSyntheticDemoBundle();
	const rendered = async () =>
		(await (await request.get('/api/render')).json()).pool.slidesRendered;
	const start = await rendered();
	const response = await fetch(new URL('/api/render/batch', baseURL), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ composition, images, devices: Object.keys(DEVICES) })
	});
	expect(response.status).toBe(200);
	const reader = response.body!.getReader();
	const first = await reader.read();
	expect(Array.from(first.value!.slice(0, 4))).toEqual([80, 75, 3, 4]);
	await reader.cancel();
	// Let any already-dispatched slide finish before counting work.
	for (let i = 0; i < 2; i++) {
		const next = await request.post('/api/render', {
			data: { composition, images, slideIndex: 0 }
		});
		expect(next.status()).toBe(200);
	}
	const count = (await rendered()) - start - 2;
	console.log('slides completed in cancelled 9-slide batch', count);
	expect(count).toBeGreaterThanOrEqual(1);
	expect(count).toBeLessThanOrEqual(2);
});
