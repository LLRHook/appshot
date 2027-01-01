import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, test, type Page, type Download } from '@playwright/test';
import { parseZipEntries } from '../src/lib/export/zip';
import { encodeRgbaToPng, parsePngHeader } from '../src/lib/render/png';

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
function image(red: number) {
	const pixels = new Uint8Array(80 * 160 * 4);
	for (let i = 0; i < pixels.length; i += 4) pixels.set([red, 37, 91, 255], i);
	return {
		name: 'screen.png',
		mimeType: 'image/png',
		buffer: Buffer.from(encodeRgbaToPng(80, 160, pixels))
	};
}

const canvas = (page: Page) => page.getByTestId('active-slide-canvas');
const select = (page: Page, n: number) =>
	page.getByRole('button', { name: new RegExp('^' + n + '\\. ') }).click();
const input = (page: Page) => page.getByLabel('Screenshot file');
const status = (page: Page) => page.getByTestId('status-bar');

async function color(page: Page) {
	await expect(canvas(page)).toHaveAttribute('data-state', 'ready');
	return canvas(page).evaluate((el: HTMLCanvasElement) =>
		Array.from(el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data)
	);
}

async function bytes(download: Download) {
	return readFile(await download.path());
}

async function centerPixel(page: Page, data: Buffer) {
	return page.evaluate(async (b64) => {
		const img = new Image();
		img.src = 'data:image/png;base64,' + b64;
		await img.decode();
		const ctx = document.createElement('canvas').getContext('2d')!;
		ctx.drawImage(img, -img.width / 2, -img.height / 2);
		return Array.from(ctx.getImageData(0, 0, 1, 1).data);
	}, data.toString('base64'));
}

// Delay only the next completion. Native decoding and PNG encoding still run.
async function gate(page: Page, operation: 'upload' | 'preview' | 'export') {
	await page.evaluate((operation) => {
		const control = window as Window & { waiting?: boolean; release?: () => void };
		control.waiting = false;
		const wait = () =>
			new Promise<void>((resolve) => {
				control.release = resolve;
				control.waiting = true;
			});
		if (operation === 'upload') {
			const original = HTMLImageElement.prototype.decode;
			HTMLImageElement.prototype.decode = async function () {
				HTMLImageElement.prototype.decode = original;
				await original.call(this);
				await wait();
			};
		} else if (operation === 'preview') {
			const original = window.createImageBitmap;
			window.createImageBitmap = new Proxy(original, {
				async apply(fn, scope, args) {
					window.createImageBitmap = original;
					const bitmap = await Reflect.apply(fn, scope, args);
					await wait();
					return bitmap;
				}
			});
		} else {
			const original = HTMLCanvasElement.prototype.toBlob;
			HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
				HTMLCanvasElement.prototype.toBlob = original;
				original.call(
					this,
					async (blob) => {
						await wait();
						callback(blob);
					},
					type,
					quality
				);
			};
		}
	}, operation);
	return {
		wait: () => page.waitForFunction(() => (window as Window & { waiting?: boolean }).waiting),
		release: () =>
			page.evaluate(async () => {
				(window as Window & { release?: () => void }).release!();
				await new Promise(requestAnimationFrame);
			})
	};
}

test.beforeEach(async ({ page }) => {
	await page.goto('/');
	await expect(canvas(page)).toHaveAttribute('data-state', 'ready');
});

