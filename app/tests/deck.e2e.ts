import { chromium, expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateSyntheticAppScreen, type SyntheticScreenTheme } from '../src/lib/render/synthetic';
import { parseZipEntries } from '../src/lib/export/zip';
import type { Draft } from '../src/lib/deck';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const button = (page: Page, name: string | RegExp) =>
	page.getByRole('button', { name, exact: true });
const status = (page: Page) => page.getByTestId('status-bar');
const deckFile = (buffer: Buffer) => ({
	name: 'release.appshot.json',
	mimeType: 'application/json',
	buffer
});

async function capture(page: Page, name: string) {
	if (process.env.APPSHOT_DECK_EVIDENCE)
		await page.screenshot({
			path: join(process.env.APPSHOT_DECK_EVIDENCE, 'deck-' + name + '.png')
		});
}

async function download(page: Page, name: string) {
	const pending = page.waitForEvent('download');
	await button(page, name).click();
	const file = await pending;
	if (name === 'Save deck') expect(file.suggestedFilename()).toMatch(/\.appshot\.json$/);
	return readFile(await file.path());
}

async function choose(page: Page, data: Buffer) {
	const picker = page.waitForEvent('filechooser');
	await button(page, 'Open deck').focus();
	await page.keyboard.press('Enter');
	await (await picker).setFiles(deckFile(data));
}

async function upload(page: Page, theme: SyntheticScreenTheme) {
	const asset = generateSyntheticAppScreen(theme, 256, 554);
	const buffer = Buffer.from(asset.dataUrl.split(',')[1], 'base64');
	await page
		.getByLabel('Screenshot file')
		.setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer });
	await expect(status(page)).toContainText('Loaded local image');
	return asset.dataUrl;
}

test('a local file restores the selected slide and every exported pixel across a Chromium restart', async ({
	baseURL,
	launchOptions
}) => {
	const first = await chromium.launch(launchOptions);
	let file: Buffer, png: string, zip: string, image: string;
	try {
		const page = await first.newPage({ baseURL });
		await page.goto('/');
		await expect(page.getByTestId('active-slide-canvas')).toHaveAttribute('data-state', 'ready');
		await button(page, '+ Add').click();
		await page.getByLabel('Headline').fill('One more thing');
		await button(page, /^1\. Ship/).click();
		await page.getByLabel('Seam Inset').fill('74');
		await button(page, /^2\. Seamless/).click();
		await page.getByLabel('Headline').fill('Café · 東京 🚲');
		await page.getByLabel('Subtitle').fill('Ready for release');
		await button(page, 'Text Above').click();
		await page.getByTestId('device-iphone-6.7').click();
		image = await upload(page, 'notecraft');
		file = await download(page, 'Save deck');
		const saved = JSON.parse(file.toString());
		expect(saved).toMatchObject({ format: 'appshot', version: 1, selectedIndex: 1 });
		expect(saved.images['upload-1'] === image).toBe(true);
		png = digest(await download(page, 'Export PNG'));
		const archive = await download(page, 'Export Deck ZIP');
		expect(parseZipEntries(archive)).toHaveLength(4);
		zip = digest(archive);
		expect(await page.pageErrors()).toEqual([]);
	} finally {
		await first.close();
	}

	const second = await chromium.launch(launchOptions);
	try {
		const page = await second.newPage({ baseURL, viewport: { width: 1440, height: 1050 } });
		await page.goto('/');
		await page.getByLabel('Headline').fill('Unsaved work');
		await choose(page, file);
		await expect(button(page, 'Replace deck')).toBeEnabled();
		await expect(button(page, 'Cancel')).toBeFocused();
		await expect(page.getByRole('dialog')).toContainText('Unsaved changes will be lost');
		await page.keyboard.press('Escape');
		await expect(button(page, 'Open deck')).toBeFocused();
		await expect(page.getByLabel('Headline')).toHaveValue('Unsaved work');
		await choose(page, file);
		await expect(button(page, 'Replace deck')).toBeEnabled();
		await page.keyboard.press('Tab');
		await expect(button(page, 'Replace deck')).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(button(page, 'Open deck')).toBeFocused();
		await expect(page.getByLabel('Headline')).toHaveValue('Café · 東京 🚲');
		await expect(page.getByLabel('Subtitle')).toHaveValue('Ready for release');
		await expect(button(page, 'Text Above')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByTestId('active-slide-canvas')).toHaveAttribute('width', '1284');
		await capture(page, 'reopened');
		const reopenedPng = digest(await download(page, 'Export PNG'));
		const reopenedZip = digest(await download(page, 'Export Deck ZIP'));
		console.log({ fileBytes: file.length, png, reopenedPng, zip, reopenedZip });
		expect(reopenedPng).toBe(png);
		expect(reopenedZip).toBe(zip);
		await button(page, /^1\. Ship/).click();
		await expect(page.getByLabel('Seam Inset')).toHaveValue('72');
		const next = await upload(page, 'focusflow');
		await button(page, '+ Add').click();
		const edited: Draft = JSON.parse((await download(page, 'Save deck')).toString());
		expect(new Set(edited.composition.slides.map((s) => s.id)).size).toBe(5);
		expect(edited.images[edited.composition.slides[0].primaryImage!.id] === next).toBe(true);
		expect(edited.images[edited.composition.slides[1].primaryImage!.id] === image).toBe(true);
		expect(await page.pageErrors()).toEqual([]);
	} finally {
		await second.close();
	}
});

