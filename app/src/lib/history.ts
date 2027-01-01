import type { Draft } from './deck';

export const HISTORY_STEPS = 30;
export const HISTORY_IMAGES = 32 * 1024 * 1024;
export const GROUP_MS = 900;
export type Direction = 'undo' | 'redo';

interface Frame {
	draft: Draft;
	cost: number;
}

interface Revision {
	undo: Frame[];
	redo: Frame[];
	group?: string;
	last?: number;
}

export function emptyHistory(): Revision {
	return { undo: [], redo: [] };
}

// Draft snapshots share unchanged immutable objects and image strings.
// Charge both sides of a changed image. The same cost follows a step when
// moving it between undo and redo, so neither direction can grow the budget.
function imageCost(before: Draft['images'], after: Draft['images']) {
	if (before === after) return 0;
	let bytes = 0;
	for (const [id, url] of Object.entries(before)) {
		if (url !== after[id]) bytes += url.length;
	}
	for (const [id, url] of Object.entries(after)) {
		if (url !== before[id]) bytes += url.length;
	}
	return bytes;
}

export function record(
	history: Revision,
	before: Draft,
	after: Draft,
	field?: string,
	now = Date.now()
): Revision {
	if (before.images === after.images && before.composition === after.composition) return history;

	// Only successive input events for one field on one slide can coalesce.
	// Discrete actions, file loads and history travel terminate the group.
	const group =
		field && before.images === after.images ? before.selectedIndex + ':' + field : undefined;
	if (
		group &&
		group === history.group &&
		history.last !== undefined &&
		history.last <= now &&
		now - history.last <= GROUP_MS
	) {
		return { ...history, last: now };
	}

	const cost = imageCost(before.images, after.images);
	if (cost > HISTORY_IMAGES) return emptyHistory();
	const entries = history.undo;
	let start = entries.length;
	let budget = HISTORY_IMAGES - cost;
	while (start > 0 && entries.length - start < HISTORY_STEPS - 1) {
		const next = entries[start - 1].cost;
		if (next > budget) break;
		budget -= next;
		start--;
	}
	return { undo: [...entries.slice(start), { draft: before, cost }], redo: [], group, last: now };
}

export function travel(history: Revision, current: Draft, direction: Direction) {
	const source = history[direction];
	const step = source.at(-1);
	if (!step) return;
	const opposite = direction === 'undo' ? 'redo' : 'undo';
	const result = emptyHistory();
	result[direction] = source.slice(0, -1);
	result[opposite] = [...history[opposite], { draft: current, cost: step.cost }];
	return { history: result, draft: step.draft };
}
