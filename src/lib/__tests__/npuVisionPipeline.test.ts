import { describe, expect, it, vi } from 'vitest';
import {
  analyzeCarPhotoToTwinProfile,
  BODY_PROFILE_BOUNDS,
  DEFAULT_LOCAL_NPU_BRIDGE_URL,
  probeComputeCapabilities,
  requestLocalNpuBridgeProfile,
  sanitizeLocalBridgeUrl,
  type BodyProfileParams,
  type RgbaImageInput,
} from '../npuVisionPipeline';

function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  expect(hex).toMatch(/^#[0-9A-F]{6}$/);
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function assertValidProfileBounds(profile: BodyProfileParams): void {
  (Object.keys(BODY_PROFILE_BOUNDS) as Array<keyof BodyProfileParams>).forEach((key) => {
    const val = profile[key];
    const bound = BODY_PROFILE_BOUNDS[key];
    expect(Number.isFinite(val), `${key} must be finite`).toBe(true);
    expect(val, `${key} >= ${bound.min}`).toBeGreaterThanOrEqual(bound.min);
    expect(val, `${key} <= ${bound.max}`).toBeLessThanOrEqual(bound.max);
  });
}

interface SyntheticCarSpec {
  width: number;
  height: number;
  carLeft: number;
  carRight: number;
  carTop: number;
  carBottom: number;
  bodyRgb: [number, number, number];
  backdropRgb: [number, number, number];
  rockerClearanceFrac: number;
  wheelRadiusFrac: number;
  upperHeightAt: (tFromRear: number) => number;
  windowRange: { tStart: number; tEnd: number; bottomFrac: number };
  flipHorizontal?: boolean;
}

/**
 * Renders a deterministic studio side-profile car RGBA image (rear at t=0, nose at t=1)
 * with painted body panels, dark tinted cabin windows, dark tires + alloys, and specular sheen.
 */
function renderSyntheticCarPhoto(spec: SyntheticCarSpec): RgbaImageInput {
  const { width, height, carLeft, carRight, carTop, carBottom } = spec;
  const data = new Uint8ClampedArray(width * height * 4);
  const carW = carRight - carLeft;
  const carH = carBottom - carTop;

  // Fill bright studio backdrop with subtle vertical gradient.
  for (let y = 0; y < height; y++) {
    const grad = Math.round((y / Math.max(1, height - 1)) * 8);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, spec.backdropRgb[0] - grad);
      data[idx + 1] = Math.max(0, spec.backdropRgb[1] - grad);
      data[idx + 2] = Math.max(0, spec.backdropRgb[2] - grad);
      data[idx + 3] = 255;
    }
  }

  const wheelRadiusPx = carH * spec.wheelRadiusFrac;
  const rearWheelCx = carLeft + carW * 0.22;
  const frontWheelCx = carLeft + carW * 0.78;
  const wheelCy = carBottom - wheelRadiusPx;
  const rockerY = carBottom - carH * spec.rockerClearanceFrac;

  const setPixel = (x: number, y: number, r: number, g: number, b: number): void => {
    const drawX = spec.flipHorizontal ? width - 1 - x : x;
    if (drawX < 0 || drawX >= width || y < 0 || y >= height) return;
    const idx = (y * width + drawX) * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = 255;
  };

  // Paint car body silhouette + greenhouse window band + glossy highlight streak.
  for (let x = carLeft; x <= carRight; x++) {
    const t = (x - carLeft) / Math.max(1, carW);
    const upperFrac = Math.max(0, Math.min(1, spec.upperHeightAt(t)));
    const topY = Math.round(carBottom - upperFrac * carH);
    const botY = Math.round(rockerY);

    for (let y = topY; y <= botY; y++) {
      const yFracFromBottom = (carBottom - y) / Math.max(1, carH);

      const inWindowX = t >= spec.windowRange.tStart && t <= spec.windowRange.tEnd;
      const inWindowY =
        yFracFromBottom >= spec.windowRange.bottomFrac && yFracFromBottom <= upperFrac - 0.06;

      if (inWindowX && inWindowY) {
        // Dark tinted cabin glass
        setPixel(x, y, 22, 26, 34);
      } else if (Math.abs(yFracFromBottom - (spec.windowRange.bottomFrac - 0.05)) < 0.02) {
        // Thin bright specular highlight streak along belt shoulder
        setPixel(x, y, 248, 250, 252);
      } else {
        setPixel(x, y, spec.bodyRgb[0], spec.bodyRgb[1], spec.bodyRgb[2]);
      }
    }
  }

  // Paint front and rear dark tires + subtle metallic hubs.
  const wheels = [rearWheelCx, frontWheelCx];
  for (const cx of wheels) {
    const rOuter = wheelRadiusPx;
    const rHub = wheelRadiusPx * 0.45;
    const x0 = Math.floor(cx - rOuter);
    const x1 = Math.ceil(cx + rOuter);
    const y0 = Math.floor(wheelCy - rOuter);
    const y1 = Math.ceil(wheelCy + rOuter);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dist = Math.hypot(x - cx, y - wheelCy);
        if (dist <= rOuter) {
          if (dist <= rHub) {
            // Dark gunmetal alloy rim
            setPixel(x, y, 52, 58, 66);
          } else {
            // Dark rubber tire
            setPixel(x, y, 18, 20, 24);
          }
        }
      }
    }
  }

  return { width, height, data };
}