test('failed imports preserve the draft, focus and PNG without fetching assets', async ({
	page
}) => {
	await page.goto('/');
	await page.getByLabel('Headline').fill('Keep this draft');
	await upload(page, 'pulsetrack');
	const before = await download(page, 'Save deck');
	const expected = digest(await download(page, 'Export PNG'));
	const requests: string[] = [];
	await page.route(/^https?:/, (route) => {
		requests.push(route.request().url());
		return route.abort();
	});
	const draft: Draft = JSON.parse(before.toString());
	const ref = draft.composition.slides[0].primaryImage!;
	const withImage = (src: string) =>
		Buffer.from(JSON.stringify({ ...draft, images: { ...draft.images, [ref.id]: src } }));
	const badImage = withImage(
		'data:image/png;base64,' +
			Buffer.from(draft.images[ref.id].split(',')[1], 'base64').subarray(0, 33).toString('base64')
	);
	const external = withImage('https://example.invalid/not-local.png');
	ref.blobUrl = 'https://example.invalid/not-local.png';
	for (const [bytes, reason] of [
		[Buffer.from('{'), 'valid JSON'],
		[Buffer.from('{"format":"appshot","version":2}'), 'Appshot v1'],
		[external, 'embedded PNG'],
		[Buffer.from(JSON.stringify(draft)), 'Invalid deck fields'],
		[badImage, 'Could not decode']
	] as const) {
		await choose(page, bytes);
		const error = page.getByRole('status').filter({ hasText: reason });
		await expect(error).toBeInViewport({ ratio: 1 });
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(button(page, 'Open deck')).toBeFocused();
		await expect(page.getByLabel('Headline')).toHaveValue('Keep this draft');
		if (reason === 'Could not decode') await capture(page, 'rejected');
	}
	expect(digest(await download(page, 'Save deck'))).toBe(digest(before));
	expect(digest(await download(page, 'Export PNG'))).toBe(expected);
	expect(requests).toEqual([]);
	expect(await page.pageErrors()).toEqual([]);
});

