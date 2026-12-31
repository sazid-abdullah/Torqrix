import type { BodyArchetype } from '../types/vehicle';
import { DEFAULT_PAINT_COLOR, sanitizePaintColor } from './carResolver';

export interface BodyProfileParams {
  hoodHeightRatio: number;
  hoodLengthRatio: number;
  roofHeightRatio: number;
  cabinLengthRatio: number;
  windshieldRake: number;
  rearSlope: number;
  fenderFlare: number;
  noseTaper: number;
  groundClearanceRatio: number;
}

export interface ProfileParamBound {
  readonly min: number;
  readonly max: number;
}

export const BODY_PROFILE_BOUNDS: Readonly<Record<keyof BodyProfileParams, ProfileParamBound>> = {
  hoodHeightRatio: { min: 0.45, max: 0.85 },
  hoodLengthRatio: { min: 0.18, max: 0.42 },
  roofHeightRatio: { min: 0.85, max: 1.12 },
  cabinLengthRatio: { min: 0.34, max: 0.68 },
  windshieldRake: { min: 0.15, max: 0.55 },
  rearSlope: { min: 0.08, max: 0.65 },
  fenderFlare: { min: 0.0, max: 1.0 },
  noseTaper: { min: 0.06, max: 0.32 },
  groundClearanceRatio: { min: 0.7, max: 1.4 },
};

export type AcceleratorBackend =
  | 'openvino-npu'
  | 'openvino-igpu'
  | 'webnn-npu'
  | 'webnn-gpu'
  | 'webgpu'
  | 'cpu-wasm';

export interface ComputeCapabilityReport {
  preferredBackend: AcceleratorBackend;
  label: string;
  detail: string;
  hasWebNnNpu: boolean;
  hasWebNnGpu: boolean;
  hasWebGpu: boolean;
  localBridgeOnline: boolean;
  localBridgeDevices: string[];
}

export const DEFAULT_LOCAL_NPU_BRIDGE_URL = 'http://127.0.0.1:8765';

