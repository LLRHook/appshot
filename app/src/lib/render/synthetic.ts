import type { Composition, ImageRef, Slide } from '../model/types';
import { bytesToBase64, encodeRgbaToPng, type Deflater } from './png.ts';

export type SyntheticScreenTheme = 'focusflow' | 'pulsetrack' | 'notecraft';

export interface SyntheticAsset {
	ref: ImageRef;
	dataUrl: string;
}

function setPixel(
	rgba: Uint8Array,
	width: number,
	height: number,
	x: number,
	y: number,
	r: number,
	g: number,
	b: number,
	a = 255
): void {
	if (x < 0 || y < 0 || x >= width || y >= height) return;
	const idx = (y * width + x) * 4;
	rgba[idx] = r;
	rgba[idx + 1] = g;
	rgba[idx + 2] = b;
	rgba[idx + 3] = a;
}

function fillRect(
	rgba: Uint8Array,
	width: number,
	height: number,
	rx: number,
	ry: number,
	rw: number,
	rh: number,
	r: number,
	g: number,
	b: number
): void {
	const x0 = Math.max(0, Math.round(rx));
	const y0 = Math.max(0, Math.round(ry));
	const x1 = Math.min(width, Math.round(rx + rw));
	const y1 = Math.min(height, Math.round(ry + rh));
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			const idx = (y * width + x) * 4;
			rgba[idx] = r;
			rgba[idx + 1] = g;
			rgba[idx + 2] = b;
			rgba[idx + 3] = 255;
		}
	}
}

/**
 * Generates a 100% synthetic, deterministic mock app UI PNG in pure TypeScript
 * (no external assets, works identically in Node unit tests and browser).
 */
