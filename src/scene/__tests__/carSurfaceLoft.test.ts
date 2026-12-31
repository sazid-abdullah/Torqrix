import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ARCHETYPE_BASE_DIMENSIONS } from '../../lib/carResolver';
import type { BodyArchetype } from '../../types/vehicle';
import {
  BODY_PROFILE_BOUNDS,
  buildLoftedCarGeometries,
  computeLoftedCarMetrics,
  disposeLoftedCarGeometries,
  getDefaultBodyProfile,
  sanitizeBodyProfileParams,
  type BodyProfileParams,
  type LoftedCarMetrics,
} from '../carSurfaceLoft';

const ALL_ARCHETYPES: readonly BodyArchetype[] = [
  'suv',
  'sedan',
  'hatchback',
  'pickup',
  'coupe',
];

const PROFILE_KEYS = Object.keys(BODY_PROFILE_BOUNDS) as (keyof BodyProfileParams)[];

function computeSignedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position');
  const idx = geo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let volume = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    cross.crossVectors(b, c);
    volume += a.dot(cross) / 6;
  }

  return volume;
}

function countWheelIntrusions(
  geo: THREE.BufferGeometry,
  metrics: LoftedCarMetrics,
): number {
  const pos = geo.getAttribute('position');
  const wheelCenters: readonly [number, number, number][] = [
    [metrics.wheelTrackX, metrics.wr, metrics.zFrontAxle],
    [-metrics.wheelTrackX, metrics.wr, metrics.zFrontAxle],
    [metrics.wheelTrackX, metrics.wr, metrics.zRearAxle],
    [-metrics.wheelTrackX, metrics.wr, metrics.zRearAxle],
  ];

  let intrusions = 0;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    for (const [wx, wy, wz] of wheelCenters) {
      if (Math.abs(vx - wx) < metrics.wheelWidth / 2 - 0.002) {
        if (Math.hypot(vy - wy, vz - wz) < metrics.wr + 0.015) {
          intrusions++;
        }
      }
    }
  }
  return intrusions;
}

function maxAbsXInZRange(
  geo: THREE.BufferGeometry,
  predicate: (z: number) => boolean,
): { maxAbsX: number; count: number } {
  const pos = geo.getAttribute('position');
  let maxAbsX = 0;
  let count = 0;
  for (let i = 0; i < pos.count; i++) {
    const vz = pos.getZ(i);
    if (predicate(vz)) {
      count++;
      const ax = Math.abs(pos.getX(i));
      if (ax > maxAbsX) maxAbsX = ax;
    }
  }
  return { maxAbsX, count };
}

function assertAllFinite(array: THREE.TypedArray): void {
  for (let i = 0; i < array.length; i++) {
    expect(Number.isFinite(array[i])).toBe(true);
  }
}

describe('BodyProfileParams defaults & sanitization', () => {
  it('provides distinct valid defaults per archetype with neutral roof & clearance baselines', () => {
    const serialized = new Set<string>();

    for (const archetype of ALL_ARCHETYPES) {
      const profile = getDefaultBodyProfile(archetype);
      expect(profile.roofHeightRatio).toBe(1.0);
      expect(profile.groundClearanceRatio).toBe(1.0);

      for (const key of PROFILE_KEYS) {
        const val = profile[key];
        const bound = BODY_PROFILE_BOUNDS[key];
        expect(Number.isFinite(val)).toBe(true);
        expect(val).toBeGreaterThanOrEqual(bound.min);
        expect(val).toBeLessThanOrEqual(bound.max);
      }

      serialized.add(JSON.stringify(profile));
    }

    expect(serialized.size).toBe(ALL_ARCHETYPES.length);
  });

  it('clamps out-of-range values and replaces NaN / Infinity / undefined safely', () => {
    for (const archetype of ALL_ARCHETYPES) {
      const defaults = getDefaultBodyProfile(archetype);

      // Undefined / missing fields fall back to archetype defaults
      expect(sanitizeBodyProfileParams(archetype)).toEqual(defaults);
      expect(sanitizeBodyProfileParams(archetype, {})).toEqual(defaults);

      // Non-finite numbers fall back to archetype defaults
      const nonFinite = sanitizeBodyProfileParams(archetype, {
        hoodHeightRatio: Number.NaN,
        hoodLengthRatio: Number.POSITIVE_INFINITY,
        roofHeightRatio: Number.NEGATIVE_INFINITY,
        cabinLengthRatio: Number.NaN,
        windshieldRake: Number.POSITIVE_INFINITY,
        rearSlope: Number.NEGATIVE_INFINITY,
        fenderFlare: Number.NaN,
        noseTaper: Number.POSITIVE_INFINITY,
        groundClearanceRatio: Number.NaN,
      });
      expect(nonFinite).toEqual(defaults);

      // Extreme below-min values clamp strictly to min
      const belowMinInput: Partial<BodyProfileParams> = {};
      const aboveMaxInput: Partial<BodyProfileParams> = {};
      for (const key of PROFILE_KEYS) {
        belowMinInput[key] = -999;
        aboveMaxInput[key] = 999;
      }

      const clampedLow = sanitizeBodyProfileParams(archetype, belowMinInput);
      const clampedHigh = sanitizeBodyProfileParams(archetype, aboveMaxInput);

      for (const key of PROFILE_KEYS) {
        expect(clampedLow[key]).toBe(BODY_PROFILE_BOUNDS[key].min);
        expect(clampedHigh[key]).toBe(BODY_PROFILE_BOUNDS[key].max);
      }
    }
  });
});

