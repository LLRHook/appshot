import { computeSlideLayout } from './layout';
import { DEVICES, type DeviceId } from '../model/devices';
import type {
	BackgroundKind,
	Composition,
	FrameStyle,
	ImageRef,
	LayoutId,
	Slide
} from '../model/types';

export const MAX_SLIDES_PER_COMPOSITION = 20;
export const MAX_IMAGE_DATA_URL_BYTES = 12 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 16_000_000;
export const MAX_TOTAL_IMAGE_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_PIXELS = 96_000_000;
export const MAX_TEXT_LENGTH = 240;

const VALID_DEVICES = new Set<DeviceId>(Object.keys(DEVICES) as DeviceId[]);
const VALID_BACKGROUNDS = new Set<BackgroundKind>(['solid', 'linear', 'radial', 'mesh']);
const VALID_FRAMES = new Set<FrameStyle>(['bezel', 'clay', 'wireframe', 'none']);
const VALID_LAYOUTS = new Set<LayoutId>([
	'text-above',
	'text-below',
	'text-left',
	'text-right',
	'centered',
	'split'
]);
const VALID_SHADOWS = new Set(['none', 'soft', 'dramatic']);
const VALID_WEIGHTS = new Set([400, 500, 600, 700, 800]);

const SAFE_COLOR_RE =
	/^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\(\s*\d{1,3}(?:deg)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export interface ValidationSuccess<T> {
	ok: true;
	value: T;
}

export interface ValidationFailure {
	ok: false;
	error: string;
}

export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

export interface RenderRequestPayload {
	composition: Composition;
	slideIndex: number;
	images: Record<string, string>;
}

export interface BatchRenderRequestPayload {
	composition: Composition;
	images: Record<string, string>;
	devices: DeviceId[];
	slideIndices: number[];
}

export function isSafeColor(value: unknown): value is string {
	return typeof value === 'string' && SAFE_COLOR_RE.test(value.trim());
}

export function isSafeImageDataUrl(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	if (value.length === 0 || value.length > MAX_IMAGE_DATA_URL_BYTES) return false;
	return SAFE_DATA_IMAGE_RE.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateImageRef(value: unknown, path: string): ValidationResult<ImageRef> {
	if (!isPlainObject(value)) {
		return { ok: false, error: `${path} must be an object` };
	}
	if (typeof value.id !== 'string' || value.id.trim().length === 0 || value.id.length > 128) {
		return { ok: false, error: `${path}.id must be a non-empty string` };
	}
	if (typeof value.blobUrl !== 'string' || value.blobUrl.length > MAX_IMAGE_DATA_URL_BYTES) {
		return { ok: false, error: `${path}.blobUrl must be a string` };
	}
	if (
		typeof value.naturalWidth !== 'number' ||
		!Number.isInteger(value.naturalWidth) ||
		value.naturalWidth <= 0 ||
		value.naturalWidth > 16384
	) {
		return { ok: false, error: `${path}.naturalWidth must be a positive finite number` };
	}
	if (
		typeof value.naturalHeight !== 'number' ||
		!Number.isInteger(value.naturalHeight) ||
		value.naturalHeight <= 0 ||
		value.naturalHeight > 16384
	) {
		return { ok: false, error: `${path}.naturalHeight must be a positive finite number` };
	}
	return {
		ok: true,
		value: {
			id: value.id,
			blobUrl: '',
			naturalWidth: Math.round(value.naturalWidth),
			naturalHeight: Math.round(value.naturalHeight)
		}
	};
}

function validateSlide(value: unknown, index: number): ValidationResult<Slide> {
	const prefix = `slides[${index}]`;
	if (!isPlainObject(value)) {
		return { ok: false, error: `${prefix} must be an object` };
	}
	if (typeof value.id !== 'string' || value.id.trim().length === 0 || value.id.length > 128) {
		return { ok: false, error: `${prefix}.id must be a non-empty string` };
	}
	if (typeof value.device !== 'string' || !VALID_DEVICES.has(value.device as DeviceId)) {
		return { ok: false, error: `${prefix}.device is invalid` };
	}
	if (typeof value.frame !== 'string' || !VALID_FRAMES.has(value.frame as FrameStyle)) {
		return { ok: false, error: `${prefix}.frame is invalid` };
	}
	if (typeof value.layout !== 'string' || !VALID_LAYOUTS.has(value.layout as LayoutId)) {
		return { ok: false, error: `${prefix}.layout is invalid` };
	}

	if (!isPlainObject(value.background)) {
		return { ok: false, error: `${prefix}.background must be an object` };
	}
	const bg = value.background;
	if (typeof bg.kind !== 'string' || !VALID_BACKGROUNDS.has(bg.kind as BackgroundKind)) {
		return { ok: false, error: `${prefix}.background.kind is invalid` };
	}
	if (!Array.isArray(bg.colors) || bg.colors.length === 0 || bg.colors.length > 6) {
		return { ok: false, error: `${prefix}.background.colors must have 1 to 6 colors` };
	}
	for (let i = 0; i < bg.colors.length; i++) {
		if (!isSafeColor(bg.colors[i])) {
			return { ok: false, error: `${prefix}.background.colors[${i}] is not a valid color` };
		}
	}
	if (bg.angle !== undefined && (typeof bg.angle !== 'number' || !Number.isFinite(bg.angle))) {
		return { ok: false, error: `${prefix}.background.angle must be finite` };
	}
	if (
		bg.noise !== undefined &&
		(typeof bg.noise !== 'number' || !Number.isFinite(bg.noise) || bg.noise < 0 || bg.noise > 100)
	) {
		return { ok: false, error: `${prefix}.background.noise must be between 0 and 100` };
	}

	if (!isPlainObject(value.typography)) {
		return { ok: false, error: `${prefix}.typography must be an object` };
	}
	const typo = value.typography;
	if (typeof typo.headline !== 'string' || typo.headline.length > MAX_TEXT_LENGTH) {
		return { ok: false, error: `${prefix}.typography.headline is invalid` };
	}
	if (
		typo.subtitle !== undefined &&
		(typeof typo.subtitle !== 'string' || typo.subtitle.length > MAX_TEXT_LENGTH)
	) {
		return { ok: false, error: `${prefix}.typography.subtitle is invalid` };
	}
	if (!isSafeColor(typo.fontColor)) {
		return { ok: false, error: `${prefix}.typography.fontColor is not a valid color` };
	}
	if (typeof typo.fontWeight !== 'number' || !VALID_WEIGHTS.has(typo.fontWeight)) {
		return { ok: false, error: `${prefix}.typography.fontWeight must be 400..800` };
	}

	if (!isPlainObject(value.effects)) {
		return { ok: false, error: `${prefix}.effects must be an object` };
	}
	const fx = value.effects;
	if (typeof fx.shadow !== 'string' || !VALID_SHADOWS.has(fx.shadow)) {
		return { ok: false, error: `${prefix}.effects.shadow is invalid` };
	}
	if (typeof fx.glow !== 'number' || !Number.isFinite(fx.glow) || fx.glow < 0 || fx.glow > 100) {
		return { ok: false, error: `${prefix}.effects.glow must be between 0 and 100` };
	}

	let primaryImage: ImageRef | undefined;
	if (value.primaryImage !== undefined) {
		const res = validateImageRef(value.primaryImage, `${prefix}.primaryImage`);
		if (!res.ok) return res;
		primaryImage = res.value;
	}

	if (!isPlainObject(value.continuity)) {
		return { ok: false, error: `${prefix}.continuity must be an object` };
	}
	const cont = value.continuity;
	if (
		typeof cont.inset !== 'number' ||
		!Number.isFinite(cont.inset) ||
		Math.abs(cont.inset) > 4096
	) {
		return { ok: false, error: `${prefix}.continuity.inset must be finite within [-4096, 4096]` };
	}
	let incoming: ImageRef | undefined;
	if (cont.incoming !== undefined) {
		const res = validateImageRef(cont.incoming, `${prefix}.continuity.incoming`);
		if (!res.ok) return res;
		incoming = res.value;
	}
	let outgoing: ImageRef | undefined;
	if (cont.outgoing !== undefined) {
		const res = validateImageRef(cont.outgoing, `${prefix}.continuity.outgoing`);
		if (!res.ok) return res;
		outgoing = res.value;
	}

	return {
		ok: true,
		value: {
			id: value.id,
			device: value.device as DeviceId,
			background: {
				kind: bg.kind as BackgroundKind,
				colors: bg.colors.map((c) => (c as string).trim()),
				angle: bg.angle as number | undefined,
				noise: bg.noise as number | undefined
			},
			frame: value.frame as FrameStyle,
			layout: value.layout as LayoutId,
			typography: {
				headline: typo.headline,
				subtitle: typo.subtitle as string | undefined,
				fontColor: typo.fontColor.trim(),
				fontWeight: typo.fontWeight as 400 | 500 | 600 | 700 | 800
			},
			effects: {
				shadow: fx.shadow as 'none' | 'soft' | 'dramatic',
				glow: fx.glow
			},
			primaryImage,
			continuity: {
				incoming,
				outgoing,
				inset: Math.round(cont.inset)
			}
		}
	};
}

export function validateComposition(value: unknown): ValidationResult<Composition> {
	if (!isPlainObject(value)) {
		return { ok: false, error: 'composition must be an object' };
	}
	if (value.version !== 1) {
		return { ok: false, error: 'composition.version must be 1' };
	}
	if (typeof value.device !== 'string' || !VALID_DEVICES.has(value.device as DeviceId)) {
		return { ok: false, error: 'composition.device is invalid' };
	}
	if (value.continuityMode !== 'none' && value.continuityMode !== 'paired') {
		return { ok: false, error: 'composition.continuityMode must be "none" or "paired"' };
	}
	if (
		!Array.isArray(value.slides) ||
		value.slides.length === 0 ||
		value.slides.length > MAX_SLIDES_PER_COMPOSITION
	) {
		return {
			ok: false,
			error: `composition.slides must contain between 1 and ${MAX_SLIDES_PER_COMPOSITION} slides`
		};
	}
	const slides: Slide[] = [];
	const dimensions = new Map<string, number>();
	let totalPixels = 0;
	for (let i = 0; i < value.slides.length; i++) {
		const res = validateSlide(value.slides[i], i);
		if (!res.ok) return res;
		const slide = res.value;
		if (slides.some((other) => other.id === slide.id))
			return { ok: false, error: 'Duplicate slide ID' };
		for (const ref of [slide.primaryImage, slide.continuity.incoming, slide.continuity.outgoing]) {
			if (!ref) continue;
			const pixels = ref.naturalWidth * ref.naturalHeight;
			if (pixels > MAX_IMAGE_PIXELS) return { ok: false, error: 'Image exceeds 16 megapixels' };
			if (!dimensions.has(ref.id)) totalPixels += pixels;
			else if (dimensions.get(ref.id) !== pixels)
				return { ok: false, error: 'Conflicting image dimensions' };
			dimensions.set(ref.id, pixels);
		}
		if (totalPixels > MAX_TOTAL_PIXELS) return { ok: false, error: 'Deck exceeds 96 megapixels' };
		slides.push(slide);
	}
	return {
		ok: true,
		value: {
			version: 1,
			device: value.device as DeviceId,
			continuityMode: value.continuityMode,
			slides
		}
	};
}

export function validateImagesMap(value: unknown): ValidationResult<Record<string, string>> {
	if (value === undefined) {
		return { ok: true, value: {} };
	}
	if (!isPlainObject(value)) {
		return { ok: false, error: 'images must be an object mapping imageId to data URL' };
	}
	const keys = Object.keys(value);
	if (keys.length > MAX_SLIDES_PER_COMPOSITION * 3) {
		return { ok: false, error: 'too many images in request payload' };
	}
	const result: Record<string, string> = Object.create(null);
	let totalBytes = 0;
	for (const key of keys) {
		if (key.trim().length === 0 || key.length > 128) {
			return { ok: false, error: `invalid image key "${key}"` };
		}
		const url = value[key];
		if (!isSafeImageDataUrl(url)) {
			return {
				ok: false,
				error: `images["${key}"] must be a base64 data:image/(png|jpeg|webp) URL`
			};
		}
		totalBytes += url.length;
		if (totalBytes > MAX_TOTAL_IMAGE_BYTES)
			return { ok: false, error: 'Images exceed 64 MiB encoded' };
		result[key] = url;
	}
	return { ok: true, value: result };
}

/** Keep seam geometry on adjacent slides, but only transfer pixels used by the selected render. */
export function selectImages(
	composition: Composition,
	images: Record<string, string>,
	indices = composition.slides.map((_, i) => i)
): Record<string, string> {
	const selected: Record<string, string> = Object.create(null);
	for (const index of indices) {
		const primary = composition.slides[index].primaryImage;
		const ids = computeSlideLayout(composition, index).seams.map((layer) => layer.imageId);
		if (primary) ids.push(primary.id);
		for (const id of ids) selected[id] = images[id];
	}
	return selected;
}

export function validateRenderRequest(body: unknown): ValidationResult<RenderRequestPayload> {
	if (!isPlainObject(body)) {
		return { ok: false, error: 'request body must be a JSON object' };
	}
	const compRes = validateComposition(body.composition);
	if (!compRes.ok) return compRes;

	if (
		typeof body.slideIndex !== 'number' ||
		!Number.isInteger(body.slideIndex) ||
		body.slideIndex < 0 ||
		body.slideIndex >= compRes.value.slides.length
	) {
		return {
			ok: false,
			error: `slideIndex must be an integer in [0, ${compRes.value.slides.length - 1}]`
		};
	}

	const imgRes = validateImagesMap(body.images);
	if (!imgRes.ok) return imgRes;
	const selected = selectImages(compRes.value, imgRes.value, [body.slideIndex]);
	if (Object.values(selected).some((src) => !src))
		return { ok: false, error: 'Missing screenshot or seam image' };

	return {
		ok: true,
		value: {
			composition: compRes.value,
			slideIndex: body.slideIndex,
			images: selected
		}
	};
}

export function validateBatchRenderRequest(
	body: unknown
): ValidationResult<BatchRenderRequestPayload> {
	if (!isPlainObject(body)) {
		return { ok: false, error: 'request body must be a JSON object' };
	}
	const compRes = validateComposition(body.composition);
	if (!compRes.ok) return compRes;

	const imgRes = validateImagesMap(body.images);
	if (!imgRes.ok) return imgRes;

	let devices: DeviceId[];
	if (body.devices === undefined) {
		devices = [compRes.value.device];
	} else if (Array.isArray(body.devices) && body.devices.length > 0 && body.devices.length <= 6) {
		devices = [];
		for (const d of body.devices) {
			if (typeof d !== 'string' || !VALID_DEVICES.has(d as DeviceId)) {
				return { ok: false, error: `invalid device "${String(d)}"` };
			}
			if (!devices.includes(d as DeviceId)) devices.push(d as DeviceId);
		}
	} else {
		return { ok: false, error: 'devices must be a non-empty array of valid DeviceId values' };
	}

	let slideIndices: number[];
	if (body.slideIndices === undefined) {
		slideIndices = compRes.value.slides.map((_, i) => i);
	} else if (
		Array.isArray(body.slideIndices) &&
		body.slideIndices.length > 0 &&
		body.slideIndices.length <= MAX_SLIDES_PER_COMPOSITION
	) {
		slideIndices = [];
		for (const idx of body.slideIndices) {
			if (
				typeof idx !== 'number' ||
				!Number.isInteger(idx) ||
				idx < 0 ||
				idx >= compRes.value.slides.length
			) {
				return { ok: false, error: `invalid slideIndex "${String(idx)}"` };
			}
			if (!slideIndices.includes(idx)) slideIndices.push(idx);
		}
	} else {
		return { ok: false, error: 'slideIndices must be a non-empty array of slide indices' };
	}

	for (const device of devices) {
		const selected = selectImages(
			adaptCompositionToDevice(compRes.value, device),
			imgRes.value,
			slideIndices
		);
		if (Object.values(selected).some((src) => !src))
			return { ok: false, error: 'Missing screenshot or seam image' };
	}
	if (devices.length * slideIndices.length > 36) {
		return { ok: false, error: 'batch export exceeds maximum of 36 rendered images per request' };
	}

	return {
		ok: true,
		value: {
			composition: compRes.value,
			images: imgRes.value,
			devices,
			slideIndices
		}
	};
}

/**
 * Adapts a composition cleanly to a target App Store device size while scaling
 * continuity insets proportionally so paired seams stay consistent across sizes.
 */
export function adaptCompositionToDevice(
	composition: Composition,
	targetDevice: DeviceId
): Composition {
	const targetSize = DEVICES[targetDevice];
	return {
		...composition,
		device: targetDevice,
		slides: composition.slides.map((slide) => {
			const sourceSize = DEVICES[slide.device];
			const widthRatio = targetSize.width / sourceSize.width;
			const scaledInset = Math.round(slide.continuity.inset * widthRatio);
			return {
				...slide,
				device: targetDevice,
				continuity: {
					...slide.continuity,
					inset: scaledInset
				}
			};
		})
	};
}
