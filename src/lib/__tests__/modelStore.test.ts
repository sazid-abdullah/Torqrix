import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PART_TEMPLATES } from '../../data/defaultParts';
import { ARCHETYPE_BASE_DIMENSIONS, createVehicleFromInput } from '../carResolver';
import {
  clearMemoryModels,
  computeNormalizationTransform,
  deleteVehicleModel,
  loadVehicleModel,
  matchMeshNameToPartKey,
  MAX_GLB_BYTES,
  saveVehicleModel,
  searchSketchfabCars,
  TORQRIX_MODELS_DB_NAME,
  TORQRIX_MODELS_STORE,
  validateGlbBuffer,
  worldToNormalizedAnchor,
} from '../modelStore';
import {
  clearMemoryStorage,
  loadGarageState,
  parsePersistedGarageState,
  saveGarageState,
  TORQRIX_GARAGE_KEY,
} from '../storage';
import { anchorToWorld } from '../../scene/partColors';
import {
  flushGaragePersistence,
  useGarageStore,
} from '../../store/useGarageStore';

function makeGlbBuffer(byteLength = 32, magic = 0x46546c67, version = 2): ArrayBuffer {
  const buf = new ArrayBuffer(byteLength);
  if (byteLength >= 12) {
    const view = new DataView(buf);
    view.setUint32(0, magic, true);
    view.setUint32(4, version, true);
    view.setUint32(8, byteLength, true);
  }
  return buf;
}

function applySingleGroupTransform(
  point: [number, number, number],
  scale: number,
  yawRad: number,
  offset: [number, number, number],
): [number, number, number] {
  const sx = point[0] * scale;
  const sy = point[1] * scale;
  const sz = point[2] * scale;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const rx = sx * cosY + sz * sinY;
  const rz = -sx * sinY + sz * cosY;
  return [rx + offset[0], sy + offset[1], rz + offset[2]];
}

function resetStoreState() {
  useGarageStore.setState({
    vehicles: [],
    activeVehicleId: null,
    viewMode: 'exterior',
    selectedPartId: null,
    hydrated: false,
  });
}

describe('validateGlbBuffer', () => {
  it('accepts valid glTF 2.0 binary headers and rejects malformed or oversized files', () => {
    expect(TORQRIX_MODELS_DB_NAME).toBe('torqrix_models_db');
    expect(TORQRIX_MODELS_STORE).toBe('models');
    expect(MAX_GLB_BYTES).toBe(25 * 1024 * 1024);

    expect(validateGlbBuffer(makeGlbBuffer(64), 'nissan-xtrail.glb').valid).toBe(true);
    expect(validateGlbBuffer(makeGlbBuffer(12)).valid).toBe(true);

    // Wrong magic header
    expect(validateGlbBuffer(makeGlbBuffer(64, 0x12345678, 2), 'bad.glb').valid).toBe(
      false,
    );
    // Unsupported glTF version (!= 2)
    expect(validateGlbBuffer(makeGlbBuffer(64, 0x46546c67, 1), 'v1.glb').valid).toBe(
      false,
    );
    expect(validateGlbBuffer(makeGlbBuffer(64, 0x46546c67, 3), 'v3.glb').valid).toBe(
      false,
    );
    // Empty and truncated buffers
    expect(validateGlbBuffer(new ArrayBuffer(0), 'empty.glb').valid).toBe(false);
    expect(validateGlbBuffer(new ArrayBuffer(8), 'short.glb').valid).toBe(false);
    // Non-.glb extension
    expect(validateGlbBuffer(makeGlbBuffer(64), 'car.obj').valid).toBe(false);
    // Oversize > 25 MB
    const oversized = makeGlbBuffer(MAX_GLB_BYTES + 1);
    expect(validateGlbBuffer(oversized, 'huge.glb').valid).toBe(false);
  });
});