test('JPEG and WebP survive opening, even after cancelling a slow file read', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByTestId('active-slide-canvas')).toHaveAttribute('data-state', 'ready');
	for (const [index, mimeType] of ['image/jpeg', 'image/webp'].entries()) {
		await button(page, new RegExp('^' + (index + 1) + '[.] ')).click();
		const data = await page.evaluate((type) => {
			const canvas = document.createElement('canvas');
			canvas.width = 76;
			canvas.height = 140;
			const ctx = canvas.getContext('2d')!;
			ctx.fillStyle = '#184e48';
			ctx.fillRect(0, 0, 76, 140);
			ctx.fillStyle = '#91dfce';
			ctx.fillRect(8, 15, 60, 80);
			return canvas.toDataURL(type);
		}, mimeType);
		expect(data.startsWith('data:' + mimeType + ';')).toBe(true);
		await page.getByLabel('Screenshot file').setInputFiles({
			name: 'screen.' + mimeType.split('/')[1],
			mimeType,
			buffer: Buffer.from(data.split(',')[1], 'base64')
		});
		await expect(status(page)).toContainText('Loaded local image on slide ' + (index + 1));
	}
	const saved = await download(page, 'Save deck');
	const headline = page.getByLabel('Headline');
	await headline.fill('Keep this copy');
	await page.evaluate(() => {
		const read = File.prototype.arrayBuffer;
		File.prototype.arrayBuffer = async function () {
			File.prototype.arrayBuffer = read;
			await new Promise<void>((resolve) =>
				document.addEventListener('resume-read', () => resolve(), { once: true })
			);
			return read.call(this);
		};
	});
	await choose(page, saved);
	await expect(button(page, 'Replace deck')).toBeDisabled();
	await button(page, 'Cancel').click();
	await expect(headline).toHaveValue('Keep this copy');
	const newer = await download(page, 'Save deck');
	await headline.fill('Another edit');
	await choose(page, newer);
	await expect(button(page, 'Replace deck')).toBeEnabled();
	await page.evaluate(() => document.dispatchEvent(new Event('resume-read')));
	await button(page, 'Replace deck').click();
	await expect(headline).toHaveValue('Keep this copy');
	const restored: Draft = JSON.parse((await download(page, 'Save deck')).toString());
	expect(restored.images['upload-1'].startsWith('data:image/jpeg;')).toBe(true);
	expect(restored.images['upload-2'].startsWith('data:image/webp;')).toBe(true);
	expect(await page.pageErrors()).toEqual([]);
});

test.describe('phone file controls', () => {
	test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
	test('save and reopen from Slides, then keep editing beside a visible preview', async ({
		page
	}) => {
		await page.goto('/');
		const headline = page.getByLabel('Headline');
		await headline.fill('Small screen');
		await button(page, /^Slides/).tap();
		await expect(button(page, 'Save deck')).toBeInViewport({ ratio: 1 });
		const saved = await download(page, 'Save deck');
		await button(page, 'Edit').tap();
		await headline.fill('Changed');
		await button(page, /^Slides/).tap();
		const picker = page.waitForEvent('filechooser');
		await button(page, 'Open deck').tap();
		await (await picker).setFiles(deckFile(saved));
		await expect(button(page, 'Replace deck')).toBeEnabled();
		await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 1 });
		await capture(page, 'phone-confirm');
		await button(page, 'Replace deck').tap();
		await expect(button(page, /^1\. Small screen/)).toBeInViewport({ ratio: 1 });
		await capture(page, 'phone-open');
		await button(page, 'Edit').tap();
		await expect(headline).toHaveValue('Small screen');
		await headline.fill('Next release');
		await expect(page.getByTestId('active-slide-canvas')).toBeInViewport({ ratio: 1 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
		expect(await page.pageErrors()).toEqual([]);
	});
});

test('a Studio copy has one portable asset per ID and identifies itself on reopen', async ({
	page
}) => {
	await page.goto('/');
	await page.locator('[data-testid="active-slide-canvas"][data-state="ready"]').waitFor();
	const summary = page.getByText('Move a copy to Appshot Studio', { exact: true });
	await summary.focus();
	await page.keyboard.press('Enter');
	const bytes = await download(page, 'Download Studio copy');
	const copy = JSON.parse(bytes.toString('utf8'));
	expect(copy.version).toBe(2);
	expect(Object.keys(copy.assets)).toHaveLength(4);
	expect(copy.slides[0].variants[copy.targets[0]].layers[0].crop.width).toBe(320);
	await choose(page, bytes);
	await expect(page.getByText(/Open this Studio copy/)).toBeVisible();
	const native = JSON.parse((await download(page, 'Save deck')).toString('utf8'));
	expect(native.version).toBe(1);
	expect(
		native.images[copy.slides[0].variants[copy.targets[0]].source.asset] ===
			copy.assets[copy.slides[0].variants[copy.targets[0]].source.asset].url
	).toBe(true);
});

