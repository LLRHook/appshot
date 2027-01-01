import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { MAX_COPY_BYTES } from '../src/lib/text-review';

const open = (page: Page) => page.getByRole('button', { name: 'Review text', exact: true }).click();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const file = (data: unknown) => ({
	name: 'fr.json',
	mimeType: 'application/json',
	buffer: Buffer.from(JSON.stringify(data))
});
async function download(page: Page) {
	const [d] = await Promise.all([
		page.waitForEvent('download'),
		button(page, 'Save template').click()
	]);
	expect(d.suggestedFilename()).toBe('appshot-copy.json');
	const raw = await readFile(await d.path(), 'utf8');
	expect(raw).not.toMatch(
		/data:image|"(primaryImage|blobUrl|fontColor|inset|background|continuity)"\s*:/
	);
	expect(Buffer.byteLength(raw)).toBeLessThan(3000);
	return JSON.parse(raw) as {
		slides: Array<{
			id: string;
			source: { headline: string; subtitle: string };
			translation: { headline: string; subtitle: string };
		}>;
	};
}
async function capture(page: Page, file: string) {
	if (process.env.APPSHOT_EVIDENCE)
		await page.screenshot({ path: join(process.env.APPSHOT_EVIDENCE, 'copy-' + file + '.png') });
}
test.beforeEach(async ({ page }) => {
	await page.goto('/');
	await expect(page.getByTestId('active-slide-canvas')).toHaveAttribute('data-state', 'ready');
});

test('shortened text is measured, not inferred from the last character', async ({ page }) => {
	await page.locator('#headline').fill('More…');
	await page.locator('#subtitle').fill('Plan for tomorrow.');
	await expect(page.getByTestId('current-text-warning')).toHaveCount(0);
	await page.locator('#subtitle').fill('W'.repeat(200));
	await expect(page.getByTestId('current-text-warning')).toContainText('Subtitle is shortened');
	await open(page);
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Subtitle shortened on iPhone');
	await expect(dialog).toContainText('iPad 13');
	await button(page, 'Edit slide 1').click();
	await expect(page.locator('#subtitle')).toBeFocused();
	await page.locator('#subtitle').fill('Ready');
	await expect(page.getByTestId('current-text-warning')).toHaveCount(0);
	await open(page);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(button(page, 'Review text')).toBeFocused();
});

test('preview, apply and undo are local and preserve the selected slide', async ({ page }) => {
	const requests: string[] = [];
	page.on('request', (r) => {
		if (r.method() !== 'GET' || r.url().includes('/api/')) requests.push(r.url());
	});
	const headline = page.locator('#headline');
	await open(page);
	const sheet = await download(page);
	const initial = sheet.slides[0].source.headline;
	sheet.slides[0].translation.headline = 'Une habitude par jour';
	sheet.slides[1].translation.subtitle = 'Un espace pour vos idées.';
	sheet.slides.reverse();
	const upload = page.getByLabel('Translation file');
	await upload.setInputFiles(file(sheet));
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('2 changed slides');
	await expect(dialog).toContainText('Une habitude par jour');
	await expect(headline).toHaveValue(initial);
	await capture(page, 'desktop');
	await button(page, 'Discard preview').click();
	await expect(headline).toHaveValue(initial);
	await upload.setInputFiles(file(sheet));
	await button(page, 'Apply translation').click();
	await expect(headline).toHaveValue('Une habitude par jour');
	await expect(page.getByTestId('active-slide-canvas')).toHaveAttribute('data-state', 'ready');
	await button(page, 'Undo translation').click();
	await expect(headline).toHaveValue(initial);
	await open(page);
	await upload.setInputFiles(file(sheet));
	await button(page, 'Apply translation').click();
	await headline.fill('Manual edit');
	await expect(button(page, 'Undo translation')).toHaveCount(0);
	await open(page);
	await upload.setInputFiles(file(sheet));
	await expect(dialog).toContainText('no longer matches');
	await expect(button(page, 'Apply translation')).toHaveCount(0);
	await button(page, 'Close').click();
	await expect(headline).toHaveValue('Manual edit');
	expect(requests).toEqual([]);
});

for (const width of [320, 390, 768]) {
	test(`${width}px translation review fits and jumps to a different slide${width === 320 ? ' with keyboard' : ''}`, async ({
		page
	}) => {
		await page.setViewportSize({ width, height: width === 320 ? 640 : 840 });
		await open(page);
		const sheet = await download(page);
		sheet.slides[1].translation.headline =
			'Retrouvez les moments forts de votre semaine et partagez vos plus beaux souvenirs avec les personnes qui comptent le plus pour vous, où que vous soyez.';
		const upload = page.getByLabel('Translation file');
		await upload.setInputFiles(file(sheet));
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Headline shortened');
		await expect(dialog.getByRole('heading', { name: 'Slide 2' })).toBeVisible();
		await expect(dialog.getByRole('heading', { name: 'Slide 1' })).toHaveCount(0);
		const apply = button(page, 'Apply translation');
		await expect(apply).toBeInViewport({ ratio: 0.99 });
		expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
			)
		).toBe(true);
		await capture(page, 'mobile-' + width);
		if (width === 320) {
			await apply.focus();
			await page.keyboard.press('Enter');
		} else await apply.click();
		await expect(dialog).toHaveCount(0);
		await open(page);
		await button(page, 'Edit slide 2').click();
		await expect(page.locator('#headline')).toHaveValue(sheet.slides[1].translation.headline);
		await expect(page.locator('#headline')).toBeFocused();
		await expect(page.getByTestId('current-text-warning')).toContainText('Headline is shortened');
	});
}

test('rejects oversized input and closing the review discards an unfinished read', async ({
	page
}) => {
	const original = await page.locator('#headline').inputValue();
	await open(page);
	const upload = page.getByLabel('Translation file');
	const dialog = page.getByRole('dialog');
	await upload.setInputFiles({
		name: 'huge.json',
		mimeType: 'application/json',
		buffer: Buffer.alloc(MAX_COPY_BYTES + 1)
	});
	await expect(dialog).toContainText('exceeds 192 KiB');
	const sheet = await download(page);
	sheet.slides[0].translation.headline = 'Late translation';
	await page.evaluate(() => {
		const read = File.prototype.arrayBuffer;
		File.prototype.arrayBuffer = async function () {
			await new Promise<void>((resolve) =>
				window.addEventListener('resume-copy', () => resolve(), { once: true })
			);
			return read.call(this);
		};
	});
	await upload.setInputFiles(file(sheet));
	await expect(dialog).toContainText('Checking the text file');
	await button(page, 'Close').click();
	await open(page);
	await page.evaluate(() => window.dispatchEvent(new Event('resume-copy')));
	await expect(button(page, 'Apply translation')).toHaveCount(0);
	await expect(page.locator('#headline')).toHaveValue(original);
});
