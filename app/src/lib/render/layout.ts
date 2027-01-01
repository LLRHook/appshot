import { DEVICES, type DeviceId } from '../model/devices';
import type { Composition, FrameStyle, LayoutId, Slide } from '../model/types';
import { computeSeamGeometry, validateSeamIntegrity } from '../stitch/seam';

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface CoverCrop {
	sx: number;
	sy: number;
	sw: number;
	sh: number;
	dx: number;
	dy: number;
	dw: number;
	dh: number;
}

export interface DynamicIslandGeometry {
	x: number;
	y: number;
	width: number;
	height: number;
	radius: number;
}

export interface SeamLayer {
	direction: 'incoming' | 'outgoing';
	imageId: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface TextLayout {
	box: Rect;
	align: 'left' | 'center';
	headlineSize: number;
	subtitleSize: number;
	headlineLineHeight: number;
	subtitleLineHeight: number;
	headlineGap: number;
	maxHeadlineLines: number;
	maxSubtitleLines: number;
}

export interface DeviceFrameLayout {
	style: FrameStyle;
	outerBox: Rect;
	screenBox: Rect;
	outerRadius: number;
	screenRadius: number;
	bezelThickness: number;
	isTablet: boolean;
	dynamicIsland: DynamicIslandGeometry | null;
}

export interface SlideLayout {
	device: DeviceId;
	width: number;
	height: number;
	layout: LayoutId;
	text: TextLayout;
	frame: DeviceFrameLayout;
	seams: SeamLayer[];
}

/**
 * Computes an exact object-fit: cover crop rectangle so any screenshot fills
 * the device screen viewport cleanly without aspect-ratio distortion.
 */
export function computeCoverCrop(
	srcWidth: number,
	srcHeight: number,
	dstX: number,
	dstY: number,
	dstWidth: number,
	dstHeight: number
): CoverCrop {
	if (srcWidth <= 0 || srcHeight <= 0 || dstWidth <= 0 || dstHeight <= 0) {
		return { sx: 0, sy: 0, sw: 0, sh: 0, dx: dstX, dy: dstY, dw: dstWidth, dh: dstHeight };
	}
	const srcAspect = srcWidth / srcHeight;
	const dstAspect = dstWidth / dstHeight;

	let sx = 0;
	let sy = 0;
	let sw = srcWidth;
	let sh = srcHeight;

	if (srcAspect > dstAspect) {
		// Source is wider than destination -> crop left/right symmetrically
		sw = srcHeight * dstAspect;
		sx = (srcWidth - sw) / 2;
	} else if (srcAspect < dstAspect) {
		// Source is taller than destination -> crop top/bottom (keep slight top bias for app headers)
		sh = srcWidth / dstAspect;
		sy = (srcHeight - sh) * 0.25;
	}

	return {
		sx,
		sy,
		sw,
		sh,
		dx: dstX,
		dy: dstY,
		dw: dstWidth,
		dh: dstHeight
	};
}

/**
 * Wraps text deterministically into at most `maxLines` lines within `maxWidth`.
 * Accepts a custom width measurer (CanvasRenderingContext2D.measureText in browser,
 * or deterministic character-width estimation in Node).
 */
export function wrapTextLines(
	text: string,
	maxWidth: number,
	fontSize: number,
	maxLines: number,
	measureWidth?: (candidate: string) => number
): string[] {
	return wrapTextBlock(text, maxWidth, fontSize, maxLines, measureWidth).lines;
}

export interface WrappedText {
	lines: string[];
	truncated: boolean;
}

// Track truncation at the point it happens. A user may type a literal ellipsis.
export function wrapTextBlock(
	text: string,
	maxWidth: number,
	fontSize: number,
	maxLines: number,
	measureWidth?: (candidate: string) => number
): WrappedText {
	const cleaned = text.trim().replace(/\s+/g, ' ');
	if (!cleaned || maxLines <= 0 || maxWidth <= 0) return { lines: [], truncated: !!cleaned };

	const measure = measureWidth ?? ((s: string) => s.length * fontSize * 0.56);
	const lines: string[] = [];
	let current = '';
	const graphemes = (word: string) => Array.from(segmenter.segment(word), (part) => part.segment);

	function truncate(): WrappedText {
		const tail = graphemes(current);
		while (tail.length && measure(tail.join('') + '…') > maxWidth) tail.pop();
		if (measure('…') <= maxWidth) lines.push(tail.join('').trimEnd() + '…');
		return { lines, truncated: true };
	}

	for (const word of cleaned.split(' ')) {
		const candidate = current ? current + ' ' + word : word;
		if (measure(candidate) <= maxWidth) {
			current = candidate;
			continue;
		}
		if (current) {
			if (lines.length + 1 === maxLines) return truncate();
			lines.push(current);
			current = '';
		}
		if (measure(word) <= maxWidth) {
			current = word;
			continue;
		}
		for (const cluster of graphemes(word)) {
			if (measure(current + cluster) > maxWidth) {
				if (!current || lines.length + 1 === maxLines) return truncate();
				lines.push(current);
				current = '';
				if (measure(cluster) > maxWidth) return truncate();
			}
			current += cluster;
		}
	}
	if (current) lines.push(current);
	return { lines, truncated: false };
}

const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });

