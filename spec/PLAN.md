# audio-thumbnail.js — Plan

## Phase 0: Bootstrap
- Create `package.json` (ESM-only) and initial `README.md`.
- Create `src/audio-thumbnail.js` and `src/audio-thumbnail.d.ts`.
- Create `spec/SPEC.md` and `spec/PLAN.md`.

## Phase 1: Sidecar URLs (core behavior)
- Implement candidate derivation from audio URL + (`sidecarNames` x `sidecarExts`).
- Implement validation modes: `head`, `get-range`, `img`, and `auto` fallback.
- Return direct sidecar URLs (no fetch/encode) once validated.
- Implement `results.best` selection.

## Phase 2: Shared plumbing
- Implement timing aggregation (`results.timing`).
- Implement object URL bookkeeping + `cleanupObjectURLs()`.
- Implement canvas pooling + `clearCanvasPool()` for transcodes.

## Phase 3: Embedded MP3
- Add `src/extract/mp3.js`:
  - Parse ID3 header/tag size.
  - Extract APIC/PIC payload.
  - Prefer front cover.
- Wire into main pipeline as `sources: ['sidecar','embedded']`.

## Phase 4: Embedded M4A/MP4
- Add `src/extract/m4a.js`:
  - Box walking to find `covr`.
  - Bounded fetch strategy (head chunk then tail chunk if Range is supported).

## Phase 5: Embedded MKA (EBML attachments)
- Add `src/extract/mka.js`:
  - EBML element walking to `Attachments`.
  - Extract `FileData` and mime.
  - Add fallback for cover video streams (e.g. `V_MJPEG`) when attachments are absent.

## Phase 6: Harness + samples
- Add a simple `src/perf.html` harness to try URLs and show timings.
- Add a few small sample files (optional) for manual testing.

