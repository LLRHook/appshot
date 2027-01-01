import type { Composition, Slide } from '../model/types';
import { computeCoverCrop, computeSlideLayout, wrapTextBlock, type SlideLayout } from './layout';
import { getCachedNoiseRgba, NOISE_TILE_SIZE } from './noise';
import { MAX_IMAGE_PIXELS } from './validate';
import { dataUrlToBytes } from './png';

const FONT_STACK =
	'"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';

export type DrawableImage = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

export interface ImageCacheMetrics {
	decodes: number;
	cacheHits: number;
	evictions: number;
}

interface CacheEntry {
	ready: Promise<DrawableImage>;
	image?: DrawableImage;
	users: number;
	pixels: number;
}

function dispose(image?: DrawableImage) {
	if (image && 'close' in image) image.close();
}

/** Hold a lease until drawing finishes. Eviction can only close unused bitmaps. */
export class ImageDecodeCache {
	private readonly entries = new Map<string, CacheEntry>();
	private readonly metrics: ImageCacheMetrics = { decodes: 0, cacheHits: 0, evictions: 0 };
	private pixels = 0;

	constructor(
		private readonly maxEntries = 24,
		private readonly maxPixels = 24_000_000
	) {}

	async acquire(src: string) {
		let entry = this.entries.get(src);
		if (entry) {
			this.entries.delete(src);
			this.metrics.cacheHits++;
		} else {
			entry = { ready: decodeDataUrl(src), users: 0, pixels: 0 };
			this.metrics.decodes++;
		}
		this.entries.set(src, entry);
		entry.users++;
		try {
			const image = await entry.ready;
			if (!entry.image) {
				entry.image = image;
				entry.pixels = getImageWidth(image) * getImageHeight(image);
				if (this.entries.get(src) === entry) this.pixels += entry.pixels;
				this.trim();
			}
			return {
				image,
				release: () => {
					entry.users--;
					if (!entry.users && this.entries.get(src) !== entry) dispose(image);
					this.trim();
				}
			};
		} catch (error) {
			if (this.entries.get(src) === entry) this.entries.delete(src);
			throw error;
		}
	}

	private trim() {
		for (const [src, entry] of this.entries) {
			if (this.entries.size <= this.maxEntries && this.pixels <= this.maxPixels) break;
			if (entry.users) continue;
			this.entries.delete(src);
			this.pixels -= entry.pixels;
			dispose(entry.image);
			this.metrics.evictions++;
		}
	}

	getMetrics(): ImageCacheMetrics {
		return { ...this.metrics };
	}

	clear(): void {
		for (const entry of this.entries.values()) {
			if (!entry.users) dispose(entry.image);
		}
		this.entries.clear();
		this.pixels = 0;
		this.metrics.decodes = this.metrics.cacheHits = this.metrics.evictions = 0;
	}
}

async function decodeDataUrl(dataUrl: string): Promise<DrawableImage> {
	if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
		const mimeMatch = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(dataUrl);
		const mime = mimeMatch ? mimeMatch[1] : 'image/png';
		const bytes = dataUrlToBytes(dataUrl);
		const copy = new Uint8Array(bytes.length);
		copy.set(bytes);
		const blob = new Blob([copy], { type: mime });
		const bitmap = await createImageBitmap(blob);
		if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
			bitmap.close();
			throw new Error('Image exceeds 16 megapixels');
		}
		return bitmap;
	}

	return await new Promise<HTMLImageElement>((resolve, reject) => {
		const img = new Image();
		img.decoding = 'sync';
		img.onload = () => {
			if (img.naturalWidth * img.naturalHeight > MAX_IMAGE_PIXELS)
				reject(new Error('Image exceeds 16 megapixels'));
			else resolve(img);
		};
		img.onerror = () => reject(new Error('Failed to decode screenshot image'));
		img.src = dataUrl;
	});
}

const noiseCanvasCache = new Map<number, HTMLCanvasElement>();

