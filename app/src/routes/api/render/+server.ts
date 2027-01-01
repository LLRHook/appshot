import { readRenderRequest } from '#lib/server/request.js';
import type { RequestHandler } from '@sveltejs/kit';
import { DEVICES } from '#lib/model/index.js';
import { validateRenderRequest } from '#lib/render/index.js';
import { getRenderPool } from '#lib/server/browser.js';

export const GET: RequestHandler = () => {
	const pool = getRenderPool();
	return Response.json({
		ok: true,
		devices: Object.values(DEVICES),
		pool: pool.getStats()
	});
};

export const POST: RequestHandler = async ({ request, url }) => {
	const body = await readRenderRequest(request);
	const validated = validateRenderRequest(body);
	if (!validated.ok) {
		return Response.json({ error: validated.error }, { status: 400 });
	}

	try {
		const pool = getRenderPool();
		const { composition, slideIndex, images } = validated.value;
		const result = await pool.renderSlide(
			url.origin,
			composition,
			slideIndex,
			images,
			request.signal
		);
		const payload = new Uint8Array(result.pngBytes.length);
		payload.set(result.pngBytes);

		return new Response(payload, {
			status: 200,
			headers: {
				'Content-Type': 'image/png',
				'Cache-Control': 'no-store',
				'X-Appshot-Width': String(result.width),
				'X-Appshot-Height': String(result.height),
				'X-Appshot-Render-Ms': String(result.renderMs),
				'X-Appshot-Browser-Launches': String(result.browserLaunches),
				'X-Appshot-Page-Navigations': String(result.pageNavigations)
			}
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Render failed';
		return Response.json({ error: message }, { status: 500 });
	}
};
