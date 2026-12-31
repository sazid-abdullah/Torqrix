import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  createAutomotiveTexturePack,
  disposeAutomotiveTexturePack,
  generateBrakeRotorColorBuffer,
  generateGrilleTextureBuffers,
  generateHeadlightTextureBuffers,
  generatePaintFlakeNormalBuffer,
  generatePaintFlakeRoughnessBuffer,
  generateTaillightTextureBuffers,
  generateTireTreadBumpBuffer,
  type AutomotivePbrTexturePack,
  type RgbaPixelBuffer,
} from '../automotivePbrTextures';

interface ChannelStats {
  meanR: number;
  meanG: number;
  meanB: number;
  stdR: number;
  stdG: number;
  stdB: number;
  minAlpha: number;
  maxAlpha: number;
  minLuma: number;
  maxLuma: number;
}

function analyzeRgbaBuffer(buffer: RgbaPixelBuffer): ChannelStats {
  const { width, height, data } = buffer;
  const pixelCount = width * height;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let minAlpha = 255;
  let maxAlpha = 0;
  let minLuma = 255;
  let maxLuma = 0;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    sumR += r;
    sumG += g;
    sumB += b;
    if (a < minAlpha) minAlpha = a;
    if (a > maxAlpha) maxAlpha = a;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (luma < minLuma) minLuma = luma;
    if (luma > maxLuma) maxLuma = luma;
  }

  const meanR = sumR / pixelCount;
  const meanG = sumG / pixelCount;
  const meanB = sumB / pixelCount;

  let varR = 0;
  let varG = 0;
  let varB = 0;
  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - meanR;
    const dg = data[i + 1] - meanG;
    const db = data[i + 2] - meanB;
    varR += dr * dr;
    varG += dg * dg;
    varB += db * db;
  }

  return {
    meanR,
    meanG,
    meanB,
    stdR: Math.sqrt(varR / pixelCount),
    stdG: Math.sqrt(varG / pixelCount),
    stdB: Math.sqrt(varB / pixelCount),
    minAlpha,
    maxAlpha,
    minLuma,
    maxLuma,
  };
}

function expectValidRgba(buffer: RgbaPixelBuffer, expectedW: number, expectedH: number): void {
  expect(buffer.width).toBe(expectedW);
  expect(buffer.height).toBe(expectedH);
  expect(buffer.data).toBeInstanceOf(Uint8Array);
  expect(buffer.data.length).toBe(expectedW * expectedH * 4);

  const stats = analyzeRgbaBuffer(buffer);
  expect(stats.minAlpha).toBe(255);
  expect(stats.maxAlpha).toBe(255);
}

function expectIdenticalBuffers(a: RgbaPixelBuffer, b: RgbaPixelBuffer): void {
  expect(a.width).toBe(b.width);
  expect(a.height).toBe(b.height);
  expect(a.data.length).toBe(b.data.length);
  let mismatchIndex = -1;
  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) {
      mismatchIndex = i;
      break;
    }
  }
  expect(mismatchIndex).toBe(-1);
}

function expectNonUniformVariance(buffer: RgbaPixelBuffer, minChannelStd = 4): void {
  const stats = analyzeRgbaBuffer(buffer);
  const maxStd = Math.max(stats.stdR, stats.stdG, stats.stdB);
  expect(maxStd).toBeGreaterThanOrEqual(minChannelStd);
  expect(stats.maxLuma - stats.minLuma).toBeGreaterThan(15);
}

function expectGrayscale(buffer: RgbaPixelBuffer): void {
  let nonGrayPixels = 0;
  for (let i = 0; i < buffer.data.length; i += 4) {
    if (buffer.data[i] !== buffer.data[i + 1] || buffer.data[i + 1] !== buffer.data[i + 2]) {
      nonGrayPixels++;
    }
  }
  expect(nonGrayPixels).toBe(0);
}

