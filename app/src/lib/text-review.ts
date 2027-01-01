import { DEVICES, type Composition, type Slide, type DeviceSize } from './model';
import { measureTypography } from './render/draw';
import { computeSlideLayout } from './render/layout';
import { adaptCompositionToDevice, MAX_TEXT_LENGTH } from './render/validate';

export const MAX_COPY_BYTES = 192 * 1024;
export const fields = ['headline', 'subtitle'] as const;
export type CopyField = (typeof fields)[number];
type Copy = Record<CopyField, string>;
const format = 'appshot-copy';
const copyOf = ({ typography }: Slide): Copy => ({
	headline: typography.headline,
	subtitle: typography.subtitle ?? ''
});

// Image refs, URLs, backgrounds and other rendering settings stay with the editor.
export function copyTemplate(deck: Composition): string {
	return JSON.stringify(
		{
			format,
			version: 1,
			slides: deck.slides.map((slide) => ({
				id: slide.id,
				source: copyOf(slide),
				translation: copyOf(slide)
			}))
		},
		null,
		2
	);
}

function shape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).length === keys.length &&
		keys.every((key) => Object.hasOwn(value, key))
	);
}

function validateText(value: unknown): Copy {
	if (
		!shape(value, fields) ||
		fields.some((key) => typeof value[key] !== 'string' || value[key].length > MAX_TEXT_LENGTH)
	) {
		throw new Error(
			`Each headline and subtitle must be text of at most ${MAX_TEXT_LENGTH} characters.`
		);
	}
	return { headline: value.headline as string, subtitle: value.subtitle as string };
}

export function previewTranslation(deck: Composition, bytes: Uint8Array) {
	if (bytes.byteLength > MAX_COPY_BYTES) throw new Error('The text file exceeds 192 KiB.');
	let data: unknown;
	try {
		data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch {
		throw new Error('Choose a UTF-8 JSON text template.');
	}
	if (
		!shape(data, ['format', 'version', 'slides']) ||
		data.format !== format ||
		data.version !== 1 ||
		!Array.isArray(data.slides)
	) {
		throw new Error('Choose an Appshot text template in version 1.');
	}
	if (data.slides.length !== deck.slides.length)
		throw new Error('Slide count changed. Download a new template.');
	const entries = new Map<string, { source: Copy; translation: Copy }>();
	for (const entry of data.slides) {
		if (
			!shape(entry, ['id', 'source', 'translation']) ||
			typeof entry.id !== 'string' ||
			entries.has(entry.id)
		) {
			throw new Error('Each slide needs one unique ID, source and translation.');
		}
		entries.set(entry.id, {
			source: validateText(entry.source),
			translation: validateText(entry.translation)
		});
	}
	let changes = 0;
	const slides = deck.slides.map((slide, index) => {
		const current = copyOf(slide);
		const entry = entries.get(slide.id);
		if (!entry || fields.some((field) => entry.source[field] !== current[field])) {
			throw new Error(`Slide ${index + 1} no longer matches this file. Download a fresh template.`);
		}
		const typography = { ...slide.typography };
		for (const field of fields) {
			const next = entry.translation[field];
			if (next === current[field]) continue;
			if (/[\r\n]/u.test(next))
				throw new Error(`Use one line for the ${field} on slide ${index + 1}.`);
			typography[field] = next;
		}
		if (fields.every((field) => typography[field] === slide.typography[field])) return slide;
		changes++;
		return { ...slide, typography };
	});
	return { composition: changes ? { ...deck, slides } : deck, changes };
}

export function inspectSlide(ctx: CanvasRenderingContext2D, deck: Composition, index: number) {
	const { title, sub } = measureTypography(
		ctx,
		deck.slides[index],
		computeSlideLayout(deck, index)
	);
	return { headline: title.truncated, subtitle: sub.truncated };
}

export function reviewSizes(ctx: CanvasRenderingContext2D, deck: Composition) {
	const rows = deck.slides.map((): Record<CopyField, DeviceSize[]> => ({
		headline: [],
		subtitle: []
	}));
	for (const device of Object.values(DEVICES)) {
		const sized = adaptCompositionToDevice(deck, device.id);
		rows.forEach((issues, index) => {
			const truncated = inspectSlide(ctx, sized, index);
			for (const key of fields) if (truncated[key]) issues[key].push(device);
		});
	}
	return rows;
}
