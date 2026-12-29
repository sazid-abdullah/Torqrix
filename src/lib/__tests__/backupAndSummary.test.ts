import { beforeEach, describe, expect, it } from 'vitest';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  exportBackupPayload,
  isEncryptedBackupPayload,
  MAX_BACKUP_IMPORT_BYTES,
  parsePlainBackupPayload,
  summarizeVehicleHealth,
} from '../backup';
import { createVehicleFromInput } from '../carResolver';
import {
  clearMemoryStorage,
  loadGarageState,
  type PersistedGarageState,
} from '../storage';
import {
  flushGaragePersistence,
  useGarageStore,
} from '../../store/useGarageStore';

function resetStoreState() {
  useGarageStore.setState({
    vehicles: [],
    activeVehicleId: null,
    viewMode: 'exterior',
    selectedPartId: null,
    hydrated: false,
  });
}

describe('summarizeVehicleHealth', () => {
  it('computes overdue/due-soon/status counts, separate BDT/USD spend totals, and latest service date', () => {
    const nowIso = '2026-06-15T00:00:00.000Z';
    const vehicle = createVehicleFromInput({
      year: 2021,
      make: 'Nissan',
      model: 'X-Trail',
      odometerKm: 50000,
      currency: 'BDT',
    });

    // Empty history baseline check
    const emptySummary = summarizeVehicleHealth(vehicle, nowIso);
    expect(emptySummary.totalParts).toBe(vehicle.parts.length);
    expect(emptySummary.stockCount).toBe(vehicle.parts.length);
    expect(emptySummary.overdueCount).toBe(0);
    expect(emptySummary.dueSoonCount).toBe(0);
    expect(emptySummary.totalServiceRecords).toBe(0);
    expect(emptySummary.spendByCurrency).toEqual({ BDT: 0, USD: 0 });
    expect(emptySummary.lastServiceDate).toBeNull();

    // Mutate specific parts into distinct states:
    // 1. Overdue engine oil (50000 - 42000 = 8000 > 5000 km) -> overdueCount +1, attentionCount +1
    const engine = vehicle.parts.find((p) => p.id === 'mech-engine-block')!;
    engine.mechanicCheck.lastCheckedOdometerKm = 42000;
    engine.mechanicCheck.lastCheckedAt = '2026-03-01T00:00:00.000Z';
    engine.serviceHistory.push({
      id: 'srv-1',
      date: '2026-03-01T00:00:00.000Z',
      odometerKm: 42000,
      action: 'serviced',
      cost: 6500,
      currency: 'BDT',
    });

    // 2. Due soon battery (interval 10000, driven 9200 -> 800 km left <= 1000 threshold)
    const battery = vehicle.parts.find((p) => p.id === 'mech-battery-12v')!;
    battery.mechanicCheck.lastCheckedOdometerKm = 40800;
    battery.mechanicCheck.lastCheckedAt = '2026-04-01T00:00:00.000Z';

    // 3. Repairing front bumper (also manual repairing)
    const bumper = vehicle.parts.find((p) => p.id === 'ext-front-bumper')!;
    bumper.status = 'repairing';
    bumper.serviceHistory.push({
      id: 'srv-2',
      date: '2026-06-10T14:00:00.000Z',
      odometerKm: 49800,
      action: 'repaired',
      cost: 145.5,
      currency: 'USD',
    });

    // 4. Replaced brakes (healthy) with BDT + USD history
    const brakes = vehicle.parts.find((p) => p.id === 'ext-brake-assembly')!;
    brakes.status = 'replaced';
    brakes.mechanicCheck.lastCheckedOdometerKm = 49000;
    brakes.mechanicCheck.lastCheckedAt = '2026-05-20T00:00:00.000Z';
    brakes.serviceHistory.push(
      {
        id: 'srv-3',
        date: '2026-05-20T00:00:00.000Z',
        odometerKm: 49000,
        action: 'replaced',
        cost: 8200,
        currency: 'BDT',
      },
      {
        id: 'srv-4',
        date: '2025-11-12T00:00:00.000Z',
        odometerKm: 41000,
        action: 'inspected',
        cost: 35.25,
        currency: 'USD',
      },
    );

    // 5. Manual attention windshield (not overdue by interval)
    const windshield = vehicle.parts.find((p) => p.id === 'ext-windshield')!;
    windshield.status = 'attention';

    const summary = summarizeVehicleHealth(vehicle, nowIso);
    expect(summary.totalParts).toBe(vehicle.parts.length);
    expect(summary.overdueCount).toBe(1);
    expect(summary.dueSoonCount).toBe(1);
    expect(summary.attentionCount).toBe(2); // overdue engine + manual attention windshield
    expect(summary.repairingCount).toBe(1);
    expect(summary.replacedCount).toBe(1);
    expect(summary.stockCount).toBe(vehicle.parts.length - 4);
    expect(
      summary.attentionCount +
        summary.repairingCount +
        summary.replacedCount +
        summary.stockCount,
    ).toBe(summary.totalParts);
    expect(summary.totalServiceRecords).toBe(4);
    expect(summary.spendByCurrency).toEqual({ BDT: 14700, USD: 180.75 });
    expect(summary.lastServiceDate).toBe('2026-06-10T14:00:00.000Z');
  });
});