test('a custom ribbon ID stays in the loaded deck without changing the next sample', async ({
	page
}) => {
	await page.goto('/');
	const original: Draft = JSON.parse((await download(page, 'Save deck')).toString());
	const [a, b, c] = original.composition.slides;
	const id = a.continuity.outgoing!.id;
	delete a.continuity.outgoing;
	delete b.continuity.incoming;
	const last = c.primaryImage!.id;
	c.primaryImage!.id = id;
	original.images[id] = original.images[last];
	delete original.images[last];
	await choose(page, Buffer.from(JSON.stringify(original)));
	await button(page, 'Replace deck').click();
	await button(page, 'Link Slide 1 ↔ 2').click();
	const changed: Draft = JSON.parse((await download(page, 'Save deck')).toString());
	expect(changed.composition.slides[0].continuity.outgoing!.id).not.toBe(id);
	expect(changed.images[id]).toBe(original.images[id]);

	await button(page, 'Synthetic Demo').click();
	await button(page, 'Replace deck').click();
	await button(page, 'Unlink Slide 1 ↔ 2').click();
	await button(page, 'Link Slide 1 ↔ 2').click();
	const reset: Draft = JSON.parse((await download(page, 'Save deck')).toString());
	expect(reset.composition.slides[0].continuity.outgoing!.id).toBe(id);
	expect(reset.images[id]).not.toBe(original.images[id]);
});

test('deck history restores a deleted seam, upload and selection in both directions', async ({
	page
}) => {
	await page.goto('/');
	const undo = button(page, 'Undo'),
		redo = button(page, 'Redo');
	await expect(undo).toBeDisabled();
	await expect(redo).toBeDisabled();
	await button(page, /^2\. Seamless/).click();
	await expect(undo).toBeDisabled();
	const save = async () => digest(await download(page, 'Save deck'));
	const original = await save();
	await upload(page, 'notecraft');
	const uploaded = await save();
	expect(uploaded).not.toBe(original);
	await button(page, 'Remove slide 2').click();
	const reduced = await save();
	expect(reduced).not.toBe(uploaded);
	await undo.click();
	await expect(button(page, /^2\. Seamless/)).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByText('Seam 1↔2: Aligned', { exact: true })).toBeVisible();
	expect(await save()).toBe(uploaded);
	await undo.click();
	expect(await save()).toBe(original);
	await expect(undo).toBeDisabled();
	await redo.click();
	expect(await save()).toBe(uploaded);
	await redo.click();
	expect(await save()).toBe(reduced);
	await expect(redo).toBeDisabled();
});

test('deck history keeps native field shortcuts, clears redo on edits and resets only on replacement', async ({
	page
}) => {
	await page.goto('/');
	await button(page, '+ Add').click();
	const field = page.getByLabel('Headline');
	await field.focus();
	await field.press('Control+z');
	await expect(button(page, 'Remove slide 4')).toBeVisible();
	const focus = () => button(page, 'Save deck').focus();
	await focus();
	await page.keyboard.press('Control+z');
	await expect(button(page, 'Remove slide 4')).toHaveCount(0);
	await page.keyboard.press('Control+Shift+z');
	await expect(button(page, 'Remove slide 4')).toBeVisible();
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Control+y');
	await expect(button(page, 'Remove slide 4')).toBeVisible();
	await page.keyboard.press('Control+z');
	await expect(button(page, 'Redo')).toBeEnabled();
	const before = await field.inputValue();
	await field.fill('First');
	await field.fill('First release');
	await expect(button(page, 'Redo')).toBeDisabled();
	await button(page, 'Undo').click();
	await expect(field).toHaveValue(before);
	await expect(button(page, 'Undo')).toBeDisabled();
	const sample = await download(page, 'Save deck');
	await choose(page, sample);
	await expect(button(page, 'Replace deck')).toBeEnabled();
	await page.keyboard.press('Escape');
	await button(page, 'Redo').click();
	await expect(field).toHaveValue('First release');
	await choose(page, sample);
	await button(page, 'Replace deck').click();
	await expect(field).toHaveValue(before);
	await expect(button(page, 'Undo')).toBeDisabled();
	await expect(button(page, 'Redo')).toBeDisabled();
});