export function generateSyntheticAppScreen(
	theme: SyntheticScreenTheme,
	width = 390,
	height = 844,
	deflate?: Deflater
): SyntheticAsset {
	const rgba = new Uint8Array(width * height * 4);
	const palettes: Record<
		SyntheticScreenTheme,
		{
			bgTop: [number, number, number];
			bgBot: [number, number, number];
			card: [number, number, number];
			accent: [number, number, number];
			accent2: [number, number, number];
		}
	> = {
		focusflow: {
			bgTop: [15, 23, 42],
			bgBot: [30, 41, 59],
			card: [41, 55, 78],
			accent: [56, 189, 248],
			accent2: [129, 140, 248]
		},
		pulsetrack: {
			bgTop: [17, 24, 39],
			bgBot: [6, 78, 59],
			card: [24, 52, 58],
			accent: [52, 211, 153],
			accent2: [251, 191, 36]
		},
		notecraft: {
			bgTop: [248, 250, 252],
			bgBot: [226, 232, 240],
			card: [255, 255, 255],
			accent: [249, 115, 22],
			accent2: [99, 102, 241]
		}
	};

	const p = palettes[theme];

	// Vertical gradient background
	for (let y = 0; y < height; y++) {
		const t = y / Math.max(1, height - 1);
		const r = Math.round(p.bgTop[0] + (p.bgBot[0] - p.bgTop[0]) * t);
		const g = Math.round(p.bgTop[1] + (p.bgBot[1] - p.bgTop[1]) * t);
		const b = Math.round(p.bgTop[2] + (p.bgBot[2] - p.bgTop[2]) * t);
		for (let x = 0; x < width; x++) {
			setPixel(rgba, width, height, x, y, r, g, b, 255);
		}
	}

	const pad = Math.round(width * 0.07);
	const innerW = width - pad * 2;

	// Status bar + header pill
	fillRect(
		rgba,
		width,
		height,
		pad,
		Math.round(height * 0.08),
		Math.round(innerW * 0.45),
		Math.round(height * 0.025),
		...p.accent
	);
	fillRect(
		rgba,
		width,
		height,
		pad,
		Math.round(height * 0.12),
		Math.round(innerW * 0.72),
		Math.round(height * 0.016),
		...p.card
	);

	// Hero metric card with bar chart
	const heroY = Math.round(height * 0.17);
	const heroH = Math.round(height * 0.27);
	fillRect(rgba, width, height, pad, heroY, innerW, heroH, ...p.card);

	const barCount = 7;
	const barGap = Math.round(innerW * 0.035);
	const barW = Math.floor((innerW - pad * 2 - barGap * (barCount - 1)) / barCount);
	const barHeights = [0.45, 0.72, 0.58, 0.91, 0.64, 0.84, 0.78];
	for (let i = 0; i < barCount; i++) {
		const bh = Math.round(heroH * 0.58 * barHeights[i]);
		const bx = pad + pad + i * (barW + barGap);
		const by = heroY + heroH - Math.round(heroH * 0.14) - bh;
		const col = i % 2 === 0 ? p.accent : p.accent2;
		fillRect(rgba, width, height, bx, by, barW, bh, ...col);
	}

	// List cards
	for (let row = 0; row < 4; row++) {
		const cy = Math.round(height * 0.48) + row * Math.round(height * 0.105);
		const ch = Math.round(height * 0.085);
		fillRect(rgba, width, height, pad, cy, innerW, ch, ...p.card);
		const badgeSize = Math.round(ch * 0.52);
		const badgeColor = row % 2 === 0 ? p.accent : p.accent2;
		fillRect(
			rgba,
			width,
			height,
			pad + Math.round(pad * 0.6),
			cy + Math.round((ch - badgeSize) / 2),
			badgeSize,
			badgeSize,
			...badgeColor
		);
		// Simulated text lines
		const lineX = pad + Math.round(pad * 1.1) + badgeSize;
		const lineW = innerW - (lineX - pad) - pad;
		fillRect(
			rgba,
			width,
			height,
			lineX,
			cy + Math.round(ch * 0.28),
			Math.round(lineW * 0.68),
			Math.round(ch * 0.16),
			...p.bgTop
		);
		fillRect(
			rgba,
			width,
			height,
			lineX,
			cy + Math.round(ch * 0.56),
			Math.round(lineW * 0.42),
			Math.round(ch * 0.13),
			...p.bgBot
		);
	}

	// Bottom navigation bar
	fillRect(
		rgba,
		width,
		height,
		0,
		Math.round(height * 0.91),
		width,
		Math.round(height * 0.09),
		...p.bgTop
	);
	for (let tab = 0; tab < 4; tab++) {
		const tx = Math.round((width / 4) * tab + width / 8 - 12);
		const col = tab === 0 ? p.accent : p.card;
		fillRect(rgba, width, height, tx, Math.round(height * 0.935), 24, 24, ...col);
	}

	const pngBytes = encodeRgbaToPng(width, height, rgba, deflate);
	const dataUrl = `data:image/png;base64,${bytesToBase64(pngBytes)}`;
	const id = `synthetic-${theme}-${width}x${height}`;

	return {
		ref: {
			id,
			blobUrl: '',
			naturalWidth: width,
			naturalHeight: height
		},
		dataUrl
	};
}

/**
 * Generates a high-contrast deterministic panoramic seam ribbon spanning two adjacent
 * slides. Distinct horizontal color bands cross the exact center seam so automated
 * pixel verification can confirm zero vertical or horizontal seam drift.
 */
export function generateSyntheticSeamRibbon(
	width = 640,
	height = 360,
	deflate?: Deflater
): SyntheticAsset {
	const rgba = new Uint8Array(width * height * 4);
	const bands: Array<[number, number, number]> = [
		[56, 189, 248],
		[99, 102, 241],
		[236, 72, 153],
		[249, 115, 22],
		[16, 185, 129]
	];
	const bandH = Math.ceil(height / bands.length);

	for (let y = 0; y < height; y++) {
		const bandIdx = Math.min(bands.length - 1, Math.floor(y / bandH));
		const [br, bg, bb] = bands[bandIdx];
		for (let x = 0; x < width; x++) {
			// Smooth horizontal luminance ramp across the seam (continuous at x = width/2)
			const t = x / Math.max(1, width - 1);
			const factor = 0.72 + 0.28 * Math.sin(t * Math.PI);
			const r = Math.min(255, Math.round(br * factor));
			const g = Math.min(255, Math.round(bg * factor));
			const b = Math.min(255, Math.round(bb * factor));
			setPixel(rgba, width, height, x, y, r, g, b, 255);
		}
	}

	const pngBytes = encodeRgbaToPng(width, height, rgba, deflate);
	const dataUrl = `data:image/png;base64,${bytesToBase64(pngBytes)}`;
	const id = `synthetic-seam-${width}x${height}`;

	return {
		ref: {
			id,
			blobUrl: '',
			naturalWidth: width,
			naturalHeight: height
		},
		dataUrl
	};
}

