import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_PART_TEMPLATES } from '../../data/defaultParts';
import { ARCHETYPE_BASE_DIMENSIONS } from '../../lib/carResolver';
import type { BodyArchetype, VehiclePart, ViewMode } from '../../types/vehicle';
import {
  buildSculptedBodyGeometries,
  computeSculptedCarMetrics,
  disposeSculptedBodyGeometries,
} from '../carBodyGeometry';
import {
  PROCEDURAL_MESH_KEYS,
  SCENE_PALETTE,
  anchorToWorld,
  getCameraPreset,
  getPartVisualState,
  type CameraAngleId,
} from '../partColors';

function makeSamplePart(overrides: Partial<VehiclePart> = {}): VehiclePart {
  return {
    id: 'mech-engine-block',
    name: 'Engine Block & Oil System',
    category: 'Powertrain',
    zone: 'mechanical',
    meshKey: 'mech_engine_block',
    anchor: [0, 0.4, 0.64],
    status: 'stock',
    mechanicCheck: {
      lastCheckedAt: '2026-01-01T00:00:00.000Z',
      lastCheckedOdometerKm: 40000,
      nextCheckIntervalKm: 5000,
      nextCheckIntervalMonths: 6,
    },
    serviceHistory: [],
    ...overrides,
  };
}

describe('anchorToWorld', () => {
  it('maps normalized bounding-box anchors to exact world meters across archetypes', () => {
    const archetypes: BodyArchetype[] = ['suv', 'sedan', 'hatchback', 'pickup', 'coupe'];

    for (const archetype of archetypes) {
      const dims = ARCHETYPE_BASE_DIMENSIONS[archetype];

      // Center ground origin
      expect(anchorToWorld([0, 0, 0], dims)).toEqual([0, 0, 0]);

      // Front-left roof extreme corner (+1, 1, +1)
      const [fx, fy, fz] = anchorToWorld([1, 1, 1], dims);
      expect(fx).toBeCloseTo(dims.widthM / 2, 6);
      expect(fy).toBeCloseTo(dims.heightM, 6);
      expect(fz).toBeCloseTo(dims.lengthM / 2, 6);

      // Rear-right bottom corner (-1, 0, -1)
      const [rx, ry, rz] = anchorToWorld([-1, 0, -1], dims);
      expect(rx).toBeCloseTo(-dims.widthM / 2, 6);
      expect(ry).toBeCloseTo(0, 6);
      expect(rz).toBeCloseTo(-dims.lengthM / 2, 6);

      // Verify every default template anchor maps within exact physical vehicle bounds
      for (const tpl of DEFAULT_PART_TEMPLATES) {
        const [wx, wy, wz] = anchorToWorld(tpl.anchor, dims);
        expect(Math.abs(wx)).toBeLessThanOrEqual(dims.widthM / 2 + 1e-9);
        expect(wy).toBeGreaterThanOrEqual(0);
        expect(wy).toBeLessThanOrEqual(dims.heightM + 1e-9);
        expect(Math.abs(wz)).toBeLessThanOrEqual(dims.lengthM / 2 + 1e-9);
      }
    }
  });
});

