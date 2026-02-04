export type ArtworkSource = 'sidecar' | 'embedded';
export type SidecarValidateMode = 'none' | 'head' | 'get-range' | 'img' | 'auto';
export type OutputType = 'objectURL' | 'dataURI';
export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface MimeOptions {
  type: ImageMime;
  quality?: number;
}

export interface OutputOptions {
  type?: OutputType;
  mime?: MimeOptions;
  size?: number;
}

export interface EmbeddedOptions {
  maxBytes?: number;
  preferPicture?: 'front' | 'any';
}

export interface Options {
  sources?: ArtworkSource[];
  sourceStrategy?: 'prefer-sidecar' | 'race' | 'all';

  sidecarNames?: string[];
  sidecarExts?: string[];
  sidecarIncludeBasename?: boolean;
  sidecarValidate?: SidecarValidateMode;
  sidecarConcurrency?: number;
  sidecarMaxResults?: number;
  sidecarCache?: boolean;
  sidecarCacheKeyPrefix?: string;
  resolveSidecarURL?: (audioURL: URL, candidateFilename: string) => string | URL;

  embedded?: EmbeddedOptions;
  output?: OutputOptions;

  fetch?: typeof fetch;
  timeoutMs?: number;
  debug?: boolean;
  onTiming?: (event: any) => void;
  signal?: AbortSignal;
}

export interface ArtworkResult {
  URI: string;
  source: ArtworkSource;
  container?: 'mp3' | 'm4a' | 'mka';
  kind: 'front' | 'other';
  inputMime?: string;
  outputMime?: { type: string; quality?: number };
  width?: number;
  height?: number;
}

export interface TimingSummary {
  totalMs: number;
  fetchMsTotal: number;
  decodeMsTotal: number;
  encodeMsTotal: number;
}

export type ArtworkResults = ArtworkResult[] & {
  best: ArtworkResult | null;
  timing: TimingSummary;
};

export default function audioThumbnail(url: string, options?: Options): Promise<ArtworkResults>;

export function cleanupObjectURLs(): number;
export function clearCanvasPool(): boolean;
export function getMemoryUsage(): { canvasPoolEntries: number; activeObjectURLs: number };
