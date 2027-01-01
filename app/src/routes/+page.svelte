<script lang="ts">
	import { emptyHistory, record, travel, type Direction } from '#lib/history.js';
	import { saveStudioCopy } from '#lib/studio-copy.js';
	import { checkRasterHeader, readDeck, saveDeck, type Draft } from '#lib/deck.js';
	import { SvelteMap } from 'svelte/reactivity';
	import { onDestroy, tick } from 'svelte';
	import TextReview from '#lib/components/TextReview.svelte';
	import SlideCanvas from '#lib/components/SlideCanvas.svelte';
	import { ZipWriter, pngFilename } from '#lib/export/index.js';
	import {
		DEVICES,
		type BackgroundKind,
		type Composition,
		type DeviceId,
		type FrameStyle,
		type LayoutId,
		type ImageRef,
		type Slide
	} from '#lib/model/index.js';
	import {
		adaptCompositionToDevice,
		createSyntheticDemoBundle,
		extractCanvasPngBytes,
		ImageDecodeCache,
		isSafeImageDataUrl,
		MAX_IMAGE_DATA_URL_BYTES,
		MAX_SLIDES_PER_COMPOSITION,
		MAX_TEXT_LENGTH,
		selectImages,
		validateComposition,
		validateImagesMap,
		validateRenderRequest,
		renderSlideToCanvas,
		type SyntheticScreenTheme
	} from '#lib/render/index.js';
	import { computeSeamGeometry } from '#lib/stitch/index.js';

	const presets = __APPSHOT_ART__;
	const demo = createSyntheticDemoBundle(presets);
	const portable = __APPSHOT_PORTABLE__;
	const sharedImageCache = new ImageDecodeCache(24);

	let composition = $state.raw<Composition>(demo.composition);
	let images = $state.raw<Record<string, string>>(demo.images);
	let selectedIndex = $state(0);
	const panels = ['Slides', 'Edit', 'Export'] as const;
	let panel = $state<(typeof panels)[number]>('Edit');
	let viewMode = $state<'single' | 'strip'>('single');
	let activeExport = $state.raw<AbortController | null>(null);
	let nextSlideNumber = demo.composition.slides.length + 1;
	let uploadSequence = 0;
	let fileInput: HTMLInputElement;
	let seamInput = $state<HTMLInputElement>();
	let deckInput: HTMLInputElement;
	let replaceDialog: HTMLDialogElement;
	let replacement = $state.raw<Draft | null>(null);
	let opening: AbortController | undefined;
	let fileNotice = $state('');
	let strip = $state<HTMLDivElement>();
	$effect(() => {
		const container = strip;
		const index = selectedIndex;
		if (!container) return;
		const frame = requestAnimationFrame(() => {
			const item = container.children[index] as HTMLElement | undefined;
			if (!item) return;
			const x = item.getBoundingClientRect().left - container.getBoundingClientRect().left;
			if (x < 0 || x + item.offsetWidth > container.clientWidth) {
				container.scrollLeft += x - (container.clientWidth - item.offsetWidth) / 2;
			}
		});
		return () => cancelAnimationFrame(frame);
	});
	const pendingUploads = new SvelteMap<string, number>();

	const exportDisabled = $derived(!!activeExport || pendingUploads.size > 0);
	let statusMessage = $state('Ready');
	let lastPreviewMs = $state(0);
	function previewError(message: string) {
		statusMessage = 'Preview failed: ' + message;
	}

	onDestroy(() => {
		activeExport?.abort();
		opening?.abort();
		pendingUploads.clear();
		sharedImageCache.clear();
	});

	const currentSlide = $derived(composition.slides[selectedIndex] ?? composition.slides[0]);
	const currentDevice = $derived(DEVICES[currentSlide.device]);

	const seamStatuses = $derived.by(() => {
		return composition.slides.slice(0, -1).map((left, idx) => {
			const right = composition.slides[idx + 1];
			const anchors = computeSeamGeometry(left, right, idx);
			return {
				linked: !!left.continuity.outgoing || !!right.continuity.incoming,
				valid: !!anchors,
				reason: anchors ? 'Aligned' : 'Check the shared image and display size'
			};
		});
	});

	const LAYOUT_OPTIONS: Array<{ id: LayoutId; label: string }> = [
		{ id: 'text-above', label: 'Text Above' },
		{ id: 'text-below', label: 'Text Below' },
		{ id: 'text-left', label: 'Text Left' },
		{ id: 'text-right', label: 'Text Right' },
		{ id: 'centered', label: 'Centered' },
		{ id: 'split', label: 'Split' }
	];

	const FRAME_OPTIONS: Array<{ id: FrameStyle; label: string }> = [
		{ id: 'bezel', label: 'Bezel' },
		{ id: 'clay', label: 'Clay' },
		{ id: 'wireframe', label: 'Wireframe' },
		{ id: 'none', label: 'None' }
	];

	const BG_OPTIONS: Array<{ id: BackgroundKind; label: string }> = [
		{ id: 'solid', label: 'Solid' },
		{ id: 'linear', label: 'Linear' },
		{ id: 'radial', label: 'Radial' },
		{ id: 'mesh', label: 'Mesh' }
	];

	const DEVICE_LIST = Object.values(DEVICES);

	let history = $state.raw(emptyHistory());
	const directions: Direction[] = ['undo', 'redo'];
	const snapshot = (): Draft => ({ composition, images, selectedIndex });

	function restore(next: Draft) {
		composition = next.composition;
		images = next.images;
		selectedIndex = next.selectedIndex;
	}

	function change(edits: Partial<Draft>, field?: string) {
		const before = snapshot();
		const after = { ...before, ...edits };
		history = record(history, before, after, field);
		restore(after);
	}

	function move(direction: Direction) {
		if (exportDisabled || replacement || opening) return;
		const step = travel(history, snapshot(), direction);
		if (!step) return;
		history = step.history;
		restore(step.draft);
		statusMessage = direction === 'undo' ? 'Change undone.' : 'Change redone.';
		fileNotice = '';
	}

	function historyKey(event: KeyboardEvent) {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			event.altKey ||
			!(event.ctrlKey || event.metaKey) ||
			exportDisabled ||
			document.querySelector('dialog[open]')
		)
			return;
		const el = event.target;
		if (el instanceof HTMLElement && (el.isContentEditable || el.closest('input,textarea,select')))
			return;
		const key = event.key.toLowerCase();
		if (key !== 'z' && !(key === 'y' && event.ctrlKey && !event.shiftKey)) return;
		const direction = event.shiftKey || key === 'y' ? 'redo' : 'undo';
		if (!history[direction].length) return;
		event.preventDefault();
		move(direction);
	}

	function updateCurrentSlide(mutator: (slide: Slide) => Slide, field?: string): void {
		change(
			{
				composition: {
					...composition,
					slides: composition.slides.map((s, idx) => (idx === selectedIndex ? mutator(s) : s))
				}
			},
			field
		);
	}

	function setDeckDevice(target: DeviceId): void {
		if (target === composition.device) return;
		change({ composition: adaptCompositionToDevice(composition, target) });
		statusMessage = `Adapted deck to ${DEVICES[target].label} (${DEVICES[target].width}×${DEVICES[target].height})`;
	}

	function addSlide(): void {
		if (composition.slides.length >= MAX_SLIDES_PER_COMPOSITION) return;
		while (composition.slides.some((slide) => slide.id === 'slide-' + nextSlideNumber))
			nextSlideNumber++;
		const n = nextSlideNumber++;
		const newSlide: Slide = {
			id: `slide-${n}`,
			device: composition.device,
			background: { kind: 'linear', colors: ['#0f172a', '#1d4ed8'], angle: 135, noise: 12 },
			frame: 'bezel',
			layout: 'text-above',
			typography: {
				headline: `Highlight Feature ${n}`,
				subtitle: 'Fast, crisp, pixel-accurate App Store export.',
				fontColor: '#f8fafc',
				fontWeight: 700
			},
			effects: { shadow: 'soft', glow: 20 },
			continuity: { inset: 0 }
		};
		change({
			composition: { ...composition, slides: [...composition.slides, newSlide] },
			selectedIndex: composition.slides.length
		});
		panel = 'Edit';
	}

	function removeSlide(index: number): void {
		if (composition.slides.length <= 1) return;
		const removed = composition.slides[index];
		cancelUpload(removed.id);
		cancelUpload(seamKey(removed.id));
		const nextSlides = composition.slides
			.filter((_, idx) => idx !== index)
			.map((slide, idx) => {
				if (idx === index - 1)
					return { ...slide, continuity: { ...slide.continuity, outgoing: undefined } };
				if (idx === index)
					return { ...slide, continuity: { ...slide.continuity, incoming: undefined } };
				return slide;
			});
		const next = { ...composition, slides: nextSlides };
		change({
			composition: next,
			images: selectImages(next, images),
			selectedIndex:
				index < selectedIndex ? selectedIndex - 1 : Math.min(selectedIndex, nextSlides.length - 1)
		});
		statusMessage = 'Removed slide ' + (index + 1);
	}

	// A slide can wait for its own screenshot and for a seam image at once.
	const seamKey = (id: string) => id + '/seam';

	function cancelUpload(id: string) {
		pendingUploads.delete(id);
	}

	// Imported IDs can overlap both the upload counter and generated sample names.
	function availableRef(ref: ImageRef, dataUrl: string): ImageRef {
		let id = ref.id;
		let suffix = 1;
		while (Object.hasOwn(images, id) && images[id] !== dataUrl) id = ref.id + '-' + suffix++;
		return { ...ref, id };
	}

	function setScreen(target: string, source: ImageRef, dataUrl: string) {
		const ref = availableRef(source, dataUrl);
		const next = {
			...composition,
			slides: composition.slides.map((s) => (s.id === target ? { ...s, primaryImage: ref } : s))
		};
		const checked = validateComposition(next);
		if (!checked.ok) throw new Error(checked.error);
		const assets = validateImagesMap(selectImages(next, { ...images, [ref.id]: dataUrl }));
		if (!assets.ok) throw new Error(assets.error);
		change({ images: assets.value, composition: checked.value });
	}

	function applySyntheticScreen(theme: SyntheticScreenTheme): void {
		cancelUpload(currentSlide.id);
		try {
			const asset = presets[theme];
			setScreen(currentSlide.id, asset.ref, asset.dataUrl);
			statusMessage = 'Applied synthetic ' + theme + ' screen';
		} catch (error) {
			statusMessage = String(error);
		}
	}

	// Resolves to nothing when a newer upload or a deletion replaced this one.
	async function loadUpload(
		event: Event,
		key: string,
		place: (ref: ImageRef, url: string) => void
	) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		input.value = '';
		const token = ++uploadSequence;
		pendingUploads.set(key, token);

		statusMessage = 'Loading image…';
		try {
			if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
				throw new Error('Choose a PNG, JPEG or WebP image');
			if (4 * Math.ceil(file.size / 3) + file.type.length + 13 > MAX_IMAGE_DATA_URL_BYTES)
				throw new Error('Image exceeds 12 MiB encoded');
			const dataUrl = await new Promise<string>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result));
				reader.onerror = reader.onabort = () => reject(new Error('Could not read the file'));
				reader.readAsDataURL(file);
			});
			if (pendingUploads.get(key) !== token) return;
			if (!isSafeImageDataUrl(dataUrl)) throw new Error('Invalid image');
			checkRasterHeader(dataUrl);
			const img = new Image();
			img.src = dataUrl;
			await img.decode().catch(() => {
				throw new Error('Could not decode image');
			});
			if (pendingUploads.get(key) !== token) return;
			const { naturalWidth, naturalHeight } = img;
			place({ id: 'upload-' + token, blobUrl: '', naturalWidth, naturalHeight }, dataUrl);
			statusMessage += ' (' + naturalWidth + '×' + naturalHeight + ')';
		} catch (error) {
			if (pendingUploads.get(key) === token)
				statusMessage =
					'Upload failed: ' + (error instanceof Error ? error.message : String(error));
		} finally {
			if (pendingUploads.get(key) === token) cancelUpload(key);
		}
	}

	function handleLocalFileUpload(event: Event) {
		const target = currentSlide.id;
		return loadUpload(event, target, (ref, dataUrl) => {
			setScreen(target, ref, dataUrl);
			const position = composition.slides.findIndex((s) => s.id === target) + 1;
			statusMessage = 'Loaded local image on slide ' + position;
		});
	}

	function handleSeamUpload(event: Event) {
		const left = currentSlide.id;
		const right = composition.slides[selectedIndex + 1]?.id;
		return loadUpload(event, seamKey(left), (ref, dataUrl) => {
			const index = composition.slides.findIndex((s) => s.id === left);
			if (index < 0 || !right || composition.slides[index + 1]?.id !== right)
				throw new Error('The slides beside this seam changed');
			linkSeam(index, ref, dataUrl);
		});
	}

	// One image spans the join. It keeps its own pixel size on both slides.
	function linkSeam(index: number, source: ImageRef, dataUrl: string) {
		const ref = availableRef(source, dataUrl);
		const { inset } = composition.slides[index].continuity;
		const next: Composition = {
			...composition,
			continuityMode: 'paired',
			slides: composition.slides.map((s, idx) => {
				if (idx === index) return { ...s, continuity: { ...s.continuity, outgoing: ref, inset } };
				if (idx === index + 1)
					return { ...s, continuity: { ...s.continuity, incoming: ref, inset } };
				return s;
			})
		};
		const checked = validateComposition(next);
		if (!checked.ok) throw new Error(checked.error);
		const assets = validateImagesMap(selectImages(next, { ...images, [ref.id]: dataUrl }));
		if (!assets.ok) throw new Error(assets.error);
		change({ images: assets.value, composition: withPairedInset(checked.value, inset, index) });
		statusMessage = `Linked continuity seam across slides ${index + 1}–${index + 2}`;
	}

	function toggleSeamWithNext(): void {
		if (selectedIndex >= composition.slides.length - 1) return;
		const left = composition.slides[selectedIndex];
		const right = composition.slides[selectedIndex + 1];
		const isLinked =
			Boolean(left.continuity.outgoing) &&
			left.continuity.outgoing?.id === right.continuity.incoming?.id;

		if (isLinked) {
			const next = {
				...composition,
				slides: composition.slides.map((s, idx) => {
					if (idx === selectedIndex) {
						return { ...s, continuity: { ...s.continuity, outgoing: undefined } };
					}
					if (idx === selectedIndex + 1) {
						return { ...s, continuity: { ...s.continuity, incoming: undefined } };
					}
					return s;
				})
			};
			change({ composition: next, images: selectImages(next, images) });
			statusMessage = `Unlinked seam between slide ${selectedIndex + 1} and ${selectedIndex + 2}`;
		} else {
			const { ref, dataUrl } = presets.ribbon;
			try {
				linkSeam(selectedIndex, ref, dataUrl);
			} catch (error) {
				statusMessage = error instanceof Error ? error.message : String(error);
			}
		}
	}

	function withPairedInset(base: Composition, inset: number, at = selectedIndex): Composition {
		const { slides } = base;
		const connected = (i: number) => {
			const id = slides[i]?.continuity.outgoing?.id;
			return id && id === slides[i + 1]?.continuity.incoming?.id;
		};
		let first = at;
		let last = at;
		while (connected(first - 1)) first--;
		while (connected(last)) last++;
		return {
			...base,
			slides: slides.map((s, idx) =>
				idx < first || idx > last
					? s
					: { ...s, continuity: { ...s.continuity, inset: Math.round(inset) } }
			)
		};
	}

	function triggerDownload(blob: Blob, filename: string): void {
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	async function exportDeck(kind: 'png' | 'server' | 'zip' | 'all') {
		if (exportDisabled) return;
		const controller = new AbortController();
		activeExport = controller;
		const { signal } = controller;
		const t0 = performance.now();
		statusMessage = 'Preparing export…';
		try {
			// The validator copies every nested field. Image strings are immutable.
			const index = selectedIndex;
			const checked = validateComposition(composition);
			if (!checked.ok) throw new Error(checked.error);
			const deck = checked.value;
			const slide = deck.slides[index];
			const single = kind === 'server' || kind === 'png';
			const assets = selectImages(deck, images, single ? [index] : undefined);
			const filename = pngFilename(slide.id, index, slide.device);
			const canvas = document.createElement('canvas');
			const render = async (adapted: Composition, i: number) => {
				signal.throwIfAborted();
				await renderSlideToCanvas(canvas, adapted, i, assets, {
					imageCache: sharedImageCache,
					signal
				});
				const data = await extractCanvasPngBytes(canvas);
				signal.throwIfAborted();
				return data;
			};
			let blob: Blob;
			let name = filename;
			if (!__APPSHOT_PORTABLE__ && kind === 'server') {
				const payload = validateRenderRequest({
					composition: deck,
					slideIndex: index,
					images: assets
				});
				if (!payload.ok) throw new Error(payload.error);
				const res = await fetch('/api/render', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(payload.value),
					signal
				});
				if (!res.ok) {
					const err = (await res.json().catch(() => ({}))) as { error?: string };
					throw new Error(err.error ?? 'HTTP ' + res.status);
				}
				blob = await res.blob();
			} else if (kind === 'png') {
				blob = new Blob([await render(deck, index)], { type: 'image/png' });
			} else {
				const all = kind === 'all';
				const devices = all ? DEVICE_LIST.map((d) => d.id) : [deck.device];
				const writer = new ZipWriter();
				const parts: BlobPart[] = [];
				let count = 0;
				for (const device of devices) {
					const adapted = adaptCompositionToDevice(deck, device);
					for (const [i, item] of adapted.slides.entries()) {
						statusMessage =
							'Rendering PNG ' + ++count + ' of ' + devices.length * deck.slides.length;
						const data = await render(adapted, i);
						parts.push(
							writer.add({ name: pngFilename(item.id, i, device, all), data }),
							new Blob([data])
						);
						await new Promise<void>((resolve) => setTimeout(resolve, 0));
					}
				}
				parts.push(writer.finish());
				blob = new Blob(parts, { type: 'application/zip' });
				name = all ? 'appshot-all-devices.zip' : 'appshot-' + deck.device + '.zip';
			}
			signal.throwIfAborted();
			triggerDownload(blob, name);
			statusMessage =
				'Exported ' +
				name +
				' (' +
				(blob.size / 1024).toFixed(1) +
				' KB in ' +
				Math.round(performance.now() - t0) +
				' ms)';
		} catch (error) {
			statusMessage = signal.aborted
				? 'Export cancelled'
				: 'Export failed: ' + (error instanceof Error ? error.message : String(error));
		} finally {
			activeExport = null;
		}
	}

	function downloadDraft() {
		if (exportDisabled) return;
		try {
			triggerDownload(saveDeck({ composition, images, selectedIndex }), 'screenshots.appshot.json');
			fileNotice = 'Deck download started.';
		} catch (error) {
			fileNotice =
				'Save failed: ' + (error instanceof Error ? error.message : 'Could not save deck.');
		}
	}

	function downloadStudio() {
		if (exportDisabled) return;
		try {
			const copy = saveStudioCopy({ composition, images, selectedIndex });
			triggerDownload(copy, 'screenshots-studio-v2.appshot.json');
			fileNotice = 'Studio copy started. Save your deck separately to reopen it here.';
		} catch (error) {
			fileNotice = error instanceof Error ? error.message : 'Could not prepare the Studio copy.';
		}
	}

	async function openDraft() {
		const file = deckInput.files?.[0];
		deckInput.value = '';
		if (!file || exportDisabled) return;
		const controller = new AbortController();
		opening = controller;
		replacement = null;
		replaceDialog.showModal();
		try {
			const draft = await readDeck(file, controller.signal);
			if (!controller.signal.aborted) replacement = draft;
		} catch (error) {
			if (controller.signal.aborted) return;
			closeDialog();
			fileNotice = 'Open failed: ' + (error instanceof Error ? error.message : 'Invalid deck.');
		}
	}

	function resetDemo() {
		replacement = { composition: demo.composition, images: demo.images, selectedIndex: 0 };
		replaceDialog.showModal();
	}

	function closeDialog() {
		replaceDialog.close();
		opening?.abort();
		opening = undefined;
		replacement = null;
	}

	function replaceDraft() {
		if (!replacement) return;
		pendingUploads.clear();
		sharedImageCache.clear();
		history = emptyHistory();
		restore(replacement);
		statusMessage = composition === demo.composition ? 'Loaded synthetic demo.' : 'Ready';
		fileNotice = composition === demo.composition ? '' : 'Opened Appshot v1 deck.';
		closeDialog();
	}

	function setBgColor(idx: number, value: string): void {
		updateCurrentSlide((s) => {
			const colors = [...s.background.colors];
			colors[idx] = value;
			return { ...s, background: { ...s.background, colors } };
		}, 'color-' + idx);
	}