function fitDeviceBox(
	container: Rect,
	screenAspect: number,
	frameStyle: FrameStyle,
	isTablet: boolean,
	verticalAlign: 'top' | 'center' | 'bottom' = 'center'
): DeviceFrameLayout {
	const bezelRatio =
		frameStyle === 'none'
			? 0
			: frameStyle === 'wireframe'
				? isTablet
					? 0.022
					: 0.028
				: frameStyle === 'clay'
					? isTablet
						? 0.044
						: 0.056
					: isTablet
						? 0.036
						: 0.044;

	// Outer box aspect accounting for bezel padding
	const outerAspect = (screenAspect + 2 * bezelRatio * screenAspect) / (1 + 2 * bezelRatio);
	let outerW = container.width;
	let outerH = outerW / outerAspect;

	if (outerH > container.height) {
		outerH = container.height;
		outerW = outerH * outerAspect;
	}

	outerW = Math.round(outerW);
	outerH = Math.round(outerH);

	const outerX = Math.round(container.x + (container.width - outerW) / 2);
	let outerY: number;
	if (verticalAlign === 'top') {
		outerY = Math.round(container.y);
	} else if (verticalAlign === 'bottom') {
		outerY = Math.round(container.y + container.height - outerH);
	} else {
		outerY = Math.round(container.y + (container.height - outerH) / 2);
	}

	const bezelThickness = Math.round(outerW * bezelRatio);
	const screenBox: Rect = {
		x: outerX + bezelThickness,
		y: outerY + bezelThickness,
		width: Math.max(1, outerW - bezelThickness * 2),
		height: Math.max(1, outerH - bezelThickness * 2)
	};

	const outerRadius =
		frameStyle === 'none'
			? Math.round(outerW * (isTablet ? 0.045 : 0.085))
			: Math.round(outerW * (isTablet ? 0.065 : 0.145));
	const screenRadius =
		frameStyle === 'none'
			? outerRadius
			: Math.max(4, outerRadius - Math.round(bezelThickness * 0.85));

	let dynamicIsland: DynamicIslandGeometry | null = null;
	if (!isTablet && (frameStyle === 'bezel' || frameStyle === 'clay')) {
		const islandW = Math.round(screenBox.width * 0.31);
		const islandH = Math.round(screenBox.width * 0.085);
		dynamicIsland = {
			x: Math.round(screenBox.x + (screenBox.width - islandW) / 2),
			y: screenBox.y + Math.round(screenBox.width * 0.032),
			width: islandW,
			height: islandH,
			radius: Math.round(islandH / 2)
		};
	}

	return {
		style: frameStyle,
		outerBox: { x: outerX, y: outerY, width: outerW, height: outerH },
		screenBox,
		outerRadius,
		screenRadius,
		bezelThickness,
		isTablet,
		dynamicIsland
	};
}