function buildCrimsonSuvPhoto(flipHorizontal = false, scale = 1): RgbaImageInput {
  const width = Math.round(240 * scale);
  const height = Math.round(140 * scale);
  const carLeft = Math.round(30 * scale);
  const carRight = Math.round(210 * scale); // bboxW = 180
  const carTop = Math.round(32 * scale);
  const carBottom = Math.round(108 * scale); // bboxH = 76 -> aspect ~ 2.37 (tall boxy SUV)

  return renderSyntheticCarPhoto({
    width,
    height,
    carLeft,
    carRight,
    carTop,
    carBottom,
    bodyRgb: [198, 28, 42], // Vivid crimson
    backdropRgb: [242, 244, 248],
    rockerClearanceFrac: 0.18, // High SUV ground clearance
    wheelRadiusFrac: 0.24,
    windowRange: { tStart: 0.08, tEnd: 0.67, bottomFrac: 0.66 },
    flipHorizontal,
    upperHeightAt: (t) => {
      if (t < 0.04) return 0.88 + (t / 0.04) * 0.1; // Upright SUV tailgate
      if (t < 0.64) return 1.0; // Long high flat SUV roof
      if (t < 0.73) {
        // Steep upright SUV windshield
        const p = (t - 0.64) / 0.09;
        return 1.0 - p * 0.34;
      }
      if (t < 0.95) {
        // Tall blocky hood
        const p = (t - 0.73) / 0.22;
        return 0.66 - p * 0.04;
      }
      // Blunt vertical nose
      const p = (t - 0.95) / 0.05;
      return 0.62 - p * 0.08;
    },
  });
}

function buildCyanCoupePhoto(flipHorizontal = false, scale = 1): RgbaImageInput {
  const width = Math.round(260 * scale);
  const height = Math.round(130 * scale);
  const carLeft = Math.round(22 * scale);
  const carRight = Math.round(238 * scale); // bboxW = 216
  const carTop = Math.round(42 * scale);
  const carBottom = Math.round(102 * scale); // bboxH = 60 -> aspect ~ 3.60 (low sleek coupe)

  return renderSyntheticCarPhoto({
    width,
    height,
    carLeft,
    carRight,
    carTop,
    carBottom,
    bodyRgb: [14, 165, 233], // Electric cyan-blue
    backdropRgb: [244, 246, 250],
    rockerClearanceFrac: 0.075, // Low sports ground clearance
    wheelRadiusFrac: 0.24,
    windowRange: { tStart: 0.2, tEnd: 0.61, bottomFrac: 0.56 },
    flipHorizontal,
    upperHeightAt: (t) => {
      if (t < 0.04) return 0.48 + (t / 0.04) * 0.07; // Low tail
      if (t < 0.36) {
        // Long sweeping fastback rear slope
        const p = (t - 0.04) / 0.32;
        return 0.55 + p * 0.45;
      }
      if (t < 0.49) return 1.0; // Compact low coupe roof peak
      if (t < 0.65) {
        // Steeply raked sports windshield
        const p = (t - 0.49) / 0.16;
        return 1.0 - p * 0.5;
      }
      if (t < 0.92) {
        // Long sleek tapering hood
        const p = (t - 0.65) / 0.27;
        return 0.5 - p * 0.08;
      }
      // Low aerodynamic wedge nose
      const p = (t - 0.92) / 0.08;
      return 0.42 - p * 0.14;
    },
  });
}