export interface RgbaImageInput {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface PhotoTwinAnalysisResult {
  profile: BodyProfileParams;
  inferredArchetype: BodyArchetype;
  dominantPaintHex: string;
  confidence: number;
  backendUsed: AcceleratorBackend;
  elapsedMs: number;
  coverageRatio: number;
}

export interface ProbeComputeCapabilitiesOptions {
  bridgeUrl?: string;
  fetchImpl?: typeof fetch;
  navigatorObj?: unknown;
}

export interface AnalyzeCarPhotoOptions {
  hintArchetype?: BodyArchetype;
  preferredBackend?: AcceleratorBackend;
}

const VALID_ARCHETYPES: readonly BodyArchetype[] = [
  'suv',
  'sedan',
  'hatchback',
  'pickup',
  'coupe',
];

const VALID_BACKENDS: readonly AcceleratorBackend[] = [
  'openvino-npu',
  'openvino-igpu',
  'webnn-npu',
  'webnn-gpu',
  'webgpu',
  'cpu-wasm',
];

const ARCHETYPE_DEFAULT_PROFILES: Readonly<Record<BodyArchetype, BodyProfileParams>> = {
  suv: {
    hoodHeightRatio: 0.66,
    hoodLengthRatio: 0.27,
    roofHeightRatio: 1.04,
    cabinLengthRatio: 0.58,
    windshieldRake: 0.24,
    rearSlope: 0.14,
    fenderFlare: 0.62,
    noseTaper: 0.13,
    groundClearanceRatio: 1.18,
  },
  sedan: {
    hoodHeightRatio: 0.58,
    hoodLengthRatio: 0.3,
    roofHeightRatio: 0.96,
    cabinLengthRatio: 0.48,
    windshieldRake: 0.35,
    rearSlope: 0.32,
    fenderFlare: 0.38,
    noseTaper: 0.18,
    groundClearanceRatio: 0.96,
  },
  hatchback: {
    hoodHeightRatio: 0.6,
    hoodLengthRatio: 0.25,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.56,
    windshieldRake: 0.32,
    rearSlope: 0.2,
    fenderFlare: 0.35,
    noseTaper: 0.17,
    groundClearanceRatio: 0.95,
  },
  pickup: {
    hoodHeightRatio: 0.72,
    hoodLengthRatio: 0.28,
    roofHeightRatio: 1.03,
    cabinLengthRatio: 0.4,
    windshieldRake: 0.22,
    rearSlope: 0.1,
    fenderFlare: 0.72,
    noseTaper: 0.11,
    groundClearanceRatio: 1.24,
  },
  coupe: {
    hoodHeightRatio: 0.52,
    hoodLengthRatio: 0.36,
    roofHeightRatio: 0.9,
    cabinLengthRatio: 0.42,
    windshieldRake: 0.46,
    rearSlope: 0.5,
    fenderFlare: 0.55,
    noseTaper: 0.25,
    groundClearanceRatio: 0.82,
  },
};

const LOCAL_BRIDGE_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/i;
const BRIDGE_HEALTH_TIMEOUT_MS = 900;
const BRIDGE_ANALYZE_TIMEOUT_MS = 10_000;
const MAX_ANALYSIS_WIDTH = 192;
const MAX_ANALYSIS_HEIGHT = 192;
const CONTOUR_COLUMNS = 16;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function nowMs(): number {
  if (typeof globalThis.performance !== 'undefined' && typeof globalThis.performance.now === 'function') {
    return globalThis.performance.now();
  }
  return Date.now();
}

function isBodyArchetype(value: unknown): value is BodyArchetype {
  return typeof value === 'string' && (VALID_ARCHETYPES as readonly string[]).includes(value);
}

function isAcceleratorBackend(value: unknown): value is AcceleratorBackend {
  return typeof value === 'string' && (VALID_BACKENDS as readonly string[]).includes(value);
}

function clampProfileField<K extends keyof BodyProfileParams>(
  key: K,
  value: unknown,
  fallback: number,
): number {
  const bound = BODY_PROFILE_BOUNDS[key];
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return roundTo(clamp(numeric, bound.min, bound.max), 4);
}

export function clampBodyProfileParams(
  raw?: Partial<BodyProfileParams> | Record<string, unknown> | null,
  fallbackArchetype: BodyArchetype = 'sedan',
): BodyProfileParams {
  const defaults = ARCHETYPE_DEFAULT_PROFILES[fallbackArchetype];
  const source: Record<string, unknown> =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  return {
    hoodHeightRatio: clampProfileField('hoodHeightRatio', source.hoodHeightRatio, defaults.hoodHeightRatio),
    hoodLengthRatio: clampProfileField('hoodLengthRatio', source.hoodLengthRatio, defaults.hoodLengthRatio),
    roofHeightRatio: clampProfileField('roofHeightRatio', source.roofHeightRatio, defaults.roofHeightRatio),
    cabinLengthRatio: clampProfileField('cabinLengthRatio', source.cabinLengthRatio, defaults.cabinLengthRatio),
    windshieldRake: clampProfileField('windshieldRake', source.windshieldRake, defaults.windshieldRake),
    rearSlope: clampProfileField('rearSlope', source.rearSlope, defaults.rearSlope),
    fenderFlare: clampProfileField('fenderFlare', source.fenderFlare, defaults.fenderFlare),
    noseTaper: clampProfileField('noseTaper', source.noseTaper, defaults.noseTaper),
    groundClearanceRatio: clampProfileField(
      'groundClearanceRatio',
      source.groundClearanceRatio,
      defaults.groundClearanceRatio,
    ),
  };
}

/**
 * Strictly validates and normalizes a local OpenVINO bridge URL.
 * Only permits `http://127.0.0.1:<port>` or `http://localhost:<port>` with
 * integer port 1..65535 and no credentials, paths, query strings, or hashes.
 */
export function sanitizeLocalBridgeUrl(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const match = LOCAL_BRIDGE_URL_RE.exec(trimmed);
  if (!match) {
    return null;
  }

  const host = match[1].toLowerCase();
  const portStr = match[2];
  const portNum = Number(portStr);

  if (
    !Number.isInteger(portNum) ||
    portNum < 1 ||
    portNum > 65535 ||
    String(portNum) !== portStr
  ) {
    return null;
  }

  const normalized = `http://${host}:${portNum}`;

  try {
    const parsed = new URL(normalized);
    if (
      parsed.protocol !== 'http:' ||
      (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

interface WebNnTensorDesc {
  dataType: 'float32';
  shape: number[];
  dimensions?: number[];
  readable?: boolean;
  writable?: boolean;
}

interface WebNnTensorLike {
  destroy?: () => void;
}

interface WebNnContextLike {
  compute?: (
    graph: unknown,
    inputs: Record<string, Float32Array>,
    outputs: Record<string, Float32Array>,
  ) => Promise<unknown>;
  createTensor?: (desc: WebNnTensorDesc) => Promise<WebNnTensorLike>;
  writeTensor?: (tensor: WebNnTensorLike, data: Float32Array) => void;
  dispatch?: (
    graph: unknown,
    inputs: Record<string, WebNnTensorLike>,
    outputs: Record<string, WebNnTensorLike>,
  ) => void;
  readTensor?: (tensor: WebNnTensorLike) => Promise<ArrayBuffer>;
  destroy?: () => void;
}

interface WebNnMlLike {
  createContext?: (options?: {
    deviceType?: 'npu' | 'gpu' | 'cpu';
    powerPreference?: 'default' | 'high-performance' | 'low-power';
  }) => Promise<WebNnContextLike | null | undefined>;
}

interface WebGpuLike {
  requestAdapter?: (options?: {
    powerPreference?: 'low-power' | 'high-performance';
  }) => Promise<unknown>;
}

interface NavigatorHardwareLike {
  ml?: WebNnMlLike;
  gpu?: WebGpuLike;
}

interface MLGraphBuilderLike {
  input: (name: string, desc: { dataType: 'float32'; dimensions: number[]; shape?: number[] }) => unknown;
  constant: (
    desc: { dataType: 'float32'; dimensions: number[]; shape?: number[] },
    buffer: Float32Array,
  ) => unknown;
  conv2d?: (input: unknown, filter: unknown, options?: Record<string, unknown>) => unknown;
  build: (outputs: Record<string, unknown>) => Promise<unknown>;
}

type MLGraphBuilderCtor = new (context: WebNnContextLike) => MLGraphBuilderLike;

function getNavigatorLike(navigatorObj?: unknown): NavigatorHardwareLike | null {
  const candidate =
    navigatorObj !== undefined
      ? navigatorObj
      : typeof globalThis !== 'undefined'
        ? (globalThis as { navigator?: unknown }).navigator
        : undefined;
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }
  return candidate as NavigatorHardwareLike;
}

function safeDestroyWebNnContext(ctx: WebNnContextLike | null | undefined): void {
  if (ctx && typeof ctx.destroy === 'function') {
    try {
      ctx.destroy();
    } catch {
      // Ignore cleanup errors on vendor WebNN implementations.
    }
  }
}

async function probeWebNnDevice(
  nav: NavigatorHardwareLike | null,
  deviceType: 'npu' | 'gpu',
): Promise<boolean> {
  if (!nav?.ml || typeof nav.ml.createContext !== 'function') {
    return false;
  }
  let ctx: WebNnContextLike | null | undefined;
  try {
    ctx = await nav.ml.createContext({ deviceType });
    return Boolean(ctx);
  } catch {
    return false;
  } finally {
    safeDestroyWebNnContext(ctx);
  }
}

async function probeWebGpuAdapter(nav: NavigatorHardwareLike | null): Promise<boolean> {
  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return false;
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function probeLocalBridgeHealth(
  bridgeUrl: string | undefined,
  fetchImpl: typeof fetch | undefined,
): Promise<{ online: boolean; devices: string[] }> {
  const sanitized = sanitizeLocalBridgeUrl(bridgeUrl ?? DEFAULT_LOCAL_NPU_BRIDGE_URL);
  const fetchFn =
    fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);

  if (!sanitized || !fetchFn) {
    return { online: false, devices: [] };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        controller.abort();
      }, BRIDGE_HEALTH_TIMEOUT_MS)
    : null;

  try {
    const response = await fetchFn(`${sanitized}/health`, {
      method: 'GET',
      signal: controller?.signal,
      headers: { Accept: 'application/json' },
    });

    if (!response || !response.ok) {
      return { online: false, devices: [] };
    }

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== 'object') {
      return { online: false, devices: [] };
    }

    const record = payload as Record<string, unknown>;
    if (record.ok === false || record.status === 'error') {
      return { online: false, devices: [] };
    }

    const rawDevices = Array.isArray(record.devices)
      ? record.devices
      : Array.isArray(record.availableDevices)
        ? record.availableDevices
        : [];

    const seen = new Set<string>();
    const devices: string[] = [];
    for (const entry of rawDevices) {
      if (typeof entry === 'string') {
        const normalized = entry.trim().toUpperCase();
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized);
          devices.push(normalized);
        }
      }
    }

    return { online: true, devices };
  } catch {
    return { online: false, devices: [] };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function hasOpenVinoDevice(devices: readonly string[], prefix: 'NPU' | 'GPU'): boolean {
  return devices.some((device) => device === prefix || device.startsWith(`${prefix}.`));
}

export async function probeComputeCapabilities(
  options: ProbeComputeCapabilitiesOptions = {},
): Promise<ComputeCapabilityReport> {
  const nav = getNavigatorLike(options.navigatorObj);

  const [bridgeResult, hasWebNnNpu, hasWebNnGpu, hasWebGpu] = await Promise.all([
    probeLocalBridgeHealth(options.bridgeUrl, options.fetchImpl),
    probeWebNnDevice(nav, 'npu'),
    probeWebNnDevice(nav, 'gpu'),
    probeWebGpuAdapter(nav),
  ]);

  const localBridgeOnline = bridgeResult.online;
  const localBridgeDevices = bridgeResult.devices;
  const hasBridgeNpu = localBridgeOnline && hasOpenVinoDevice(localBridgeDevices, 'NPU');
  const hasBridgeGpu = localBridgeOnline && hasOpenVinoDevice(localBridgeDevices, 'GPU');

  if (hasBridgeNpu) {
    return {
      preferredBackend: 'openvino-npu',
      label: 'Intel NPU (OpenVINO)',
      detail: `Local OpenVINO bridge active with NPU acceleration (${localBridgeDevices.join(', ')}).`,
      hasWebNnNpu,
      hasWebNnGpu,
      hasWebGpu,
      localBridgeOnline,
      localBridgeDevices,
    };
  }

  if (hasBridgeGpu) {
    return {
      preferredBackend: 'openvino-igpu',
      label: 'Intel iGPU (OpenVINO)',
      detail: `Local OpenVINO bridge active with GPU acceleration (${localBridgeDevices.join(', ')}).`,
      hasWebNnNpu,
      hasWebNnGpu,
      hasWebGpu,
      localBridgeOnline,
      localBridgeDevices,
    };
  }

  if (hasWebNnNpu) {
    return {
      preferredBackend: 'webnn-npu',
      label: 'WebNN NPU',
      detail: 'On-device WebNN NPU execution context detected in browser runtime.',
      hasWebNnNpu,
      hasWebNnGpu,
      hasWebGpu,
      localBridgeOnline,
      localBridgeDevices,
    };
  }

  if (hasWebNnGpu) {
    return {
      preferredBackend: 'webnn-gpu',
      label: 'WebNN GPU',
      detail: 'On-device WebNN GPU execution context detected in browser runtime.',
      hasWebNnNpu,
      hasWebNnGpu,
      hasWebGpu,
      localBridgeOnline,
      localBridgeDevices,
    };
  }

  if (hasWebGpu) {
    return {
      preferredBackend: 'webgpu',
      label: 'WebGPU',
      detail: 'WebGPU adapter available; running local on-device silhouette profiling.',
      hasWebNnNpu,
      hasWebNnGpu,
      hasWebGpu,
      localBridgeOnline,
      localBridgeDevices,
    };
  }

  return {
    preferredBackend: 'cpu-wasm',
    label: 'On-Device CPU',
    detail: localBridgeOnline
      ? `Local bridge online on CPU (${localBridgeDevices.join(', ') || 'CPU'}); using fast local CPU profiler.`
      : 'No NPU or GPU accelerator detected; using fast local CPU silhouette profiler.',
    hasWebNnNpu,
    hasWebNnGpu,
    hasWebGpu,
    localBridgeOnline,
    localBridgeDevices,
  };
}

interface DownsampledRgba {
  width: number;
  height: number;
  data: Uint8Array;
}

function downsampleRgba(image: RgbaImageInput): DownsampledRgba {
  const srcW = Math.floor(image.width);
  const srcH = Math.floor(image.height);
  const scale = Math.min(1, MAX_ANALYSIS_WIDTH / srcW, MAX_ANALYSIS_HEIGHT / srcH);
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  if (dstW === srcW && dstH === srcH) {
    return {
      width: srcW,
      height: srcH,
      data:
        image.data instanceof Uint8Array && image.data.length === srcW * srcH * 4
          ? image.data
          : new Uint8Array(image.data.buffer, image.data.byteOffset, srcW * srcH * 4),
    };
  }

  const out = new Uint8Array(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((y + 1) * yRatio)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((x + 1) * xRatio)));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const rowOffset = sy * srcW * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = rowOffset + sx * 4;
          rSum += image.data[idx];
          gSum += image.data[idx + 1];
          bSum += image.data[idx + 2];
          aSum += image.data[idx + 3];
          count++;
        }
      }

      const dstIdx = (y * dstW + x) * 4;
      const inv = count > 0 ? 1 / count : 1;
      out[dstIdx] = Math.round(rSum * inv);
      out[dstIdx + 1] = Math.round(gSum * inv);
      out[dstIdx + 2] = Math.round(bSum * inv);
      out[dstIdx + 3] = Math.round(aSum * inv);
    }
  }

  return { width: dstW, height: dstH, data: out };
}