describe('computeNormalizationTransform', () => {
  const suvDims = ARCHETYPE_BASE_DIMENSIONS.suv;

  it('normalizes huge millimeter boxes and tiny boxes to vehicle length, centered and grounded', () => {
    // Huge millimeter-scale model facing along Z (length = 4680, off-center)
    const hugeBounds = {
      min: [100, 250, 500] as [number, number, number],
      max: [1940, 1960, 5180] as [number, number, number],
    };
    const hugeT = computeNormalizationTransform(hugeBounds, suvDims, 0);
    expect(hugeT.scale).toBeCloseTo(suvDims.lengthM / 4680, 6);
    expect(hugeT.autoYawRad).toBe(0);

    const center = applySingleGroupTransform(
      [1020, 250, 2840],
      hugeT.scale,
      hugeT.totalYawRad,
      hugeT.offset,
    );
    expect(center[0]).toBeCloseTo(0, 6);
    expect(center[1]).toBeCloseTo(0, 6);
    expect(center[2]).toBeCloseTo(0, 6);

    // Tiny model (length = 0.0468)
    const tinyBounds = {
      min: [-0.01, -0.02, -0.0234] as [number, number, number],
      max: [0.01, 0.015, 0.0234] as [number, number, number],
    };
    const tinyT = computeNormalizationTransform(tinyBounds, suvDims, 0);
    expect(tinyT.scale).toBeCloseTo(suvDims.lengthM / 0.0468, 4);
    const tinyFloor = applySingleGroupTransform(
      [0, -0.02, 0],
      tinyT.scale,
      tinyT.totalYawRad,
      tinyT.offset,
    );
    expect(tinyFloor[1]).toBeCloseTo(0, 6);
  });

  it('auto-rotates +90° when X-span exceeds Z-span * 1.15 and honors extraYawDeg', () => {
    const xAlignedBounds = {
      min: [-2, 1, -1] as [number, number, number],
      max: [6, 3, 1] as [number, number, number],
    };
    const t0 = computeNormalizationTransform(xAlignedBounds, suvDims, 0);
    expect(t0.autoYawRad).toBeCloseTo(Math.PI / 2, 6);
    expect(t0.totalYawRad).toBeCloseTo(Math.PI / 2, 6);
    expect(t0.scale).toBeCloseTo(suvDims.lengthM / 8, 6);

    // Verify off-center bounding box center grounds at (0, 0, 0) after R_y + offset
    const groundedCenter = applySingleGroupTransform(
      [2, 1, 0],
      t0.scale,
      t0.totalYawRad,
      t0.offset,
    );
    expect(groundedCenter[0]).toBeCloseTo(0, 6);
    expect(groundedCenter[1]).toBeCloseTo(0, 6);
    expect(groundedCenter[2]).toBeCloseTo(0, 6);

    // Extra 180° flip stays centered and grounded
    const t180 = computeNormalizationTransform(xAlignedBounds, suvDims, 180);
    expect(t180.totalYawRad).toBeCloseTo(Math.PI / 2 + Math.PI, 6);
    const flippedCenter = applySingleGroupTransform(
      [2, 1, 0],
      t180.scale,
      t180.totalYawRad,
      t180.offset,
    );
    expect(flippedCenter[0]).toBeCloseTo(0, 6);
    expect(flippedCenter[1]).toBeCloseTo(0, 6);
    expect(flippedCenter[2]).toBeCloseTo(0, 6);
  });

  it('handles degenerate zero-size and non-finite boxes safely without Infinity or NaN', () => {
    const zeroT = computeNormalizationTransform(
      { min: [5, 5, 5], max: [5, 5, 5] },
      suvDims,
      90,
    );
    expect(Number.isFinite(zeroT.scale)).toBe(true);
    expect(zeroT.scale).toBe(1);
    expect(zeroT.offset).toEqual([0, 0, 0]);
    expect(zeroT.totalYawRad).toBeCloseTo(Math.PI / 2, 6);

    const nanT = computeNormalizationTransform(
      { min: [Number.NaN, 0, 0], max: [1, 1, 1] },
      suvDims,
      0,
    );
    expect(nanT.scale).toBe(1);
    expect(nanT.offset).toEqual([0, 0, 0]);
  });
});