function getNoiseTileCanvas(intensity: number): HTMLCanvasElement | null {
	const key = Math.max(0, Math.min(100, Math.round(intensity)));
	if (key <= 0 || typeof document === 'undefined') return null;

	const existing = noiseCanvasCache.get(key);
	if (existing) {
		// Ensure noise cache metrics reflect cache hits consistently
		getCachedNoiseRgba(key);
		return existing;
	}

	const rgba = getCachedNoiseRgba(key);
	const tile = document.createElement('canvas');
	tile.width = NOISE_TILE_SIZE;
	tile.height = NOISE_TILE_SIZE;
	const tctx = tile.getContext('2d');
	if (!tctx) return null;
	const imgData = tctx.createImageData(NOISE_TILE_SIZE, NOISE_TILE_SIZE);
	imgData.data.set(rgba);
	tctx.putImageData(imgData, 0, 0);

	if (noiseCanvasCache.size >= 32) {
		const oldest = noiseCanvasCache.keys().next().value;
		if (oldest !== undefined) noiseCanvasCache.delete(oldest);
	}
	noiseCanvasCache.set(key, tile);
	return tile;
}

function traceRoundedRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	r: number
): void {
	const radius = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.lineTo(x + w - radius, y);
	ctx.arcTo(x + w, y, x + w, y + radius, radius);
	ctx.lineTo(x + w, y + h - radius);
	ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
	ctx.lineTo(x + radius, y + h);
	ctx.arcTo(x, y + h, x, y + h - radius, radius);
	ctx.lineTo(x, y + radius);
	ctx.arcTo(x, y, x + radius, y, radius);
	ctx.closePath();
}

function drawBackground(ctx: CanvasRenderingContext2D, slide: Slide, w: number, h: number): void {
	const colors = slide.background.colors.length > 0 ? slide.background.colors : ['#0f172a'];

	if (slide.background.kind === 'solid' || colors.length === 1) {
		ctx.fillStyle = colors[0];
		ctx.fillRect(0, 0, w, h);
	} else if (slide.background.kind === 'linear') {
		const angleDeg = slide.background.angle ?? 135;
		const rad = ((angleDeg - 90) * Math.PI) / 180;
		const cx = w / 2;
		const cy = h / 2;
		const halfLen = (Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) / 2;
		const dx = Math.cos(rad) * halfLen;
		const dy = Math.sin(rad) * halfLen;
		const grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
		colors.forEach((color, idx) => {
			grad.addColorStop(idx / Math.max(1, colors.length - 1), color);
		});
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, w, h);
	} else if (slide.background.kind === 'radial') {
		const cx = w * 0.5;
		const cy = h * 0.36;
		const radius = Math.hypot(w, h) * 0.72;
		const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
		colors.forEach((color, idx) => {
			grad.addColorStop(idx / Math.max(1, colors.length - 1), color);
		});
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, w, h);
	} else {
		// Mesh background: deterministic layered radial lobes
		ctx.fillStyle = colors[0];
		ctx.fillRect(0, 0, w, h);
		const anchors: Array<[number, number, number]> = [
			[0.18, 0.16, 0.68],
			[0.84, 0.24, 0.62],
			[0.24, 0.82, 0.72],
			[0.82, 0.78, 0.66]
		];
		for (let i = 1; i < colors.length; i++) {
			const [ax, ay, ar] = anchors[(i - 1) % anchors.length];
			const cx = w * ax;
			const cy = h * ay;
			const rad = Math.max(w, h) * ar;
			const lobe = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
			lobe.addColorStop(0, colors[i]);
			lobe.addColorStop(1, 'rgba(0, 0, 0, 0)');
			ctx.save();
			ctx.globalAlpha = 0.82;
			ctx.fillStyle = lobe;
			ctx.fillRect(0, 0, w, h);
			ctx.restore();
		}
	}

	const noiseLevel = slide.background.noise ?? 0;
	if (noiseLevel > 0) {
		const tile = getNoiseTileCanvas(noiseLevel);
		if (tile) {
			const pattern = ctx.createPattern(tile, 'repeat');
			if (pattern) {
				ctx.save();
				ctx.fillStyle = pattern;
				ctx.fillRect(0, 0, w, h);
				ctx.restore();
			}
		}
	}
}

function drawGlow(ctx: CanvasRenderingContext2D, slide: Slide, layout: SlideLayout): void {
	const glow = slide.effects.glow;
	if (glow <= 0) return;
	const { outerBox } = layout.frame;
	const cx = outerBox.x + outerBox.width / 2;
	const cy = outerBox.y + outerBox.height * 0.48;
	const radius = Math.max(outerBox.width, outerBox.height) * 0.68;
	const accent =
		slide.background.colors[slide.background.colors.length - 1] ?? slide.typography.fontColor;

	ctx.save();
	ctx.globalAlpha = (glow / 100) * 0.45;
	const grad = ctx.createRadialGradient(cx, cy, outerBox.width * 0.12, cx, cy, radius);
	grad.addColorStop(0, accent);
	grad.addColorStop(0.55, accent);
	grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, layout.width, layout.height);
	ctx.restore();
}