describe('sanitizeLocalBridgeUrl', () => {
  it('allows valid loopback URLs and normalizes trailing slashes & casing', () => {
    expect(sanitizeLocalBridgeUrl(DEFAULT_LOCAL_NPU_BRIDGE_URL)).toBe('http://127.0.0.1:8765');
    expect(sanitizeLocalBridgeUrl('http://127.0.0.1:8765/')).toBe('http://127.0.0.1:8765');
    expect(sanitizeLocalBridgeUrl('http://localhost:8765')).toBe('http://localhost:8765');
    expect(sanitizeLocalBridgeUrl('  http://LOCALHOST:9001/  ')).toBe('http://localhost:9001');
    expect(sanitizeLocalBridgeUrl('http://127.0.0.1:80')).toBe('http://127.0.0.1:80');
    expect(sanitizeLocalBridgeUrl('http://localhost:65535')).toBe('http://localhost:65535');
  });

  it('rejects external hosts, LAN IPs, non-http schemes, credentials, paths, and invalid ports', () => {
    const blocked = [
      '',
      '   ',
      'https://evil.com',
      'https://evil.com:8765',
      'http://192.168.1.5:8765',
      'http://10.0.0.2:8765',
      'http://0.0.0.0:8765',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://localhost:8765',
      'https://127.0.0.1:8765',
      'http://user:pass@localhost:8765',
      'http://user@127.0.0.1:8765',
      'http://localhost:abc',
      'http://localhost:0',
      'http://localhost:65536',
      'http://localhost:08765',
      'http://localhost',
      'http://127.0.0.1:8765/analyze',
      'http://localhost:8765/../health',
      'http://localhost:8765/?foo=bar',
      'http://localhost:8765/#hash',
      'http://localhost.evil.com:8765',
      'http://127.0.0.1:8765@evil.com',
    ];

    for (const url of blocked) {
      expect(sanitizeLocalBridgeUrl(url), `expected reject for "${url}"`).toBeNull();
    }
  });
});

