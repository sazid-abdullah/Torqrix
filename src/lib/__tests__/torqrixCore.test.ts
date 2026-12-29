import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PART_TEMPLATES } from '../../data/defaultParts';
import {
  createVehicleFromInput,
  evaluatePartHealth,
  resolveCarProfile,
} from '../carResolver';
import {
  clearMemoryStorage,
  loadGarageState,
  parsePersistedGarageState,
  saveGarageState,
  TORQRIX_GARAGE_KEY,
  writeStorageRaw,
} from '../storage';
import {
  flushGaragePersistence,
  useGarageStore,
} from '../../store/useGarageStore';
import type { VehiclePart } from '../../types/vehicle';

function resetStoreState() {
  useGarageStore.setState({
    vehicles: [],
    activeVehicleId: null,
    viewMode: 'exterior',
    selectedPartId: null,
    hydrated: false,
  });
}

describe('resolveCarProfile', () => {
  it('resolves known models across all 5 body archetypes deterministically', () => {
    const cases = [
      { make: 'Nissan', model: 'X-Trail', expected: 'suv' },
      { make: 'Honda', model: 'CR-V', expected: 'suv' },
      { make: 'Toyota', model: 'RAV4', expected: 'suv' },
      { make: 'Toyota', model: 'Land Cruiser Prado', expected: 'suv' },
      { make: 'Toyota', model: 'Harrier', expected: 'suv' },
      { make: 'Toyota', model: 'Fortuner', expected: 'suv' },
      { make: 'Toyota', model: 'Corolla Cross', expected: 'suv' },

      { make: 'Toyota', model: 'Corolla', expected: 'sedan' },
      { make: 'Honda', model: 'Civic', expected: 'sedan' },
      { make: 'Toyota', model: 'Premio', expected: 'sedan' },
      { make: 'Toyota', model: 'Allion', expected: 'sedan' },
      { make: 'Toyota', model: 'Camry', expected: 'sedan' },
      { make: 'Honda', model: 'Accord', expected: 'sedan' },
      { make: 'Toyota', model: 'Corolla Axio', expected: 'sedan' },

      { make: 'Honda', model: 'Fit', expected: 'hatchback' },
      { make: 'Toyota', model: 'Aqua', expected: 'hatchback' },
      { make: 'Toyota', model: 'Yaris', expected: 'hatchback' },
      { make: 'Toyota', model: 'Vitz', expected: 'hatchback' },
      { make: 'Suzuki', model: 'Swift', expected: 'hatchback' },
      { make: 'Volkswagen', model: 'Golf', expected: 'hatchback' },

      { make: 'Toyota', model: 'Hilux', expected: 'pickup' },
      { make: 'Ford', model: 'F-150', expected: 'pickup' },
      { make: 'Ford', model: 'Ranger', expected: 'pickup' },
      { make: 'Toyota', model: 'Tacoma', expected: 'pickup' },

      { make: 'Ford', model: 'Mustang', expected: 'coupe' },
      { make: 'Toyota', model: 'Supra', expected: 'coupe' },
      { make: 'Toyota', model: '86', expected: 'coupe' },
      { make: 'BMW', model: 'M4', expected: 'coupe' },
      { make: 'Porsche', model: '911', expected: 'coupe' },
    ] as const;

    for (const testCase of cases) {
      const resolved = resolveCarProfile({
        year: 2021,
        make: testCase.make,
        model: testCase.model,
      });
      expect(resolved.archetype, `${testCase.make} ${testCase.model}`).toBe(
        testCase.expected,
      );
      expect(resolved.dimensions.lengthM).toBeGreaterThan(3);
      expect(resolved.dimensions.widthM).toBeGreaterThan(1.4);
      expect(resolved.dimensions.heightM).toBeGreaterThan(1.1);
      expect(resolved.dimensions.wheelbaseM).toBeGreaterThan(2);
      expect(resolved.dimensions.groundClearanceM).toBeGreaterThan(0.08);
      expect(resolved.dimensions.wheelRadiusM).toBeGreaterThan(0.2);
    }
  });

  it('handles unknown, empty, and invalid-year inputs safely without false matches', () => {
    const emptyResolved = resolveCarProfile({});
    expect(emptyResolved.archetype).toBe('sedan');
    expect(emptyResolved.year).toBeGreaterThanOrEqual(1950);

    const unknownResolved = resolveCarProfile({
      year: 'not-a-year',
      make: 'Acme',
      model: 'Nebula Quantum',
      paintColor: 'not-a-hex',
    });
    expect(unknownResolved.archetype).toBe('sedan');
    expect(unknownResolved.paintColor).toMatch(/^#[0-9A-F]{6}$/);

    const clampedLow = resolveCarProfile({ year: 1812, make: 'Toyota', model: 'Corolla' });
    expect(clampedLow.year).toBe(1950);

    const clampedHigh = resolveCarProfile({ year: 2099, make: 'Toyota', model: 'Corolla' });
    expect(clampedHigh.year).toBeLessThanOrEqual(2027);

    // Year 1986 must never accidentally trigger the "86" coupe keyword
    const corolla1986 = resolveCarProfile({ year: 1986, make: 'Toyota', model: 'Corolla' });
    expect(corolla1986.archetype).toBe('sedan');
    expect(corolla1986.year).toBe(1986);

    const stringYear = resolveCarProfile({ year: '2019', make: 'Nissan', model: 'X-Trail' });
    expect(stringYear.year).toBe(2019);
    expect(stringYear.archetype).toBe('suv');
  });
});

describe('DEFAULT_PART_TEMPLATES', () => {
  it('provides >= 32 unique parts across all 3 zones with valid normalized anchors', () => {
    expect(DEFAULT_PART_TEMPLATES.length).toBeGreaterThanOrEqual(32);

    const ids = new Set<string>();
    const meshKeys = new Set<string>();
    const zoneCounts = { exterior: 0, interior: 0, mechanical: 0 };

    for (const part of DEFAULT_PART_TEMPLATES) {
      expect(part.id.trim().length).toBeGreaterThan(0);
      expect(ids.has(part.id), `duplicate id ${part.id}`).toBe(false);
      ids.add(part.id);

      expect(part.meshKey.trim().length).toBeGreaterThan(0);
      expect(meshKeys.has(part.meshKey), `duplicate meshKey ${part.meshKey}`).toBe(false);
      meshKeys.add(part.meshKey);

      zoneCounts[part.zone] += 1;

      const [x, y, z] = part.anchor;
      expect(Number.isFinite(x) && x >= -1 && x <= 1, `${part.id} x`).toBe(true);
      expect(Number.isFinite(y) && y >= 0 && y <= 1, `${part.id} y`).toBe(true);
      expect(Number.isFinite(z) && z >= -1 && z <= 1, `${part.id} z`).toBe(true);

      expect(part.defaultCheckIntervalKm).toBeGreaterThan(0);
      expect(part.defaultCheckIntervalMonths).toBeGreaterThan(0);
    }

    expect(zoneCounts.exterior).toBeGreaterThanOrEqual(15);
    expect(zoneCounts.interior).toBeGreaterThanOrEqual(8);
    expect(zoneCounts.mechanical).toBeGreaterThanOrEqual(8);
  });
});

describe('evaluatePartHealth', () => {
  function makeTestPart(overrides: Partial<VehiclePart> = {}): VehiclePart {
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

  it('reports stock OK when well within both km and time intervals without mutating input', () => {
    const part = makeTestPart();
    const snapshot = JSON.stringify(part);

    const health = evaluatePartHealth(part, 41500, '2026-03-01T00:00:00.000Z');
    expect(health.isOverdue).toBe(false);
    expect(health.isDueSoon).toBe(false);
    expect(health.kmRemaining).toBe(3500);
    expect(health.daysRemaining).toBeGreaterThan(90);
    expect(health.effectiveStatus).toBe('stock');
    expect(JSON.stringify(part)).toBe(snapshot);
  });

  it('reports due soon when approaching km or calendar interval', () => {
    const part = makeTestPart();

    const dueSoonByKm = evaluatePartHealth(part, 44500, '2026-03-01T00:00:00.000Z');
    expect(dueSoonByKm.isOverdue).toBe(false);
    expect(dueSoonByKm.isDueSoon).toBe(true);
    expect(dueSoonByKm.kmRemaining).toBe(500);
    expect(dueSoonByKm.effectiveStatus).toBe('stock');

    const dueSoonByTime = evaluatePartHealth(part, 41000, '2026-06-15T00:00:00.000Z');
    expect(dueSoonByTime.isOverdue).toBe(false);
    expect(dueSoonByTime.isDueSoon).toBe(true);
    expect(dueSoonByTime.daysRemaining).toBeGreaterThan(0);
    expect(dueSoonByTime.daysRemaining).toBeLessThanOrEqual(30);
  });

  it('reports overdue by km and escalates effectiveStatus to attention', () => {
    const part = makeTestPart();
    const health = evaluatePartHealth(part, 45600, '2026-03-01T00:00:00.000Z');
    expect(health.isOverdue).toBe(true);
    expect(health.isDueSoon).toBe(false);
    expect(health.kmRemaining).toBe(-600);
    expect(health.effectiveStatus).toBe('attention');
  });

  it('reports overdue by months and escalates effectiveStatus to attention', () => {
    const part = makeTestPart({ status: 'replaced' });
    const health = evaluatePartHealth(part, 41000, '2026-08-15T00:00:00.000Z');
    expect(health.isOverdue).toBe(true);
    expect(health.isDueSoon).toBe(false);
    expect(health.daysRemaining).toBeLessThan(0);
    expect(health.effectiveStatus).toBe('attention');
  });

  it('preserves repairing status even when overdue by km and time', () => {
    const part = makeTestPart({ status: 'repairing' });
    const health = evaluatePartHealth(part, 52000, '2026-11-01T00:00:00.000Z');
    expect(health.isOverdue).toBe(true);
    expect(health.effectiveStatus).toBe('repairing');
  });
});

describe('useGarageStore & storage persistence', () => {
  beforeEach(() => {
    clearMemoryStorage();
    resetStoreState();
  });

  it('supports addVehicle, updatePart, logPartService, updateOdometer, and storage round-trip', async () => {
    const vehicle = useGarageStore.getState().addVehicle({
      year: 2020,
      make: 'Nissan',
      model: 'X-Trail',
      paintColor: '#0ea5e9',
      odometerKm: 42000,
      currency: 'BDT',
    });

    expect(vehicle.archetype).toBe('suv');
    expect(vehicle.parts.length).toBe(DEFAULT_PART_TEMPLATES.length);
    expect(useGarageStore.getState().activeVehicleId).toBe(vehicle.id);

    // Update vendor, status, and partial mechanicCheck without losing default intervals
    useGarageStore.getState().updatePart(vehicle.id, 'mech-battery-12v', {
      status: 'attention',
      brand: 'Amaron',
      vendor: {
        storeName: 'Navana Auto Parts',
        area: 'Tejgaon, Dhaka',
        phone: '+8801711000000',
        url: 'https://example.com/amaron-12v',
        lastPrice: 9500,
        currency: 'BDT',
      },
      mechanicCheck: {
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
      },
    });

    const updatedPart = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'mech-battery-12v');
    expect(updatedPart?.status).toBe('attention');
    expect(updatedPart?.vendor?.storeName).toBe('Navana Auto Parts');
    expect(updatedPart?.mechanicCheck.mechanicName).toBe('Kamrul Hasan');
    expect(updatedPart?.mechanicCheck.nextCheckIntervalKm).toBe(10000);

    // Log a replacement service record
    const record = useGarageStore.getState().logPartService(vehicle.id, 'mech-battery-12v', {
      date: '2026-06-10T10:00:00.000Z',
      odometerKm: 43200,
      action: 'replaced',
      cost: 9800,
      currency: 'BDT',
      vendorName: 'Navana Auto Parts',
      mechanicName: 'Kamrul Hasan',
      workshopName: 'Tejgaon Auto Care',
      notes: 'Swapped weak 12V battery with new Amaron AGM.',
    });

    expect(record).not.toBeNull();
    const afterServiceVehicle = useGarageStore.getState().vehicles[0];
    const afterServicePart = afterServiceVehicle?.parts.find(
      (p) => p.id === 'mech-battery-12v',
    );
    expect(afterServiceVehicle?.odometerKm).toBe(43200);
    expect(afterServicePart?.status).toBe('replaced');
    expect(afterServicePart?.installedAt).toBe('2026-06-10T10:00:00.000Z');
    expect(afterServicePart?.installedOdometerKm).toBe(43200);
    expect(afterServicePart?.mechanicCheck.lastCheckedAt).toBe('2026-06-10T10:00:00.000Z');
    expect(afterServicePart?.mechanicCheck.lastCheckedOdometerKm).toBe(43200);
    expect(afterServicePart?.serviceHistory).toHaveLength(1);

    // Update odometer and view mode
    useGarageStore.getState().updateOdometer(vehicle.id, 44800);
    useGarageStore.getState().updateOdometer(vehicle.id, -50); // ignored
    useGarageStore.getState().setViewMode('xray');
    expect(useGarageStore.getState().vehicles[0]?.odometerKm).toBe(44800);

    // Flush persistence, reset in-memory Zustand state, and re-hydrate
    await flushGaragePersistence();
    resetStoreState();
    expect(useGarageStore.getState().vehicles).toHaveLength(0);

    await useGarageStore.getState().hydrate();
    const rehydrated = useGarageStore.getState();
    expect(rehydrated.hydrated).toBe(true);
    expect(rehydrated.vehicles).toHaveLength(1);
    expect(rehydrated.activeVehicleId).toBe(vehicle.id);
    expect(rehydrated.viewMode).toBe('xray');
    expect(rehydrated.vehicles[0]?.odometerKm).toBe(44800);
    const rehydratedBattery = rehydrated.vehicles[0]?.parts.find(
      (p) => p.id === 'mech-battery-12v',
    );
    expect(rehydratedBattery?.serviceHistory).toHaveLength(1);
    expect(rehydratedBattery?.status).toBe('replaced');
  });

  it('recovers safely from corrupted JSON and malformed payloads without throwing', async () => {
    await writeStorageRaw(TORQRIX_GARAGE_KEY, '{this is not valid json');
    const recoveredFromSyntax = await loadGarageState();
    expect(recoveredFromSyntax.vehicles).toEqual([]);
    expect(recoveredFromSyntax.activeVehicleId).toBeNull();
    expect(recoveredFromSyntax.viewMode).toBe('exterior');

    await writeStorageRaw(
      TORQRIX_GARAGE_KEY,
      JSON.stringify({
        version: 1,
        vehicles: [{ id: 'bad-vehicle-missing-fields' }, 'invalid'],
        activeVehicleId: 'missing',
        viewMode: 'teleporter',
        selectedPartId: 'ghost',
      }),
    );

    await useGarageStore.getState().hydrate();
    const state = useGarageStore.getState();
    expect(state.hydrated).toBe(true);
    expect(state.vehicles).toEqual([]);
    expect(state.activeVehicleId).toBeNull();
    expect(state.viewMode).toBe('exterior');
    expect(state.selectedPartId).toBeNull();

    // Also verify direct saveGarageState + parsePersistedGarageState round-trip
    const sample = createVehicleFromInput({
      year: 2022,
      make: 'Ford',
      model: 'F-150',
      odometerKm: 18000,
      currency: 'USD',
    });
    await saveGarageState({
      version: 1,
      vehicles: [sample],
      activeVehicleId: sample.id,
      viewMode: 'interior',
      selectedPartId: 'int-steering-wheel',
    });
    const loaded = await loadGarageState();
    expect(loaded.vehicles).toHaveLength(1);
    expect(loaded.vehicles[0]?.archetype).toBe('pickup');
    expect(loaded.selectedPartId).toBe('int-steering-wheel');
    expect(parsePersistedGarageState(null).vehicles).toEqual([]);
  });

  it('removes vehicles cleanly and falls back to localStorage when available', async () => {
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
      const first = useGarageStore.getState().addVehicle({
        year: 2019,
        make: 'Toyota',
        model: 'Corolla Axio',
        odometerKm: 55000,
        currency: 'BDT',
      });
      const second = useGarageStore.getState().addVehicle({
        year: 2023,
        make: 'Honda',
        model: 'Fit',
        odometerKm: 12000,
        currency: 'USD',
      });
      expect(useGarageStore.getState().activeVehicleId).toBe(second.id);

      useGarageStore.getState().removeVehicle(second.id);
      expect(useGarageStore.getState().vehicles).toHaveLength(1);
      expect(useGarageStore.getState().activeVehicleId).toBe(first.id);

      await flushGaragePersistence();
      expect(backing.has(TORQRIX_GARAGE_KEY)).toBe(true);

      // Clear memory store to prove hydration reads from localStorage fallback
      clearMemoryStorage();
      resetStoreState();
      await useGarageStore.getState().hydrate();
      expect(useGarageStore.getState().vehicles).toHaveLength(1);
      expect(useGarageStore.getState().vehicles[0]?.id).toBe(first.id);

      // Corrupted localStorage string must recover without throwing
      backing.set(TORQRIX_GARAGE_KEY, '<<<CORRUPTED>>>');
      clearMemoryStorage();
      resetStoreState();
      await useGarageStore.getState().hydrate();
      expect(useGarageStore.getState().vehicles).toEqual([]);
      expect(useGarageStore.getState().hydrated).toBe(true);
    } finally {
      if (prevLocalStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});
