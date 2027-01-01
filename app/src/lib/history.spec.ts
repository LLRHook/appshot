import { describe, expect, it } from 'vitest';
import { emptyHistory, record, travel, GROUP_MS, HISTORY_IMAGES, HISTORY_STEPS } from './history';
import type { Draft } from './deck';
import { createSyntheticDemoBundle } from './render/synthetic';

const start: Draft = { ...createSyntheticDemoBundle(), selectedIndex: 0 };
const edit = (draft: Draft): Draft => ({ ...draft, composition: { ...draft.composition } });

describe('deck history', () => {
	it('returns complete prior snapshots without serializing the pictures', () => {
		const after = edit(start);
		const past = record(emptyHistory(), start, after);
		expect(past.undo[0].cost).toBe(0);
		expect(past.undo[0].draft.images).toBe(start.images);
		const earlier = travel(past, after, 'undo')!;
		expect(earlier.draft).toBe(start);
		const later = travel(earlier.history, earlier.draft, 'redo')!;
		expect(later.draft).toBe(after);
		expect(travel(later.history, after, 'redo')).toBeUndefined();
	});

	it('groups a typing burst but preserves other controls, slides, pauses and clock changes', () => {
		let history = emptyHistory();
		let state = start;
		const add = (time: number, field?: string) => {
			const next = edit(state);
			history = record(history, state, next, field, time);
			state = next;
		};
		for (let i = 0; i < 200; i++) add(i * 90, 'headline');
		expect(history.undo).toHaveLength(1);
		expect(history.undo[0].draft).toBe(start);
		add(18000, 'subtitle');
		state = { ...state, selectedIndex: 1 };
		add(18001, 'subtitle');
		add(18002 + GROUP_MS, 'subtitle');
		add(1, 'subtitle');
		add(2);
		add(3);
		expect(history.undo).toHaveLength(7);
	});

	it('preserves redo on selection, discards it on a new change, and never merges through undo', () => {
		const second = edit(start),
			third = edit(second);
		let history = record(emptyHistory(), start, second, 'headline', 1);
		history = record(history, second, third, 'subtitle', 2);
		const previous = travel(history, third, 'undo')!;
		const focus = record(previous.history, second, { ...second, selectedIndex: 1 });
		expect(focus.redo).toHaveLength(1);
		const diverged = record(focus, second, edit(second), 'headline', 3);
		expect(diverged.redo).toHaveLength(0);
		expect(diverged.undo).toHaveLength(2);
	});

	it('evicts the oldest steps and preserves forward order at the count limit', () => {
		let history = emptyHistory();
		let draft = start;
		const entries = [start];
		for (let i = 0; i < HISTORY_STEPS + 13; i++) {
			const next = edit(draft);
			history = record(history, draft, next);
			draft = next;
			entries.push(next);
		}
		expect(history.undo).toHaveLength(HISTORY_STEPS);
		for (const dir of ['undo', 'redo'] as const) {
			for (let i = 0; i < HISTORY_STEPS; i++) {
				const step = travel(history, draft, dir)!;
				expect(step.draft).toBe(entries[dir === 'undo' ? entries.length - 2 - i : 14 + i]);
				draft = step.draft;
				history = step.history;
			}
			expect(travel(history, draft, dir)).toBeUndefined();
		}
	});

	it('charges image changes both ways and caps retained image strings', () => {
		const half = 'A'.repeat(HISTORY_IMAGES / 2);
		const first = { ...start, images: { picture: half } };
		const second = { ...start, images: { picture: 'B'.repeat(half.length) } };
		const third = { ...start, images: { picture: 'C' } };
		const past = record(emptyHistory(), first, second);
		expect(past.undo[0].cost).toBe(HISTORY_IMAGES);
		const prior = travel(past, second, 'undo')!;
		expect(prior.history.redo[0].cost).toBe(HISTORY_IMAGES);
		const next = record(past, second, third);
		expect(next.undo).toHaveLength(1);
		expect(next.undo[0].draft).toBe(second);
		const tooLarge = { ...start, images: { picture: half, extra: half } };
		expect(record(next, third, tooLarge)).toEqual(emptyHistory());
	});

	it('only charges changed image IDs, including a new ID after a replacement', () => {
		const before = { ...start, images: { one: 'sample', two: 'image' } };
		const updated = { ...start, images: { one: 'sample', two: 'new', three: 'extra' } };
		const history = record(emptyHistory(), before, updated);
		expect(history.undo[0].cost).toBe(5 + 3 + 5);
		expect(travel(history, updated, 'undo')?.draft.images).toBe(before.images);
	});
});