describe('probeComputeCapabilities', () => {
  const failingFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNREFUSED'));

  it('selects openvino-npu when local OpenVINO bridge reports NPU', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, devices: ['NPU', 'GPU', 'CPU'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const report = await probeComputeCapabilities({
      bridgeUrl: 'http://127.0.0.1:8765',
      fetchImpl: mockFetch,
      navigatorObj: {
        ml: { createContext: async () => ({}) },
        gpu: { requestAdapter: async () => ({}) },
      },
    });

    expect(report.preferredBackend).toBe('openvino-npu');
    expect(report.label).toBe('Intel NPU (OpenVINO)');
    expect(report.localBridgeOnline).toBe(true);
    expect(report.localBridgeDevices).toEqual(['NPU', 'GPU', 'CPU']);
    expect(report.hasWebNnNpu).toBe(true);
    expect(report.hasWebNnGpu).toBe(true);
    expect(report.hasWebGpu).toBe(true);
  });

  it('selects openvino-igpu when local OpenVINO bridge reports GPU without NPU', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, devices: ['GPU', 'CPU'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const report = await probeComputeCapabilities({
      bridgeUrl: 'http://localhost:8765/',
      fetchImpl: mockFetch,
      navigatorObj: {},
    });

    expect(report.preferredBackend).toBe('openvino-igpu');
    expect(report.label).toBe('Intel iGPU (OpenVINO)');
    expect(report.localBridgeOnline).toBe(true);
    expect(report.localBridgeDevices).toEqual(['GPU', 'CPU']);
  });

  it('selects webnn-npu when bridge is offline and navigator.ml NPU context succeeds', async () => {
    const destroySpy = vi.fn();
    const report = await probeComputeCapabilities({
      fetchImpl: failingFetch,
      navigatorObj: {
        ml: {
          createContext: async (opts?: { deviceType?: string }) =>
            opts?.deviceType === 'npu' ? { destroy: destroySpy } : null,
        },
        gpu: { requestAdapter: async () => ({}) },
      },
    });

    expect(report.preferredBackend).toBe('webnn-npu');
    expect(report.label).toBe('WebNN NPU');
    expect(report.hasWebNnNpu).toBe(true);
    expect(report.hasWebNnGpu).toBe(false);
    expect(report.hasWebGpu).toBe(true);
    expect(report.localBridgeOnline).toBe(false);
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('selects webnn-gpu when NPU is unavailable but WebNN GPU succeeds', async () => {
    const report = await probeComputeCapabilities({
      fetchImpl: failingFetch,
      navigatorObj: {
        ml: {
          createContext: async (opts?: { deviceType?: string }) => {
            if (opts?.deviceType === 'npu') {
              throw new Error('NPU not supported');
            }
            return { device: 'gpu' };
          },
        },
        gpu: { requestAdapter: async () => ({}) },
      },
    });

    expect(report.preferredBackend).toBe('webnn-gpu');
    expect(report.label).toBe('WebNN GPU');
    expect(report.hasWebNnNpu).toBe(false);
    expect(report.hasWebNnGpu).toBe(true);
    expect(report.hasWebGpu).toBe(true);
  });

  it('selects webgpu when only navigator.gpu adapter is available', async () => {
    const report = await probeComputeCapabilities({
      fetchImpl: failingFetch,
      navigatorObj: {
        gpu: { requestAdapter: async () => ({ name: 'MockAdapter' }) },
      },
    });

    expect(report.preferredBackend).toBe('webgpu');
    expect(report.label).toBe('WebGPU');
    expect(report.hasWebNnNpu).toBe(false);
    expect(report.hasWebNnGpu).toBe(false);
    expect(report.hasWebGpu).toBe(true);
  });

  it('falls back cleanly to cpu-wasm without throwing when all probes fail', async () => {
    const report = await probeComputeCapabilities({
      bridgeUrl: 'https://evil.com',
      fetchImpl: failingFetch,
      navigatorObj: {
        ml: {
          createContext: async () => {
            throw new Error('Unsupported');
          },
        },
        gpu: {
          requestAdapter: async () => {
            throw new Error('No GPU');
          },
        },
      },
    });

    expect(report.preferredBackend).toBe('cpu-wasm');
    expect(report.label).toBe('On-Device CPU');
    expect(report.hasWebNnNpu).toBe(false);
    expect(report.hasWebNnGpu).toBe(false);
    expect(report.hasWebGpu).toBe(false);
    expect(report.localBridgeOnline).toBe(false);
    expect(report.localBridgeDevices).toEqual([]);
  });
});

describe('analyzeCarPhotoToTwinProfile', () => {
  it('distinguishes a tall boxy crimson SUV from a low sleek cyan coupe with accurate paint & bounds', async () => {
    const suvPhoto = buildCrimsonSuvPhoto(false);
    const coupePhoto = buildCyanCoupePhoto(false);

    const suvResult = await analyzeCarPhotoToTwinProfile(suvPhoto);
    const coupeResult = await analyzeCarPhotoToTwinProfile(coupePhoto);

    // Distinct inferred archetypes
    expect(suvResult.inferredArchetype).toBe('suv');
    expect(coupeResult.inferredArchetype).toBe('coupe');

    // Distinct silhouette profile parameters matching physical geometry
    expect(suvResult.profile.roofHeightRatio).toBeGreaterThan(coupeResult.profile.roofHeightRatio);
    expect(suvResult.profile.groundClearanceRatio).toBeGreaterThan(
      coupeResult.profile.groundClearanceRatio,
    );
    expect(suvResult.profile.hoodHeightRatio).toBeGreaterThan(coupeResult.profile.hoodHeightRatio);
    expect(coupeResult.profile.rearSlope).toBeGreaterThan(suvResult.profile.rearSlope);
    expect(coupeResult.profile.windshieldRake).toBeGreaterThan(suvResult.profile.windshieldRake);
    expect(coupeResult.profile.hoodLengthRatio).toBeGreaterThan(suvResult.profile.hoodLengthRatio);

    // Accurate paint hex recovery
    const suvRgb = parseHexRgb(suvResult.dominantPaintHex);
    expect(suvRgb.r).toBeGreaterThan(suvRgb.g + 60);
    expect(suvRgb.r).toBeGreaterThan(suvRgb.b + 60);

    const coupeRgb = parseHexRgb(coupeResult.dominantPaintHex);
    expect(coupeRgb.b).toBeGreaterThan(coupeRgb.r + 60);
    expect(coupeRgb.g).toBeGreaterThan(coupeRgb.r + 40);

    // Strict bounds, realistic confidence, positive coverage, and timing
    for (const res of [suvResult, coupeResult]) {
      assertValidProfileBounds(res.profile);
      expect(res.confidence).toBeGreaterThan(0.35);
      expect(res.confidence).toBeLessThanOrEqual(1);
      expect(res.coverageRatio).toBeGreaterThan(0.1);
      expect(res.coverageRatio).toBeLessThan(0.95);
      expect(res.elapsedMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('auto-detects orientation consistently for left-facing and right-facing car photos', async () => {
    const rightFacingSuv = await analyzeCarPhotoToTwinProfile(buildCrimsonSuvPhoto(false));
    const leftFacingSuv = await analyzeCarPhotoToTwinProfile(buildCrimsonSuvPhoto(true));

    expect(leftFacingSuv.inferredArchetype).toBe('suv');
    expect(
      Math.abs(leftFacingSuv.profile.hoodLengthRatio - rightFacingSuv.profile.hoodLengthRatio),
    ).toBeLessThan(0.05);
    expect(
      Math.abs(leftFacingSuv.profile.rearSlope - rightFacingSuv.profile.rearSlope),
    ).toBeLessThan(0.05);

    const rightFacingCoupe = await analyzeCarPhotoToTwinProfile(buildCyanCoupePhoto(false));
    const leftFacingCoupe = await analyzeCarPhotoToTwinProfile(buildCyanCoupePhoto(true));

    expect(leftFacingCoupe.inferredArchetype).toBe('coupe');
    expect(
      Math.abs(leftFacingCoupe.profile.rearSlope - rightFacingCoupe.profile.rearSlope),
    ).toBeLessThan(0.06);
  });

  it('downsamples large images efficiently and keeps all params bounded', async () => {
    const largeCoupe = buildCyanCoupePhoto(false, 2.5); // 650x325 RGBA
    const result = await analyzeCarPhotoToTwinProfile(largeCoupe);

    expect(result.inferredArchetype).toBe('coupe');
    assertValidProfileBounds(result.profile);
    expect(result.confidence).toBeGreaterThan(0.35);
    expect(result.coverageRatio).toBeGreaterThan(0.1);
  });

  it('uses WebNN MLGraphBuilder luminance pass when available and handles blank frames safely', async () => {
    const globalRecord = globalThis as Record<string, unknown>;
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const prevBuilder = globalRecord.MLGraphBuilder;

    class MockMLGraphBuilder {
      input(name: string) {
        return { kind: 'input', name };
      }
      constant(_desc: unknown, buf: Float32Array) {
        return { kind: 'const', buf };
      }
      conv2d(input: unknown, filter: unknown) {
        return { kind: 'conv2d', input, filter };
      }
      async build(outputs: Record<string, unknown>) {
        return { outputs };
      }
    }

    try {
      globalRecord.MLGraphBuilder = MockMLGraphBuilder;
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          ml: {
            createContext: async ({ deviceType }: { deviceType?: string }) =>
              deviceType === 'npu'
                ? {
                    compute: async (
                      _graph: unknown,
                      inputs: { rgb: Float32Array },
                      outputs: { luma: Float32Array },
                    ) => {
                      const n = outputs.luma.length;
                      for (let i = 0; i < n; i++) {
                        outputs.luma[i] =
                          0.2126 * inputs.rgb[i] +
                          0.7152 * inputs.rgb[n + i] +
                          0.0722 * inputs.rgb[2 * n + i];
                      }
                    },
                  }
                : null,
          },
        },
      });

      const webnnResult = await analyzeCarPhotoToTwinProfile(buildCrimsonSuvPhoto(false), {
        preferredBackend: 'webnn-npu',
      });
      expect(webnnResult.backendUsed).toBe('webnn-npu');
      expect(webnnResult.inferredArchetype).toBe('suv');
      assertValidProfileBounds(webnnResult.profile);
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
      } else {
        delete globalRecord.navigator;
      }
      if (prevBuilder !== undefined) {
        globalRecord.MLGraphBuilder = prevBuilder;
      } else {
        delete globalRecord.MLGraphBuilder;
      }
    }

    // Blank uniform frame falls back cleanly without throwing
    const blankData = new Uint8ClampedArray(64 * 48 * 4).fill(240);
    const blankResult = await analyzeCarPhotoToTwinProfile(
      { width: 64, height: 48, data: blankData },
      { hintArchetype: 'hatchback' },
    );
    expect(blankResult.inferredArchetype).toBe('hatchback');
    expect(blankResult.coverageRatio).toBe(0);
    expect(blankResult.confidence).toBeLessThanOrEqual(0.15);
    assertValidProfileBounds(blankResult.profile);
  });
});

describe('requestLocalNpuBridgeProfile', () => {
  it('posts base64 JSON to sanitized loopback /analyze and strictly clamps response fields', async () => {
    const rawFile = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'xtrail.png', {
      type: 'image/png',
    });

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          profile: {
            hoodHeightRatio: 9.9, // above max -> clamp to 0.85
            hoodLengthRatio: -1, // below min -> clamp to 0.18
            roofHeightRatio: 1.06,
            cabinLengthRatio: Number.NaN, // fallback to suv default
            windshieldRake: 0.25,
            rearSlope: 0.01, // below min -> clamp to 0.08
            fenderFlare: 2.5, // above max -> clamp to 1.0
            noseTaper: 0.14,
            groundClearanceRatio: 3.0, // above max -> clamp to 1.4
          },
          inferredArchetype: 'suv',
          dominantPaintHex: '#c21', // shorthand lowercase -> #CC2211
          confidence: 1.7,
          backendUsed: 'openvino-npu',
          elapsedMs: 12.345,
          coverageRatio: -0.2,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const result = await requestLocalNpuBridgeProfile(
      rawFile,
      'http://localhost:8765/',
      mockFetch,
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('http://localhost:8765/analyze');
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(String(init?.body)) as Record<string, string>;
    expect(sentBody.filename).toBe('xtrail.png');
    expect(sentBody.mimeType).toBe('image/png');
    expect(sentBody.imageBase64).toBe('iVBORw0KGgo=');

    assertValidProfileBounds(result.profile);
    expect(result.profile.hoodHeightRatio).toBe(BODY_PROFILE_BOUNDS.hoodHeightRatio.max);
    expect(result.profile.hoodLengthRatio).toBe(BODY_PROFILE_BOUNDS.hoodLengthRatio.min);
    expect(result.profile.rearSlope).toBe(BODY_PROFILE_BOUNDS.rearSlope.min);
    expect(result.profile.fenderFlare).toBe(BODY_PROFILE_BOUNDS.fenderFlare.max);
    expect(result.profile.groundClearanceRatio).toBe(
      BODY_PROFILE_BOUNDS.groundClearanceRatio.max,
    );
    expect(result.inferredArchetype).toBe('suv');
    expect(result.dominantPaintHex).toBe('#CC2211');
    expect(result.confidence).toBe(1);
    expect(result.coverageRatio).toBe(0);
    expect(result.backendUsed).toBe('openvino-npu');
    expect(result.elapsedMs).toBe(12.35);
  });

  it('rejects external and LAN bridge URLs before calling fetch', async () => {
    const rawFile = new File([new Uint8Array([1, 2, 3])], 'car.jpg', { type: 'image/jpeg' });
    const spyFetch = vi.fn<typeof fetch>();

    await expect(
      requestLocalNpuBridgeProfile(rawFile, 'https://evil.com', spyFetch),
    ).rejects.toThrow(/Blocked local NPU bridge URL/i);

    await expect(
      requestLocalNpuBridgeProfile(rawFile, 'http://192.168.1.5:8765', spyFetch),
    ).rejects.toThrow(/Blocked local NPU bridge URL/i);

    expect(spyFetch).not.toHaveBeenCalled();
  });

  it('throws on non-2xx HTTP responses from local bridge', async () => {
    const rawFile = new File([new Uint8Array([1, 2, 3])], 'car.jpg', { type: 'image/jpeg' });
    const failingBridge = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'too large' }), { status: 413 }));

    await expect(
      requestLocalNpuBridgeProfile(rawFile, 'http://127.0.0.1:8765', failingBridge),
    ).rejects.toThrow(/HTTP 413/);
  });
});