describe('procedural automotive PBR pixel-buffer generators', () => {
  it('generatePaintFlakeNormalBuffer produces deterministic, unit-length tangent normals centered near (128, 128, 245)', () => {
    const first = generatePaintFlakeNormalBuffer();
    const second = generatePaintFlakeNormalBuffer();

    expectValidRgba(first, 128, 128);
    expectIdenticalBuffers(first, second);
    expectNonUniformVariance(first, 12);

    const stats = analyzeRgbaBuffer(first);
    expect(stats.meanR).toBeGreaterThanOrEqual(123);
    expect(stats.meanR).toBeLessThanOrEqual(133);
    expect(stats.meanG).toBeGreaterThanOrEqual(123);
    expect(stats.meanG).toBeLessThanOrEqual(133);
    expect(stats.meanB).toBeGreaterThanOrEqual(240);
    expect(stats.meanB).toBeLessThanOrEqual(250);

    // Every texel decodes to a valid normalized unit vector with positive tangent-space Z
    let minNz = Infinity;
    let minLen = Infinity;
    let maxLen = 0;
    for (let i = 0; i < first.data.length; i += 4) {
      const nx = (first.data[i] / 255) * 2 - 1;
      const ny = (first.data[i + 1] / 255) * 2 - 1;
      const nz = (first.data[i + 2] / 255) * 2 - 1;
      const length = Math.hypot(nx, ny, nz);
      if (nz < minNz) minNz = nz;
      if (length < minLen) minLen = length;
      if (length > maxLen) maxLen = length;
    }
    expect(minNz).toBeGreaterThan(0.6);
    expect(minLen).toBeGreaterThan(0.96);
    expect(maxLen).toBeLessThan(1.04);
  });

  it('generatePaintFlakeRoughnessBuffer produces deterministic tileable grayscale micro-roughness', () => {
    const first = generatePaintFlakeRoughnessBuffer();
    const second = generatePaintFlakeRoughnessBuffer();

    expectValidRgba(first, 128, 128);
    expectIdenticalBuffers(first, second);
    expectGrayscale(first);
    expectNonUniformVariance(first, 12);

    const stats = analyzeRgbaBuffer(first);
    expect(stats.meanR).toBeGreaterThan(135);
    expect(stats.meanR).toBeLessThan(225);
  });

  it('generateHeadlightTextureBuffers produces detailed projectors + bright cyan-white LED DRL over dark emissive mask', () => {
    const first = generateHeadlightTextureBuffers();
    const second = generateHeadlightTextureBuffers();

    expectValidRgba(first.color, 256, 128);
    expectValidRgba(first.emissive, 256, 128);
    expectIdenticalBuffers(first.color, second.color);
    expectIdenticalBuffers(first.emissive, second.emissive);
    expectNonUniformVariance(first.color, 35);
    expectNonUniformVariance(first.emissive, 35);

    const pixelCount = first.emissive.width * first.emissive.height;
    let darkMaskedPixels = 0;
    let brightEmissivePixels = 0;
    let cyanWhitePixels = 0;

    for (let i = 0; i < first.emissive.data.length; i += 4) {
      const r = first.emissive.data[i];
      const g = first.emissive.data[i + 1];
      const b = first.emissive.data[i + 2];
      const maxC = Math.max(r, g, b);
      if (maxC <= 5) darkMaskedPixels++;
      if (maxC >= 200) brightEmissivePixels++;
      if (b >= 210 && g >= 180) cyanWhitePixels++;
    }

    // Majority of bezel stays dark while DRL & projector optics illuminate brightly
    expect(darkMaskedPixels / pixelCount).toBeGreaterThan(0.45);
    expect(brightEmissivePixels / pixelCount).toBeGreaterThan(0.05);
    expect(cyanWhitePixels / pixelCount).toBeGreaterThan(0.05);
  });

  it('generateTaillightTextureBuffers produces smoked housing + crimson LED blade & inner optical emissive elements', () => {
    const first = generateTaillightTextureBuffers();
    const second = generateTaillightTextureBuffers();

    expectValidRgba(first.color, 256, 128);
    expectValidRgba(first.emissive, 256, 128);
    expectIdenticalBuffers(first.color, second.color);
    expectIdenticalBuffers(first.emissive, second.emissive);
    expectNonUniformVariance(first.color, 35);
    expectNonUniformVariance(first.emissive, 35);

    const pixelCount = first.emissive.width * first.emissive.height;
    let darkMaskedPixels = 0;
    let crimsonBrightPixels = 0;

    for (let i = 0; i < first.emissive.data.length; i += 4) {
      const r = first.emissive.data[i];
      const g = first.emissive.data[i + 1];
      const b = first.emissive.data[i + 2];
      if (Math.max(r, g, b) <= 5) darkMaskedPixels++;
      if (r >= 200 && r > g * 3 && r > b * 3) crimsonBrightPixels++;
    }

    expect(darkMaskedPixels / pixelCount).toBeGreaterThan(0.35);
    expect(crimsonBrightPixels / pixelCount).toBeGreaterThan(0.08);
  });

  it('generateGrilleTextureBuffers produces seamless hexagonal honeycomb color + Z-dominant beveled normal map', () => {
    const first = generateGrilleTextureBuffers();
    const second = generateGrilleTextureBuffers();

    expectValidRgba(first.color, 128, 128);
    expectValidRgba(first.normal, 128, 128);
    expectIdenticalBuffers(first.color, second.color);
    expectIdenticalBuffers(first.normal, second.normal);
    expectNonUniformVariance(first.color, 25);
    expectNonUniformVariance(first.normal, 15);

    const normalStats = analyzeRgbaBuffer(first.normal);
    expect(normalStats.meanB).toBeGreaterThanOrEqual(180);
    expect(normalStats.meanR).toBeGreaterThanOrEqual(120);
    expect(normalStats.meanR).toBeLessThanOrEqual(136);
    expect(normalStats.meanG).toBeGreaterThanOrEqual(120);
    expect(normalStats.meanG).toBeLessThanOrEqual(136);

    // Check seamless edge wrap on height/color across opposing borders
    const dim = first.color.width;
    let horizSeamDelta = 0;
    let vertSeamDelta = 0;
    for (let i = 0; i < dim; i++) {
      const leftIdx = (i * dim + 0) * 4;
      const rightIdx = (i * dim + (dim - 1)) * 4;
      horizSeamDelta += Math.abs(first.color.data[leftIdx] - first.color.data[rightIdx]);

      const topIdx = (0 * dim + i) * 4;
      const botIdx = ((dim - 1) * dim + i) * 4;
      vertSeamDelta += Math.abs(first.color.data[topIdx] - first.color.data[botIdx]);
    }
    expect(horizSeamDelta / dim).toBeLessThan(28);
    expect(vertSeamDelta / dim).toBeLessThan(28);
  });

  it('generateTireTreadBumpBuffer produces deterministic tileable grayscale V-groove tread height map', () => {
    const first = generateTireTreadBumpBuffer();
    const second = generateTireTreadBumpBuffer();

    expectValidRgba(first, 128, 128);
    expectIdenticalBuffers(first, second);
    expectGrayscale(first);
    expectNonUniformVariance(first, 40);

    const stats = analyzeRgbaBuffer(first);
    // Deep grooves and raised rubber tread blocks both clearly represented
    expect(stats.minLuma).toBeLessThan(55);
    expect(stats.maxLuma).toBeGreaterThan(210);

    // Seamless edge wrap in both circumferential (U) and axial (V) directions
    const dim = first.width;
    let uSeamDelta = 0;
    let vSeamDelta = 0;
    for (let i = 0; i < dim; i++) {
      uSeamDelta += Math.abs(
        first.data[(i * dim + 0) * 4] - first.data[(i * dim + (dim - 1)) * 4],
      );
      vSeamDelta += Math.abs(
        first.data[(0 * dim + i) * 4] - first.data[((dim - 1) * dim + i) * 4],
      );
    }
    expect(uSeamDelta / dim).toBeLessThan(28);
    expect(vSeamDelta / dim).toBeLessThan(28);
  });

  it('generateBrakeRotorColorBuffer produces brushed metallic disc, dark anodized hub hat, and cross-drilled holes', () => {
    const first = generateBrakeRotorColorBuffer();
    const second = generateBrakeRotorColorBuffer();

    expectValidRgba(first, 128, 128);
    expectIdenticalBuffers(first, second);
    expectNonUniformVariance(first, 45);

    // Sample hub center vs swept steel friction track to confirm radial rotor anatomy
    const dim = first.width;
    const hubIdx = (Math.floor(dim * 0.5) * dim + Math.floor(dim * 0.5)) * 4;
    const hatIdx = (Math.floor(dim * 0.5) * dim + Math.floor(dim * 0.62)) * 4;
    const discIdx = (Math.floor(dim * 0.5) * dim + Math.floor(dim * 0.85)) * 4;

    const hubLuma = first.data[hubIdx];
    const hatLuma = first.data[hatIdx];
    const discLuma = first.data[discIdx];

    expect(hubLuma).toBeLessThan(50);
    expect(hatLuma).toBeLessThan(95);
    expect(discLuma).toBeGreaterThan(150);

    // Cross-drilled ventilation holes create dark pockets within the bright swept disc zone
    let darkVentPixelsInSweptRing = 0;
    for (let y = 0; y < dim; y++) {
      const ny = ((y + 0.5) / dim) * 2 - 1;
      for (let x = 0; x < dim; x++) {
        const nx = ((x + 0.5) / dim) * 2 - 1;
        const r = Math.hypot(nx, ny);
        if (r > 0.48 && r < 0.88) {
          const idx = (y * dim + x) * 4;
          if (first.data[idx] < 45) darkVentPixelsInSweptRing++;
        }
      }
    }
    expect(darkVentPixelsInSweptRing).toBeGreaterThan(20);
  });

  it('supports custom sizes cleanly with exact RGBA byte length and zero DOM dependency', () => {
    expectValidRgba(generatePaintFlakeNormalBuffer(64), 64, 64);
    expectValidRgba(generatePaintFlakeRoughnessBuffer(64), 64, 64);

    const hl = generateHeadlightTextureBuffers(128, 64);
    expectValidRgba(hl.color, 128, 64);
    expectValidRgba(hl.emissive, 128, 64);

    const tl = generateTaillightTextureBuffers(128, 64);
    expectValidRgba(tl.color, 128, 64);
    expectValidRgba(tl.emissive, 128, 64);

    const gr = generateGrilleTextureBuffers(64);
    expectValidRgba(gr.color, 64, 64);
    expectValidRgba(gr.normal, 64, 64);

    expectValidRgba(generateTireTreadBumpBuffer(64), 64, 64);
    expectValidRgba(generateBrakeRotorColorBuffer(64), 64, 64);
  });
});