describe('worldToNormalizedAnchor & matchMeshNameToPartKey', () => {
  it('round-trips anchorToWorld and strictly clamps out-of-bounds world coordinates', () => {
    const dims = ARCHETYPE_BASE_DIMENSIONS.sedan;
    const sampleAnchors: [number, number, number][] = [
      [0, 0.5, 0.62],
      [-0.88, 0.22, -0.6],
      [0.42, 0.6, 0.24],
    ];

    for (const anchor of sampleAnchors) {
      const world = anchorToWorld(anchor, dims);
      const back = worldToNormalizedAnchor(world, dims);
      expect(back[0]).toBeCloseTo(anchor[0], 6);
      expect(back[1]).toBeCloseTo(anchor[1], 6);
      expect(back[2]).toBeCloseTo(anchor[2], 6);
    }

    // Clamp extremes & negative Y
    expect(worldToNormalizedAnchor([99, -3, -50], dims)).toEqual([1, 0, -1]);
    expect(worldToNormalizedAnchor([-40, 12, 80], dims)).toEqual([-1, 1, 1]);
    expect(
      worldToNormalizedAnchor([Number.NaN, Number.POSITIVE_INFINITY, Number.NaN], dims),
    ).toEqual([0, 0, 0]);
  });

  it('maps recognizable automotive mesh names and returns null for generic names', () => {
    expect(matchMeshNameToPartKey('Hood_Panel')).toBe('ext_hood');
    expect(matchMeshNameToPartKey('bonnet_mesh')).toBe('ext_hood');
    expect(matchMeshNameToPartKey('FrontBumper_01')).toBe('ext_front_bumper');
    expect(matchMeshNameToPartKey('rear_bumper')).toBe('ext_rear_bumper');
    expect(matchMeshNameToPartKey('Front_Grille')).toBe('ext_grille');
    expect(matchMeshNameToPartKey('Headlight_L')).toBe('ext_headlights');
    expect(matchMeshNameToPartKey('Taillight_Rear')).toBe('ext_taillights');
    expect(matchMeshNameToPartKey('Windshield_Glass')).toBe('ext_windshield');
    expect(matchMeshNameToPartKey('Roof_Sunroof')).toBe('ext_roof_sunroof');
    expect(matchMeshNameToPartKey('SideMirror_Right')).toBe('ext_side_mirrors');
    expect(matchMeshNameToPartKey('Wheel_FL')).toBe('wheel_fl');
    expect(matchMeshNameToPartKey('tire_rr_02')).toBe('wheel_rr');
    expect(matchMeshNameToPartKey('BrakeCaliper_FR')).toBe('ext_brakes');
    expect(matchMeshNameToPartKey('Exhaust_Muffler')).toBe('ext_exhaust');
    expect(matchMeshNameToPartKey('SteeringWheel_Main')).toBe('int_steering_wheel');
    expect(matchMeshNameToPartKey('Seat_Passenger')).toBe('int_seat_passenger');
    expect(matchMeshNameToPartKey('EngineBlock')).toBe('mech_engine_block');
    expect(matchMeshNameToPartKey('Battery_12V')).toBe('mech_battery_12v');
    expect(matchMeshNameToPartKey('Radiator_Core')).toBe('mech_radiator');

    expect(matchMeshNameToPartKey('Object_42')).toBeNull();
    expect(matchMeshNameToPartKey('Mesh_001')).toBeNull();
    expect(matchMeshNameToPartKey('Cylinder.004')).toBeNull();
    expect(matchMeshNameToPartKey('')).toBeNull();
  });
});