describe('getPartVisualState', () => {
  it('keeps stock parts neutral with no tint or emissive glow', () => {
    const part = makeSamplePart();
    const state = getPartVisualState(part, 41200, false, false, true, '2026-03-01T00:00:00.000Z');
    expect(state.effectiveStatus).toBe('stock');
    expect(state.isOverdue).toBe(false);
    expect(state.isDueSoon).toBe(false);
    expect(state.tintHex).toBeNull();
    expect(state.emissiveIntensity).toBe(0);
    expect(state.pinHex).toBe(SCENE_PALETTE.statusStockPin);
  });

  it('gives due-soon stock parts a subtle amber hint while preserving neutral base paint', () => {
    const part = makeSamplePart();
    const state = getPartVisualState(part, 44500, false, false, true, '2026-03-01T00:00:00.000Z');
    expect(state.effectiveStatus).toBe('stock');
    expect(state.isOverdue).toBe(false);
    expect(state.isDueSoon).toBe(true);
    expect(state.tintHex).toBeNull();
    expect(state.emissiveHex).toBe(SCENE_PALETTE.statusDueSoon);
    expect(state.emissiveIntensity).toBeGreaterThan(0);
    expect(state.pinHex).toBe(SCENE_PALETTE.statusDueSoon);
  });

  it('tints replaced parts emerald, repairing parts amber, and overdue parts red', () => {
    const replaced = getPartVisualState(
      makeSamplePart({ status: 'replaced' }),
      41000,
      false,
      false,
      true,
      '2026-03-01T00:00:00.000Z',
    );
    expect(replaced.effectiveStatus).toBe('replaced');
    expect(replaced.tintHex).toBe('#10B981');
    expect(replaced.pinHex).toBe('#10B981');

    const repairing = getPartVisualState(
      makeSamplePart({ status: 'repairing' }),
      48000,
      false,
      false,
      true,
      '2026-09-01T00:00:00.000Z',
    );
    expect(repairing.effectiveStatus).toBe('repairing');
    expect(repairing.tintHex).toBe('#F59E0B');
    expect(repairing.pinHex).toBe('#F59E0B');

    const overdue = getPartVisualState(
      makeSamplePart({ status: 'stock' }),
      46200,
      false,
      false,
      true,
      '2026-03-01T00:00:00.000Z',
    );
    expect(overdue.isOverdue).toBe(true);
    expect(overdue.effectiveStatus).toBe('attention');
    expect(overdue.tintHex).toBe('#EF4444');
    expect(overdue.pinHex).toBe('#EF4444');
  });

  it('highlights selected parts with electric cyan and supports disabling heatmap', () => {
    const selectedOverdue = getPartVisualState(
      makeSamplePart({ status: 'attention' }),
      48000,
      true,
      false,
      true,
      '2026-03-01T00:00:00.000Z',
    );
    expect(selectedOverdue.tintHex).toBe('#0EA5E9');
    expect(selectedOverdue.emissiveHex).toBe('#0EA5E9');
    expect(selectedOverdue.pinHex).toBe('#0EA5E9');
    expect(selectedOverdue.emissiveIntensity).toBeGreaterThan(0.4);

    const hoveredStock = getPartVisualState(
      makeSamplePart({ status: 'stock' }),
      41000,
      false,
      true,
      true,
      '2026-03-01T00:00:00.000Z',
    );
    expect(hoveredStock.emissiveHex).toBe(SCENE_PALETTE.hoverCyan);
    expect(hoveredStock.emissiveIntensity).toBeGreaterThan(0);

    const heatmapOff = getPartVisualState(
      makeSamplePart({ status: 'attention' }),
      48000,
      false,
      false,
      false,
      '2026-03-01T00:00:00.000Z',
    );
    expect(heatmapOff.effectiveStatus).toBe('attention');
    expect(heatmapOff.tintHex).toBeNull();
    expect(heatmapOff.emissiveIntensity).toBe(0);
  });
});

