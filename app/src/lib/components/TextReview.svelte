<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { DEVICES, type Composition } from '#lib/model/index.js';
	import {
		copyTemplate,
		fields,
		inspectSlide,
		MAX_COPY_BYTES,
		previewTranslation,
		reviewSizes,
		type CopyField
	} from '#lib/text-review.js';

	interface Props {
		composition: Composition;
		selectedIndex: number;
		disabled: boolean;
		download: (blob: Blob, name: string) => void;
		onedit: (index: number, key: CopyField) => void;
		onapply: (next: Composition, undo: boolean) => void;
	}
	let { composition, selectedIndex, disabled, download, onedit, onapply }: Props = $props();

	let modal: HTMLDialogElement;
	let fileInput = $state<HTMLInputElement>();
	let ctx = $state.raw<CanvasRenderingContext2D | null>(null);
	let original = $state.raw<Composition | null>(null);
	let pending = $state.raw<ReturnType<typeof previewTranslation> | null>(null);
	let recent = $state.raw<{ before: Composition; after: Composition } | null>(null);
	let message = $state('');
	let busy = $state(false);
	let version = 0;
	const sizes = Object.values(DEVICES).length;
	const shown = $derived(pending?.composition ?? original);
	const current = $derived(ctx ? inspectSlide(ctx, composition, selectedIndex) : null);
	const issues = $derived(ctx && shown ? reviewSizes(ctx, shown) : []);
	const affected = $derived(
		issues.filter((issue) => issue.headline.length || issue.subtitle.length).length
	);
	const canUndo = $derived(recent && composition === recent.after ? recent.before : null);

	onMount(() => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 1;
		ctx = canvas.getContext('2d');
	});

	function textPairs(deck: Composition, draft: Composition, index: number) {
		return fields.map((key) => ({
			key,
			value: draft.slides[index].typography[key] ?? '',
			previous: deck.slides[index].typography[key] ?? '',
			cut: issues[index][key]
		}));
	}

	async function open(trigger: HTMLButtonElement) {
		if (disabled || !ctx) return;
		// WebKit does not always focus a button when it is clicked. Give
		// the native dialog an explicit place to return keyboard focus.
		trigger.focus({ preventScroll: true });
		original = composition;
		resetPreview();
		await tick();
		modal.showModal();
	}
	function resetPreview() {
		version++;
		busy = false;
		message = '';
		pending = null;
	}
	function close() {
		if (modal.open) return;
		original = null;
		resetPreview();
	}
	function edit(index: number, key: CopyField) {
		modal.close();
		onedit(index, key);
	}
	function saveTemplate() {
		if (!original) return;
		download(new Blob([copyTemplate(original)], { type: 'application/json' }), 'appshot-copy.json');
		message = 'Edit the translation fields in the file, then preview it here.';
	}
	async function readFile() {
		if (!fileInput) return;
		const file = fileInput.files?.[0];
		fileInput.value = '';
		if (!file || !original) return;
		const source = original;
		resetPreview();
		const request = version;
		busy = true;
		try {
			if (file.size > MAX_COPY_BYTES) throw new Error('The text file exceeds 192 KiB.');
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (request !== version || !modal.open) return;
			const result = previewTranslation(source, bytes);
			if (!result.changes) message = 'The translation matches the current text.';
			else pending = result;
		} catch (error) {
			if (version === request)
				message = error instanceof Error ? error.message : 'Could not read the text file.';
		} finally {
			if (version === request) busy = false;
		}
	}
	function apply() {
		if (!pending || original !== composition || disabled) return;
		recent = { before: original, after: pending.composition };
		onapply(pending.composition, false);
		modal.close();
	}
	function undo() {
		if (!canUndo || disabled) return;
		onapply(canUndo, true);
		recent = null;
	}
</script>

<div class="flex items-center justify-between gap-2">
	<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">Typography</h3>
	<button
		type="button"
		class="review-trigger rounded-md px-2 py-1 text-xs font-medium text-sky-300 hover:bg-sky-950 disabled:opacity-50"
		onclick={(event) => open(event.currentTarget)}
		disabled={disabled || !ctx}
	>
		Review text
	</button>