function computeLuminanceCpu(rgba: Uint8Array, pixelCount: number): Float32Array {
  const luma = new Float32Array(pixelCount);
  const inv255 = 1 / 255;
  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4;
    luma[i] =
      (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) * inv255;
  }
  return luma;
}

async function computeLuminanceWithOptionalWebNn(
  rgba: Uint8Array,
  width: number,
  height: number,
  preferredBackend?: AcceleratorBackend,
): Promise<{ luma: Float32Array; backendUsed: AcceleratorBackend }> {
  const pixelCount = width * height;
  const nav = getNavigatorLike();
  const BuilderCtor = (globalThis as { MLGraphBuilder?: MLGraphBuilderCtor }).MLGraphBuilder;

  const shouldTryWebNn =
    nav?.ml &&
    typeof nav.ml.createContext === 'function' &&
    typeof BuilderCtor === 'function' &&
    (preferredBackend === undefined ||
      preferredBackend === 'webnn-npu' ||
      preferredBackend === 'webnn-gpu');

  if (shouldTryWebNn && nav?.ml?.createContext && BuilderCtor) {
    const candidateOrder: readonly ('npu' | 'gpu')[] =
      preferredBackend === 'webnn-gpu' ? ['gpu'] : ['npu', 'gpu'];

    for (const deviceType of candidateOrder) {
      let ctx: WebNnContextLike | null | undefined;
      try {
        ctx = await nav.ml.createContext({ deviceType });
        const hasCompute = Boolean(ctx && typeof ctx.compute === 'function');
        const hasDispatch = Boolean(
          ctx &&
            typeof ctx.createTensor === 'function' &&
            typeof ctx.writeTensor === 'function' &&
            typeof ctx.dispatch === 'function' &&
            typeof ctx.readTensor === 'function',
        );
        if (!ctx || (!hasCompute && !hasDispatch)) {
          safeDestroyWebNnContext(ctx);
          continue;
        }

        const builder = new BuilderCtor(ctx);
        if (typeof builder.conv2d !== 'function') {
          safeDestroyWebNnContext(ctx);
          continue;
        }

        const rgbPlanar = new Float32Array(3 * pixelCount);
        const inv255 = 1 / 255;
        for (let i = 0; i < pixelCount; i++) {
          const p = i * 4;
          rgbPlanar[i] = rgba[p] * inv255;
          rgbPlanar[pixelCount + i] = rgba[p + 1] * inv255;
          rgbPlanar[2 * pixelCount + i] = rgba[p + 2] * inv255;
        }

        const inputNode = builder.input('rgb', {
          dataType: 'float32',
          dimensions: [1, 3, height, width],
          shape: [1, 3, height, width],
        });
        const lumaWeights = builder.constant(
          {
            dataType: 'float32',
            dimensions: [1, 3, 1, 1],
            shape: [1, 3, 1, 1],
          },
          new Float32Array([0.2126, 0.7152, 0.0722]),
        );
        const lumaNode = builder.conv2d(inputNode, lumaWeights);
        const graph = await builder.build({ luma: lumaNode });

        let outBuffer: Float32Array | null = null;
        if (hasCompute && ctx.compute) {
          outBuffer = new Float32Array(pixelCount);
          await ctx.compute(graph, { rgb: rgbPlanar }, { luma: outBuffer });
        } else if (
          hasDispatch &&
          ctx.createTensor &&
          ctx.writeTensor &&
          ctx.dispatch &&
          ctx.readTensor
        ) {
          const inTensor = await ctx.createTensor({
            dataType: 'float32',
            shape: [1, 3, height, width],
            dimensions: [1, 3, height, width],
            writable: true,
          });
          const outTensor = await ctx.createTensor({
            dataType: 'float32',
            shape: [1, 1, height, width],
            dimensions: [1, 1, height, width],
            readable: true,
          });
          try {
            ctx.writeTensor(inTensor, rgbPlanar);
            ctx.dispatch(graph, { rgb: inTensor }, { luma: outTensor });
            const rawBuf = await ctx.readTensor(outTensor);
            outBuffer = new Float32Array(rawBuf.slice(0, pixelCount * 4));
          } finally {
            inTensor.destroy?.();
            outTensor.destroy?.();
          }
        }

        if (outBuffer && outBuffer.length >= pixelCount) {
          let hasFinite = true;
          for (let i = 0; i < Math.min(16, pixelCount); i++) {
            if (!Number.isFinite(outBuffer[i])) {
              hasFinite = false;
              break;
            }
          }
          if (hasFinite) {
            return {
              luma: outBuffer,
              backendUsed: deviceType === 'npu' ? 'webnn-npu' : 'webnn-gpu',
            };
          }
        }
      } catch {
        // Fall through cleanly to next WebNN target or typed-array CPU pass.
      } finally {
        safeDestroyWebNnContext(ctx);
      }
    }
  }

  return {
    luma: computeLuminanceCpu(rgba, pixelCount),
    backendUsed: 'cpu-wasm',
  };
}

interface BgCluster {
  r: number;
  g: number;
  b: number;
  threshold: number;
}

function rgbDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function extractBorderBackgroundClusters(
  rgba: Uint8Array,
  width: number,
  height: number,
): { clusters: BgCluster[]; transparentBackdrop: boolean } {
  const samplesR: number[] = [];
  const samplesG: number[] = [];
  const samplesB: number[] = [];
  let transparentCount = 0;
  let borderTotal = 0;

  const cornerPad = Math.max(2, Math.floor(Math.min(width, height) * 0.05));
  const topR: number[] = [];
  const topG: number[] = [];
  const topB: number[] = [];
  const botR: number[] = [];
  const botG: number[] = [];
  const botB: number[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isBorder =
        y < 2 ||
        y >= height - 2 ||
        x < 2 ||
        x >= width - 2 ||
        ((x < cornerPad || x >= width - cornerPad) &&
          (y < cornerPad || y >= height - cornerPad));
      if (!isBorder) {
        continue;
      }

      borderTotal++;
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a < 128) {
        transparentCount++;
        continue;
      }

      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      samplesR.push(r);
      samplesG.push(g);
      samplesB.push(b);

      if (y < cornerPad) {
        topR.push(r);
        topG.push(g);
        topB.push(b);
      } else if (y >= height - cornerPad) {
        botR.push(r);
        botG.push(g);
        botB.push(b);
      }
    }
  }

  if (borderTotal > 0 && transparentCount / borderTotal > 0.35) {
    return { clusters: [], transparentBackdrop: true };
  }

  if (samplesR.length === 0) {
    return {
      clusters: [{ r: 240, g: 240, b: 240, threshold: 34 }],
      transparentBackdrop: false,
    };
  }

  const meanOf = (arr: number[], fallback: number): number => {
    if (arr.length === 0) return fallback;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    return sum / arr.length;
  };

  const c0 = [
    meanOf(topR, samplesR[0]),
    meanOf(topG, samplesG[0]),
    meanOf(topB, samplesB[0]),
  ];
  const c1 = [
    meanOf(botR, samplesR[samplesR.length - 1]),
    meanOf(botG, samplesG[samplesG.length - 1]),
    meanOf(botB, samplesB[samplesB.length - 1]),
  ];

  // Pick a 3rd deterministic seed as the border pixel farthest from c0 and c1.
  let bestFarIdx = 0;
  let bestFarDist = -1;
  for (let i = 0; i < samplesR.length; i++) {
    const d = Math.min(
      rgbDist(samplesR[i], samplesG[i], samplesB[i], c0[0], c0[1], c0[2]),
      rgbDist(samplesR[i], samplesG[i], samplesB[i], c1[0], c1[1], c1[2]),
    );
    if (d > bestFarDist) {
      bestFarDist = d;
      bestFarIdx = i;
    }
  }

  const centroids: [number, number, number][] = [
    [c0[0], c0[1], c0[2]],
    [c1[0], c1[1], c1[2]],
  ];
  if (bestFarDist > 24) {
    centroids.push([samplesR[bestFarIdx], samplesG[bestFarIdx], samplesB[bestFarIdx]]);
  }

  const k = centroids.length;
  const assign = new Uint8Array(samplesR.length);

  for (let iter = 0; iter < 5; iter++) {
    const sumR = new Float64Array(k);
    const sumG = new Float64Array(k);
    const sumB = new Float64Array(k);
    const counts = new Uint32Array(k);

    for (let i = 0; i < samplesR.length; i++) {
      let bestK = 0;
      let bestD = Infinity;
      for (let ci = 0; ci < k; ci++) {
        const d = rgbDist(
          samplesR[i],
          samplesG[i],
          samplesB[i],
          centroids[ci][0],
          centroids[ci][1],
          centroids[ci][2],
        );
        if (d < bestD) {
          bestD = d;
          bestK = ci;
        }
      }
      assign[i] = bestK;
      sumR[bestK] += samplesR[i];
      sumG[bestK] += samplesG[i];
      sumB[bestK] += samplesB[i];
      counts[bestK]++;
    }

    for (let ci = 0; ci < k; ci++) {
      if (counts[ci] > 0) {
        centroids[ci][0] = sumR[ci] / counts[ci];
        centroids[ci][1] = sumG[ci] / counts[ci];
        centroids[ci][2] = sumB[ci] / counts[ci];
      }
    }
  }

  // Compute dispersion (std dev) per cluster for adaptive distance thresholds.
  const sqDistSum = new Float64Array(k);
  const counts = new Uint32Array(k);
  for (let i = 0; i < samplesR.length; i++) {
    const ci = assign[i];
    const d = rgbDist(
      samplesR[i],
      samplesG[i],
      samplesB[i],
      centroids[ci][0],
      centroids[ci][1],
      centroids[ci][2],
    );
    sqDistSum[ci] += d * d;
    counts[ci]++;
  }

  const clusters: BgCluster[] = [];
  for (let ci = 0; ci < k; ci++) {
    if (counts[ci] === 0) continue;
    const sigma = Math.sqrt(sqDistSum[ci] / counts[ci]);
    clusters.push({
      r: centroids[ci][0],
      g: centroids[ci][1],
      b: centroids[ci][2],
      threshold: clamp(Math.max(28, sigma * 2.6 + 14), 28, 72),
    });
  }

  return { clusters, transparentBackdrop: false };
}

function computeSobelMagnitude(
  luma: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const edge = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const rowUp = (y - 1) * width;
    const rowMid = y * width;
    const rowDn = (y + 1) * width;
    for (let x = 1; x < width - 1; x++) {
      const tl = luma[rowUp + x - 1];
      const tc = luma[rowUp + x];
      const tr = luma[rowUp + x + 1];
      const ml = luma[rowMid + x - 1];
      const mr = luma[rowMid + x + 1];
      const bl = luma[rowDn + x - 1];
      const bc = luma[rowDn + x];
      const br = luma[rowDn + x + 1];

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      edge[rowMid + x] = Math.hypot(gx, gy);
    }
  }
  return edge;
}

function dilate3x3(src: Uint8Array, width: number, height: number): Uint8Array {
  const dst = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let on = 0;
      for (let ny = y0; ny <= y1 && !on; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          if (src[row + nx]) {
            on = 1;
            break;
          }
        }
      }
      dst[y * width + x] = on;
    }
  }
  return dst;
}

function erode3x3(src: Uint8Array, width: number, height: number): Uint8Array {
  const dst = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let allOn = 1;
      for (let ny = y0; ny <= y1 && allOn; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          if (!src[row + nx]) {
            allOn = 0;
            break;
          }
        }
      }
      dst[y * width + x] = allOn;
    }
  }
  return dst;
}

function fillInteriorHoles(mask: Uint8Array, width: number, height: number): Uint8Array {
  const total = width * height;
  const exterior = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueIfBg = (idx: number): void => {
    if (mask[idx] === 0 && exterior[idx] === 0) {
      exterior[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    enqueueIfBg(x);
    enqueueIfBg((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueueIfBg(y * width);
    enqueueIfBg(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) enqueueIfBg(idx - 1);
    if (x + 1 < width) enqueueIfBg(idx + 1);
    if (y > 0) enqueueIfBg(idx - width);
    if (y + 1 < height) enqueueIfBg(idx + width);
  }

  const filled = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    filled[i] = exterior[i] ? 0 : 1;
  }
  return filled;
}

function keepPrimaryComponent(mask: Uint8Array, width: number, height: number): Uint8Array {
  const total = width * height;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const sizes: number[] = [0];
  let currentLabel = 0;

  for (let i = 0; i < total; i++) {
    if (mask[i] === 0 || labels[i] !== 0) {
      continue;
    }
    currentLabel++;
    let count = 0;
    let head = 0;
    let tail = 0;
    labels[i] = currentLabel;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++];
      count++;
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0 && mask[idx - 1] && labels[idx - 1] === 0) {
        labels[idx - 1] = currentLabel;
        queue[tail++] = idx - 1;
      }
      if (x + 1 < width && mask[idx + 1] && labels[idx + 1] === 0) {
        labels[idx + 1] = currentLabel;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && mask[idx - width] && labels[idx - width] === 0) {
        labels[idx - width] = currentLabel;
        queue[tail++] = idx - width;
      }
      if (y + 1 < height && mask[idx + width] && labels[idx + width] === 0) {
        labels[idx + width] = currentLabel;
        queue[tail++] = idx + width;
      }
    }

    sizes.push(count);
  }

  if (currentLabel === 0) {
    return new Uint8Array(total);
  }

  let bestLabel = 1;
  for (let lbl = 2; lbl <= currentLabel; lbl++) {
    if (sizes[lbl] > sizes[bestLabel]) {
      bestLabel = lbl;
    }
  }

  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (labels[i] === bestLabel) {
      out[i] = 1;
    }
  }
  return out;
}

function minDistanceToBg(
  r: number,
  g: number,
  b: number,
  clusters: readonly BgCluster[],
): { dist: number; threshold: number } {
  let bestDist = Infinity;
  let bestThreshold = 34;
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    const d = rgbDist(r, g, b, c.r, c.g, c.b);
    if (d < bestDist) {
      bestDist = d;
      bestThreshold = c.threshold;
    }
  }
  return { dist: bestDist, threshold: bestThreshold };
}