describe('searchSketchfabCars', () => {
  it('parses valid Sketchfab items and filters out invalid UIDs and non-https URLs', async () => {
    const validUid = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const mockFetch = vi.fn(async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              uid: validUid,
              name: '2021 Nissan X-Trail T32',
              user: { displayName: 'AutoMesh Studio' },
              viewerUrl: `https://sketchfab.com/3d-models/nissan-x-trail-${validUid}`,
              vertexCount: 94210,
              license: { label: 'CC Attribution' },
              thumbnails: {
                images: [
                  { url: 'http://insecure.example/small.jpg', width: 200 },
                  { url: 'https://media.sketchfab.com/thumb-720.jpg', width: 720 },
                ],
              },
            },
            {
              // Invalid UID should be filtered out
              uid: 'bad-uid-!@#',
              name: 'Injected Model',
              viewerUrl: 'https://sketchfab.com/3d-models/bad',
            },
            {
              // Non-https viewerUrl should be filtered out
              uid: '11223344556677889900aabbccddeeff',
              name: 'Unsafe Link Model',
              viewerUrl: 'javascript:alert(1)',
            },
          ],
        }),
      } as unknown as Response;
    });

    const items = await searchSketchfabCars('2021 Nissan X-Trail', mockFetch);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      uid: validUid,
      name: '2021 Nissan X-Trail T32',
      author: 'AutoMesh Studio',
      thumbnailUrl: 'https://media.sketchfab.com/thumb-720.jpg',
      viewerUrl: `https://sketchfab.com/3d-models/nissan-x-trail-${validUid}`,
      embedUrl: `https://sketchfab.com/models/${validUid}/embed?autostart=1&ui_theme=dark&ui_infos=0&ui_watermark_link=0`,
      vertexCount: 94210,
      licenseLabel: 'CC Attribution',
    });
  });

  it('throws user-friendly messages on HTTP errors and network failures', async () => {
    const http500 = vi.fn(async () => ({ ok: false, status: 503 }) as Response);
    await expect(searchSketchfabCars('Toyota Corolla', http500)).rejects.toThrow(
      /HTTP 503/,
    );

    const rateLimited = vi.fn(async () => ({ ok: false, status: 429 }) as Response);
    await expect(searchSketchfabCars('Toyota Corolla', rateLimited)).rejects.toThrow(
      /rate limit/i,
    );

    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(searchSketchfabCars('Toyota Corolla', offline)).rejects.toThrow(
      /Unable to reach Sketchfab/i,
    );
  });
});

