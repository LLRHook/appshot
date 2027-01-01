import { readRenderRequest } from '#lib/server/request.js';
import type { RequestHandler } from '@sveltejs/kit';
import { ZipWriter, pngFilename } from '#lib/export/index.js';
import { adaptCompositionToDevice, validateBatchRenderRequest } from '#lib/render/index.js';
import { getRenderPool } from '#lib/server/browser.js';

export const POST: RequestHandler = async ({ request, url }) => {
	const body = await readRenderRequest(request);
	const validated = validateBatchRenderRequest(body);
	if (!validated.ok) {
		return Response.json({ error: validated.error }, { status: 400 });
	}

	try {
		const t0 = performance.now();
		const pool = getRenderPool();
		const { composition, images, devices, slideIndices } = validated.value;
		const jobs = devices.flatMap((device) => {
			const adapted = adaptCompositionToDevice(composition, device);
			return slideIndices.map((index) => ({
				adapted,
				index,
				name: pngFilename(adapted.slides[index].id, index, device, devices.length > 1)
			}));
		});
		const cancel = new AbortController();
		const signal = AbortSignal.any([request.signal, cancel.signal]);
		const writer = new ZipWriter();
		const render = (job: (typeof jobs)[number]) =>
			pool.renderSlide(url.origin, job.adapted, job.index, images, signal);
		// Render the first entry before committing the HTTP status. Later entries
		// follow downstream demand so disconnects also stop work after body upload.
		let first: Awaited<ReturnType<typeof render>> | undefined = await render(jobs[0]);
		const headers = {
			'Content-Type': 'application/zip',
			'Content-Disposition': 'attachment; filename="appshot-export.zip"',
			'Cache-Control': 'no-store',
			'X-Appshot-Slide-Count': String(jobs.length),
			'X-Appshot-First-Render-Ms': String(Math.round(performance.now() - t0)),
			'X-Appshot-Browser-Launches': String(first.browserLaunches),
			'X-Appshot-Page-Navigations': String(first.pageNavigations)
		};
		let index = 0;
		const stream = new ReadableStream(
			{
				async pull(controller) {
					signal.throwIfAborted();
					const job = jobs[index++];
					const { pngBytes } = first ?? (await render(job));
					first = undefined;
					signal.throwIfAborted();
					controller.enqueue(writer.add({ name: job.name, data: pngBytes }));
					controller.enqueue(pngBytes);
					if (index === jobs.length) {
						controller.enqueue(writer.finish());
						controller.close();
					}
				},
				cancel() {
					cancel.abort();
				}
			},
			{ highWaterMark: 0 }
		);
		return new Response(stream, { headers });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Batch render failed';
		return Response.json({ error: message }, { status: 500 });
	}
};