describe('getCameraPreset', () => {
  it('returns finite above-ground camera presets for all view modes and archetypes', () => {
    const modes: ViewMode[] = ['exterior', 'interior', 'xray'];
    const archetypes: BodyArchetype[] = ['suv', 'sedan', 'hatchback', 'pickup', 'coupe'];

    for (const archetype of archetypes) {
      const dims = ARCHETYPE_BASE_DIMENSIONS[archetype];
      for (const mode of modes) {
        const preset = getCameraPreset(mode, dims);
        for (const v of [...preset.position, ...preset.target]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(preset.position[1]).toBeGreaterThan(0);
      }

      // Focused part zoom across every template part must remain finite and above ground
      for (const tpl of DEFAULT_PART_TEMPLATES) {
        const mode: ViewMode =
          tpl.zone === 'interior'
            ? 'interior'
            : tpl.zone === 'mechanical'
              ? 'xray'
              : 'exterior';
        const focused = getCameraPreset(mode, dims, {
          anchor: tpl.anchor,
          zone: tpl.zone,
        });
        for (const v of [...focused.position, ...focused.target]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(focused.position[1]).toBeGreaterThan(0);

        const [wx, , wz] = anchorToWorld(tpl.anchor, dims);
        expect(focused.target[0]).toBeCloseTo(wx, 5);
        expect(focused.target[2]).toBeCloseTo(wz, 5);
      }
    }
  });

  it('produces distinct finite above-ground viewpoints across all 4 camera angles, 5 archetypes, and 3 view modes', () => {
    const angles: CameraAngleId[] = ['front34', 'rear34', 'side', 'top'];
    const modes: ViewMode[] = ['exterior', 'interior', 'xray'];
    const archetypes: BodyArchetype[] = ['suv', 'sedan', 'hatchback', 'pickup', 'coupe'];

    for (const archetype of archetypes) {
      const dims = ARCHETYPE_BASE_DIMENSIONS[archetype];

      for (const mode of modes) {
        // Default angle argument must match explicit 'front34'
        expect(getCameraPreset(mode, dims)).toEqual(
          getCameraPreset(mode, dims, null, 'front34'),
        );

        const presetsByAngle = angles.map((angle) => ({
          angle,
          preset: getCameraPreset(mode, dims, null, angle),
        }));

        for (const { preset } of presetsByAngle) {
          for (const v of [...preset.position, ...preset.target]) {
            expect(Number.isFinite(v)).toBe(true);
          }
          expect(preset.position[1]).toBeGreaterThan(0);
        }

        // All 4 angles must produce distinct camera positions
        const serializedPositions = new Set(
          presetsByAngle.map(({ preset }) =>
            preset.position.map((v) => v.toFixed(4)).join(','),
          ),
        );
        expect(serializedPositions.size).toBe(4);

        // Verify expected framing geometry for non-default angles
        const rearPreset = getCameraPreset(mode, dims, null, 'rear34');
        expect(rearPreset.position[2]).toBeLessThan(0);

        const sidePreset = getCameraPreset(mode, dims, null, 'side');
        expect(sidePreset.position[2]).toBe(0);
        const sidePolar = Math.atan2(
          Math.hypot(
            sidePreset.position[0] - sidePreset.target[0],
            sidePreset.position[2] - sidePreset.target[2],
          ),
          sidePreset.position[1] - sidePreset.target[1],
        );
        expect(sidePolar).toBeLessThan(Math.PI * 0.485);

        const topPreset = getCameraPreset(mode, dims, null, 'top');
        const topPolar = Math.atan2(
          Math.hypot(
            topPreset.position[0] - topPreset.target[0],
            topPreset.position[2] - topPreset.target[2],
          ),
          topPreset.position[1] - topPreset.target[1],
        );
        // Must stay cleanly above OrbitControls minPolarAngle (0.08)
        expect(topPolar).toBeGreaterThan(0.08);
      }
    }
  });
});

describe('PROCEDURAL_MESH_KEYS', () => {
  it('covers 100% of DEFAULT_PART_TEMPLATES meshKeys with zero missing or duplicate keys', () => {
    const uniqueProcedural = new Set(PROCEDURAL_MESH_KEYS);
    expect(uniqueProcedural.size).toBe(PROCEDURAL_MESH_KEYS.length);

    const templateMeshKeys = DEFAULT_PART_TEMPLATES.map((tpl) => tpl.meshKey);
    const uniqueTemplate = new Set(templateMeshKeys);
    expect(uniqueTemplate.size).toBe(DEFAULT_PART_TEMPLATES.length);

    const missing = templateMeshKeys.filter((key) => !uniqueProcedural.has(key));
    const extra = PROCEDURAL_MESH_KEYS.filter((key) => !uniqueTemplate.has(key));

    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
    expect(PROCEDURAL_MESH_KEYS.length).toBe(38);
  });
});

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

describe('buildSculptedBodyGeometries', () => {
  it('builds finite, grounded, dimension-bounded sculpted geometries with wheel clearance across all 5 archetypes', () => {
    const archetypes: BodyArchetype[] = ['suv', 'sedan', 'hatchback', 'pickup', 'coupe'];
    const eps = 1e-3;
    const archetypeSignatures = new Set<string>();

    for (const archetype of archetypes) {
      const dims = ARCHETYPE_BASE_DIMENSIONS[archetype];
      const metrics = computeSculptedCarMetrics(archetype, dims);
      const bundle = buildSculptedBodyGeometries(archetype, dims);

      const wheelCenters: readonly [number, number, number][] = [
        [metrics.wheelTrackX, metrics.wr, metrics.zFrontAxle],
        [-metrics.wheelTrackX, metrics.wr, metrics.zFrontAxle],
        [metrics.wheelTrackX, metrics.wr, metrics.zRearAxle],
        [-metrics.wheelTrackX, metrics.wr, metrics.zRearAxle],
      ];

      const geos: readonly [string, THREE.BufferGeometry][] = [
        ['lowerBodyGeo', bundle.lowerBodyGeo],
        ['fenderArchTrimGeo', bundle.fenderArchTrimGeo],
        ['upperCabinGeo', bundle.upperCabinGeo],
      ];

      for (const [name, geo] of geos) {
        const position = geo.getAttribute('position');
        const normal = geo.getAttribute('normal');

        expect(position).toBeDefined();
        expect(normal).toBeDefined();
        expect(position.count).toBeGreaterThan(0);
        expect(normal.count).toBe(position.count);

        let nonFinitePositionIndex = -1;
        for (let i = 0; i < position.array.length; i++) {
          if (!Number.isFinite(position.array[i])) {
            nonFinitePositionIndex = i;
            break;
          }
        }
        expect(nonFinitePositionIndex).toBe(-1);

        let nonFiniteNormalIndex = -1;
        for (let i = 0; i < normal.array.length; i++) {
          if (!Number.isFinite(normal.array[i])) {
            nonFiniteNormalIndex = i;
            break;
          }
        }
        expect(nonFiniteNormalIndex).toBe(-1);

        // Positive signed volume confirms valid outward-facing triangle winding
        expect(computeSignedVolume(geo)).toBeGreaterThan(0);

        geo.computeBoundingBox();
        const box = geo.boundingBox;
        expect(box).not.toBeNull();
        if (!box) continue;

        // Centered symmetrically around X = 0
        expect(Math.abs((box.min.x + box.max.x) / 2)).toBeLessThan(1e-4);

        // Strictly bounded within physical vehicle dimensions & grounded above road plane
        expect(box.min.x).toBeGreaterThanOrEqual(-dims.widthM / 2 - eps);
        expect(box.max.x).toBeLessThanOrEqual(dims.widthM / 2 + eps);
        expect(box.min.y).toBeGreaterThanOrEqual(0);
        expect(box.max.y).toBeLessThanOrEqual(dims.heightM + eps);
        expect(box.min.z).toBeGreaterThanOrEqual(-dims.lengthM / 2 - eps);
        expect(box.max.z).toBeLessThanOrEqual(dims.lengthM / 2 + eps);

        // Lower body & arch trim vertices inside the wheel track must clear all 4 tires
        if (name !== 'upperCabinGeo') {
          let wheelIntrusions = 0;
          for (let i = 0; i < position.count; i++) {
            const vx = position.getX(i);
            const vy = position.getY(i);
            const vz = position.getZ(i);
            for (const [wx, wy, wz] of wheelCenters) {
              if (Math.abs(vx - wx) < metrics.wheelWidth / 2 - 0.002) {
                if (Math.hypot(vy - wy, vz - wz) < metrics.wr + 0.015) {
                  wheelIntrusions++;
                }
              }
            }
          }
          expect(wheelIntrusions).toBe(0);
        }
      }

      // Upper greenhouse canopy must taper narrower than the sculpted lower body
      const lowerBox = bundle.lowerBodyGeo.boundingBox!;
      const cabinBox = bundle.upperCabinGeo.boundingBox!;
      const lowerWidth = lowerBox.max.x - lowerBox.min.x;
      const cabinWidth = cabinBox.max.x - cabinBox.min.x;
      expect(cabinWidth).toBeLessThan(lowerWidth);
      expect(cabinBox.max.y).toBeGreaterThan(lowerBox.max.y);

      archetypeSignatures.add(
        `${computeSignedVolume(bundle.lowerBodyGeo).toFixed(3)}:${computeSignedVolume(bundle.upperCabinGeo).toFixed(3)}`,
      );

      // Clean disposal without throwing
      expect(() => disposeSculptedBodyGeometries(bundle)).not.toThrow();
    }

    // All 5 archetypes produce distinct sculpted lower/cabin volumes
    expect(archetypeSignatures.size).toBe(5);
  });
});