function medianOf(values: readonly number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function meanOfSlice(values: readonly number[], start: number, endExclusive: number): number {
  const s = Math.max(0, start);
  const e = Math.min(values.length, endExclusive);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += values[i];
  return sum / (e - s);
}

function stdDevOfSlice(values: readonly number[], start: number, endExclusive: number): number {
  const s = Math.max(0, start);
  const e = Math.min(values.length, endExclusive);
  if (e <= s) return 0;
  const m = meanOfSlice(values, s, e);
  let acc = 0;
  for (let i = s; i < e; i++) {
    const diff = values[i] - m;
    acc += diff * diff;
  }
  return Math.sqrt(acc / (e - s));
}

function findForwardCrossing(
  contour: readonly number[],
  startIdx: number,
  threshold: number,
): number {
  const last = contour.length - 1;
  for (let i = Math.max(0, startIdx); i < last; i++) {
    const y0 = contour[i];
    const y1 = contour[i + 1];
    if (y0 >= threshold && y1 <= threshold) {
      const denom = y0 - y1;
      const frac = denom > 1e-6 ? (y0 - threshold) / denom : 0.5;
      return (i + clamp(frac, 0, 1)) / last;
    }
    if (y0 <= threshold) {
      return i / last;
    }
  }
  return 1;
}

function findBackwardCrossing(
  contour: readonly number[],
  startIdx: number,
  threshold: number,
): number {
  const last = contour.length - 1;
  for (let i = Math.min(last, startIdx); i > 0; i--) {
    const y0 = contour[i];
    const y1 = contour[i - 1];
    if (y0 >= threshold && y1 <= threshold) {
      const denom = y0 - y1;
      const frac = denom > 1e-6 ? (y0 - threshold) / denom : 0.5;
      return (i - clamp(frac, 0, 1)) / last;
    }
    if (y0 <= threshold) {
      return i / last;
    }
  }
  return 0;
}

function normalizeHex6(raw?: string): string {
  const sanitized = sanitizePaintColor(raw);
  if (sanitized.length === 4) {
    return `#${sanitized[1]}${sanitized[1]}${sanitized[2]}${sanitized[2]}${sanitized[3]}${sanitized[3]}`;
  }
  return sanitized;
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number): string =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function sampleDominantPaintHex(
  rgba: Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  clusters: readonly BgCluster[],
  transparentBackdrop: boolean,
): { hex: string; paintPurity: number } {
  const bboxW = Math.max(1, maxX - minX + 1);
  const bboxH = Math.max(1, maxY - minY + 1);

  const runHistogram = (
    yStartFrac: number,
    yEndFrac: number,
    minLightness: number,
    maxLightness: number,
    requireInterior: boolean,
  ): { hex: string; count: number; purity: number } | null => {
    const y0 = Math.max(0, Math.floor(minY + bboxH * yStartFrac));
    const y1 = Math.min(height - 1, Math.ceil(minY + bboxH * yEndFrac));
    const x0 = Math.max(0, Math.floor(minX + bboxW * 0.08));
    const x1 = Math.min(width - 1, Math.ceil(maxX - bboxW * 0.08));

    const binCount = 16 * 16 * 16;
    const binWeight = new Float64Array(binCount);
    const binSumR = new Float64Array(binCount);
    const binSumG = new Float64Array(binCount);
    const binSumB = new Float64Array(binCount);
    const binPixels = new Uint32Array(binCount);
    let totalPixels = 0;

    for (let y = y0; y <= y1; y++) {
      const row = y * width;
      for (let x = x0; x <= x1; x++) {
        const idx = row + x;
        if (mask[idx] === 0) continue;

        if (
          requireInterior &&
          x > 0 &&
          x + 1 < width &&
          y > 0 &&
          y + 1 < height &&
          (mask[idx - 1] === 0 ||
            mask[idx + 1] === 0 ||
            mask[idx - width] === 0 ||
            mask[idx + width] === 0)
        ) {
          continue;
        }

        const p = idx * 4;
        if (rgba[p + 3] < 200) continue;

        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];

        const maxC = Math.max(r, g, b) / 255;
        const minC = Math.min(r, g, b) / 255;
        const lightness = (maxC + minC) * 0.5;
        if (lightness < minLightness || lightness > maxLightness) {
          continue;
        }

        if (!transparentBackdrop && clusters.length > 0) {
          const bgInfo = minDistanceToBg(r, g, b, clusters);
          if (bgInfo.dist <= Math.max(28, bgInfo.threshold * 1.1)) {
            continue;
          }
        }

        const delta = maxC - minC;
        const saturation =
          delta < 1e-5 ? 0 : delta / Math.max(1e-5, 1 - Math.abs(2 * lightness - 1));
        const weight = 1 + saturation * 1.8;

        const br = Math.min(15, r >> 4);
        const bg = Math.min(15, g >> 4);
        const bb = Math.min(15, b >> 4);
        const binIdx = (br << 8) | (bg << 4) | bb;

        binWeight[binIdx] += weight;
        binSumR[binIdx] += r * weight;
        binSumG[binIdx] += g * weight;
        binSumB[binIdx] += b * weight;
        binPixels[binIdx]++;
        totalPixels++;
      }
    }

    if (totalPixels < 6) {
      return null;
    }

    let bestBin = 0;
    let bestScore = -1;
    for (let i = 0; i < binCount; i++) {
      if (binWeight[i] > bestScore) {
        bestScore = binWeight[i];
        bestBin = i;
      }
    }

    if (bestScore <= 0) {
      return null;
    }

    const cr = (bestBin >> 8) & 15;
    const cg = (bestBin >> 4) & 15;
    const cb = bestBin & 15;

    let accW = 0;
    let accR = 0;
    let accG = 0;
    let accB = 0;
    let clusterPixels = 0;

    for (let dr = -1; dr <= 1; dr++) {
      const nr = cr + dr;
      if (nr < 0 || nr > 15) continue;
      for (let dg = -1; dg <= 1; dg++) {
        const ng = cg + dg;
        if (ng < 0 || ng > 15) continue;
        for (let db = -1; db <= 1; db++) {
          const nb = cb + db;
          if (nb < 0 || nb > 15) continue;
          const nBin = (nr << 8) | (ng << 4) | nb;
          if (binWeight[nBin] > 0) {
            accW += binWeight[nBin];
            accR += binSumR[nBin];
            accG += binSumG[nBin];
            accB += binSumB[nBin];
            clusterPixels += binPixels[nBin];
          }
        }
      }
    }

    if (accW <= 0) {
      return null;
    }

    return {
      hex: rgbToHex(accR / accW, accG / accW, accB / accW),
      count: totalPixels,
      purity: clamp(clusterPixels / totalPixels, 0, 1),
    };
  };

  // Primary pass: mid-lower body belt region (below windows, above lower tires),
  // filtering dark glass/tires (L < 0.12) and blown-out highlights (L > 0.94).
  const primary = runHistogram(0.42, 0.8, 0.12, 0.94, true);
  if (primary) {
    return { hex: primary.hex, paintPurity: primary.purity };
  }

  // Secondary pass: include silhouette edge pixels inside the mid-lower belt.
  const secondary = runHistogram(0.36, 0.84, 0.12, 0.94, false);
  if (secondary) {
    return { hex: secondary.hex, paintPurity: secondary.purity * 0.85 };
  }

  // Fallback pass for extreme very dark / pure white paint coats.
  const relaxed = runHistogram(0.25, 0.88, 0.04, 0.98, false);
  if (relaxed) {
    return { hex: relaxed.hex, paintPurity: relaxed.purity * 0.65 };
  }

  return { hex: DEFAULT_PAINT_COLOR, paintPurity: 0.15 };
}

