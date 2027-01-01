<script lang="ts">
	import { onMount } from 'svelte';
	import type { Composition } from '#lib/model/index.js';
	import {
		getNoiseMetrics,
		bytesToBase64,
		extractCanvasPngBytes,
		ImageDecodeCache,
		renderSlideToCanvas,
		resetNoiseCacheAndMetrics
	} from '#lib/render/index.js';

	let canvasEl: HTMLCanvasElement;

	interface HarnessPayload {
		composition: Composition;
		slideIndex: number;
		images: Record<string, string>;
	}

	onMount(() => {
		const imageCache = new ImageDecodeCache(24);

		const win = window as unknown as {
			__appshotRenderPng?: (payload: HarnessPayload) => Promise<{
				base64: string;
				width: number;
				height: number;
			}>;
			__appshotGetMetrics?: () => {
				imageCache: ReturnType<ImageDecodeCache['getMetrics']>;
				noise: ReturnType<typeof getNoiseMetrics>;
			};
			__appshotResetCaches?: () => void;
		};

		win.__appshotRenderPng = async (payload: HarnessPayload) => {
			const res = await renderSlideToCanvas(
				canvasEl,
				payload.composition,
				payload.slideIndex,
				payload.images,
				{ imageCache }
			);
			return {
				base64: bytesToBase64(await extractCanvasPngBytes(canvasEl)),
				width: res.width,
				height: res.height
			};
		};

		win.__appshotGetMetrics = () => ({
			imageCache: imageCache.getMetrics(),
			noise: getNoiseMetrics()
		});

		win.__appshotResetCaches = () => {
			imageCache.clear();
			resetNoiseCacheAndMetrics();
		};

		return () => {
			imageCache.clear();
			delete win.__appshotRenderPng;
			delete win.__appshotGetMetrics;
			delete win.__appshotResetCaches;
		};
	});
</script>

<svelte:head>
	<title>Appshot Render Harness</title>
</svelte:head>

<div style="margin: 0; padding: 0; overflow: hidden; background: transparent;">
	<canvas bind:this={canvasEl} id="appshot-render-canvas" style="display: block;"></canvas>
</div>
