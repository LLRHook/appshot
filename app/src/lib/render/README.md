# render/

Single deterministic composition renderer shared by the live editor preview and server-side `/api/render` PNG export.

## Modules

- `validate.ts`: strict schema and offline-safe `data:image/*` payload validation plus `adaptCompositionToDevice`.
- `layout.ts`: pure integer-pixel geometry, device frame scaling, cover-fit crop math, deterministic text wrapping, and seam layer placement via `#lib/stitch/seam`.
- `noise.ts`: seeded Mulberry32 PRNG and bounded LRU 128×128 tileable grain cache.
- `png.ts`: zero-dependency PNG header/CRC-32 validator and deterministic RGBA-to-PNG encoder.
- `draw.ts`: shared Canvas 2D renderer (`renderSlideToCanvas`) and bounded `ImageDecodeCache` used identically by `<SlideCanvas>` and `/render-harness` (`/api/render`).
- `synthetic.ts`: deterministic offline synthetic app screenshot and seam calibration generators.

## Contract

Both preview and export call `renderSlideToCanvas` at the selected device’s physical pixel dimensions. Rendering decodes images before changing a canvas and skips superseded work. The cache shares pending decodes and releases unused entries over 24 images or 24 megapixels. Active renders may temporarily exceed those limits.

Client downloads and the loopback server both encode an opaque canvas using `toBlob`. The same-engine tests compare SHA-256 hashes with matching Chromium builds and fonts. Other browser builds, graphics settings or font environments can produce different bytes. Pin those inputs when comparing output. The tested Chromium encoder produces RGB PNGs. The synchronous `toDataURL` encoder can add an alpha channel.

A ZIP uses one immutable composition and image snapshot. The server streams each completed PNG and retains the directory records until the end. A disconnected reader stops further scheduling. Treat a truncated stream as a failed export.