describe('plain backup export/import & replaceGarageState', () => {
  beforeEach(() => {
    clearMemoryStorage();
    resetStoreState();
  });

  it('round-trips exportBackupPayload -> parsePlainBackupPayload and replaces store state cleanly', async () => {
    expect(MAX_BACKUP_IMPORT_BYTES).toBe(10 * 1024 * 1024);

    const v1 = createVehicleFromInput({
      id: 'veh-backup-1',
      year: 2022,
      make: 'Toyota',
      model: 'Corolla Cross',
      odometerKm: 28500,
      currency: 'BDT',
    });
    const stateToExport: PersistedGarageState = {
      version: 1,
      vehicles: [v1],
      activeVehicleId: v1.id,
      viewMode: 'xray',
      selectedPartId: 'mech-engine-block',
    };

    const envelope = exportBackupPayload(stateToExport);
    expect(envelope.version).toBe(1);
    expect(envelope.encrypted).toBe(false);
    expect(envelope.format).toBe('torqrix-garage-backup');
    expect(isEncryptedBackupPayload(envelope)).toBe(false);

    // Round-trip from JSON string
    const restoredFromEnvelope = parsePlainBackupPayload(JSON.stringify(envelope));
    expect(restoredFromEnvelope.vehicles).toHaveLength(1);
    expect(restoredFromEnvelope.vehicles[0]?.id).toBe('veh-backup-1');
    expect(restoredFromEnvelope.viewMode).toBe('xray');
    expect(restoredFromEnvelope.selectedPartId).toBe('mech-engine-block');

    // Also supports raw PersistedGarageState shape
    const restoredFromRaw = parsePlainBackupPayload(stateToExport);
    expect(restoredFromRaw.vehicles[0]?.displayName).toBe(v1.displayName);

    // Rejects malformed / empty payloads
    expect(() => parsePlainBackupPayload('{not-valid-json')).toThrow(/valid JSON/i);
    expect(() => parsePlainBackupPayload(null)).toThrow(/invalid structure/i);
    expect(() =>
      parsePlainBackupPayload({
        version: 1,
        vehicles: [],
        activeVehicleId: null,
        viewMode: 'exterior',
        selectedPartId: null,
      }),
    ).toThrow(/zero valid vehicles/i);

    // Verify useGarageStore.replaceGarageState atomically replaces and persists state
    useGarageStore.getState().addVehicle({
      id: 'veh-old',
      year: 2018,
      make: 'Honda',
      model: 'Fit',
      odometerKm: 60000,
    });
    expect(useGarageStore.getState().vehicles[0]?.id).toBe('veh-old');

    useGarageStore.getState().replaceGarageState(restoredFromEnvelope);
    expect(useGarageStore.getState().vehicles).toHaveLength(1);
    expect(useGarageStore.getState().vehicles[0]?.id).toBe('veh-backup-1');
    expect(useGarageStore.getState().viewMode).toBe('xray');
    expect(useGarageStore.getState().selectedPartId).toBe('mech-engine-block');
    expect(useGarageStore.getState().hydrated).toBe(true);

    await flushGaragePersistence();
    const persisted = await loadGarageState();
    expect(persisted.vehicles.map((v) => v.id)).toEqual(['veh-backup-1']);
  });
});

describe('WebCrypto encrypted backup round-trip', () => {
  it('encrypts and decrypts garage state and rejects wrong passwords or tampered ciphertext', async () => {
    const vehicle = createVehicleFromInput({
      id: 'veh-sec-1',
      year: 2023,
      make: 'Ford',
      model: 'Ranger',
      odometerKm: 19400,
      currency: 'USD',
    });
    const sourceState: PersistedGarageState = {
      version: 1,
      vehicles: [vehicle],
      activeVehicleId: vehicle.id,
      viewMode: 'interior',
      selectedPartId: 'int-steering-wheel',
    };

    await expect(encryptBackupPayload(sourceState, '')).rejects.toThrow(/password/i);

    const encrypted = await encryptBackupPayload(sourceState, 'Torqrix#2026!');
    expect(encrypted.version).toBe(1);
    expect(encrypted.encrypted).toBe(true);
    expect(encrypted.format).toBe('torqrix-encrypted-backup');
    expect(encrypted.salt).toHaveLength(16);
    expect(encrypted.iv).toHaveLength(12);
    expect(encrypted.data.length).toBeGreaterThan(32);
    expect(isEncryptedBackupPayload(encrypted)).toBe(true);

    // Plain parser must reject encrypted envelope explicitly
    expect(() => parsePlainBackupPayload(encrypted)).toThrow(/password-encrypted/i);

    // Successful decrypt round-trip
    const decrypted = await decryptBackupPayload(encrypted, 'Torqrix#2026!');
    expect(decrypted.vehicles).toHaveLength(1);
    expect(decrypted.vehicles[0]?.id).toBe('veh-sec-1');
    expect(decrypted.vehicles[0]?.archetype).toBe('pickup');
    expect(decrypted.viewMode).toBe('interior');
    expect(decrypted.selectedPartId).toBe('int-steering-wheel');

    // Wrong password rejected cleanly
    await expect(decryptBackupPayload(encrypted, 'WrongPassword')).rejects.toThrow(
      /Decryption failed/i,
    );

    // Tampered ciphertext rejected cleanly (AES-GCM integrity check)
    const tampered = {
      ...encrypted,
      data: encrypted.data.map((byte, idx) => (idx === 0 ? byte ^ 0xff : byte)),
    };
    await expect(decryptBackupPayload(tampered, 'Torqrix#2026!')).rejects.toThrow(
      /Decryption failed/i,
    );
  });
});