export interface SyntheticDemoBundle {
	composition: Composition;
	images: Record<string, string>;
}

export type DemoArtwork = Record<SyntheticScreenTheme | 'ribbon', SyntheticAsset>;

export function generateDemoArtwork(deflate?: Deflater): DemoArtwork {
	return {
		focusflow: generateSyntheticAppScreen('focusflow', 390, 844, deflate),
		pulsetrack: generateSyntheticAppScreen('pulsetrack', 390, 844, deflate),
		notecraft: generateSyntheticAppScreen('notecraft', 390, 844, deflate),
		ribbon: generateSyntheticSeamRibbon(640, 360, deflate)
	};
}

export function createSyntheticDemoBundle(artwork = generateDemoArtwork()): SyntheticDemoBundle {
	const { focusflow: focus, pulsetrack: pulse, notecraft: notes, ribbon: seamRibbon } = artwork;

	const slides: Slide[] = [
		{
			id: 'slide-1',
			device: 'iphone-6.9',
			background: {
				kind: 'linear',
				colors: ['#0f172a', '#1e3a8a', '#312e81'],
				angle: 145,
				noise: 16
			},
			frame: 'bezel',
			layout: 'text-above',
			typography: {
				headline: 'Ship Crisp App Store Sets',
				subtitle: 'Pixel-exact exports across every Apple display size.',
				fontColor: '#f8fafc',
				fontWeight: 700
			},
			effects: { shadow: 'dramatic', glow: 38 },
			primaryImage: focus.ref,
			continuity: {
				outgoing: seamRibbon.ref,
				inset: 0
			}
		},
		{
			id: 'slide-2',
			device: 'iphone-6.9',
			background: {
				kind: 'mesh',
				colors: ['#090d16', '#0ea5e9', '#10b981', '#1e1b4b'],
				noise: 16
			},
			frame: 'clay',
			layout: 'text-below',
			typography: {
				headline: 'Seamless Panorama Strips',
				subtitle: 'Zero-drift continuity verified across adjacent edges.',
				fontColor: '#f8fafc',
				fontWeight: 700
			},
			effects: { shadow: 'soft', glow: 28 },
			primaryImage: pulse.ref,
			continuity: {
				incoming: seamRibbon.ref,
				inset: 0
			}
		},
		{
			id: 'slide-3',
			device: 'iphone-6.9',
			background: {
				kind: 'radial',
				colors: ['#fff7ed', '#fed7aa', '#fdba74'],
				noise: 10
			},
			frame: 'none',
			layout: 'split',
			typography: {
				headline: 'One Click Multi-Device ZIP',
				subtitle: 'Deterministic offline builds for iPhone and iPad.',
				fontColor: '#0f172a',
				fontWeight: 800
			},
			effects: { shadow: 'soft', glow: 0 },
			primaryImage: notes.ref,
			continuity: { inset: 0 }
		}
	];

	return {
		composition: {
			version: 1,
			device: 'iphone-6.9',
			continuityMode: 'paired',
			slides
		},
		images: {
			[focus.ref.id]: focus.dataUrl,
			[pulse.ref.id]: pulse.dataUrl,
			[notes.ref.id]: notes.dataUrl,
			[seamRibbon.ref.id]: seamRibbon.dataUrl
		}
	};
}