function drawSeamLayers(
	ctx: CanvasRenderingContext2D,
	layout: SlideLayout,
	decodedImages: Map<string, DrawableImage>
): void {
	for (const seam of layout.seams) {
		const img = decodedImages.get(seam.imageId);
		if (!img) continue;
		const srcW = getImageWidth(img);
		const srcH = getImageHeight(img);
		const isExact1to1 = srcW === seam.width && srcH === seam.height;
		ctx.save();
		ctx.imageSmoothingEnabled = !isExact1to1;
		ctx.drawImage(img, seam.x, seam.y, seam.width, seam.height);
		ctx.restore();
	}
}

function drawDeviceAndScreen(
	ctx: CanvasRenderingContext2D,
	slide: Slide,
	layout: SlideLayout,
	primaryImg: DrawableImage | undefined
): void {
	const { frame } = layout;
	const { outerBox, screenBox, outerRadius, screenRadius } = frame;

	// Shadow cast by device body
	if (slide.effects.shadow !== 'none') {
		ctx.save();
		const isDramatic = slide.effects.shadow === 'dramatic';
		ctx.shadowColor = isDramatic ? 'rgba(0, 0, 0, 0.52)' : 'rgba(0, 0, 0, 0.28)';
		ctx.shadowBlur = Math.round(outerBox.width * (isDramatic ? 0.12 : 0.065));
		ctx.shadowOffsetX = 0;
		ctx.shadowOffsetY = Math.round(outerBox.width * (isDramatic ? 0.055 : 0.03));
		traceRoundedRect(ctx, outerBox.x, outerBox.y, outerBox.width, outerBox.height, outerRadius);
		ctx.fillStyle =
			frame.style === 'clay'
				? '#e2e8f0'
				: frame.style === 'wireframe'
					? 'rgba(15, 23, 42, 0.18)'
					: '#0b0f19';
		ctx.fill();
		ctx.restore();
	}

	// Device frame body
	if (frame.style === 'bezel') {
		ctx.save();
		traceRoundedRect(ctx, outerBox.x, outerBox.y, outerBox.width, outerBox.height, outerRadius);
		const bodyGrad = ctx.createLinearGradient(
			outerBox.x,
			outerBox.y,
			outerBox.x + outerBox.width,
			outerBox.y + outerBox.height
		);
		bodyGrad.addColorStop(0, '#272c38');
		bodyGrad.addColorStop(0.5, '#11141c');
		bodyGrad.addColorStop(1, '#1d222e');
		ctx.fillStyle = bodyGrad;
		ctx.fill();

		ctx.lineWidth = Math.max(2, Math.round(outerBox.width * 0.0045));
		ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
		ctx.stroke();
		ctx.restore();
	} else if (frame.style === 'clay') {
		ctx.save();
		traceRoundedRect(ctx, outerBox.x, outerBox.y, outerBox.width, outerBox.height, outerRadius);
		const clayGrad = ctx.createLinearGradient(
			outerBox.x,
			outerBox.y,
			outerBox.x + outerBox.width,
			outerBox.y + outerBox.height
		);
		clayGrad.addColorStop(0, '#f8fafc');
		clayGrad.addColorStop(0.55, '#e2e8f0');
		clayGrad.addColorStop(1, '#cbd5e1');
		ctx.fillStyle = clayGrad;
		ctx.fill();

		ctx.lineWidth = Math.max(2, Math.round(outerBox.width * 0.004));
		ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
		ctx.stroke();
		ctx.restore();
	} else if (frame.style === 'wireframe') {
		ctx.save();
		traceRoundedRect(ctx, outerBox.x, outerBox.y, outerBox.width, outerBox.height, outerRadius);
		ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
		ctx.fill();
		ctx.lineWidth = Math.max(3, Math.round(outerBox.width * 0.006));
		ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
		ctx.stroke();
		ctx.restore();
	}

	// Clipped screen content
	ctx.save();
	traceRoundedRect(ctx, screenBox.x, screenBox.y, screenBox.width, screenBox.height, screenRadius);
	ctx.clip();

	if (primaryImg) {
		const srcW = getImageWidth(primaryImg);
		const srcH = getImageHeight(primaryImg);
		const crop = computeCoverCrop(
			srcW,
			srcH,
			screenBox.x,
			screenBox.y,
			screenBox.width,
			screenBox.height
		);
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(
			primaryImg,
			crop.sx,
			crop.sy,
			crop.sw,
			crop.sh,
			crop.dx,
			crop.dy,
			crop.dw,
			crop.dh
		);
	} else {
		drawPlaceholderScreen(ctx, screenBox.x, screenBox.y, screenBox.width, screenBox.height);
	}
	ctx.restore();

	// Screen rim highlight
	ctx.save();
	traceRoundedRect(ctx, screenBox.x, screenBox.y, screenBox.width, screenBox.height, screenRadius);
	ctx.lineWidth = Math.max(1, Math.round(outerBox.width * 0.002));
	ctx.strokeStyle = frame.style === 'clay' ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.12)';
	ctx.stroke();
	ctx.restore();

	// Dynamic Island for iPhone bezel/clay frames
	if (frame.dynamicIsland) {
		const di = frame.dynamicIsland;
		ctx.save();
		traceRoundedRect(ctx, di.x, di.y, di.width, di.height, di.radius);
		ctx.fillStyle = '#05070b';
		ctx.fill();
		// Subtle camera lens dot
		const lensR = Math.max(3, Math.round(di.height * 0.22));
		ctx.beginPath();
		ctx.arc(di.x + di.width - di.height * 0.55, di.y + di.height / 2, lensR, 0, Math.PI * 2);
		ctx.fillStyle = '#172554';
		ctx.fill();
		ctx.restore();
	}
}

