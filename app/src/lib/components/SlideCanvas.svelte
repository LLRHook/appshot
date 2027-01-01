<script lang="ts">
	import { DEVICES, type Composition } from '#lib/model/index.js';
	import { ImageDecodeCache, renderSlideToCanvas } from '#lib/render/index.js';

	interface Props {
		composition: Composition;
		slideIndex: number;
		images: Record<string, string>;
		imageCache?: ImageDecodeCache;
		class?: string;
		testId?: string;
		onError?: (message: string) => void;
		onRendered?: (info: { width: number; height: number; renderMs: number }) => void;
	}

	let {
		composition,
		slideIndex,
		images,
		imageCache,
		class: className = '',
		testId = 'slide-preview-canvas',
		onError,
		onRendered
	}: Props = $props();

	let canvasEl: HTMLCanvasElement | undefined = $state();
	let renderState = $state<'pending' | 'ready' | 'error'>('pending');

	const slide = $derived(composition.slides[slideIndex]);
	const deviceSize = $derived(slide ? DEVICES[slide.device] : DEVICES['iphone-6.9']);

	$effect(() => {
		const el = canvasEl;
		const comp = composition;
		const idx = slideIndex;
		const imgs = images;
		const cache = imageCache;
		if (!el || !comp.slides[idx]) return;

		const controller = new AbortController();
		const { signal } = controller;
		renderState = 'pending';
		const t0 = performance.now();
		void renderSlideToCanvas(el, comp, idx, imgs, { imageCache: cache, signal })
			.then((res) => {
				if (signal.aborted) return;
				renderState = 'ready';
				const renderMs = Math.round((performance.now() - t0) * 100) / 100;
				onRendered?.({ width: res.width, height: res.height, renderMs });
			})
			.catch((error) => {
				if (signal.aborted) return;
				renderState = 'error';
				onError?.(error instanceof Error ? error.message : 'Preview failed');
			});
		return () => controller.abort();
	});
</script>

<canvas
	bind:this={canvasEl}
	data-testid={testId}
	data-state={renderState}
	aria-label="Slide {slideIndex + 1}: {slide.typography.headline || slide.id}"
	aria-busy={renderState === 'pending'}
	width={deviceSize.width}
	height={deviceSize.height}
	class={[className, { invisible: renderState !== 'ready' }]}
	style="aspect-ratio: {deviceSize.width} / {deviceSize.height};"
></canvas>
