import type { Slide } from '../model/types';
import { DEVICES } from '../model/devices';

export interface SeamAnchors {
	slideIndex: number;
	imageId: string;
	leftSlideId: string;
	rightSlideId: string;
	imageWidth: number;
	imageHeight: number;
	y: number;
	leftX: number;
	rightX: number;
	inset: number;
}

export interface SeamValidation {
	valid: boolean;
	reason?: string;
}

const named = (s: string) => typeof s === 'string' && s.trim().length > 0;
const dimension = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 16384;

/**
 * A seam spans the boundary between slide N and slide N+1. The shared image is
 * placed so half of it sits on slide N (against the right edge) and half on
 * slide N+1 (against the left edge); concatenating the exports reproduces one
 * unbroken image. `inset` shifts the image along the horizontal axis on both
 * sides by the same amount, preserving the continuity invariant.
 */
export function computeSeamGeometry(
	left: Slide,
	right: Slide,
	slideIndex: number
): SeamAnchors | null {
	if (
		!Number.isSafeInteger(slideIndex) ||
		slideIndex < 0 ||
		!named(left.id) ||
		!named(right.id) ||
		left.id === right.id ||
		left.device !== right.device ||
		!Object.hasOwn(DEVICES, left.device)
	)
		return null;

	const out = left.continuity?.outgoing;
	const incoming = right.continuity?.incoming;
	if (!out || !incoming || !named(out.id) || out.id !== incoming.id) return null;
	// Saved decks and the server renderer resolve images by ID. Both references
	// then carry the same empty URL. Two different live URLs cannot be paired.
	if (
		out.blobUrl !== incoming.blobUrl ||
		(out.blobUrl !== '' && !named(out.blobUrl)) ||
		out.naturalWidth !== incoming.naturalWidth ||
		out.naturalHeight !== incoming.naturalHeight ||
		!dimension(out.naturalWidth) ||
		!dimension(out.naturalHeight)
	)
		return null;
	const { inset } = left.continuity;
	if (!Number.isFinite(inset) || inset !== right.continuity.inset) return null;
	const { width, height } = DEVICES[left.device];
	const leftX = width - Math.floor(out.naturalWidth / 2) + inset;
	return {
		slideIndex,
		imageId: out.id,
		leftSlideId: left.id,
		rightSlideId: right.id,
		imageWidth: out.naturalWidth,
		imageHeight: out.naturalHeight,
		y: Math.round((height - out.naturalHeight) / 2),
		leftX,
		rightX: leftX - width,
		inset
	};
}

/** Check previously captured geometry again after a reorder, resize or replacement. */
export function validateSeamIntegrity(
	anchors: SeamAnchors | null,
	left: Slide,
	right: Slide
): SeamValidation {
	const current = anchors && computeSeamGeometry(left, right, anchors.slideIndex);
	if (!current || !anchors)
		return { valid: false, reason: 'Check the shared image and display size.' };
	for (const key of Object.keys(current) as (keyof SeamAnchors)[]) {
		if (anchors[key] !== current[key])
			return { valid: false, reason: 'The seam placement has changed.' };
	}
	return { valid: true };
}

export function collectSeams(slides: Slide[]): SeamAnchors[] {
	const seams: SeamAnchors[] = [];
	for (let i = 0; i < slides.length - 1; i++) {
		const anchors = computeSeamGeometry(slides[i], slides[i + 1], i);
		if (anchors) seams.push(anchors);
	}
	return seams;
}