function collectSlideSeams(slides: Slide[], slideIndex: number): SeamLayer[] {
	const seams: SeamLayer[] = [];
	const current = slides[slideIndex];

	if (slideIndex > 0) {
		const prev = slides[slideIndex - 1];
		const anchors = computeSeamGeometry(prev, current, slideIndex - 1);
		if (
			anchors &&
			validateSeamIntegrity(anchors, prev, current).valid &&
			current.continuity.incoming
		) {
			seams.push({
				direction: 'incoming',
				imageId: current.continuity.incoming.id,
				x: anchors.rightX,
				y: anchors.y,
				width: anchors.imageWidth,
				height: anchors.imageHeight
			});
		}
	}

	if (slideIndex < slides.length - 1) {
		const next = slides[slideIndex + 1];
		const anchors = computeSeamGeometry(current, next, slideIndex);
		if (
			anchors &&
			validateSeamIntegrity(anchors, current, next).valid &&
			current.continuity.outgoing
		) {
			seams.push({
				direction: 'outgoing',
				imageId: current.continuity.outgoing.id,
				x: anchors.leftX,
				y: anchors.y,
				width: anchors.imageWidth,
				height: anchors.imageHeight
			});
		}
	}

	return seams;
}

/**
 * Pure deterministic layout engine computing exact integer pixel coordinates
 * for typography, device frame, screen viewport, and continuity seams.
 */