function drawPlaceholderScreen(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	w: number,
	h: number
): void {
	const grad = ctx.createLinearGradient(x, y, x, y + h);
	grad.addColorStop(0, '#1e293b');
	grad.addColorStop(1, '#0f172a');
	ctx.fillStyle = grad;
	ctx.fillRect(x, y, w, h);

	// Minimal deterministic synthetic UI skeleton so blank slides look clean
	const pad = Math.round(w * 0.08);
	const cardW = w - pad * 2;
	const headerY = y + Math.round(h * 0.12);
	ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
	traceRoundedRect(ctx, x + pad, headerY, Math.round(cardW * 0.52), Math.round(h * 0.024), 12);
	ctx.fill();

	for (let i = 0; i < 3; i++) {
		const cy = headerY + Math.round(h * 0.06) + i * Math.round(h * 0.21);
		ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
		traceRoundedRect(ctx, x + pad, cy, cardW, Math.round(h * 0.175), Math.round(w * 0.04));
		ctx.fill();
	}
}

// Rendering and the text review use identical font settings and wrap decisions.
export function measureTypography(
	ctx: CanvasRenderingContext2D,
	slide: Slide,
	layout: SlideLayout
) {
	const { text } = layout;
	const { headline, subtitle = '' } = slide.typography;
	ctx.save();
	try {
		// Measure and wrap headline
		const titleFont = `${slide.typography.fontWeight} ${text.headlineSize}px ${FONT_STACK}`;
		ctx.font = titleFont;
		const title = wrapTextBlock(
			headline,
			text.box.width,
			text.headlineSize,
			text.maxHeadlineLines,
			(s) => ctx.measureText(s).width
		);

		// Measure and wrap subtitle
		const subWeight = Math.max(400, slide.typography.fontWeight - 200);
		const subFont = `${subWeight} ${text.subtitleSize}px ${FONT_STACK}`;
		ctx.font = subFont;
		const sub = wrapTextBlock(
			subtitle,
			text.box.width,
			text.subtitleSize,
			text.maxSubtitleLines,
			(s) => ctx.measureText(s).width
		);

		return { title, sub, titleFont, subFont };
	} finally {
		ctx.restore();
	}
}