function inferArchetypeFromContour(
  profile: BodyProfileParams,
  aspectRatio: number,
  canonicalUpper: readonly number[],
  hintArchetype?: BodyArchetype,
): { archetype: BodyArchetype; margin: number } {
  const rearQuarterHeight = meanOfSlice(canonicalUpper, 1, 4);
  const rearBedMean = meanOfSlice(canonicalUpper, 0, 4);
  const rearBedStd = stdDevOfSlice(canonicalUpper, 0, 4);
  const midCabPeak = Math.max(
    canonicalUpper[5],
    canonicalUpper[6],
    canonicalUpper[7],
    canonicalUpper[8],
    canonicalUpper[9],
  );
  const rearBedStep = midCabPeak - rearBedMean;

  let maxCabBackWallStep = 0;
  for (let i = 3; i <= 7; i++) {
    const step = canonicalUpper[i + 1] - canonicalUpper[i];
    if (step > maxCabBackWallStep) {
      maxCabBackWallStep = step;
    }
  }

  const scores: Record<BodyArchetype, number> = {
    suv: 0,
    sedan: 0,
    hatchback: 0,
    pickup: 0,
    coupe: 0,
  };

  // SUV: tall body, high continuous rear roofline, upright rear, elevated clearance, high hood.
  scores.suv += clamp((rearQuarterHeight - 0.72) * 8.0, -2.5, 2.6);
  scores.suv += clamp((profile.groundClearanceRatio - 0.98) * 6.5, -2.0, 2.4);
  scores.suv += clamp((0.30 - profile.rearSlope) * 5.0, -1.8, 1.8);
  scores.suv += clamp((profile.roofHeightRatio - 0.97) * 14.0, -2.0, 2.0);
  scores.suv += clamp((profile.cabinLengthRatio - 0.48) * 6.0, -1.2, 1.4);
  scores.suv += clamp((profile.hoodHeightRatio - 0.56) * 4.5, -1.0, 1.2);
  scores.suv += clamp((3.05 - aspectRatio) * 2.2, -2.0, 1.5);

  // Hatchback: high continuous rear hatch like SUV, but lower ground clearance & compact proportions.
  scores.hatchback += clamp((rearQuarterHeight - 0.70) * 7.5, -2.4, 2.2);
  scores.hatchback += clamp((1.05 - profile.groundClearanceRatio) * 6.5, -2.0, 1.8);
  scores.hatchback += clamp((0.30 - profile.hoodLengthRatio) * 10.0, -1.4, 1.4);
  scores.hatchback += clamp((3.00 - aspectRatio) * 2.4, -2.2, 1.5);
  scores.hatchback += clamp(1.2 - Math.abs(profile.rearSlope - 0.22) * 5.0, -1.2, 1.2);
  scores.hatchback += clamp(1.0 - Math.abs(profile.roofHeightRatio - 1.0) * 8.0, -1.0, 1.0);

  // Pickup: flat lower rear cargo bed, sharp vertical cab back wall, tall hood & clearance.
  if (rearBedStep >= 0.22 && rearBedStd <= 0.09 && maxCabBackWallStep >= 0.14) {
    scores.pickup += 3.6;
  } else {
    scores.pickup -= 1.8;
  }
  scores.pickup += clamp((profile.groundClearanceRatio - 1.02) * 6.5, -2.2, 2.2);
  scores.pickup += clamp((profile.hoodHeightRatio - 0.60) * 6.0, -1.6, 1.6);
  scores.pickup += clamp((0.26 - profile.rearSlope) * 4.5, -2.0, 1.2);
  scores.pickup += clamp((0.76 - rearQuarterHeight) * 5.5, -2.2, 1.4);

  // Sedan: classic 3-box silhouette (lower rear trunk deck, moderate aspect ratio, balanced slopes).
  scores.sedan += clamp(1.8 - Math.abs(rearQuarterHeight - 0.64) * 7.5, -2.2, 1.8);
  scores.sedan += clamp(1.6 - Math.abs(aspectRatio - 3.15) * 2.6, -1.8, 1.6);
  scores.sedan += clamp(1.4 - Math.abs(profile.rearSlope - 0.31) * 6.0, -1.4, 1.4);
  scores.sedan += clamp(1.3 - Math.abs(profile.groundClearanceRatio - 0.96) * 5.5, -1.4, 1.3);
  scores.sedan += clamp(1.1 - Math.abs(profile.roofHeightRatio - 0.96) * 10.0, -1.2, 1.1);
  scores.sedan += clamp(1.0 - Math.abs(profile.hoodLengthRatio - 0.30) * 10.0, -1.0, 1.0);

  // Coupe: sleek low roof, long hood, fastback rear slope, steeply raked windshield, low clearance.
  scores.coupe += clamp((aspectRatio - 3.05) * 3.8, -2.2, 2.6);
  scores.coupe += clamp((profile.rearSlope - 0.30) * 7.0, -2.0, 2.4);
  scores.coupe += clamp((profile.windshieldRake - 0.32) * 7.0, -1.6, 2.0);
  scores.coupe += clamp((profile.hoodLengthRatio - 0.29) * 12.0, -1.5, 2.0);
  scores.coupe += clamp((0.98 - profile.groundClearanceRatio) * 6.5, -2.0, 2.0);
  scores.coupe += clamp((0.97 - profile.roofHeightRatio) * 14.0, -2.0, 2.0);
  scores.coupe += clamp((0.60 - profile.hoodHeightRatio) * 5.0, -1.2, 1.2);

  if (hintArchetype && isBodyArchetype(hintArchetype)) {
    scores[hintArchetype] += 0.45;
  }

  let best: BodyArchetype = 'sedan';
  let bestScore = -Infinity;
  let secondScore = -Infinity;

  for (const arch of VALID_ARCHETYPES) {
    const score = scores[arch];
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      best = arch;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  const margin = clamp((bestScore - secondScore) / 6.0, 0, 1);
  return { archetype: best, margin };
}

export async function analyzeCarPhotoToTwinProfile(
  image: RgbaImageInput,
  options: AnalyzeCarPhotoOptions = {},
): Promise<PhotoTwinAnalysisResult> {
  const start = nowMs();
  const fallbackArchetype: BodyArchetype = options.hintArchetype ?? 'sedan';

  if (
    !image ||
    !Number.isFinite(image.width) ||
    !Number.isFinite(image.height) ||
    image.width < 8 ||
    image.height < 8 ||
    !image.data ||
    image.data.length < Math.floor(image.width) * Math.floor(image.height) * 4
  ) {
    return {
      profile: clampBodyProfileParams(undefined, fallbackArchetype),
      inferredArchetype: fallbackArchetype,
      dominantPaintHex: DEFAULT_PAINT_COLOR,
      confidence: 0,
      backendUsed: 'cpu-wasm',
      elapsedMs: roundTo(Math.max(0, nowMs() - start), 2),
      coverageRatio: 0,
    };
  }

  const downsampled = downsampleRgba(image);
  const { width, height, data: rgba } = downsampled;
  const pixelCount = width * height;

  // Step 1: Luminance pass (WebNN NPU/GPU when available, typed-array CPU fallback).
  const { luma, backendUsed } = await computeLuminanceWithOptionalWebNn(
    rgba,
    width,
    height,
    options.preferredBackend,
  );

  // Step 2: 4-corner / border background clustering + Sobel edge magnitude.
  const { clusters, transparentBackdrop } = extractBorderBackgroundClusters(rgba, width, height);
  const sobel = computeSobelMagnitude(luma, width, height);

  // Step 3: Initial foreground mask combining color distance + edge magnitude.
  const rawMask = new Uint8Array(pixelCount);
  const borderGuardX = Math.max(2, Math.floor(width * 0.025));
  const borderGuardY = Math.max(2, Math.floor(height * 0.025));

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const nearEdgeY = y < borderGuardY || y >= height - borderGuardY;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p = idx * 4;
      const a = rgba[p + 3];

      if (transparentBackdrop) {
        rawMask[idx] = a >= 128 ? 1 : 0;
        continue;
      }

      if (a < 20) {
        rawMask[idx] = 0;
        continue;
      }

      const bgInfo = minDistanceToBg(rgba[p], rgba[p + 1], rgba[p + 2], clusters);
      const nearEdge = nearEdgeY || x < borderGuardX || x >= width - borderGuardX;

      if (bgInfo.dist > bgInfo.threshold) {
        rawMask[idx] = 1;
      } else if (!nearEdge && sobel[idx] > 0.24 && bgInfo.dist > bgInfo.threshold * 0.45) {
        rawMask[idx] = 1;
      }
    }
  }

  // Step 4: Morphological cleanup (closing -> interior hole filling -> opening -> primary component).
  let cleanMask = erode3x3(dilate3x3(rawMask, width, height), width, height);
  cleanMask = fillInteriorHoles(cleanMask, width, height);
  cleanMask = dilate3x3(erode3x3(cleanMask, width, height), width, height);
  cleanMask = keepPrimaryComponent(cleanMask, width, height);

  // Step 5: Compute bounding box & coverage.
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let fgCount = 0;
  let fgBgDistSum = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (cleanMask[idx] === 0) continue;
      fgCount++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (!transparentBackdrop && clusters.length > 0) {
        const p = idx * 4;
        fgBgDistSum += minDistanceToBg(rgba[p], rgba[p + 1], rgba[p + 2], clusters).dist;
      } else {
        fgBgDistSum += 160;
      }
    }
  }

  const coverageRatio = roundTo(clamp(fgCount / Math.max(1, pixelCount), 0, 1), 4);
  const bboxW = maxX >= minX ? maxX - minX + 1 : 0;
  const bboxH = maxY >= minY ? maxY - minY + 1 : 0;

  if (fgCount < 24 || bboxW < 8 || bboxH < 6) {
    return {
      profile: clampBodyProfileParams(undefined, fallbackArchetype),
      inferredArchetype: fallbackArchetype,
      dominantPaintHex: DEFAULT_PAINT_COLOR,
      confidence: roundTo(clamp(coverageRatio * 0.5, 0, 0.15), 4),
      backendUsed,
      elapsedMs: roundTo(Math.max(0, nowMs() - start), 2),
      coverageRatio,
    };
  }

  // Step 6: Extract 16-column upper & lower silhouette contour across car bounding box.
  const rawUpper = new Array<number>(CONTOUR_COLUMNS).fill(0);
  const rawLower = new Array<number>(CONTOUR_COLUMNS).fill(0);
  const validCols = new Array<boolean>(CONTOUR_COLUMNS).fill(false);
  const heightSpan = Math.max(1, bboxH - 1);

  for (let c = 0; c < CONTOUR_COLUMNS; c++) {
    const cx0 = minX + Math.floor((c * bboxW) / CONTOUR_COLUMNS);
    const cx1 = Math.max(cx0, minX + Math.floor(((c + 1) * bboxW) / CONTOUR_COLUMNS) - 1);

    const colTops: number[] = [];
    const colBots: number[] = [];

    for (let x = cx0; x <= Math.min(maxX, cx1); x++) {
      let topY = -1;
      let botY = -1;
      for (let y = minY; y <= maxY; y++) {
        if (cleanMask[y * width + x]) {
          topY = y;
          break;
        }
      }
      if (topY === -1) continue;
      for (let y = maxY; y >= topY; y--) {
        if (cleanMask[y * width + x]) {
          botY = y;
          break;
        }
      }
      colTops.push(topY);
      colBots.push(botY);
    }

    if (colTops.length > 0) {
      validCols[c] = true;
      const medTop = medianOf(colTops, minY);
      const medBot = medianOf(colBots, maxY);
      rawUpper[c] = clamp((maxY - medTop) / heightSpan, 0, 1);
      rawLower[c] = clamp((maxY - medBot) / heightSpan, 0, 1);
    }
  }

  // Interpolate any sparse empty columns from nearest valid neighbors.
  let validColCount = 0;
  for (let c = 0; c < CONTOUR_COLUMNS; c++) {
    if (validCols[c]) {
      validColCount++;
      continue;
    }
    let left = c - 1;
    while (left >= 0 && !validCols[left]) left--;
    let right = c + 1;
    while (right < CONTOUR_COLUMNS && !validCols[right]) right++;

    if (left >= 0 && right < CONTOUR_COLUMNS) {
      const t = (c - left) / (right - left);
      rawUpper[c] = rawUpper[left] * (1 - t) + rawUpper[right] * t;
      rawLower[c] = rawLower[left] * (1 - t) + rawLower[right] * t;
    } else if (left >= 0) {
      rawUpper[c] = rawUpper[left];
      rawLower[c] = rawLower[left];
    } else if (right < CONTOUR_COLUMNS) {
      rawUpper[c] = rawUpper[right];
      rawLower[c] = rawLower[right];
    }
  }

  // Step 7: Auto-detect vehicle facing direction so canonical contour has 0 = rear, 15 = front nose.
  const leftQuarterMean = meanOfSlice(rawUpper, 0, 5);
  const rightQuarterMean = meanOfSlice(rawUpper, 11, 16);
  const leftTipMean = meanOfSlice(rawUpper, 0, 2);
  const rightTipMean = meanOfSlice(rawUpper, 14, 16);

  const maxUpper = Math.max(...rawUpper, 0.01);
  let roofWeightedIdx = 0;
  let roofWeightSum = 0;
  for (let c = 0; c < CONTOUR_COLUMNS; c++) {
    if (rawUpper[c] >= maxUpper * 0.85) {
      roofWeightedIdx += (c / (CONTOUR_COLUMNS - 1)) * rawUpper[c];
      roofWeightSum += rawUpper[c];
    }
  }
  const roofCentroid = roofWeightSum > 0 ? roofWeightedIdx / roofWeightSum : 0.5;

  const leftFrontScore =
    (rightQuarterMean - leftQuarterMean) * 1.4 +
    (rightTipMean - leftTipMean) * 0.7 +
    (roofCentroid - 0.5) * 0.8;

  const facingLeft = leftFrontScore > 0;
  const upper = facingLeft ? [...rawUpper].reverse() : [...rawUpper];
  const lower = facingLeft ? [...rawLower].reverse() : [...rawLower];

  // Step 8: Derive all 9 BodyProfileParams from the canonical 16-column silhouette.
  const aspectRatio = bboxW / Math.max(1, bboxH);
  const roofPeak = Math.max(...upper, 0.5);

  let roofRearIdx = 0;
  let roofFrontIdx = CONTOUR_COLUMNS - 1;
  const roofThreshold = roofPeak * 0.88;

  for (let c = 0; c < CONTOUR_COLUMNS; c++) {
    if (upper[c] >= roofThreshold) {
      roofRearIdx = c;
      break;
    }
  }
  for (let c = CONTOUR_COLUMNS - 1; c >= 0; c--) {
    if (upper[c] >= roofThreshold) {
      roofFrontIdx = c;
      break;
    }
  }
  if (roofFrontIdx < roofRearIdx) {
    roofRearIdx = 5;
    roofFrontIdx = 9;
  }

  // Estimate hood plateau height from the front hood region (excluding the very tip drop).
  const hoodSampleStart = Math.min(CONTOUR_COLUMNS - 3, Math.max(10, roofFrontIdx + 1));
  const hoodSamples = upper.slice(hoodSampleStart, CONTOUR_COLUMNS - 1);
  const rawHoodHeight = medianOf(hoodSamples, upper[CONTOUR_COLUMNS - 2]);

  const greenhouseDrop = Math.max(0.14, roofPeak - rawHoodHeight);
  const upperGlassThreshold = roofPeak - greenhouseDrop * 0.15;
  const lowerGlassThreshold = rawHoodHeight + greenhouseDrop * 0.18;

  const tRoofFront = findForwardCrossing(upper, roofFrontIdx, upperGlassThreshold);
  const tWindshieldBase = Math.max(
    tRoofFront + 0.04,
    findForwardCrossing(upper, roofFrontIdx, lowerGlassThreshold),
  );

  // Estimate rear greenhouse base moving rearward from roofRearIdx.
  const rearEndSamples = upper.slice(1, Math.max(3, roofRearIdx));
  const rawRearDeck =
    rearEndSamples.length > 0 ? medianOf(rearEndSamples, upper[1]) : upper[0];
  const rearDrop = Math.max(0.14, roofPeak - rawRearDeck);
  const rearUpperThreshold = roofPeak - rearDrop * 0.15;
  const rearLowerThreshold = Math.max(0.55, rawRearDeck + rearDrop * 0.2);

  const tRoofRear = findBackwardCrossing(upper, roofRearIdx, rearUpperThreshold);
  const tRearBase =
    upper[1] >= roofPeak * 0.8
      ? 0.04
      : Math.min(tRoofRear - 0.03, findBackwardCrossing(upper, roofRearIdx, rearLowerThreshold));

  const windshieldRun = Math.max(0.03, tWindshieldBase - tRoofFront);
  const rearSlopeRun = Math.max(0.02, tRoofRear - tRearBase);

  // Mid-wheelbase rocker clearance (between front and rear wheel zones).
  const midWheelbaseLower = lower.slice(5, 11);
  const midClearance = medianOf(midWheelbaseLower, 0.1);
  const minWheelBottom = Math.min(
    medianOf(lower.slice(2, 5), 0),
    medianOf(lower.slice(11, 14), 0),
  );

  // Compute wheel-arch Sobel activity to modulate fenderFlare realistically.
  let archEdgeSum = 0;
  let archEdgeCount = 0;
  const archY0 = Math.max(minY, Math.floor(maxY - bboxH * 0.45));
  const archY1 = Math.min(maxY, Math.ceil(maxY - bboxH * 0.05));
  for (let y = archY0; y <= archY1; y++) {
    const row = y * width;
    for (let x = minX; x <= maxX; x++) {
      const relX = (x - minX) / Math.max(1, bboxW - 1);
      const inWheelBand = (relX >= 0.12 && relX <= 0.34) || (relX >= 0.66 && relX <= 0.88);
      if (inWheelBand && cleanMask[row + x]) {
        archEdgeSum += sobel[row + x];
        archEdgeCount++;
      }
    }
  }
  const meanArchEdge = archEdgeCount > 0 ? archEdgeSum / archEdgeCount : 0.18;

  const hoodNoseDrop = Math.max(0, rawHoodHeight - upper[CONTOUR_COLUMNS - 1]);
  const wheelArchRelief = Math.max(0, midClearance - minWheelBottom);

  const rawGroundClearanceRatio =
    midClearance > 0.02
      ? 0.7 + (midClearance - 0.05) * 3.8
      : 1.0 + (2.95 - aspectRatio) * 0.22;

  const rawProfile: BodyProfileParams = {
    hoodHeightRatio: rawHoodHeight,
    hoodLengthRatio: 1 - tWindshieldBase,
    roofHeightRatio: 1.0 + (3.0 - aspectRatio) * 0.14,
    cabinLengthRatio: tWindshieldBase - tRearBase,
    windshieldRake: 0.12 + windshieldRun * 2.1,
    rearSlope: upper[1] >= roofPeak * 0.82 ? 0.1 + rearSlopeRun * 0.8 : 0.12 + rearSlopeRun * 1.45,
    fenderFlare: 0.18 + wheelArchRelief * 2.2 + meanArchEdge * 0.45,
    noseTaper: 0.08 + hoodNoseDrop * 0.75 + Math.max(0, aspectRatio - 2.8) * 0.08,
    groundClearanceRatio: rawGroundClearanceRatio,
  };

  const profile = clampBodyProfileParams(rawProfile, fallbackArchetype);

  // Step 9: Infer archetype from canonical contour & profile.
  const { archetype: inferredArchetype, margin: archetypeMargin } = inferArchetypeFromContour(
    profile,
    aspectRatio,
    upper,
    options.hintArchetype,
  );

  // Step 10: Sample dominant paint hex from segmented mid-lower body belt region.
  const { hex: dominantPaintHex, paintPurity } = sampleDominantPaintHex(
    rgba,
    cleanMask,
    width,
    height,
    minX,
    maxX,
    minY,
    maxY,
    clusters,
    transparentBackdrop,
  );

  // Step 11: Compute realistic overall confidence in [0, 1].
  const coverageScore =
    coverageRatio < 0.05
      ? coverageRatio / 0.05
      : coverageRatio > 0.88
        ? clamp((1 - coverageRatio) / 0.12, 0.2, 1)
        : 1;
  const aspectScore =
    aspectRatio >= 1.7 && aspectRatio <= 4.6
      ? 1
      : clamp(1 - Math.min(Math.abs(aspectRatio - 1.7), Math.abs(aspectRatio - 4.6)) * 0.4, 0.2, 1);
  const contourCompleteness = validColCount / CONTOUR_COLUMNS;
  const meanFgContrast = fgBgDistSum / Math.max(1, fgCount);
  const contrastScore = clamp((meanFgContrast - 22) / 110, 0.25, 1);

  const confidence = roundTo(
    clamp(
      coverageScore * 0.28 +
        aspectScore * 0.22 +
        contourCompleteness * 0.18 +
        contrastScore * 0.16 +
        (0.45 + 0.55 * paintPurity) * 0.1 +
        (0.4 + 0.6 * archetypeMargin) * 0.06,
      0,
      0.98,
    ),
    4,
  );

  return {
    profile,
    inferredArchetype,
    dominantPaintHex: normalizeHex6(dominantPaintHex),
    confidence,
    backendUsed,
    elapsedMs: roundTo(Math.max(0, nowMs() - start), 2),
    coverageRatio,
  };
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';

  const chunks: string[] = [];
  const blockLimit = 3 * 8192;

  for (let offset = 0; offset < len; offset += blockLimit) {
    const end = Math.min(len, offset + blockLimit);
    let out = '';
    for (let i = offset; i < end; i += 3) {
      const b0 = bytes[i];
      const hasB1 = i + 1 < end;
      const hasB2 = i + 2 < end;
      const b1 = hasB1 ? bytes[i + 1] : 0;
      const b2 = hasB2 ? bytes[i + 2] : 0;

      const triple = (b0 << 16) | (b1 << 8) | b2;
      out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
      out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
      out += hasB1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
      out += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
    }
    chunks.push(out);
  }

  return chunks.join('');
}