describe('createAutomotiveTexturePack & disposeAutomotiveTexturePack', () => {
  it('constructs all 10 THREE.DataTexture instances cleanly in Node with exact wrapping, colorSpace, and filtering', () => {
    const pack = createAutomotiveTexturePack();

    const expectedConfig: Record<
      keyof AutomotivePbrTexturePack,
      {
        wrap: THREE.Wrapping;
        colorSpace: THREE.ColorSpace;
        width: number;
        height: number;
        minRepeatX: number;
      }
    > = {
      paintNormalMap: {
        wrap: THREE.RepeatWrapping,
        colorSpace: THREE.NoColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 2,
      },
      paintRoughnessMap: {
        wrap: THREE.RepeatWrapping,
        colorSpace: THREE.NoColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 2,
      },
      headlightMap: {
        wrap: THREE.ClampToEdgeWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 256,
        height: 128,
        minRepeatX: 1,
      },
      headlightEmissiveMap: {
        wrap: THREE.ClampToEdgeWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 256,
        height: 128,
        minRepeatX: 1,
      },
      taillightMap: {
        wrap: THREE.ClampToEdgeWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 256,
        height: 128,
        minRepeatX: 1,
      },
      taillightEmissiveMap: {
        wrap: THREE.ClampToEdgeWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 256,
        height: 128,
        minRepeatX: 1,
      },
      grilleMap: {
        wrap: THREE.RepeatWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 2,
      },
      grilleNormalMap: {
        wrap: THREE.RepeatWrapping,
        colorSpace: THREE.NoColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 2,
      },
      tireTreadBumpMap: {
        wrap: THREE.RepeatWrapping,
        colorSpace: THREE.NoColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 2,
      },
      brakeRotorMap: {
        wrap: THREE.ClampToEdgeWrapping,
        colorSpace: THREE.SRGBColorSpace,
        width: 128,
        height: 128,
        minRepeatX: 1,
      },
    };

    const keys = Object.keys(expectedConfig) as (keyof AutomotivePbrTexturePack)[];
    expect(keys.length).toBe(10);

    for (const key of keys) {
      const tex = pack[key];
      const cfg = expectedConfig[key];

      expect(tex).toBeInstanceOf(THREE.DataTexture);
      expect(tex.image.width).toBe(cfg.width);
      expect(tex.image.height).toBe(cfg.height);
      expect(tex.image.width).toBeLessThanOrEqual(256);
      expect(tex.image.height).toBeLessThanOrEqual(256);
      expect(tex.wrapS).toBe(cfg.wrap);
      expect(tex.wrapT).toBe(cfg.wrap);
      expect(tex.repeat.x).toBeGreaterThanOrEqual(cfg.minRepeatX);
      expect(tex.colorSpace).toBe(cfg.colorSpace);
      expect(tex.magFilter).toBe(THREE.LinearFilter);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.generateMipmaps).toBe(true);
      expect(tex.version).toBeGreaterThan(0);
    }

    expect(() => disposeAutomotiveTexturePack(pack)).not.toThrow();
  });
});
