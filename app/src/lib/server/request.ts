import { error } from '@sveltejs/kit';
import { MAX_TOTAL_IMAGE_BYTES } from '../render/validate';

// Allow room for slide metadata. Enforce the same bound on chunked bodies.
const limit = MAX_TOTAL_IMAGE_BYTES + 1024 * 1024;

export async function readRenderRequest(request: Request): Promise<unknown> {
	if (Number(request.headers.get('content-length')) > limit) error(413, 'Render request too large');
	const reader = request.body?.getReader();
	if (!reader) error(400, 'Empty render request');
	const decoder = new TextDecoder();
	let size = 0;
	let text = '';
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > limit) {
				void reader.cancel().catch(() => undefined);
				error(413, 'Render request too large');
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
	try {
		return JSON.parse(text + decoder.decode());
	} catch {
		error(400, 'Invalid JSON request body');
	}
}