</script>

<svelte:window onkeydown={historyKey} />

<svelte:head>
	<title>Appshot — Local App Store Screenshot Studio</title>
</svelte:head>

<div class="studio flex min-h-screen flex-col bg-neutral-950 text-neutral-100">
	<dialog
		bind:this={replaceDialog}
		oncancel={closeDialog}
		aria-labelledby="open-title"
		aria-describedby="open-description"
		class="m-auto w-[min(23rem,90vw)] rounded-xl border border-neutral-700 bg-neutral-900 p-5 text-neutral-100 shadow-xl backdrop:bg-black/70"
	>
		<h2 id="open-title" class="font-semibold">Replace current deck?</h2>
		<p id="open-description" class="mt-2 text-sm text-neutral-300">
			Unsaved changes will be lost. Cancel to save a copy first.
		</p>
		<p aria-live="polite" class="mt-3 text-sm text-sky-200">
			{#if replacement}
				{replacement.composition === demo.composition ? 'Synthetic demo' : 'Appshot v1'} · {replacement
					.composition.slides.length}
				{replacement.composition.slides.length === 1 ? 'slide' : 'slides'}
			{:else}
				Checking deck and images…
			{/if}
		</p>
		<div class="mt-5 flex justify-end gap-3 text-sm font-medium">
			<button
				type="button"
				class="rounded-md border border-neutral-600 px-3 py-2 hover:bg-neutral-800"
				onclick={closeDialog}
			>
				Cancel
			</button>
			<button
				type="button"
				disabled={!replacement}
				class="rounded-md bg-sky-400 px-3 py-2 text-neutral-950 hover:bg-sky-300 disabled:opacity-50"
				onclick={replaceDraft}
			>
				Replace deck
			</button>
		</div>
	</dialog>

	<!-- Top Toolbar -->
	<header
		class="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800 bg-neutral-900/80 px-5 py-3 backdrop-blur"
	>
		<div class="brand flex items-center gap-3">
			<span class="text-lg font-semibold tracking-tight text-white">Appshot</span>
			{#if portable}<span class="sr-only text-xs font-medium text-sky-200 sm:not-sr-only">
					Offline editor
				</span>{/if}
			<span
				class="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300"
			>
				{currentDevice.label} · {currentDevice.width}×{currentDevice.height}
			</span>
			<button
				type="button"
				onclick={() => (viewMode = viewMode === 'single' ? 'strip' : 'single')}
				class="rounded-md border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 lg:hidden"
			>
				{viewMode === 'single' ? 'Strip View' : 'Single View'}
			</button>
		</div>

		<nav
			aria-label="Studio panels"
			class="grid grid-cols-3 gap-1 border-y border-neutral-800 bg-neutral-900 p-1.5 lg:hidden"
		>
			{#each panels as item (item)}
				<button
					type="button"
					aria-pressed={panel === item}
					onclick={() => (panel = item)}
					class="rounded-md text-sm font-medium text-neutral-300 aria-pressed:bg-sky-500/20 aria-pressed:text-sky-200"
				>
					{item}{item === 'Slides' ? ' (' + composition.slides.length + ')' : ''}
				</button>
			{/each}
		</nav>
		<div class="actions flex flex-wrap items-center gap-2" data-open={panel === 'Export'}>
			<button
				type="button"
				onclick={() => (viewMode = viewMode === 'single' ? 'strip' : 'single')}
				class="hidden rounded-md border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 lg:block"
			>
				{viewMode === 'single' ? 'Strip View' : 'Single View'}
			</button>
			<button
				type="button"
				onclick={resetDemo}
				class="rounded-md border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 max-lg:order-last"
			>
				Synthetic Demo
			</button>
			<button
				type="button"
				disabled={exportDisabled}
				onclick={() => exportDeck('png')}
				data-testid="export-client-png"
				class="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-sky-400 disabled:opacity-50"
			>
				Export PNG
			</button>
			{#if !portable}
				<button
					type="button"
					disabled={exportDisabled}
					onclick={() => exportDeck('server')}
					data-testid="export-server-png"
					class="rounded-md border border-sky-400/50 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
				>
					Export via /api/render
				</button>
			{/if}
			<button
				type="button"
				disabled={exportDisabled}
				onclick={() => exportDeck('zip')}
				data-testid="export-deck-zip"
				class="rounded-md border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-100 hover:bg-neutral-700 disabled:opacity-50"
			>
				Export Deck ZIP
			</button>
			<button
				type="button"
				disabled={exportDisabled}
				onclick={() => exportDeck('all')}
				data-testid="export-all-devices-zip"
				class="rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-emerald-400 disabled:opacity-50"
			>
				Export All Devices ZIP
			</button>
			{#if activeExport}
				<button
					type="button"
					class="rounded border border-red-400 px-3 py-1.5 text-xs text-red-200"
					onclick={() => activeExport?.abort()}
				>
					Cancel export
				</button>
			{/if}
		</div>
	</header>

	<!-- Main 3-Column Studio -->
	<div class="workspace grid min-w-0 flex-1 grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)_320px]">
		<!-- Left Rail: Slide Deck -->
		<aside
			data-open={panel === 'Slides'}
			class="border-b border-neutral-800 bg-neutral-900/50 p-4 lg:border-r lg:border-b-0"
		>
			<div class="mb-3 flex items-center justify-between">
				<h2 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">
					Slides ({composition.slides.length})
				</h2>
				<button
					type="button"
					onclick={addSlide}
					disabled={composition.slides.length >= MAX_SLIDES_PER_COMPOSITION}
					class="rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-700"
				>
					+ Add
				</button>
			</div>

			<div class="mb-3 grid grid-cols-2 gap-2 text-xs font-medium">
				<input
					hidden
					type="file"
					bind:this={deckInput}
					accept=".appshot.json,.json,application/json"
					aria-label="Deck file"
					onchange={openDraft}
				/>
				<button
					type="button"
					disabled={exportDisabled}
					onclick={() => deckInput.click()}
					class="rounded-md border border-neutral-700 bg-neutral-800 py-2 hover:bg-neutral-700 disabled:opacity-50"
				>
					Open deck
				</button>
				<button
					type="button"
					disabled={exportDisabled}
					onclick={downloadDraft}
					class="rounded-md border border-sky-400/40 bg-sky-500/10 py-2 text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
				>
					Save deck
				</button>
			</div>

			<div class="mb-3 grid grid-cols-2 gap-2 text-xs font-medium">
				{#each directions as action (action)}
					<button
						type="button"
						disabled={exportDisabled || !history[action].length}
						title={action === 'undo'
							? 'Undo (Ctrl or Command + Z)'
							: 'Redo (Ctrl or Command + Shift + Z)'}
						class="min-h-9 rounded-md border border-neutral-700 bg-neutral-900 hover:bg-neutral-800 disabled:text-neutral-400"
						onclick={() => move(action)}
					>
						{action === 'undo' ? 'Undo' : 'Redo'}
					</button>
				{/each}
			</div>

			<details class="mb-3 rounded-lg border border-neutral-700 text-xs text-neutral-200">
				<summary class="cursor-pointer p-3 font-medium">Move a copy to Appshot Studio</summary>
				<div class="space-y-3 px-3 pb-3 leading-relaxed">
					<p>
						For Studio v2 only. Includes full images and editable text for this display. Paired
						images become separate overlays. Set the app name in Studio, then check the wordmark,
						cropping and text placement.
					</p>
					<p>Use Save deck to reopen your original here.</p>
					<button
						type="button"
						disabled={exportDisabled}
						onclick={downloadStudio}
						class="w-full rounded-md border border-sky-400/40 bg-sky-500/10 py-2 font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
					>
						Download Studio copy
					</button>
				</div>
			</details>
			<p role="status" class="mb-3 text-xs text-neutral-300 empty:hidden">{fileNotice}</p>
			<div class="space-y-2">
				{#each composition.slides as slide, idx (slide.id)}
					<div
						class="rounded-lg border p-2 transition {idx === selectedIndex
							? 'border-sky-500 bg-sky-500/10'
							: 'border-neutral-800 bg-neutral-900/70 hover:border-neutral-700'}"
					>
						<div class="flex items-center justify-between gap-2">
							<button
								type="button"
								onclick={() => {
									selectedIndex = idx;
									panel = 'Edit';
								}}
								aria-pressed={idx === selectedIndex}
								class="min-w-0 flex-1 text-left wrap-anywhere"
							>
								<div class="text-xs font-semibold text-neutral-100">
									{idx + 1}. {slide.typography.headline || slide.id}
								</div>
								<div class="text-[11px] text-neutral-400">
									{slide.layout} · {slide.frame}
								</div>
							</button>
							{#if composition.slides.length > 1}
								<button
									type="button"
									aria-label="Remove slide {idx + 1}"
									onclick={() => removeSlide(idx)}
									class="rounded px-1.5 py-0.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-red-400"
								>
									×
								</button>
							{/if}
						</div>
					</div>
					{#if idx < seamStatuses.length && seamStatuses[idx].linked}
						<div
							class="mx-2 rounded px-2 py-0.5 text-center text-[11px] font-medium {seamStatuses[idx]
								.valid
								? 'bg-emerald-500/15 text-emerald-300'
								: 'bg-amber-500/15 text-amber-300'}"
						>
							Seam {idx + 1}↔{idx + 2}: {seamStatuses[idx].valid
								? 'Aligned'
								: seamStatuses[idx].reason}
						</div>
					{/if}
				{/each}
			</div>
		</aside>

		<!-- Center Stage: Pixel-Exact Preview -->
		<main class="flex min-w-0 flex-col items-center justify-center bg-neutral-950 p-6">
			{#if viewMode === 'single'}
				<div class="single flex max-h-[76vh] w-full items-center justify-center">
					<SlideCanvas
						onError={previewError}
						{composition}
						slideIndex={selectedIndex}
						{images}
						imageCache={sharedImageCache}
						testId="active-slide-canvas"
						onRendered={({ renderMs }) => (lastPreviewMs = renderMs)}
						class="max-h-[74vh] max-w-full rounded-xl shadow-2xl ring-1 ring-white/10"
					/>
				</div>
			{:else}
				<div
					bind:this={strip}
					class="strip flex max-w-full items-center overflow-x-auto rounded-xl ring-1 ring-white/10"
				>
					{#each composition.slides as slide, idx (slide.id)}
						<button
							type="button"
							aria-label="Preview slide {idx + 1}"
							aria-pressed={selectedIndex === idx}
							onclick={() => {
								selectedIndex = idx;
								panel = 'Edit';
							}}
							class="relative shrink-0 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300"
						>
							<SlideCanvas
								{composition}
								slideIndex={idx}
								{images}
								imageCache={sharedImageCache}
								onError={previewError}
								testId="strip-slide-canvas-{idx}"
								class="block h-[64vh] w-auto max-w-none"
							/>
							{#if selectedIndex === idx}<span
									aria-hidden="true"
									class="absolute inset-x-0 bottom-0 h-1 bg-sky-400"
								></span>{/if}
						</button>
					{/each}
				</div>
			{/if}

			<div
				data-testid="status-bar"
				class="status mt-4 flex flex-wrap items-center justify-center gap-3 text-xs text-neutral-400"
			>
				<span class="shrink-0 text-sky-300 lg:hidden">
					Slide {selectedIndex + 1} of {composition.slides.length}
				</span>
				<span role="status" aria-live="polite">{statusMessage}</span>
				{#if viewMode === 'single'}<span class="hidden text-neutral-600 lg:inline">|</span>
					<span class="hidden lg:inline">Preview render: {lastPreviewMs} ms</span>{/if}
			</div>
		</main>

		<!-- Right Inspector -->
		<aside
			data-open={panel === 'Edit'}
			class="inspector space-y-5 border-t border-neutral-800 bg-neutral-900/50 p-4 lg:border-t-0 lg:border-l"
		>
			<!-- Device Size -->
			<section class="space-y-2">
				<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">Device</h3>
				<div class="grid grid-cols-1 gap-1.5">
					{#each DEVICE_LIST as dev (dev.id)}
						<button
							type="button"
							onclick={() => setDeckDevice(dev.id)}
							aria-pressed={currentSlide.device === dev.id}
							data-testid="device-{dev.id}"
							class="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs {currentSlide.device ===
							dev.id
								? 'border-sky-500 bg-sky-500/15 text-sky-200'
								: 'border-neutral-800 bg-neutral-900 text-neutral-300 hover:border-neutral-700'}"
						>
							<span>{dev.label}</span>
							<span class="font-mono text-[11px] text-neutral-400">{dev.width}×{dev.height}</span>
						</button>
					{/each}
				</div>
			</section>

			<!-- Layout & Frame -->
			<section class="space-y-2">
				<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">
					Layout & Frame
				</h3>
				<div class="grid grid-cols-2 gap-1.5">
					{#each LAYOUT_OPTIONS as opt (opt.id)}
						<button
							type="button"
							onclick={() => updateCurrentSlide((s) => ({ ...s, layout: opt.id }))}
							aria-pressed={currentSlide.layout === opt.id}
							class="rounded border px-2 py-1 text-xs {currentSlide.layout === opt.id
								? 'border-sky-500 bg-sky-500/15 text-sky-200'
								: 'border-neutral-800 bg-neutral-900 text-neutral-300'}"
						>
							{opt.label}
						</button>
					{/each}
				</div>
				<div class="grid grid-cols-4 gap-1.5 pt-1">
					{#each FRAME_OPTIONS as opt (opt.id)}
						<button
							type="button"
							onclick={() => updateCurrentSlide((s) => ({ ...s, frame: opt.id }))}
							aria-pressed={currentSlide.frame === opt.id}
							class="rounded border px-2 py-1 text-xs {currentSlide.frame === opt.id
								? 'border-sky-500 bg-sky-500/15 text-sky-200'
								: 'border-neutral-800 bg-neutral-900 text-neutral-300'}"
						>
							{opt.label}
						</button>
					{/each}
				</div>
			</section>

			<!-- Typography -->
			<section class="typography space-y-2">
				<TextReview
					{composition}
					{selectedIndex}
					disabled={exportDisabled}
					download={triggerDownload}
					onedit={async (index, field) => {
						selectedIndex = index;
						panel = 'Edit';
						await tick();
						document.getElementById(field)?.focus();
					}}
					onapply={(next, undo) => {
						if (undo && history.undo.at(-1)?.draft.composition === next) move('undo');
						else change({ composition: next });
						statusMessage = undo ? 'Translation undone.' : 'Translation applied.';
					}}
				/>
				<div class="flex justify-between text-xs text-neutral-300">
					<label for="headline">Headline</label>
					<span class="text-neutral-400">
						{currentSlide.typography.headline.length}/{MAX_TEXT_LENGTH}
					</span>
				</div>
				<input
					type="text"
					maxlength={MAX_TEXT_LENGTH}
					id="headline"
					aria-label="Headline"
					value={currentSlide.typography.headline}
					oninput={(e) =>
						updateCurrentSlide(
							(s) => ({
								...s,
								typography: { ...s.typography, headline: e.currentTarget.value }
							}),
							'headline'
						)}
					class="w-full rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 text-xs text-white"
					placeholder="Headline"
				/>
				<div class="flex justify-between text-xs text-neutral-300">
					<label for="subtitle">Subtitle</label>
					<span class="text-neutral-400">
						{currentSlide.typography.subtitle?.length ?? 0}/{MAX_TEXT_LENGTH}
					</span>
				</div>
				<input
					type="text"
					maxlength={MAX_TEXT_LENGTH}
					id="subtitle"
					aria-label="Subtitle"
					value={currentSlide.typography.subtitle ?? ''}
					oninput={(e) =>
						updateCurrentSlide(
							(s) => ({
								...s,
								typography: { ...s.typography, subtitle: e.currentTarget.value }
							}),
							'subtitle'
						)}
					class="w-full rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 text-xs text-white"
					placeholder="Subtitle"
				/>
				<div class="flex items-center justify-between gap-2">
					<label class="flex items-center gap-2 text-xs text-neutral-300">
						<span>Color</span>
						<input
							type="color"
							value={currentSlide.typography.fontColor}
							oninput={(e) =>
								updateCurrentSlide(
									(s) => ({
										...s,
										typography: { ...s.typography, fontColor: e.currentTarget.value }
									}),
									'fontColor'
								)}
							class="h-6 w-8 cursor-pointer rounded border border-neutral-700 bg-transparent"
						/>
					</label>
					<select
						aria-label="Font Weight"
						value={currentSlide.typography.fontWeight}
						onchange={(e) =>
							updateCurrentSlide((s) => ({
								...s,
								typography: {
									...s.typography,
									fontWeight: Number(e.currentTarget.value) as 400 | 500 | 600 | 700 | 800
								}
							}))}
						class="rounded border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs text-neutral-200"
					>
						{#each [400, 500, 600, 700, 800] as weight (weight)}
							<option value={weight}>Weight {weight}</option>
						{/each}
					</select>
				</div>
			</section>

			<!-- Background & Effects -->
			<section class="space-y-2">
				<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">Background</h3>
				<div class="grid grid-cols-4 gap-1.5">
					{#each BG_OPTIONS as opt (opt.id)}
						<button
							type="button"
							onclick={() =>
								updateCurrentSlide((s) => ({
									...s,
									background: {
										...s.background,
										kind: opt.id,
										colors:
											opt.id === 'solid'
												? [s.background.colors[0] ?? '#0f172a']
												: s.background.colors.length < 2
													? [s.background.colors[0] ?? '#0f172a', '#2563eb']
													: s.background.colors
									}
								}))}
							aria-pressed={currentSlide.background.kind === opt.id}
							class="rounded border px-2 py-1 text-xs {currentSlide.background.kind === opt.id
								? 'border-sky-500 bg-sky-500/15 text-sky-200'
								: 'border-neutral-800 bg-neutral-900 text-neutral-300'}"
						>
							{opt.label}
						</button>
					{/each}
				</div>
				<div class="flex items-center gap-2">
					{#each currentSlide.background.colors as color, cIdx (cIdx)}
						<input
							type="color"
							aria-label="Background color {cIdx + 1}"
							value={color}
							oninput={(e) => setBgColor(cIdx, e.currentTarget.value)}
							class="h-7 w-9 cursor-pointer rounded border border-neutral-700 bg-transparent"
						/>
					{/each}
				</div>
				<label class="block text-xs text-neutral-300">
					Noise ({currentSlide.background.noise ?? 0}%)
					<input
						type="range"
						min="0"
						max="100"
						value={currentSlide.background.noise ?? 0}
						oninput={(e) =>
							updateCurrentSlide(
								(s) => ({
									...s,
									background: { ...s.background, noise: Number(e.currentTarget.value) }
								}),
								'noise'
							)}
						class="mt-1 w-full accent-sky-500"
					/>
				</label>
				<label class="block text-xs text-neutral-300">
					Glow ({currentSlide.effects.glow}%)
					<input
						type="range"
						min="0"
						max="100"
						value={currentSlide.effects.glow}
						oninput={(e) =>
							updateCurrentSlide(
								(s) => ({
									...s,
									effects: { ...s.effects, glow: Number(e.currentTarget.value) }
								}),
								'glow'
							)}
						class="mt-1 w-full accent-sky-500"
					/>
				</label>
			</section>

			<!-- Screenshot Input -->
			<section class="space-y-2">
				<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">
					App Screenshot
				</h3>
				<div class="grid grid-cols-3 gap-1.5">
					<button
						type="button"
						onclick={() => applySyntheticScreen('focusflow')}
						class="rounded border border-neutral-800 bg-neutral-900 px-2 py-1 text-xs text-neutral-200 hover:border-neutral-700"
					>
						FocusFlow
					</button>
					<button
						type="button"
						onclick={() => applySyntheticScreen('pulsetrack')}
						class="rounded border border-neutral-800 bg-neutral-900 px-2 py-1 text-xs text-neutral-200 hover:border-neutral-700"
					>
						PulseTrack
					</button>
					<button
						type="button"
						onclick={() => applySyntheticScreen('notecraft')}
						class="rounded border border-neutral-800 bg-neutral-900 px-2 py-1 text-xs text-neutral-200 hover:border-neutral-700"
					>
						NoteCraft
					</button>
				</div>
				<button
					type="button"
					class="block w-full cursor-pointer rounded border border-dashed border-neutral-700 px-3 py-2 text-center text-xs text-neutral-300 hover:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400"
					onclick={() => fileInput.click()}
				>
					Upload Local PNG/JPEG/WebP
				</button>
				<input
					bind:this={fileInput}
					type="file"
					aria-label="Screenshot file"
					accept="image/png,image/jpeg,image/webp"
					onchange={handleLocalFileUpload}
					hidden
				/>
			</section>

			<!-- Seam Continuity -->
			{#if selectedIndex < composition.slides.length - 1}
				<section class="space-y-2">
					<h3 class="text-xs font-semibold tracking-wider text-neutral-400 uppercase">
						Continuity Seam
					</h3>
					<button
						type="button"
						onclick={toggleSeamWithNext}
						class="w-full rounded border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-100 hover:bg-neutral-700"
					>
						{seamStatuses[selectedIndex]?.linked
							? `Unlink Slide ${selectedIndex + 1} ↔ ${selectedIndex + 2}`
							: `Link Slide ${selectedIndex + 1} ↔ ${selectedIndex + 2}`}
					</button>
					<button
						type="button"
						onclick={() => seamInput?.click()}
						class="w-full rounded border border-dashed border-neutral-700 px-3 py-2 text-xs text-neutral-300 hover:border-sky-500"
					>
						Use my image across both slides
					</button>
					<input
						bind:this={seamInput}
						type="file"
						aria-label="Seam image file"
						accept="image/png,image/jpeg,image/webp"
						onchange={handleSeamUpload}
						hidden
					/>
					{#if seamStatuses[selectedIndex]?.linked}
						<label class="block text-xs text-neutral-300">
							Seam Inset ({currentSlide.continuity.inset}px)
							<input
								type="range"
								min={-Math.max(200, Math.abs(currentSlide.continuity.inset))}
								max={Math.max(200, Math.abs(currentSlide.continuity.inset))}
								value={currentSlide.continuity.inset}
								oninput={(e) =>
									change(
										{ composition: withPairedInset(composition, Number(e.currentTarget.value)) },
										'inset'
									)}
								class="mt-1 w-full accent-emerald-500"
							/>
						</label>
					{/if}
				</section>
			{/if}
		</aside>
	</div>
</div>

<style>
	/* Keep the preview visible while the active panel scrolls independently. */
	@media (width < 64rem) {
		.studio {
			display: grid;
			height: 100dvh;
			min-height: 0;
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto minmax(0, 40dvh) auto minmax(0, 1fr);
			grid-template-areas: 'brand' 'preview' 'nav' 'panel';
		}
		header,
		.workspace {
			display: contents;
		}
		.brand {
			grid-area: brand;
			justify-content: space-between;
			padding: 0.5rem 0.75rem;
			gap: 0.375rem;
			border-bottom: 1px solid #262626;
		}
		.brand > span:nth-child(2) {
			font-size: 0.6875rem;
		}
		nav {
			grid-area: nav;
		}
		main {
			grid-area: preview;
			min-height: 0;
			padding: 0.75rem;
			gap: 0.625rem;
		}
		.single,
		.strip {
			flex: 1;
			min-height: 0;
			max-height: none;
		}
		.single :global(canvas) {
			width: auto;
			height: auto;
			max-height: 100%;
		}
		.strip button,
		.strip :global(canvas) {
			height: 100%;
			min-height: 0;
			min-width: 0;
		}
		.status {
			margin: 0;
			gap: 0.5rem;
			flex-wrap: nowrap;
			max-width: 100%;
			overflow-wrap: anywhere;
		}
		[data-open] {
			grid-area: panel;
			overflow-y: auto;
			min-height: 0;
			padding: 1rem 1rem max(1.5rem, env(safe-area-inset-bottom));
			scroll-padding-block: 1rem;
			align-content: start;
		}
		[data-open='false'] {
			display: none;
		}
		.inspector[data-open='true'],
		.actions[data-open='true'] {
			display: flex;
			flex-direction: column;
			flex-wrap: nowrap;
			align-items: stretch;
			gap: 1.25rem;
		}
		.inspector section {
			margin: 0;
		}
		.typography {
			order: -1;
		}
		.actions[data-open='true'] {
			gap: 0.75rem;
		}
		button,
		select,
		input {
			min-height: 2.75rem;
		}
		button {
			min-width: 2.75rem;
		}
		input[type='text'],
		select {
			font-size: 1rem;
		}
		input[type='color'] {
			width: 2.75rem;
		}
	}
	@media (40rem <= width < 64rem),
		(width < 64rem) and (orientation: landscape) and (height < 32rem) {
		.studio {
			grid-template-columns: minmax(0, 1fr) min(52%, 23rem);
			grid-template-rows: auto auto minmax(0, 1fr);
			grid-template-areas: 'brand brand' 'preview nav' 'preview panel';
		}
		.brand {
			justify-content: start;
			gap: 0.75rem;
		}
		.brand button {
			margin-left: auto;
		}
	}
</style>
