# Appshot

Local-first App Store screenshot generator built with Svelte 5, SvelteKit, Tailwind CSS v4, and TypeScript. Customize slides, pair panoramic continuity seams across adjacent screenshots, preview at exact App Store aspect ratios, and export pixel-exact PNGs or multi-device ZIP archives offline.

## One-file editor

In `app`, run `npm run portable` after installing the packages. Open **build/Appshot.html** directly. You can copy it onto a computer without Node or a web server. It uses the same Svelte editor, translation tools, PNG renderer, Studio copy and ZIP downloads as the regular build. The server export is available in the web version only.

Try **Review text** to edit a translation, then **Save deck**. Open the resulting file in either editor. A saved deck includes the full source images. Review them before sharing. Opening the offline editor does not load a previous session.

[Vite’s build API](https://vite.dev/guide/api-javascript.html) bundles the page, styles and [dependency notices](https://vite.dev/config/build-options.html#build-license). The four starter pictures are compressed once with [Node’s zlib](https://nodejs.org/api/zlib.html#zlibdeflatesyncbuffer-options) at build time. Starting a session, changing a sample screen and linking a seam reuse them. Existing project images are preserved without recompression.

## Quick Start

Use Node.js 24. `npm ci` stops with `EBADENGINE` on Node 25, because Vitest 5 does not support it. With Homebrew, run `brew install node@24` and put `$(brew --prefix node@24)/bin` first in `PATH`. SvelteKit 3 configuration lives in `app/vite.config.ts`. The lockfile pins both the production renderer (`playwright-core`) and the test runner to 1.66.1. The install does not download browsers.

```bash
cd app
npm ci
npm run dev
```

Open `http://localhost:5173` — edit the built-in synthetic demo deck or load local PNG/JPEG/WebP screenshots, adjust device size, layout, frame style, background, effects, and paired seams, then export.

On phones, the preview stays above the controls. Tablets place it beside them. Use **Slides** to select a screenshot, **Edit** to scroll through its settings, and **Export** to choose PNG or ZIP. The desktop editor keeps both sidebars open.

To run one picture across two neighbouring slides, select the left slide and choose **Use my image across both slides** under Continuity Seam. The image is centred on the join at its own pixel size, so crop it first, for example to 1600 × 600. **Link Slide** adds a sample ribbon instead. **Seam Inset** moves the picture sideways.

**Export PNG** saves the selected slide in single or strip view. ZIP exports capture the whole deck when clicked, so you can keep editing. Cancel stops a local export before download.

Browser exports need no server renderer. For the optional API and end-to-end tests, install Chromium separately or point `APPSHOT_CHROME_PATH` at an existing Chromium executable. In PowerShell, set `$env:APPSHOT_CHROME_PATH` before starting the app. The local renderer also checks the Playwright cache. Run it on loopback.

## Undo and redo

Use **Undo** and **Redo** in the slide list. Outside text fields, Ctrl or Command + Z undoes the last edit. Add Shift to redo. Ctrl + Y also works. While typing, the browser keeps its usual shortcuts.

Undo restores deleted slides, paired seams, uploads, the selected device and translations. Successive inputs on one control within 900 ms combine into a single step. Changing selection alone leaves the history intact.

History stays in this tab. It holds up to 30 edits and counts up to 32 MiB of changed image data URLs across both directions, including both versions of a replaced image. A larger edit clears history. Save a deck before replacing large pictures or switching projects. **Replace deck** and closing the page both clear history. Saved files contain only the current version.

## Review text across devices

In the Edit panel, choose **Review text** beside Typography. The check uses
the renderer’s actual font sizes, wrapping rules and available width for each
slide on both phone sizes and the tablet. It lists any shortened headline or
subtitle with the affected devices. **Edit slide** jumps to the relevant field.
You can still export if you prefer the shorter version. A typed ellipsis alone
does not trigger a warning. Another machine may have different fonts.

To make a second language version without sending images to a translator,

1. Save your original deck. In **Review text**, choose **Save template**.
2. In the UTF-8 JSON file, edit only the two strings inside each `translation`
   object. Keep the slide IDs and `source` intact. Work from the original
   template for each language. A template includes text and IDs, which can
   still be private.
3. Choose **Preview translation** on the original deck and open the edited
   file. Check changed slides and warnings. An outdated source, duplicate ID,
   invalid field or missing slide stops the whole import. A file must fit
   within 192 KiB and each field in a single line of up to 240 UTF-16 units.
4. **Apply translation** updates text only. **Undo translation** is available
   until the next deck edit. Save the new deck under a different name, then
   export the device sizes you want.

Text review and template import work locally. Neither starts a render request
on the server.

## Save and reopen an editable deck

Choose **Slides → Save deck** to download `screenshots.appshot.json`. Use **Open deck** in the same panel after a restart, then confirm **Replace deck**. Cancel or press Escape to keep your current draft. Appshot checks the file and decodes its images before enabling replacement. Edits stay in memory until you save. There is no autosave.

The v1 JSON file contains `format: "appshot"`, `version: 1`, the selected slide index (zero-based `selectedIndex`), the full `composition` and an `images` map keyed by asset ID. This preserves copy, device, layout, effects, linked seams and their positions. The file includes the original image data, which may contain metadata. Keep it private. Opening and saving use local files only.

Files are limited to 65 MiB of UTF-8 JSON and the image and slide budgets below. Use embedded PNG, JPEG or WebP images. Unsupported versions, external paths, extra fields, missing or unreadable assets and inconsistent links leave your current work in place. PNG and ZIP downloads are finished artwork. Keep the editable file for future releases.

### Take an editable copy to Appshot Studio

If you have the Studio v2 editor, choose the display size here, apply any translation and **Save deck** first. Expand **Move a copy to Appshot Studio** in the Slides panel and select **Download Studio copy**. Open `screenshots-studio-v2.appshot.json` in Studio. Set **App name on screenshots**, inspect the headline wrapping and crops on each frame, then save a project file. Use a file backup even if browser storage is available.

This one-way copy starts a new campaign for the current display with editable text, colors, effects and image references. Each paired image becomes two independent art layers with matching crops. Both use the same embedded original, including pixels outside the crops and any metadata. Share the file only with people who can see the source images. Check the stacking order, typography and placement with Studio’s renderer before exporting. Treat the built-in example as a draft.

Studio accepts up to 10 slides, 180 characters per headline and 8,000 pixels per image side. If a paired image misses a slide entirely, adjust the inset so both halves are visible. Keep the v1 deck to continue editing here with the original links and selection.

## Rendering & Export Architecture

- **Single shared renderer (`app/src/lib/render/`)**: Both the live editor preview (`<SlideCanvas>`) and the server export endpoints (`POST /api/render`, `POST /api/render/batch`) run the same deterministic Canvas 2D renderer (`renderSlideToCanvas`) at exact 1:1 App Store pixel dimensions, independent of display `devicePixelRatio`.
- **Pooled headless export (`app/src/lib/server/browser.ts`)**: Reuses a single persistent Chromium headless shell and warm `/render-harness` page across exports instead of launching a browser per slide, with cached `ImageBitmap` decoding and a cached deterministic 128×128 noise tile.
- **Zero-dependency deterministic ZIP (`app/src/lib/export/zip.ts`)**: Exports single-device decks or all App Store device sizes into a CRC-verified, byte-deterministic STORE-mode `.zip` directly in the browser or via `POST /api/render/batch`.
- **Offline-first & SSRF-safe validation (`app/src/lib/render/validate.ts`)**: Only base64 `data:image/(png|jpeg|webp)` inputs are accepted; no external network requests or remote URLs are fetched during rendering.

### Reproducibility and limits

Exact pixel dimensions are independent of display scale. PNG bytes match in the tested configuration when the editor and server use the same headless Chromium build, rendering settings and fonts. Browser versions, GPU settings and installed fonts can change the pixels. For repeatable builds use one pinned Chromium executable and font environment. The renderer composites translucent backgrounds over white and uses the browser’s asynchronous PNG encoder. The tested Chromium shell writes RGB PNGs.

- Up to 20 slides, 240 UTF-16 code units per text field, 16 megapixels and 12 MiB of encoded data per image. The deck budget is 96 megapixels and 64 MiB of encoded images. HTTP bodies are capped at 65 MiB.
- The batch API accepts up to 36 outputs. It returns a streaming ZIP after the first PNG. The first-render timing header covers startup through that first image. Cancelling the response stops subsequent slides. A failure after headers interrupts the stream, so verify that the ZIP is complete before using it.
- The studio sends each required image once in the images map. Keep the legacy blobUrl field empty on image references. Words wider than a line wrap at grapheme boundaries, with an ellipsis when space runs out.

## Device Sizes

| Device | ID | Dimensions |
|--------|----|------------|
| iPhone 6.9" | `iphone-6.9` | 1320 × 2868 |
| iPhone 6.7" | `iphone-6.7` | 1284 × 2778 |
| iPad 13" | `ipad-13` | 2064 × 2752 |

## Scripts (run inside `app/`)

```bash
npm run dev                  # Start dev server
npm run build                # Production build
npm run check                # TypeScript + Svelte type checking
npm run lint                 # Prettier + ESLint
npm run test:unit -- --run   # Unit tests (Vitest)
npm run test:e2e -- --workers=1  # Local Chromium editor and render regression tests
```