test.afterEach(async ({ page }) => {
	expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

test('Tab and Enter open upload, and a late file stays on the original slide', async ({ page }) => {
	// Arm Chromium's chooser interception before the focus and keyboard round trips.
	const chooser = page.waitForEvent('filechooser');
	const upload = await gate(page, 'upload');
	await page.getByRole('button', { name: 'NoteCraft' }).focus();
	await page.keyboard.press('Tab');
	await expect(page.getByRole('button', { name: /Upload Local/ })).toBeFocused();
	await page.keyboard.press('Enter');
	await (await chooser).setFiles(image(202));
	await upload.wait();
	await select(page, 2);
	await upload.release();
	await expect(status(page)).toContainText('Loaded local image on slide 1');
	expect(await color(page)).not.toEqual([202, 37, 91, 255]);
	await select(page, 1);
	expect(await color(page)).toEqual([202, 37, 91, 255]);
});

test('a replaced or removed pending upload cannot overwrite a later selection', async ({
	page
}) => {
	const first = await gate(page, 'upload');
	await input(page).setInputFiles(image(11));
	await first.wait();
	await input(page).setInputFiles(image(22));
	await expect(status(page)).toContainText('Loaded local image');
	await first.release();
	expect(await color(page)).toEqual([22, 37, 91, 255]);
	const second = await gate(page, 'upload');
	await input(page).setInputFiles(image(33));
	await second.wait();
	await page.getByLabel('Remove slide 1').click();
	await second.release();
	expect(await color(page)).not.toEqual([33, 37, 91, 255]);
});

test('remove earlier slide, add twice and switch device without duplicate keys', async ({
	page
}) => {
	await select(page, 2);
	const headline = page.getByLabel('Headline');
	const value = await headline.inputValue();
	await page.getByLabel('Remove slide 1').click();
	await expect(headline).toHaveValue(value);
	for (let i = 0; i < 2; i++) {
		await page.getByRole('button', { name: '+ Add' }).click();
		await expect(page.getByRole('button', { name: /^3\. Highlight/, pressed: true })).toBeVisible();
		if (!i) await page.getByLabel('Remove slide 3').click();
	}
	await page.getByTestId('device-ipad-13').click();
	await expect(canvas(page)).toHaveAttribute('width', '2064');
	await expect(canvas(page)).toHaveAttribute('data-state', 'ready');
	await expect(page.getByRole('button', { name: 'Text Above', pressed: true })).toBeVisible();
});

test('an older bitmap cannot repaint the current slide or change a strip PNG', async ({ page }) => {
	await input(page).setInputFiles(image(120));
	await expect(status(page)).toContainText('Loaded local image');
	expect(await color(page)).toEqual([120, 37, 91, 255]);
	await select(page, 2);
	await color(page);
	const decode = await gate(page, 'preview');
	await input(page).setInputFiles(image(231));
	await decode.wait();
	await select(page, 1);
	expect(await color(page)).toEqual([120, 37, 91, 255]);
	await decode.release();
	expect(await color(page)).toEqual([120, 37, 91, 255]);
	await page.getByRole('button', { name: 'Strip View' }).click();
	await page.getByRole('button', { name: 'Preview slide 2' }).click();
	await expect(page.getByLabel('Headline')).toHaveValue('Seamless Panorama Strips');
	await page.getByRole('button', { name: 'Preview slide 1' }).click();
	await expect(page.getByRole('button', { name: 'Preview slide 1', pressed: true })).toBeVisible();
	const download = page.waitForEvent('download');
	await page.getByTestId('export-client-png').click();
	const png = await download;
	expect(png.suggestedFilename()).toBe('01-slide-1-iphone-6.9.png');
	const data = await bytes(png);
	expect(parsePngHeader(data)).toMatchObject({ colorType: 2, validCrcs: true });
	const pixel = await centerPixel(page, data);
	expect(pixel).toEqual([120, 37, 91, 255]);
});

test('PNG clicked during decode uses the chosen slide even after another slide is selected', async ({
	page
}) => {
	const decode = await gate(page, 'preview');
	await input(page).setInputFiles(image(211));
	await decode.wait();
	const saved = page.waitForEvent('download');
	await page.getByTestId('export-client-png').click();
	await select(page, 2);
	await decode.release();
	const png = await saved;
	expect(png.suggestedFilename()).toBe('01-slide-1-iphone-6.9.png');
	expect(await centerPixel(page, await bytes(png))).toEqual([211, 37, 91, 255]);
});

test('multi-device ZIP freezes copy, image and deck when clicked', async ({ page }) => {
	await page.getByLabel('Remove slide 3').click();
	await page.getByLabel('Remove slide 2').click();
	await input(page).setInputFiles(image(99));
	await expect(status(page)).toContainText('Loaded local image');
	const headline = page.getByLabel('Headline');
	await headline.fill('Version A');
	const start = () => page.getByTestId('export-all-devices-zip').click();
	const reference = page.waitForEvent('download');
	await start();
	const expected = parseZipEntries(await bytes(await reference));
	expect(expected.map((entry) => entry.name)).toEqual([
		'iphone-6.9/01-slide-1.png',
		'iphone-6.7/01-slide-1.png',
		'ipad-13/01-slide-1.png'
	]);
	const encode = await gate(page, 'export');
	const edited = page.waitForEvent('download');
	await start();
	await encode.wait();
	await headline.fill('Version B');
	await input(page).setInputFiles(image(222));
	await expect(status(page)).toContainText('Loaded local image');
	expect(await color(page)).toEqual([222, 37, 91, 255]);
	await page.getByRole('button', { name: '+ Add' }).click();
	await encode.release();
	const actual = parseZipEntries(await bytes(await edited));
	const hashes = (entries: typeof expected) =>
		entries.map(({ name, data }) => [name, digest(data)]);
	expect(hashes(actual)).toEqual(hashes(expected));
});

test('cancel an in-flight ZIP and immediately reuse the editor', async ({ page }) => {
	const downloads: string[] = [];
	page.on('download', (item) => downloads.push(item.suggestedFilename()));
	const encode = await gate(page, 'export');
	await page.getByTestId('export-deck-zip').click();
	await encode.wait();
	await page.getByRole('button', { name: 'Cancel export' }).click();
	await encode.release();
	await expect(status(page)).toContainText('Export cancelled');
	await expect(page.getByTestId('export-deck-zip')).toBeEnabled();
	expect(downloads).toEqual([]);
});

test('seam insets propagate along the chain and stop at an unlinked edge', async ({ page }) => {
	await select(page, 2);
	await page.getByRole('button', { name: /^Link Slide/ }).click();
	await select(page, 1);
	await page.getByLabel('Seam Inset').fill('125');
	await expect(page.getByText(/Seam .↔.: Aligned/)).toHaveCount(2);
	await select(page, 2);
	await expect(page.getByLabel('Seam Inset')).toHaveValue('125');
	await select(page, 1);
	await page.getByRole('button', { name: /^Unlink Slide/ }).click();
	await expect(page.getByText('Seam 2↔3: Aligned')).toBeVisible();
});

test('an uploaded image spans both slides of a seam and can be replaced and undone', async ({
	page
}) => {
	const seam = (red: number, name: string) => {
		const pixels = new Uint8Array(400 * 200 * 4);
		for (let i = 0; i < pixels.length; i += 4) pixels.set([red, 37, 91, 255], i);
		return {
			name,
			mimeType: 'image/png',
			buffer: Buffer.from(encodeRgbaToPng(400, 200, pixels))
		};
	};
	// Read next to the join, where only the seam image is drawn.
	const edge = async (side: 'left' | 'right') => {
		await expect(canvas(page)).toHaveAttribute('data-state', 'ready');
		return canvas(page).evaluate((el: HTMLCanvasElement, side) => {
			const x = side === 'left' ? el.width - 3 : 2;
			return Array.from(el.getContext('2d')!.getImageData(x, el.height / 2, 1, 1).data);
		}, side);
	};
	const file = page.getByLabel('Seam image file');
	await select(page, 2);
	await page.getByLabel('Seam Inset').waitFor({ state: 'detached' });
	await file.setInputFiles(seam(210, 'wide.png'));
	await expect(status(page)).toContainText('slides 2–3 (400×200)');
	await expect(page.getByText('Seam 2↔3: Aligned')).toBeVisible();
	await expect.poll(() => edge('left')).toEqual([210, 37, 91, 255]);
	await select(page, 3);
	await expect.poll(() => edge('right')).toEqual([210, 37, 91, 255]);

	await select(page, 2);
	await file.setInputFiles(seam(40, 'other.png'));
	await expect.poll(() => edge('left')).toEqual([40, 37, 91, 255]);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect.poll(() => edge('left')).toEqual([210, 37, 91, 255]);

	await file.setInputFiles({ name: 'x', mimeType: 'image/png', buffer: Buffer.from('invalid') });
	await expect(status(page)).toContainText('Upload failed');
	await expect(page.getByText('Seam 2↔3: Aligned')).toBeVisible();
});

test('bad files give feedback and a server PNG sends only required images with click-time metadata', async ({
	page
}) => {
	for (const mimeType of ['image/gif', 'image/png']) {
		await input(page).setInputFiles({ name: 'broken', mimeType, buffer: Buffer.from('invalid') });
		await expect(status(page)).toContainText(
			mimeType === 'image/gif' ? 'Choose a PNG' : 'Could not decode'
		);
	}
	await page.getByLabel('Headline').fill('A'.repeat(244));
	expect((await page.getByLabel('Headline').inputValue()).length).toBe(240);
	await expect(page.getByLabel('Subtitle')).toHaveAttribute('maxlength', '240');
	let resume!: () => void;
	const paused = new Promise<void>((resolve) => {
		resume = resolve;
	});
	await page.route('**/api/render', async (route) => {
		await paused;
		await route.continue();
	});
	const sent = page.waitForRequest('**/api/render');
	const download = page.waitForEvent('download');
	await page.getByTestId('export-server-png').click();
	const request = await sent;
	const body = request.postDataJSON();
	expect(Object.keys(body.images).sort()).toEqual([
		'synthetic-focusflow-390x844',
		'synthetic-seam-640x360'
	]);
	expect(JSON.stringify(body.composition)).not.toContain('data:image/');
	expect(request.postDataBuffer()!.length).toBeLessThan(3_000_000);
	console.log('single-slide request bytes', request.postDataBuffer()!.length);
	await select(page, 2);
	await page.getByTestId('device-ipad-13').click();
	resume();
	const png = await download;
	expect(png.suggestedFilename()).toBe('01-slide-1-iphone-6.9.png');
	expect(parsePngHeader(await bytes(png))).toMatchObject({
		width: 1320,
		height: 2868,
		validCrcs: true,
		colorType: 2
	});
});
