# audio-thumbnail.js (ESM-only)

Generate album art URLs for audio files in the browser.

## Features

- Sidecar discovery (e.g. `cover.jpg`, `folder.jpg`, or `song.jpg` next to `song.mp3`)
- Embedded artwork extraction (MP3 ID3 APIC/PIC, M4A/MP4 covr, MKA attachments or cover video track like `V_MJPEG`)
- Sidecar results return direct URLs (no re-encoding)
- Embedded results can return `blob:` object URLs (default) or `data:` URIs
- Optional validation strategies: `HEAD`, range `GET`, or `<img>` probe

## Usage

```js
import audioThumbnail from 'audio-thumbnail.js';

const results = await audioThumbnail('/audio/sidecar.mp3');
console.log(results.best?.URI);
```

### Configure Sidecar Extensions

By default, sidecar discovery checks only `jpg`/`jpeg`. You can opt into more:

```js
const results = await audioThumbnail('/audio/sidecar.mp3', {
  sidecarExts: ['jpg', 'jpeg', 'png', 'webp']
});
```

## Local testing

This repo includes sample media under `audio/` and a small harness at `src/demo.html`.

```bash
python -m http.server 8000
```

Then open `/src/demo.html` through that server.

## API

Default export:
- `audioThumbnail(url: string, options?: Options): Promise<ArtworkResults>`

Named exports:
- `cleanupObjectURLs(): number`
- `clearCanvasPool(): boolean`
- `getMemoryUsage(): { canvasPoolEntries, activeObjectURLs }`