function validateBridgeResponse(payload: unknown): PhotoTwinAnalysisResult {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Local NPU bridge returned an invalid response payload.');
  }

  const record = payload as Record<string, unknown>;
  const inferredArchetype: BodyArchetype = isBodyArchetype(record.inferredArchetype)
    ? record.inferredArchetype
    : 'sedan';

  const rawProfile =
    record.profile && typeof record.profile === 'object'
      ? (record.profile as Record<string, unknown>)
      : null;

  const profile = clampBodyProfileParams(rawProfile, inferredArchetype);

  const dominantPaintHex = normalizeHex6(
    typeof record.dominantPaintHex === 'string' ? record.dominantPaintHex : DEFAULT_PAINT_COLOR,
  );

  const confidence = roundTo(
    clamp(typeof record.confidence === 'number' ? record.confidence : 0.5, 0, 1),
    4,
  );

  const coverageRatio = roundTo(
    clamp(typeof record.coverageRatio === 'number' ? record.coverageRatio : 0, 0, 1),
    4,
  );

  const elapsedMs = roundTo(
    typeof record.elapsedMs === 'number' && Number.isFinite(record.elapsedMs) && record.elapsedMs >= 0
      ? record.elapsedMs
      : 0,
    2,
  );

  const backendUsed: AcceleratorBackend = isAcceleratorBackend(record.backendUsed)
    ? record.backendUsed
    : 'cpu-wasm';

  return {
    profile,
    inferredArchetype,
    dominantPaintHex,
    confidence,
    backendUsed,
    elapsedMs,
    coverageRatio,
  };
}

export async function requestLocalNpuBridgeProfile(
  file: File,
  bridgeUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<PhotoTwinAnalysisResult> {
  const sanitizedUrl = sanitizeLocalBridgeUrl(bridgeUrl ?? DEFAULT_LOCAL_NPU_BRIDGE_URL);
  if (!sanitizedUrl) {
    throw new Error(
      'Blocked local NPU bridge URL. Only http://127.0.0.1:<port> or http://localhost:<port> is permitted.',
    );
  }

  const fetchFn =
    fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchFn) {
    throw new Error('Fetch API is unavailable in this environment.');
  }

  const buffer = await file.arrayBuffer();
  const imageBase64 = uint8ArrayToBase64(new Uint8Array(buffer));

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        controller.abort();
      }, BRIDGE_ANALYZE_TIMEOUT_MS)
    : null;

  try {
    const response = await fetchFn(`${sanitizedUrl}/analyze`, {
      method: 'POST',
      signal: controller?.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        filename: file.name || 'vehicle-photo.jpg',
        mimeType: file.type || 'application/octet-stream',
        imageBase64,
      }),
    });

    if (!response.ok) {
      throw new Error(`Local NPU bridge request failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    return validateBridgeResponse(payload);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}
