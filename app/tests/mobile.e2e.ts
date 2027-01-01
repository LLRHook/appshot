import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parsePngHeader } from '../src/lib/render/png';

async function capture(page: Page, name: string) {
	if (process.env.APPSHOT_EVIDENCE) {
		await page.screenshot({ path: join(process.env.APPSHOT_EVIDENCE, name + '.png') });
	}
}

async function previewHash(canvas: Locator) {
	await expect(canvas).toHaveAttribute('data-state', 'ready');
	return canvas.evaluate(async (el: HTMLCanvasElement) => {
		const png = await new Promise<Blob>((resolve, reject) =>
			el.toBlob((b) => (b ? resolve(b) : reject(new Error('No image'))), 'image/png')
		);
		const hash = await crypto.subtle.digest('SHA-256', await png.arrayBuffer());
		return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
	});
}

async function checkPanel(panel: Locator) {
	const controls = panel.locator('button:visible,input:visible,select:visible');
	const count = await controls.count();
	expect(count).toBeGreaterThan(0);
	for (const control of await controls.all()) {
		await control.scrollIntoViewIfNeeded();
		await expect(control).toBeInViewport({ ratio: 0.99 });
		const hit = await control.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			const target = document.elementFromPoint(
				rect.left + rect.width / 2,
				rect.top + rect.height / 2
			);
			return target === el || el.contains(target);
		});
		expect(hit, await control.evaluate((el) => el.outerHTML.slice(0, 100))).toBe(true);
	}
	return count;
}

for (const viewport of [
	{ width: 375, height: 812 },
	{ width: 768, height: 1024 }
]) {
	test.describe('touch studio at ' + viewport.width + 'px', () => {
		test.use({ viewport, hasTouch: true, isMobile: true });
		test('edit, reach every setting, switch slides and export the visible preview', async ({
			page
		}) => {
			const errors: string[] = [];
			page.on('pageerror', (e) => errors.push(e.message));
			await page.goto('/');
			const canvas = page.getByTestId('active-slide-canvas');
			const headline = page.getByLabel('Headline');
			const nav = page.getByRole('navigation', { name: 'Studio panels' });
			await expect(headline).toBeInViewport({ ratio: 1 });
			await expect(canvas).toBeInViewport({ ratio: 1 });
			const before = await previewHash(canvas);
			await headline.tap();
			await headline.fill('Build a daily habit');
			await headline.press('Enter');
			const after = await previewHash(canvas);
			expect(after).not.toEqual(before);
			await expect(canvas).toBeInViewport({ ratio: 1 });
			const size = await canvas.boundingBox();
			expect(size!.width / size!.height).toBeCloseTo(1320 / 2868, 2);
			await capture(page, 'mobile-' + viewport.width + '-edit');
			const settings = page.getByRole('complementary').filter({ has: headline });
			const count = await checkPanel(settings);
			expect(count).toBeGreaterThanOrEqual(30);
			await page.getByLabel('Seam Inset').fill('72');
			await expect(page.getByLabel('Seam Inset')).toHaveValue('72');
			await expect(canvas).toBeInViewport({ ratio: 1 });
			await capture(page, 'mobile-' + viewport.width + '-settings');
			await page.getByTestId('device-ipad-13').tap();
			await expect(canvas).toHaveAttribute('width', '2064');
			await expect(canvas).toBeInViewport({ ratio: 1 });
			await nav.getByRole('button', { name: /Slides/ }).tap();
			await page.getByRole('button', { name: /^2\. Seamless/ }).tap();
			await expect(headline).toHaveValue('Seamless Panorama Strips');
			await page.getByRole('button', { name: 'Strip View' }).tap();
			await page.getByRole('button', { name: 'Preview slide 1' }).tap();
			await page.getByRole('button', { name: 'Single View' }).tap();
			await expect(headline).toHaveValue('Build a daily habit');
			const expected = await previewHash(canvas);
			await nav.getByRole('button', { name: 'Export' }).tap();
			await expect(page.getByTestId('export-all-devices-zip')).toBeInViewport();
			const pending = page.waitForEvent('download');
			await page.getByTestId('export-client-png').tap();
			const png = await readFile(await (await pending).path());
			expect(parsePngHeader(png)).toMatchObject({
				width: 2064,
				height: 2752,
				validCrcs: true,
				colorType: 2
			});
			expect(createHash('sha256').update(png).digest('hex')).toEqual(expected);
			const bounds = await page.evaluate(() => [
				document.documentElement.scrollWidth,
				document.documentElement.scrollHeight
			]);
			console.log({
				viewport,
				bounds,
				controls: count,
				preview: size,
				pngBytes: png.length,
				hash: expected
			});
			expect(bounds).toEqual([viewport.width, viewport.height]);
			expect(errors).toEqual([]);
		});
	});
}

test('desktop keeps slide list, preview, inspector and toolbar together', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/');
	await expect(page.getByRole('navigation', { name: 'Studio panels' })).toBeHidden();
	await expect(page.getByTestId('export-client-png')).toBeInViewport();
	const preview = page.getByTestId('active-slide-canvas');
	await expect(preview).toHaveAttribute('data-state', 'ready');
	const deck = page.getByRole('button', { name: /^1\. Ship/ });
	const headline = page.getByLabel('Headline');
	for (const item of [deck, preview, headline]) await expect(item).toBeInViewport({ ratio: 1 });
	const left = await deck.boundingBox();
	const middle = await preview.boundingBox();
	const right = await headline.boundingBox();
	expect(left!.x + left!.width).toBeLessThan(middle!.x);
	expect(middle!.x + middle!.width).toBeLessThan(right!.x);
	await capture(page, 'final-desktop');
});