export function computeSlideLayout(composition: Composition, slideIndex: number): SlideLayout {
	const slide = composition.slides[slideIndex];
	if (!slide) {
		throw new RangeError(`slideIndex ${slideIndex} out of bounds`);
	}

	const device = DEVICES[slide.device];
	const W = device.width;
	const H = device.height;
	const isTablet = slide.device === 'ipad-13';
	const screenAspect = W / H;

	const padX = Math.round(W * 0.075);
	const padY = Math.round(H * 0.055);
	const baseScale = Math.min(W, H);

	let textBox: Rect;
	let deviceContainer: Rect;
	let textAlign: 'left' | 'center' = 'center';
	let headlineScale = isTablet ? 0.056 : 0.078;
	let subtitleScale = isTablet ? 0.027 : 0.036;
	let deviceVAlign: 'top' | 'center' | 'bottom' = 'center';

	switch (slide.layout) {
		case 'text-above': {
			const textH = Math.round(H * (isTablet ? 0.21 : 0.23));
			textBox = { x: padX, y: padY, width: W - padX * 2, height: textH };
			const gap = Math.round(H * 0.028);
			deviceContainer = {
				x: Math.round(W * 0.08),
				y: padY + textH + gap,
				width: Math.round(W * 0.84),
				height: H - (padY + textH + gap) - Math.round(H * 0.035)
			};
			deviceVAlign = 'bottom';
			break;
		}
		case 'text-below': {
			const textH = Math.round(H * (isTablet ? 0.2 : 0.22));
			const gap = Math.round(H * 0.028);
			deviceContainer = {
				x: Math.round(W * 0.08),
				y: padY,
				width: Math.round(W * 0.84),
				height: H - padY * 2 - textH - gap
			};
			textBox = {
				x: padX,
				y: H - padY - textH,
				width: W - padX * 2,
				height: textH
			};
			deviceVAlign = 'top';
			break;
		}
		case 'text-left': {
			textAlign = 'left';
			headlineScale = isTablet ? 0.048 : 0.062;
			subtitleScale = isTablet ? 0.024 : 0.031;
			const colGap = Math.round(W * 0.04);
			const leftW = Math.round((W - padX * 2 - colGap) * (isTablet ? 0.42 : 0.44));
			const rightW = W - padX * 2 - colGap - leftW;
			textBox = {
				x: padX,
				y: Math.round(H * 0.26),
				width: leftW,
				height: Math.round(H * 0.48)
			};
			deviceContainer = {
				x: padX + leftW + colGap,
				y: Math.round(H * 0.09),
				width: rightW,
				height: Math.round(H * 0.82)
			};
			break;
		}
		case 'text-right': {
			textAlign = 'left';
			headlineScale = isTablet ? 0.048 : 0.062;
			subtitleScale = isTablet ? 0.024 : 0.031;
			const colGap = Math.round(W * 0.04);
			const rightW = Math.round((W - padX * 2 - colGap) * (isTablet ? 0.42 : 0.44));
			const leftW = W - padX * 2 - colGap - rightW;
			deviceContainer = {
				x: padX,
				y: Math.round(H * 0.09),
				width: leftW,
				height: Math.round(H * 0.82)
			};
			textBox = {
				x: padX + leftW + colGap,
				y: Math.round(H * 0.26),
				width: rightW,
				height: Math.round(H * 0.48)
			};
			break;
		}
		case 'split': {
			textAlign = 'left';
			headlineScale = isTablet ? 0.052 : 0.072;
			subtitleScale = isTablet ? 0.025 : 0.034;
			const topH = Math.round(H * 0.24);
			textBox = {
				x: padX,
				y: padY,
				width: Math.round((W - padX * 2) * 0.86),
				height: topH
			};
			const devY = padY + topH + Math.round(H * 0.02);
			deviceContainer = {
				x: Math.round(W * 0.14),
				y: devY,
				width: Math.round(W * 0.78),
				height: H - devY - Math.round(H * 0.035)
			};
			deviceVAlign = 'bottom';
			break;
		}
		case 'centered':
		default: {
			const hasText =
				slide.typography.headline.trim().length > 0 ||
				(slide.typography.subtitle?.trim().length ?? 0) > 0;
			const topH = hasText ? Math.round(H * 0.15) : 0;
			headlineScale = isTablet ? 0.048 : 0.066;
			subtitleScale = isTablet ? 0.024 : 0.032;
			textBox = {
				x: padX,
				y: padY,
				width: W - padX * 2,
				height: topH
			};
			deviceContainer = {
				x: Math.round(W * 0.07),
				y: hasText ? padY + topH + Math.round(H * 0.025) : Math.round(H * 0.07),
				width: Math.round(W * 0.86),
				height: hasText ? H - (padY + topH + Math.round(H * 0.08)) : Math.round(H * 0.86)
			};
			break;
		}
	}

	// Reserve room for both fields even when they wrap to their line limits.
	const maxHeadlineLines = 3;
	const maxSubtitleLines = 2;
	const fullHeight =
		baseScale *
		(headlineScale * (maxHeadlineLines * 1.14 + 0.34) + subtitleScale * maxSubtitleLines * 1.35);
	const scale = textBox.height ? Math.min(1, textBox.height / fullHeight) : 1;
	const headlineSize = Math.floor(baseScale * headlineScale * scale);
	const subtitleSize = Math.floor(baseScale * subtitleScale * scale);

	const frame = fitDeviceBox(deviceContainer, screenAspect, slide.frame, isTablet, deviceVAlign);
	const seams =
		composition.continuityMode === 'paired'
			? collectSlideSeams(composition.slides, slideIndex)
			: [];

	return {
		device: slide.device,
		width: W,
		height: H,
		layout: slide.layout,
		text: {
			box: textBox,
			align: textAlign,
			headlineSize,
			subtitleSize,
			headlineLineHeight: Math.floor(headlineSize * 1.14),
			subtitleLineHeight: Math.floor(subtitleSize * 1.35),
			headlineGap: Math.floor(headlineSize * 0.34),
			maxHeadlineLines,
			maxSubtitleLines
		},
		frame,
		seams
	};
}
