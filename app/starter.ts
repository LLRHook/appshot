import { deflateSync } from 'node:zlib';
import { generateDemoArtwork } from './src/lib/render/synthetic.ts';

// Generate the four fixtures once at build time. No Node compression library,
// pixel loops or raw scanlines are needed when opening the editor.
export function editorDefines(portable: boolean) {
	const art = generateDemoArtwork((rows) => deflateSync(rows, { level: 9 }));
	return {
		__APPSHOT_ART__: JSON.stringify(art),
		__APPSHOT_PORTABLE__: JSON.stringify(portable)
	};
}