function drawTypography(ctx: CanvasRenderingContext2D, slide: Slide, layout: SlideLayout): void {
	const { text } = layout;
	const headline = slide.typography.headline.trim();
	const subtitle = slide.typography.subtitle?.trim() ?? '';
	if (!headline && !subtitle) return;

	ctx.save();
	ctx.fillStyle = slide.typography.fontColor;
	ctx.textBaseline = 'top';
	ctx.textAlign = text.align;

	const { title, sub, titleFont, subFont } = measureTypography(ctx, slide, layout);
	const headlineLines = title.lines;
	const subtitleLines = sub.lines;
	const totalHeadlineH = headlineLines.length * text.headlineLineHeight;
	const totalSubtitleH = subtitleLines.length * text.subtitleLineHeight;
	const gap = headlineLines.length > 0 && subtitleLines.length > 0 ? text.headlineGap : 0;
	const totalBlockH = totalHeadlineH + gap + totalSubtitleH;

	const startY = Math.round(text.box.y + Math.max(0, (text.box.height - totalBlockH) / 2));
	const anchorX =
		text.align === 'center' ? Math.round(text.box.x + text.box.width / 2) : text.box.x;

	let cursorY = startY;

	if (headlineLines.length > 0) {
		ctx.font = titleFont;
		ctx.globalAlpha = 1;
		for (const line of headlineLines) {
			ctx.fillText(line, anchorX, cursorY);
			cursorY += text.headlineLineHeight;
		}
		cursorY += gap;
	}

	if (subtitleLines.length > 0) {
		ctx.font = subFont;
		ctx.globalAlpha = 0.82;
		for (const line of subtitleLines) {
			ctx.fillText(line, anchorX, cursorY);
			cursorY += text.subtitleLineHeight;
		}
	}

	ctx.restore();
}

function getImageWidth(img: DrawableImage): number {
	if ('naturalWidth' in img && img.naturalWidth > 0) return img.naturalWidth;
	return img.width;
}

function getImageHeight(img: DrawableImage): number {
	if ('naturalHeight' in img && img.naturalHeight > 0) return img.naturalHeight;
	return img.height;
}

export interface RenderSlideOptions {
	imageCache?: ImageDecodeCache;
	signal?: AbortSignal;
}

export interface RenderSlideResult {
	layout: SlideLayout;
	width: number;
	height: number;
}

/**
 * Single shared deterministic renderer for both the live editor preview and
 * server-side /api/render PNG export. Always renders at exact 1:1 App Store
 * integer pixel dimensions independent of browser devicePixelRatio.
 */
export async function renderSlideToCanvas(
	canvas: HTMLCanvasElement,
	composition: Composition,
	slideIndex: number,
	images: Record<string, string>,
	options: RenderSlideOptions = {}
): Promise<RenderSlideResult> {
	const slide = composition.slides[slideIndex];
	if (!slide) {
		throw new RangeError(`slideIndex ${slideIndex} out of bounds`);
	}
	const layout = computeSlideLayout(composition, slideIndex);

	const cache = options.imageCache ?? new ImageDecodeCache(0);
	const decodedImages = new Map<string, DrawableImage>();
	const leases = [];
	const neededIds = new Set(layout.seams.map((seam) => seam.imageId));
	if (slide.primaryImage) neededIds.add(slide.primaryImage.id);

	try {
		for (const id of neededIds) {
			options.signal?.throwIfAborted();
			const src = images[id];
			if (!src) throw new Error('Missing screenshot or seam image');
			const lease = await cache.acquire(src);
			leases.push(lease);
			decodedImages.set(id, lease.image);
		}
		// No async work between the final freshness check and the last paint.
		options.signal?.throwIfAborted();
		if (canvas.width !== layout.width) canvas.width = layout.width;
		if (canvas.height !== layout.height) canvas.height = layout.height;
		const ctx = canvas.getContext('2d', { alpha: false });
		if (!ctx) throw new Error('2D canvas context unavailable');

		ctx.save();
		try {
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.fillStyle = '#fff';
			ctx.fillRect(0, 0, layout.width, layout.height);
			drawBackground(ctx, slide, layout.width, layout.height);
			drawGlow(ctx, slide, layout);
			drawSeamLayers(ctx, layout, decodedImages);
			drawDeviceAndScreen(
				ctx,
				slide,
				layout,
				slide.primaryImage ? decodedImages.get(slide.primaryImage.id) : undefined
			);
			drawTypography(ctx, slide, layout);
		} finally {
			ctx.restore();
		}
		return { layout, width: layout.width, height: layout.height };
	} finally {
		for (const lease of leases) lease.release();
	}
}

/** Encode asynchronously so the editor can still accept input during a ZIP export. */
export async function extractCanvasPngBytes(
	canvas: HTMLCanvasElement
): Promise<Uint8Array<ArrayBuffer>> {
	const blob = await new Promise<Blob>((resolve, reject) =>
		canvas.toBlob(
			(value) => (value ? resolve(value) : reject(new Error('Could not encode PNG'))),
			'image/png'
		)
	);
	return new Uint8Array(await blob.arrayBuffer());
}