</div>
{#if current?.headline || current?.subtitle}
	<p
		class="rounded-md border border-amber-300/25 bg-amber-300/5 px-2 py-1.5 text-xs leading-5 text-amber-200"
		aria-live="polite"
		data-testid="current-text-warning"
	>
		{current.headline && current.subtitle
			? 'Both fields are'
			: current.headline
				? 'Headline is'
				: 'Subtitle is'} shortened on {DEVICES[composition.slides[selectedIndex].device].label}.
	</p>
{/if}
{#if canUndo}
	<button
		type="button"
		class="review-trigger rounded-md px-1 text-xs text-sky-300 underline underline-offset-4"
		{disabled}
		onclick={undo}
	>
		Undo translation
	</button>
{/if}

<dialog
	bind:this={modal}
	onclose={close}
	aria-labelledby="review-heading"
	class="m-auto w-[min(39rem,94vw)] max-w-none overflow-hidden rounded-2xl border border-neutral-700 bg-neutral-900 text-neutral-100 shadow-xl backdrop:bg-black/75"
>
	{#if original && shown}
		<div class="review-body flex flex-col">
			<header
				class="flex items-start justify-between gap-3 border-b border-neutral-800 p-4 sm:px-6"
			>
				<div>
					<h2 id="review-heading" class="text-lg font-semibold">
						{pending ? 'Preview translation' : 'Text review'}
					</h2>
					<p class="mt-1 text-xs text-neutral-400">
						{#if pending}Changes and warnings{:else}{shown.slides.length}
							{shown.slides.length === 1 ? 'slide' : 'slides'}{/if} · {sizes} sizes · Local fonts
					</p>
				</div>
				<button
					type="button"
					class="close rounded-lg border border-neutral-700 px-3 text-sm hover:bg-neutral-800"
					onclick={() => modal.close()}
				>
					Close
				</button>
			</header>
			<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6">
				{#if composition !== original}
					<p role="alert" class="text-sm text-amber-200">
						This deck changed. Close and reopen the review.
					</p>
				{:else}
					<p
						class={affected
							? 'text-sm font-medium text-amber-200'
							: 'text-sm font-medium text-emerald-300'}
						data-testid="review-summary"
					>
						{#if affected}
							Text is shortened on {affected} {affected === 1 ? 'slide' : 'slides'}.
						{:else}
							All text fits across {sizes} sizes.
						{/if}
					</p>
					<ol class="mt-3 space-y-3">
						{#each shown.slides as slide, index (slide.id)}
							{#if !pending || slide !== original.slides[index] || issues[index].headline.length || issues[index].subtitle.length}
								<li class="rounded-xl border border-neutral-700/80 bg-neutral-950/50 px-3.5 py-3">
									<div class="flex items-center justify-between gap-2">
										<h3 class="text-xs font-semibold text-sky-300">Slide {index + 1}</h3>
										{#if !pending}
											<button
												type="button"
												class="edit rounded-md px-2 text-xs font-medium text-neutral-300 hover:bg-neutral-800"
												onclick={() =>
													edit(
														index,
														issues[index]?.subtitle.length && !issues[index].headline.length
															? 'subtitle'
															: 'headline'
													)}
											>
												Edit slide {index + 1}
											</button>
										{:else if slide !== original.slides[index]}
											<span class="text-xs text-sky-200">Changed</span>
										{/if}
									</div>
									{#each textPairs(original, shown, index) as { key, value, previous, cut } (key)}
										{#if value || previous}
											<div class="mt-1.5 text-sm wrap-anywhere">
												{#if previous !== value && previous}
													<p class="mb-0.5 text-xs text-neutral-400 line-through">{previous}</p>
												{/if}
												<p class={key === 'headline' ? 'font-medium' : 'text-neutral-300'}>
													{value || '(Removed)'}
												</p>
												{#if cut.length}
													<p class="mt-1 text-xs leading-5 text-amber-200">
														{key === 'headline' ? 'Headline' : 'Subtitle'} shortened on {cut
															.map((d) => d.label)
															.join(', ')}
													</p>
												{/if}
											</div>
										{/if}
									{/each}
								</li>
							{/if}
						{/each}
					</ol>
				{/if}
			</div>
			<footer class="border-t border-neutral-700 bg-neutral-900 p-4 sm:px-6">
				<p class="mb-3 text-xs leading-5 text-neutral-300" aria-live="polite">
					{#if busy}Checking the text file…
					{:else if message}{message}
					{:else if pending}Review {pending.changes} changed {pending.changes === 1
							? 'slide'
							: 'slides'} before applying. You can undo until your next deck edit.
					{:else}Translate a copy of the template. Only slide IDs and text are included. Keep the
						source fields unchanged.
					{/if}
				</p>
				<input
					type="file"
					accept=".json,application/json"
					class="hidden"
					bind:this={fileInput}
					aria-label="Translation file"
					onchange={readFile}
				/>
				<div class="grid grid-cols-2 gap-2 text-xs font-semibold sm:text-sm">
					{#if pending}
						<button type="button" class="secondary" onclick={resetPreview}>Discard preview</button>
						<button
							type="button"
							class="primary"
							disabled={disabled || composition !== original}
							onclick={apply}
						>
							Apply translation
						</button>
					{:else}
						<button
							type="button"
							class="secondary"
							onclick={saveTemplate}
							disabled={busy || composition !== original}
						>
							Save template
						</button>
						<button
							type="button"
							class="primary"
							onclick={() => fileInput?.click()}
							disabled={busy || composition !== original}
						>
							Preview translation
						</button>
					{/if}
				</div>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.review-body {
		height: min(43rem, 90dvh);
	}
	.close,
	.edit,
	.review-trigger {
		min-height: 1.875rem;
	}
	button:enabled {
		cursor: pointer;
	}
	.primary,
	.secondary {
		min-height: 2.75rem;
		border-radius: 0.55rem;
		padding: 0.35rem 0.55rem;
	}
	.primary {
		background: #7dd3fc;
		color: #082638;
	}
	.primary:hover {
		background: #b0e4ff;
	}
	.secondary {
		background: #262626;
		border: 1px solid #525252;
	}
	.secondary:hover {
		background: #333;
	}
	button:disabled {
		opacity: 0.55;
	}
	button:focus-visible {
		outline: 2px solid #7dd3fc;
		outline-offset: 2px;
	}
	@media (width<64rem) {
		.close,
		.edit,
		.review-trigger {
			min-height: 2.75rem;
		}
	}
	@media (height<30rem) {
		.review-body {
			display: block;
			overflow-y: auto;
		}
	}
</style>
