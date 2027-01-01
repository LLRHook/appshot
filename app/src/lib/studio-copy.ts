import { validateDeck, type Draft } from './deck';
import { DEVICES } from './model/devices';
import { computeSlideLayout, type SeamLayer } from './render/layout';

interface StudioAsset {
	id: string;
	mime: string;
	byteLength: number;
	naturalWidth: number;
	naturalHeight: number;
	url: string;
	provenance: { tool: string; synthetic?: true };
}

// Studio stores editable art layers rather than the deck's adjacent-image
// links. Both crops reference the original asset, including any hidden pixels.
function art(layer: SeamLayer, width: number, height: number) {
	const x = Math.max(0, layer.x);
	const y = Math.max(0, layer.y);
	const crop = {
		x: x - layer.x,
		y: y - layer.y,
		width: Math.min(width, layer.x + layer.width) - x,
		height: Math.min(height, layer.y + layer.height) - y
	};
	if (crop.width <= 0 || crop.height <= 0) {
		throw new Error('Part of a paired image is off the slide. Adjust the inset before copying.');
	}
	return {
		id: 'seam-' + layer.direction,
		kind: 'art',
		image: layer.imageId,
		x,
		y,
		crop,
		scale: 1,
		sampling: 'pixelated'
	};
}

/** A one-way editable draft. The native v1 deck stays the lossless save format. */
export function saveStudioCopy(draft: Draft): Blob {
	const { draft: checked, refs } = validateDeck({ ...draft, format: 'appshot', version: 1 });
	const { composition, images } = checked;
	const { device, slides } = composition;
	if (slides.length > 10)
		throw new Error('Studio accepts up to 10 slides. Save the full deck before splitting it.');
	const { width, height } = DEVICES[device];
	const frames = slides.map((slide, index) => {
		const { background, typography, effects, primaryImage, continuity } = slide;
		if (typography.headline.length > 180) {
			throw new Error(`Shorten the headline on slide ${index + 1} to 180 characters for Studio.`);
		}
		const { seams } = computeSlideLayout(composition, index);
		if (seams.length !== Number(!!continuity.incoming) + Number(!!continuity.outgoing)) {
			throw new Error(`Check the paired image on slide ${index + 1}.`);
		}
		const variant = {
			...(primaryImage && { source: { asset: primaryImage.id } }),
			...(seams.length && { layers: seams.map((layer) => art(layer, width, height)) })
		};
		return {
			id: slide.id,
			frame: slide.frame,
			layout: slide.layout,
			typography,
			background: {
				...background,

				...(background.noise !== undefined && { noise: background.noise / 100 })
			},
			effects: { ...effects, glow: effects.glow / 100 },
			...(primaryImage || seams.length ? { variants: { [device]: variant } } : {})
		};
	});

	// Each original appears once per ID. Avoid building a second full-sized
	// JSON string for image-heavy decks. No current selection or autosave ID.
	const header = {
		version: 2,
		name: 'Imported screenshots',
		style: 'cobalt',
		accent: '#1e3a8a',
		targets: [device],
		continuityMode: 'none',
		slides: frames
	};
	const parts = [JSON.stringify(header).slice(0, -1) + ',"assets":{'];
	for (const [id, ref] of refs) {
		const { naturalWidth, naturalHeight } = ref;
		if (Math.max(naturalWidth, naturalHeight) > 8000) {
			throw new Error('Studio accepts images up to 8000 pixels on each side.');
		}
		const url = images[id];
		const comma = url.indexOf(',');
		const padding = url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0;
		const asset: StudioAsset = {
			id,
			mime: url.slice(5, url.indexOf(';')),
			byteLength: ((url.length - comma - 1) / 4) * 3 - padding,
			naturalWidth,
			naturalHeight,
			url,
			provenance: { tool: 'Appshot deck', ...(id.startsWith('synthetic-') && { synthetic: true }) }
		};
		parts.push((parts.length > 1 ? ',' : '') + JSON.stringify(id) + ':', JSON.stringify(asset));
	}
	parts.push('}}');
	return new Blob(parts, { type: 'application/json' });
}