describe('modelStore CRUD & isolation from localStorage', () => {
  beforeEach(() => {
    clearMemoryModels();
  });

  it('saves, loads, and deletes .GLB ArrayBuffers without touching localStorage', async () => {
    const backing = new Map<string, string>();
    const fakeLocalStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    };
    const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeLocalStorage,
      configurable: true,
      writable: true,
    });

    try {
      const glb = makeGlbBuffer(128);
      new Uint8Array(glb)[20] = 0xab;

      await saveVehicleModel('veh-custom-1', glb);
      const loaded = await loadVehicleModel('veh-custom-1');
      expect(loaded).not.toBeNull();
      expect(loaded?.byteLength).toBe(128);
      expect(new Uint8Array(loaded!)[20]).toBe(0xab);

      // localStorage must stay completely untouched
      expect(backing.size).toBe(0);
      expect(backing.has(TORQRIX_GARAGE_KEY)).toBe(false);

      // Invalid buffer rejected
      await expect(
        saveVehicleModel('veh-custom-2', makeGlbBuffer(64, 0xdeadbeef, 2)),
      ).rejects.toThrow(/magic header/i);

      await deleteVehicleModel('veh-custom-1');
      expect(await loadVehicleModel('veh-custom-1')).toBeNull();
    } finally {
      if (prevLocalStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});

describe('useGarageStore custom model, anchor calibration & non-clobber hydrate', () => {
  beforeEach(() => {
    clearMemoryStorage();
    clearMemoryModels();
    resetStoreState();
  });

  it('updates/clamps/resets part anchors and rotates custom model by +90° mod 360°', async () => {
    const vehicle = useGarageStore.getState().addVehicle({
      year: 2021,
      make: 'Nissan',
      model: 'X-Trail',
      odometerKm: 35000,
    });

    useGarageStore.getState().setVehicleCustomModel(
      vehicle.id,
      {
        source: 'glb',
        name: 'X-Trail Real Mesh',
        fileName: 'xtrail.glb',
        sizeBytes: 2_400_000,
        rotationYDeg: 0,
        addedAt: '2026-06-01T00:00:00.000Z',
      },
      'custom',
    );

    expect(useGarageStore.getState().vehicles[0]?.renderSource).toBe('custom');
    expect(useGarageStore.getState().vehicles[0]?.customModel?.rotationYDeg).toBe(0);

    // Cycle 0 -> 90 -> 180 -> 270 -> 0
    useGarageStore.getState().rotateVehicleCustomModel(vehicle.id);
    expect(useGarageStore.getState().vehicles[0]?.customModel?.rotationYDeg).toBe(90);
    useGarageStore.getState().rotateVehicleCustomModel(vehicle.id);
    expect(useGarageStore.getState().vehicles[0]?.customModel?.rotationYDeg).toBe(180);
    useGarageStore.getState().rotateVehicleCustomModel(vehicle.id);
    expect(useGarageStore.getState().vehicles[0]?.customModel?.rotationYDeg).toBe(270);
    useGarageStore.getState().rotateVehicleCustomModel(vehicle.id);
    expect(useGarageStore.getState().vehicles[0]?.customModel?.rotationYDeg).toBe(0);

    // Clamp out-of-range anchor values
    useGarageStore
      .getState()
      .updatePartAnchor(vehicle.id, 'ext-hood', [2.5, -0.4, -3.2]);
    const movedHood = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'ext-hood');
    expect(movedHood?.anchor).toEqual([1, 0, -1]);

    // Persist & verify customModel + anchor survive storage validation
    await flushGaragePersistence();
    const persisted = await loadGarageState();
    expect(persisted.vehicles[0]?.customModel?.fileName).toBe('xtrail.glb');
    expect(persisted.vehicles[0]?.renderSource).toBe('custom');
    expect(
      persisted.vehicles[0]?.parts.find((p) => p.id === 'ext-hood')?.anchor,
    ).toEqual([1, 0, -1]);

    // Reset all part anchors back to DEFAULT_PART_TEMPLATES
    useGarageStore.getState().resetPartAnchors(vehicle.id);
    const defaultHood = DEFAULT_PART_TEMPLATES.find((t) => t.id === 'ext-hood')!;
    const restoredHood = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'ext-hood');
    expect(restoredHood?.anchor).toEqual(defaultHood.anchor);

    // Malformed customModel in storage safely falls back to undefined
    const malformed = parsePersistedGarageState({
      version: 1,
      vehicles: [
        {
          ...vehicle,
          renderSource: 'custom',
          customModel: {
            source: 'sketchfab-embed',
            name: 'Broken',
            rotationYDeg: 45,
            sketchfabUid: 'bad',
            addedAt: '2026-06-01T00:00:00.000Z',
          },
        },
      ],
      activeVehicleId: vehicle.id,
      viewMode: 'exterior',
      selectedPartId: null,
    });
    expect(malformed.vehicles[0]?.customModel).toBeUndefined();
    expect(malformed.vehicles[0]?.renderSource).toBeUndefined();
  });

  it('merges loaded vehicles with early in-memory vehicles on hydrate() without clobbering user edits', async () => {
    const persistedVehicle = createVehicleFromInput({
      id: 'veh-persisted',
      year: 2019,
      make: 'Toyota',
      model: 'Corolla',
      odometerKm: 52000,
    });

    await saveGarageState({
      version: 1,
      vehicles: [persistedVehicle],
      activeVehicleId: persistedVehicle.id,
      viewMode: 'exterior',
      selectedPartId: null,
    });

    // User adds a brand-new vehicle in memory before hydrate() completes
    const earlyVehicle = useGarageStore.getState().addVehicle({
      id: 'veh-early',
      year: 2023,
      make: 'Honda',
      model: 'CR-V',
      odometerKm: 12000,
    });

    // Restore persisted garage containing only `veh-persisted` right before calling hydrate()
    await flushGaragePersistence();
    await saveGarageState({
      version: 1,
      vehicles: [persistedVehicle],
      activeVehicleId: persistedVehicle.id,
      viewMode: 'exterior',
      selectedPartId: null,
    });

    await useGarageStore.getState().hydrate();

    const state = useGarageStore.getState();
    expect(state.hydrated).toBe(true);
    expect(state.vehicles.map((v) => v.id)).toEqual([
      persistedVehicle.id,
      earlyVehicle.id,
    ]);
    expect(state.activeVehicleId).toBe(earlyVehicle.id);
  });
});