describe('buildLoftedCarGeometries', () => {
  it('builds finite, UV-mapped, X-symmetric, grounded, dimension-bounded geometries with outward winding across all 5 archetypes', () => {
    const eps = 1e-3;
    const archetypeSignatures = new Set<string>();

    for (const archetype of ALL_ARCHETYPES) {
      const dims = ARCHETYPE_BASE_DIMENSIONS[archetype];
      const metrics = computeLoftedCarMetrics(archetype, dims);
      const bundle = buildLoftedCarGeometries(archetype, dims);

      // Metrics report narrowed plan-view front nose & rear tail half-widths
      expect(metrics.frontNoseHalfW).toBeGreaterThan(0);
      expect(metrics.frontNoseHalfW).toBeLessThan(metrics.halfBodyW);
      expect(metrics.rearTailHalfW).toBeGreaterThan(0);
      expect(metrics.rearTailHalfW).toBeLessThan(metrics.halfBodyW);

      const geos: readonly [string, THREE.BufferGeometry][] = [
        ['lowerBodyGeo', bundle.lowerBodyGeo],
        ['fenderCladdingGeo', bundle.fenderCladdingGeo],
        ['upperCabinGeo', bundle.upperCabinGeo],
        ['hoodPanelGeo', bundle.hoodPanelGeo],
      ];

      for (const [name, geo] of geos) {
        const position = geo.getAttribute('position');
        const normal = geo.getAttribute('normal');
        const uv = geo.getAttribute('uv');

        expect(position, `${archetype}.${name} position`).toBeDefined();
        expect(normal, `${archetype}.${name} normal`).toBeDefined();
        expect(uv, `${archetype}.${name} uv`).toBeDefined();

        expect(position.count).toBeGreaterThan(0);
        expect(normal.count).toBe(position.count);
        expect(uv.count).toBe(position.count);
        expect(uv.itemSize).toBe(2);

        assertAllFinite(position.array);
        assertAllFinite(normal.array);
        assertAllFinite(uv.array);

        // Physically scaled UVs must span real meters (non-degenerate)
        let minU = Number.POSITIVE_INFINITY;
        let maxU = Number.NEGATIVE_INFINITY;
        let minV = Number.POSITIVE_INFINITY;
        let maxV = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < uv.count; i++) {
          const u = uv.getX(i);
          const v = uv.getY(i);
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        expect(maxU - minU, `${archetype}.${name} UV U span`).toBeGreaterThan(0.15);
        expect(maxV - minV, `${archetype}.${name} UV V span`).toBeGreaterThan(0.05);

        // Positive signed volume confirms strictly outward CCW triangle winding
        expect(
          computeSignedVolume(geo),
          `${archetype}.${name} signed volume`,
        ).toBeGreaterThan(0);

        geo.computeBoundingBox();
        const box = geo.boundingBox;
        expect(box).not.toBeNull();
        if (!box) continue;

        // Strict X symmetry around X = 0
        expect(Math.abs((box.min.x + box.max.x) / 2)).toBeLessThan(1e-4);

        // Grounded & bounded within vehicle dimensions
        expect(box.min.x).toBeGreaterThanOrEqual(-dims.widthM / 2 - eps);
        expect(box.max.x).toBeLessThanOrEqual(dims.widthM / 2 + eps);
        expect(box.min.y).toBeGreaterThanOrEqual(0);
        expect(box.max.y).toBeLessThanOrEqual(dims.heightM + eps);
        expect(box.min.z).toBeGreaterThanOrEqual(-dims.lengthM / 2 - eps);
        expect(box.max.z).toBeLessThanOrEqual(dims.lengthM / 2 + eps);

        // Zero wheel-volume intrusions on lowerBodyGeo, fenderCladdingGeo, and hoodPanelGeo
        if (name !== 'upperCabinGeo') {
          expect(
            countWheelIntrusions(geo, metrics),
            `${archetype}.${name} wheel intrusions`,
          ).toBe(0);
        }
      }

      // Verified 3D plan-view taper: front nose & rear tail strictly narrower than mid-body
      const midStats = maxAbsXInZRange(
        bundle.lowerBodyGeo,
        (z) => Math.abs(z) < 0.15 * dims.lengthM,
      );
      const frontNoseStats = maxAbsXInZRange(
        bundle.lowerBodyGeo,
        (z) => z > 0.42 * dims.lengthM,
      );
      const rearTailStats = maxAbsXInZRange(
        bundle.lowerBodyGeo,
        (z) => z < -0.42 * dims.lengthM,
      );

      expect(midStats.count).toBeGreaterThan(0);
      expect(frontNoseStats.count).toBeGreaterThan(0);
      expect(rearTailStats.count).toBeGreaterThan(0);
      expect(frontNoseStats.maxAbsX).toBeLessThan(midStats.maxAbsX);
      expect(rearTailStats.maxAbsX).toBeLessThan(midStats.maxAbsX);

      // Verify cockpit tub stays genuinely open in center for Interior cutaway mode
      const lowerPos = bundle.lowerBodyGeo.getAttribute('position');
      const cockpitMidZ = (metrics.windshieldBaseZ + metrics.cabinRearZ) / 2;
      const cockpitCheckSpan = Math.min(0.25, (metrics.windshieldBaseZ - metrics.cabinRearZ) * 0.2);
      let cockpitObstructions = 0;
      for (let i = 0; i < lowerPos.count; i++) {
        const vx = lowerPos.getX(i);
        const vy = lowerPos.getY(i);
        const vz = lowerPos.getZ(i);
        if (
          Math.abs(vx) < 0.22 &&
          Math.abs(vz - cockpitMidZ) < cockpitCheckSpan &&
          vy > metrics.cabinFloorY + 0.12
        ) {
          cockpitObstructions++;
        }
      }
      expect(cockpitObstructions).toBe(0);

      // Upper cabin canopy tapers narrower than lower body and crowns higher than lower body
      const lowerBox = bundle.lowerBodyGeo.boundingBox!;
      const cabinBox = bundle.upperCabinGeo.boundingBox!;
      expect(cabinBox.max.x - cabinBox.min.x).toBeLessThan(
        lowerBox.max.x - lowerBox.min.x,
      );
      expect(cabinBox.max.y).toBeGreaterThan(lowerBox.max.y);

      archetypeSignatures.add(
        [
          computeSignedVolume(bundle.lowerBodyGeo).toFixed(4),
          computeSignedVolume(bundle.upperCabinGeo).toFixed(4),
          computeSignedVolume(bundle.hoodPanelGeo).toFixed(4),
          computeSignedVolume(bundle.fenderCladdingGeo).toFixed(4),
        ].join(':'),
      );

      expect(() => disposeLoftedCarGeometries(bundle)).not.toThrow();
    }

    // All 5 archetypes must generate distinct lofted geometry signatures
    expect(archetypeSignatures.size).toBe(ALL_ARCHETYPES.length);
  });

  it('produces distinct valid wheel-clear geometries when custom BodyProfileParams are applied', () => {
    const dims = ARCHETYPE_BASE_DIMENSIONS.sedan;
    const baseBundle = buildLoftedCarGeometries('sedan', dims);
    baseBundle.lowerBodyGeo.computeBoundingBox();
    baseBundle.upperCabinGeo.computeBoundingBox();
    baseBundle.hoodPanelGeo.computeBoundingBox();
    baseBundle.fenderCladdingGeo.computeBoundingBox();

    const baseRoofMaxY = baseBundle.upperCabinGeo.boundingBox!.max.y;
    const baseHoodMaxY = baseBundle.hoodPanelGeo.boundingBox!.max.y;
    const baseNoseWidth = maxAbsXInZRange(
      baseBundle.lowerBodyGeo,
      (z) => z > 0.42 * dims.lengthM,
    ).maxAbsX;
    const baseCladdingWidth = baseBundle.fenderCladdingGeo.boundingBox!.max.x;

    // 1. Modified roofHeightRatio raises upper cabin canopy cleanly
    const tallRoofMetrics = computeLoftedCarMetrics('sedan', dims, {
      roofHeightRatio: 1.1,
    });
    const tallRoofBundle = buildLoftedCarGeometries('sedan', dims, {
      roofHeightRatio: 1.1,
    });
    tallRoofBundle.upperCabinGeo.computeBoundingBox();
    expect(tallRoofBundle.upperCabinGeo.boundingBox!.max.y).toBeGreaterThan(
      baseRoofMaxY + 0.08,
    );
    expect(countWheelIntrusions(tallRoofBundle.lowerBodyGeo, tallRoofMetrics)).toBe(0);

    // 2. Modified hoodHeightRatio raises hood panel & lower body beltline
    const tallHoodMetrics = computeLoftedCarMetrics('sedan', dims, {
      hoodHeightRatio: 0.78,
    });
    const tallHoodBundle = buildLoftedCarGeometries('sedan', dims, {
      hoodHeightRatio: 0.78,
    });
    tallHoodBundle.hoodPanelGeo.computeBoundingBox();
    expect(tallHoodBundle.hoodPanelGeo.boundingBox!.max.y).toBeGreaterThan(
      baseHoodMaxY + 0.08,
    );
    expect(countWheelIntrusions(tallHoodBundle.lowerBodyGeo, tallHoodMetrics)).toBe(0);
    expect(countWheelIntrusions(tallHoodBundle.hoodPanelGeo, tallHoodMetrics)).toBe(0);

    // 3. Modified noseTaper narrows the front nose further
    const sharpNoseMetrics = computeLoftedCarMetrics('sedan', dims, {
      noseTaper: 0.31,
    });
    const sharpNoseBundle = buildLoftedCarGeometries('sedan', dims, {
      noseTaper: 0.31,
    });
    const sharpNoseWidth = maxAbsXInZRange(
      sharpNoseBundle.lowerBodyGeo,
      (z) => z > 0.42 * dims.lengthM,
    ).maxAbsX;
    expect(sharpNoseWidth).toBeLessThan(baseNoseWidth - 0.02);
    expect(sharpNoseMetrics.frontNoseHalfW).toBeLessThan(
      computeLoftedCarMetrics('sedan', dims).frontNoseHalfW,
    );
    expect(countWheelIntrusions(sharpNoseBundle.lowerBodyGeo, sharpNoseMetrics)).toBe(0);

    // 4. Modified fenderFlare widens fender cladding & sculpted arch haunches
    const wideFlareMetrics = computeLoftedCarMetrics('sedan', dims, {
      fenderFlare: 1.0,
    });
    const wideFlareBundle = buildLoftedCarGeometries('sedan', dims, {
      fenderFlare: 1.0,
    });
    wideFlareBundle.fenderCladdingGeo.computeBoundingBox();
    expect(wideFlareBundle.fenderCladdingGeo.boundingBox!.max.x).toBeGreaterThan(
      baseCladdingWidth + 0.005,
    );
    expect(
      countWheelIntrusions(wideFlareBundle.fenderCladdingGeo, wideFlareMetrics),
    ).toBe(0);

    // 5. Stress test extreme low & extreme high clamped parameter combinations across all 5 archetypes
    const minAll: Partial<BodyProfileParams> = {};
    const maxAll: Partial<BodyProfileParams> = {};
    for (const key of PROFILE_KEYS) {
      minAll[key] = BODY_PROFILE_BOUNDS[key].min;
      maxAll[key] = BODY_PROFILE_BOUNDS[key].max;
    }

    for (const archetype of ALL_ARCHETYPES) {
      const aDims = ARCHETYPE_BASE_DIMENSIONS[archetype];
      for (const preset of [minAll, maxAll]) {
        const m = computeLoftedCarMetrics(archetype, aDims, preset);
        const b = buildLoftedCarGeometries(archetype, aDims, preset);

        for (const geo of [
          b.lowerBodyGeo,
          b.fenderCladdingGeo,
          b.upperCabinGeo,
          b.hoodPanelGeo,
        ]) {
          const pos = geo.getAttribute('position');
          const norm = geo.getAttribute('normal');
          const uv = geo.getAttribute('uv');
          expect(pos.count).toBeGreaterThan(0);
          expect(norm.count).toBe(pos.count);
          expect(uv.count).toBe(pos.count);
          assertAllFinite(pos.array);
          assertAllFinite(norm.array);
          assertAllFinite(uv.array);
          expect(computeSignedVolume(geo)).toBeGreaterThan(0);
          geo.computeBoundingBox();
          expect(geo.boundingBox!.min.y).toBeGreaterThanOrEqual(0);
          expect(
            Math.abs((geo.boundingBox!.min.x + geo.boundingBox!.max.x) / 2),
          ).toBeLessThan(1e-4);
        }

        expect(countWheelIntrusions(b.lowerBodyGeo, m)).toBe(0);
        expect(countWheelIntrusions(b.fenderCladdingGeo, m)).toBe(0);
        expect(countWheelIntrusions(b.hoodPanelGeo, m)).toBe(0);

        disposeLoftedCarGeometries(b);
      }
    }

    disposeLoftedCarGeometries(baseBundle);
    disposeLoftedCarGeometries(tallRoofBundle);
    disposeLoftedCarGeometries(tallHoodBundle);
    disposeLoftedCarGeometries(sharpNoseBundle);
    disposeLoftedCarGeometries(wideFlareBundle);
  });

  it('maintains multi-station longitudinal loft resolution, subtle hood lift, and responsiveness across all 9 BodyProfileParams', () => {
    const dims = ARCHETYPE_BASE_DIMENSIONS.suv;
    const baseMetrics = computeLoftedCarMetrics('suv', dims);
    const baseBundle = buildLoftedCarGeometries('suv', dims);

    // Count distinct longitudinal Z stations on the lofted lower body (bucketed to 2mm)
    const lowerPos = baseBundle.lowerBodyGeo.getAttribute('position');
    const zBuckets = new Set<number>();
    for (let i = 0; i < lowerPos.count; i++) {
      zBuckets.add(Math.round(lowerPos.getZ(i) * 500));
    }
    expect(zBuckets.size).toBeGreaterThanOrEqual(22);

    // Hood skin sits cleanly proud of the front deck along centerline with ~4-12mm relief
    const hoodMidZ = (baseMetrics.windshieldBaseZ + baseMetrics.hoodFrontZ) / 2;
    let maxDeckY = 0;
    for (let i = 0; i < lowerPos.count; i++) {
      if (Math.abs(lowerPos.getX(i)) < 0.08 && Math.abs(lowerPos.getZ(i) - hoodMidZ) < 0.12) {
        maxDeckY = Math.max(maxDeckY, lowerPos.getY(i));
      }
    }
    const hoodPos = baseBundle.hoodPanelGeo.getAttribute('position');
    let maxHoodY = 0;
    for (let i = 0; i < hoodPos.count; i++) {
      if (Math.abs(hoodPos.getX(i)) < 0.08 && Math.abs(hoodPos.getZ(i) - hoodMidZ) < 0.12) {
        maxHoodY = Math.max(maxHoodY, hoodPos.getY(i));
      }
    }
    expect(maxDeckY).toBeGreaterThan(0);
    expect(maxHoodY - maxDeckY).toBeGreaterThanOrEqual(0.003);
    expect(maxHoodY - maxDeckY).toBeLessThanOrEqual(0.025);

    // Remaining 5 BodyProfileParams fields shift metrics & geometry predictably
    const longHood = computeLoftedCarMetrics('suv', dims, { hoodLengthRatio: 0.41 });
    expect(longHood.windshieldBaseZ).toBeLessThan(baseMetrics.windshieldBaseZ - 0.25);

    const compactCabin = computeLoftedCarMetrics('suv', dims, { cabinLengthRatio: 0.36 });
    expect(compactCabin.cabinRearZ).toBeGreaterThan(baseMetrics.cabinRearZ + 0.5);

    const steepWs = computeLoftedCarMetrics('suv', dims, { windshieldRake: 0.52 });
    expect(steepWs.roofFrontZ).toBeLessThan(baseMetrics.roofFrontZ - 0.15);

    const fastRear = computeLoftedCarMetrics('suv', dims, { rearSlope: 0.6 });
    expect(fastRear.roofRearZ).toBeGreaterThan(baseMetrics.roofRearZ + 0.2);

    const liftedGc = computeLoftedCarMetrics('suv', dims, { groundClearanceRatio: 1.35 });
    const liftedBundle = buildLoftedCarGeometries('suv', dims, { groundClearanceRatio: 1.35 });
    liftedBundle.lowerBodyGeo.computeBoundingBox();
    baseBundle.lowerBodyGeo.computeBoundingBox();
    expect(liftedGc.gc).toBeGreaterThan(baseMetrics.gc + 0.05);
    expect(liftedBundle.lowerBodyGeo.boundingBox!.min.y).toBeGreaterThan(
      baseBundle.lowerBodyGeo.boundingBox!.min.y + 0.04,
    );
    expect(countWheelIntrusions(liftedBundle.lowerBodyGeo, liftedGc)).toBe(0);
    expect(countWheelIntrusions(liftedBundle.fenderCladdingGeo, liftedGc)).toBe(0);

    disposeLoftedCarGeometries(baseBundle);
    disposeLoftedCarGeometries(liftedBundle);
  });
});
