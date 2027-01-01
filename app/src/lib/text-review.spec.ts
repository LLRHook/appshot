import { describe, expect, it } from 'vitest';
import { createSyntheticDemoBundle } from './render/synthetic';
import { wrapTextBlock, wrapTextLines } from './render/layout';
import { MAX_TEXT_LENGTH } from './render/validate';
import { copyTemplate, previewTranslation, reviewSizes, MAX_COPY_BYTES } from './text-review';

const deck = createSyntheticDemoBundle().composition;
const encode = (text: string) => new TextEncoder().encode(text);
const read = (value: unknown) => previewTranslation(deck, encode(JSON.stringify(value)));
const template = () =>
	JSON.parse(copyTemplate(deck)) as {
		format: string;
		version: number;
		slides: {
			id: string;
			source: { headline: string; subtitle: string };
			translation: { headline: string; subtitle: string };
		}[];
	};

describe('device text review', () => {
	it('distinguishes a literal ellipsis from overflow and ignores normalized spaces', () => {
		const width = (s: string) => Array.from(s).length;
		expect(wrapTextBlock('  A   B… ', 4, 1, 1, width)).toEqual({
			lines: ['A B…'],
			truncated: false
		});
		expect(wrapTextBlock('A B c', 4, 1, 1, width)).toEqual({ lines: ['A B…'], truncated: true });
		expect(wrapTextBlock('', 0, 1, 0, width)).toEqual({ lines: [], truncated: false });
		expect(wrapTextBlock('x', 0, 1, 1, width)).toEqual({ lines: [], truncated: true });
		expect(wrapTextBlock('A', 0.5, 1, 1, width)).toEqual({ lines: [], truncated: true });
	});

	it('preserves complete graphemes and the original line API', () => {
		const measure = (s: string) => Array.from(new Intl.Segmenter().segment(s)).length;
		const word = '👩🏽‍💻'.repeat(7);
		const out = wrapTextBlock(word, 3, 11, 2, measure);
		expect(out.truncated).toBe(true);
		expect(out.lines).toEqual(['👩🏽‍💻'.repeat(3), '👩🏽‍💻'.repeat(2) + '…']);
		expect(wrapTextLines(word, 3, 11, 2, measure)).toEqual(out.lines);
	});

	it('checks all three sizes without reading an image or modifying the input', () => {
		const oversized = {
			...deck,
			slides: deck.slides.map((slide) => ({
				...slide,
				typography: { ...slide.typography, headline: 'A', subtitle: 'Z'.repeat(240) }
			}))
		};
		const before = JSON.stringify(oversized);
		const ctx = {
			save() {},
			restore() {},
			measureText(s: string) {
				return { width: s.length * 120 };
			}
		} as unknown as CanvasRenderingContext2D;
		const result = reviewSizes(ctx, oversized);
		expect(result).toHaveLength(3);
		for (const row of result) {
			expect(row.headline).toEqual([]);
			expect(row.subtitle.map((device) => device.id)).toEqual([
				'iphone-6.9',
				'iphone-6.7',
				'ipad-13'
			]);
		}
		expect(JSON.stringify(oversized)).toBe(before);
	});
});

describe('local translation files', () => {
	it('keeps slide IDs and both strings but never includes images or layout settings', () => {
		const printed = copyTemplate(deck);
		expect(printed).not.toMatch(
			/data:image|"(primaryImage|blobUrl|fontWeight|background|continuity)"\s*:/
		);
		expect(Object.keys(template().slides[0]).sort()).toEqual(['id', 'source', 'translation']);
		const preview = previewTranslation(deck, encode(printed));
		expect(preview.composition).toBe(deck);
		expect(preview.changes).toBe(0);
	});

	it('matches by ID, preserves untouched slides and previews without modifying the original', () => {
		const sheet = template();
		const before = copyTemplate(deck);
		sheet.slides[0].translation = { headline: 'Prêt à partir 🌱', subtitle: '' };
		sheet.slides.reverse();
		const next = read(sheet);
		expect(next.changes).toBe(1);
		const slides = next.composition.slides;
		expect(slides[0].typography).toEqual({
			...deck.slides[0].typography,
			headline: 'Prêt à partir 🌱',
			subtitle: ''
		});
		expect(slides[0].primaryImage).toBe(deck.slides[0].primaryImage);
		expect(slides[1]).toBe(deck.slides[1]);
		expect(copyTemplate(deck)).toBe(before);
	});

	it('rejects stale, incomplete and ambiguous sheets as a whole', () => {
		const sheet = template();
		const [a, b, c] = sheet.slides;
		a.translation.headline = 'valid if every entry matches';
		const before = copyTemplate(deck);
		for (const slides of [
			[a, b],
			[a, b, a],
			[a, b, { ...c, id: 'missing' }],
			[a, b, { ...c, source: { ...c.source, headline: 'stale' } }],
			[a, b, { ...c, translation: { headline: 'missing subtitle' } }],
			[a, b, { ...c, translation: { ...c.translation, subtitle: 34 } }],
			[
				a,
				b,
				{ ...c, translation: { ...c.translation, headline: 'a'.repeat(MAX_TEXT_LENGTH + 1) } }
			],
			[a, b, { ...c, translation: { ...c.translation, subtitle: 'two\nlines' } }],
			[a, b, { ...c, image: 'not allowed' }]
		]) {
			expect(() => read({ ...sheet, slides })).toThrow();
			expect(copyTemplate(deck)).toBe(before);
		}
	});

	it('rejects a full deck, malformed UTF-8, huge files and unsupported versions', () => {
		expect(() => read(deck)).toThrow(/template/);
		expect(() => read({ ...template(), version: 2 })).toThrow(/version/);
		expect(() => previewTranslation(deck, Uint8Array.of(0xc0, 0xff))).toThrow(/UTF-8/);
		expect(() => previewTranslation(deck, new Uint8Array(MAX_COPY_BYTES + 1))).toThrow(/192/);
	});

	it('round trips the largest deck even with escaped characters', () => {
		const text = '"'.repeat(MAX_TEXT_LENGTH);
		const largest = {
			...deck,
			slides: Array.from({ length: 20 }, (_, index) => ({
				...deck.slides[0],
				id: String(index).padStart(128, '#'),
				typography: { ...deck.slides[0].typography, headline: text, subtitle: text }
			}))
		};
		const bytes = encode(copyTemplate(largest));
		expect(bytes.length).toBeLessThan(MAX_COPY_BYTES);
		expect(previewTranslation(largest, bytes).changes).toBe(0);
	});
});
