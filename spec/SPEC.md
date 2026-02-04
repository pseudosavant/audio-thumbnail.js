# audio-thumbnail.js (ESM-only) — Spec (Draft)

## Goal
Generate album-art thumbnails for an audio URL in the browser.

Album art sources:
- Sidecar image in the same URL path “folder” as the audio file (common cover filenames)
- Embedded artwork inside the media container (MP3 ID3 APIC/PIC, M4A/MP4 covr, MKA attachments or embedded cover video track such as `V_MJPEG`)

Primary output: URLs you can use directly in your app (`<img src>`), with optional generation of `blob:`/`data:` URLs when artwork must be materialized (embedded, or when resizing/transcoding is requested).

## Non-Goals (v0)
- Node support
- Directory listing / crawling
- Perfect coverage of all tag/container edge cases

## Runtime
- Browser, ESM-only.
- Same-origin or CORS is required for any operation that reads bytes via `fetch()` (embedded extraction, resizing/transcoding).
- Sidecar URLs can often be validated/used via `<img>` without CORS (but hotlink protection can still block).

## Primary API
Default export:
- `audioThumbnail(url: string, options?: Options): Promise<ArtworkResults>`

Named exports:
- `cleanupObjectURLs(): number`
- `clearCanvasPool(): boolean`
- `getMemoryUsage(): { canvasPoolEntries, activeObjectURLs }`

(v0: caching/localStorage can be added later; keep API surface small initially.)

## Results
`ArtworkResults` is an Array of `ArtworkResult`.
Additionally, the returned array has non-enumerable properties:
- `results.best: ArtworkResult | null`
- `results.timing: TimingSummary`

`ArtworkResult`:
- `URI: string` (either a direct sidecar URL, a `blob:` URL, or a `data:` URI)
- `source: 'sidecar' | 'embedded'`
- `container?: 'mp3' | 'm4a' | 'mka'` (present for embedded)
- `kind: 'front' | 'other'` (v0)
- `inputMime?: string`
- `outputMime?: { type: string, quality?: number }` (only when transcoded)
- `width?: number`
- `height?: number`
- `sizeKB?: number` (only meaningful for `data:`)
- `timing?: { fetchMs?: number, decodeMs?: number, encodeMs?: number, totalMs?: number }`

`TimingSummary`:
- `{ totalMs, fetchMsTotal, decodeMsTotal, encodeMsTotal }`

## Options
### Source selection
- `sources: Array<'sidecar' | 'embedded'>` (default `['sidecar','embedded']`)
- `sourceStrategy: 'prefer-sidecar' | 'race' | 'all'` (default `'race'`)
  - `prefer-sidecar`: fully try sidecars first; only then attempt embedded extraction.
  - `race`: start sidecar and embedded work concurrently and return the first successful result.
  - `all`: validate sidecars and attempt embedded extraction; return all successful results.
  - Cancellation: when `race` returns, the losing strategy is aborted via `AbortController` for `fetch()`-based work. `<img>` probes are best-effort and may still complete.

### Sidecar options
- `sidecarNames: string[]` default:
  - `['folder','cover','albumart','front','album','default','thumb','artwork','thumbnail']`
- `sidecarExts: string[]` default:
  - `['jpg','jpeg']`
- `sidecarCache: boolean` (default `true`)
  - Cache per-URL hit/miss results for sidecar validation in `sessionStorage` to avoid re-checking the same folder-level candidates for every track.
- `sidecarCacheKeyPrefix: string` (default `'audio-thumbnail.js'`)
- `resolveSidecarURL: (audioURL: URL, candidateFilename: string) => string | URL`
  - default derives “same folder” from the audio URL’s path.

Sidecar validation:
- `sidecarValidate: 'none' | 'head' | 'get-range' | 'img' | 'auto'` (default `'auto'`)

Sidecar concurrency:
- `sidecarConcurrency: number` (default `6`)
  - Maximum number of sidecar candidates to validate in parallel.
  - Note: parallel validation may leave some in-flight requests running even after a valid result is found (best-effort early exit).

Validation semantics:
- `none`: do not validate; return ordered candidates.
- `head`: validate existence with `fetch(HEAD)`.
- `get-range`: validate existence with `fetch(GET)` and `Range: bytes=0-0`, aborting immediately after headers.
- `img`: validate via `new Image()` only (no `fetch()`), resolving once `onload` fires.
- `auto`: try `head`, then `get-range`, then `img`.

Notes:
- `head`/`get-range` require CORS for cross-origin validation.
- `img` does not require CORS, but may be blocked by hotlink protection.

Sidecar basename behavior:
- `sidecarIncludeBasename: boolean` (default `true`)
  - If true, also try candidates derived from the audio file name, e.g. `song.mp3` -> `song.jpg|jpeg` (based on `sidecarExts`).
  - Default ordering is “common names first” (cover/folder/front/etc), then basename-derived candidates.

### Embedded options
- `maxBytes: number` (default `1_000_000`) total bytes we’re willing to fetch while attempting embedded extraction.
- `preferPicture: 'front' | 'any'` (default `'front'`)

### Output options (when materializing artwork)
These apply when the library must create a URL (`blob:`/`data:`), i.e. embedded artwork or resizing/transcoding.

- `output: {
    type: 'objectURL' | 'dataURI',
    mime?: { type: 'image/jpeg' | 'image/png' | 'image/webp', quality?: number },
    size?: number
  }`

Defaults:
- `output.type: 'objectURL'`
- `output.mime: { type: 'image/jpeg', quality: 0.8 }`
- `output.size: undefined` (no resize)

Rules:
- Sidecar results always return direct URLs.
- Embedded results:
  - If `output.size` or `output.mime` is set, decode and transcode via canvas.
  - Otherwise, wrap bytes in `Blob` and return `objectURL` (or `dataURI` if requested).

### Fetch
- `fetch: typeof globalThis.fetch` (default `globalThis.fetch`)
- `timeoutMs: number` (default `15000`)
- `signal?: AbortSignal` (optional) aborts in-flight network work (sidecar validation and embedded extraction).

## Container Extractors
Each container type is implemented in its own module that returns extracted image candidates.

- `src/extract/mp3.js`: ID3v2 `APIC` (v2.3/v2.4) and `PIC` (v2.2)
- `src/extract/m4a.js`: MP4/M4A `covr` (best-effort)
- `src/extract/mka.js`: MKA EBML attachments (best-effort)
- (v0) Matroska fallback: if no attachments are present, attempt to extract a cover image from a `V_MJPEG` cover video stream (heuristic scan for a JPEG bitstream).

Each extractor should expose something like:
- `extractEmbeddedArtwork(url, { fetch, timeoutMs, maxBytes, preferPicture, onTiming }): Promise<EmbeddedArtwork[]>`

Where `EmbeddedArtwork` includes:
- `bytes: Uint8Array`
- `mime: string`
- `kind: 'front'|'other'`

## Error behavior
- If all sources fail, reject with an Error (include a short summary of which strategies were attempted).

