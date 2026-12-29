import { beforeEach, describe, expect, it } from 'vitest';
import { evaluatePartHealth } from '../carResolver';
import {
  ALLOWED_RECEIPT_MIME_TYPES,
  clearMemoryReceipts,
  deleteReceiptPhoto,
  deleteReceiptsForVehicle,
  formatCurrency,
  listReceiptPhotos,
  MAX_RECEIPT_DATA_URL_BYTES,
  MAX_RECEIPT_RAW_BYTES,
  sanitizeVendorUrl,
  saveReceiptPhoto,
  TORQRIX_RECEIPTS_DB_NAME,
  TORQRIX_RECEIPTS_STORE,
  validateReceiptDataUrl,
  validateReceiptMimeAndSize,
} from '../receiptStore';
import { clearMemoryStorage, TORQRIX_GARAGE_KEY } from '../storage';
import { useGarageStore } from '../../store/useGarageStore';

const SAMPLE_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_WEBP_DATA_URL = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

function resetStoreState() {
  useGarageStore.setState({
    vehicles: [],
    activeVehicleId: null,
    viewMode: 'exterior',
    selectedPartId: null,
    hydrated: false,
  });
}

describe('receiptStore constants & URL / currency helpers', () => {
  it('exports expected receipt database identifiers and limits', () => {
    expect(TORQRIX_RECEIPTS_DB_NAME).toBe('torqrix_receipts_db');
    expect(TORQRIX_RECEIPTS_STORE).toBe('receipts');
    expect(MAX_RECEIPT_RAW_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_RECEIPT_DATA_URL_BYTES).toBe(1_500_000);
    expect(ALLOWED_RECEIPT_MIME_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
  });

  it('sanitizeVendorUrl allows http/https and rejects unsafe or malformed schemes', () => {
    expect(sanitizeVendorUrl('https://example.com/parts/oil-filter?sku=12')).toBe(
      'https://example.com/parts/oil-filter?sku=12',
    );
    expect(sanitizeVendorUrl('  http://autoparts.local/shop  ')).toBe(
      'http://autoparts.local/shop',
    );

    expect(sanitizeVendorUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeVendorUrl('JAVASCRIPT:void(0)')).toBeNull();
    expect(sanitizeVendorUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeVendorUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeVendorUrl('ftp://files.example.com/catalog.pdf')).toBeNull();
    expect(sanitizeVendorUrl('')).toBeNull();
    expect(sanitizeVendorUrl('   ')).toBeNull();
    expect(sanitizeVendorUrl(undefined)).toBeNull();
    expect(sanitizeVendorUrl('not a url')).toBeNull();
    expect(sanitizeVendorUrl('http:missing-slashes')).toBeNull();
    expect(sanitizeVendorUrl('https://')).toBeNull();
  });

  it('formatCurrency formats BDT, USD, and undefined values cleanly', () => {
    expect(formatCurrency(9500, 'BDT')).toBe('৳9,500');
    expect(formatCurrency(0, 'BDT')).toBe('৳0');
    expect(formatCurrency(1250.5, 'BDT')).toBe('৳1,250.50');
    expect(formatCurrency(120, 'USD')).toBe('$120');
    expect(formatCurrency(1499.99, 'USD')).toBe('$1,499.99');
    expect(formatCurrency(undefined, 'BDT')).toBe('—');
    expect(formatCurrency(undefined, 'USD')).toBe('—');
    expect(formatCurrency(Number.NaN, 'USD')).toBe('—');
  });
});

describe('receipt validation', () => {
  it('validates allowed MIME types and raw size limits', () => {
    expect(validateReceiptMimeAndSize('image/jpeg', 120_000).valid).toBe(true);
    expect(validateReceiptMimeAndSize('image/png', MAX_RECEIPT_RAW_BYTES).valid).toBe(true);
    expect(validateReceiptMimeAndSize('image/webp', 512).valid).toBe(true);

    expect(validateReceiptMimeAndSize('image/gif', 1024).valid).toBe(false);
    expect(validateReceiptMimeAndSize('image/svg+xml', 1024).valid).toBe(false);
    expect(validateReceiptMimeAndSize('application/pdf', 1024).valid).toBe(false);
    expect(validateReceiptMimeAndSize('image/jpeg', 0).valid).toBe(false);
    expect(validateReceiptMimeAndSize('image/jpeg', -50).valid).toBe(false);
    expect(
      validateReceiptMimeAndSize('image/jpeg', MAX_RECEIPT_RAW_BYTES + 1).valid,
    ).toBe(false);
  });

  it('validates base64 data URL format and 1.5 MB data URL ceiling', () => {
    expect(validateReceiptDataUrl(SAMPLE_JPEG_DATA_URL).valid).toBe(true);
    expect(validateReceiptDataUrl(SAMPLE_PNG_DATA_URL).valid).toBe(true);
    expect(validateReceiptDataUrl(SAMPLE_WEBP_DATA_URL).valid).toBe(true);

    expect(validateReceiptDataUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw=').valid).toBe(
      false,
    );
    expect(
      validateReceiptDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').valid,
    ).toBe(false);
    expect(validateReceiptDataUrl('data:image/jpeg;base64,').valid).toBe(false);
    expect(validateReceiptDataUrl('https://example.com/receipt.jpg').valid).toBe(false);
    expect(validateReceiptDataUrl('').valid).toBe(false);

    const oversizedPayload = 'A'.repeat(MAX_RECEIPT_DATA_URL_BYTES);
    const oversizedUrl = `data:image/jpeg;base64,${oversizedPayload}`;
    expect(validateReceiptDataUrl(oversizedUrl).valid).toBe(false);
  });
});

describe('receipt CRUD with in-memory fallback', () => {
  beforeEach(() => {
    clearMemoryReceipts();
  });

  it('saves, lists newest-first, isolates by vehicleId/partId, and deletes cleanly', async () => {
    const first = await saveReceiptPhoto({
      vehicleId: 'veh-1',
      partId: 'mech-battery-12v',
      fileName: 'battery-old.jpg',
      mimeType: 'image/jpeg',
      dataUrl: SAMPLE_JPEG_DATA_URL,
      createdAt: '2026-01-10T08:00:00.000Z',
    });

    const second = await saveReceiptPhoto({
      vehicleId: 'veh-1',
      partId: 'mech-battery-12v',
      fileName: 'battery-new.png',
      mimeType: 'image/png',
      dataUrl: SAMPLE_PNG_DATA_URL,
      createdAt: '2026-05-15T12:30:00.000Z',
    });

    const otherPart = await saveReceiptPhoto({
      vehicleId: 'veh-1',
      partId: 'mech-engine-block',
      fileName: 'oil-change.webp',
      mimeType: 'image/webp',
      dataUrl: SAMPLE_WEBP_DATA_URL,
      createdAt: '2026-06-01T09:00:00.000Z',
    });

    const otherVehicle = await saveReceiptPhoto({
      vehicleId: 'veh-2',
      partId: 'mech-battery-12v',
      fileName: 'civic-battery.jpg',
      mimeType: 'image/jpeg',
      dataUrl: SAMPLE_JPEG_DATA_URL,
      createdAt: '2026-06-02T09:00:00.000Z',
    });

    // Newest-first ordering & strict part/vehicle isolation
    const veh1Battery = await listReceiptPhotos('veh-1', 'mech-battery-12v');
    expect(veh1Battery.map((r) => r.id)).toEqual([second.id, first.id]);
    expect(veh1Battery[0]?.fileName).toBe('battery-new.png');

    const veh1Engine = await listReceiptPhotos('veh-1', 'mech-engine-block');
    expect(veh1Engine.map((r) => r.id)).toEqual([otherPart.id]);

    const veh2Battery = await listReceiptPhotos('veh-2', 'mech-battery-12v');
    expect(veh2Battery.map((r) => r.id)).toEqual([otherVehicle.id]);

    // Single receipt deletion
    await deleteReceiptPhoto(first.id);
    const afterSingleDelete = await listReceiptPhotos('veh-1', 'mech-battery-12v');
    expect(afterSingleDelete.map((r) => r.id)).toEqual([second.id]);

    // Vehicle-level cascade cleanup does not touch other vehicles
    await deleteReceiptsForVehicle('veh-1');
    expect(await listReceiptPhotos('veh-1', 'mech-battery-12v')).toEqual([]);
    expect(await listReceiptPhotos('veh-1', 'mech-engine-block')).toEqual([]);
    expect((await listReceiptPhotos('veh-2', 'mech-battery-12v')).map((r) => r.id)).toEqual([
      otherVehicle.id,
    ]);
  });

  it('rejects invalid payloads and never writes to localStorage or TORQRIX_GARAGE_KEY', async () => {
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
      await expect(
        saveReceiptPhoto({
          vehicleId: 'veh-1',
          partId: 'ext-hood',
          fileName: 'bad.gif',
          mimeType: 'image/gif',
          dataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
        }),
      ).rejects.toThrow();

      await saveReceiptPhoto({
        vehicleId: 'veh-1',
        partId: 'ext-hood',
        fileName: 'paint-bill.jpg',
        mimeType: 'image/jpeg',
        dataUrl: SAMPLE_JPEG_DATA_URL,
      });

      expect(backing.size).toBe(0);
      expect(backing.has(TORQRIX_GARAGE_KEY)).toBe(false);
    } finally {
      if (prevLocalStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});

describe('useGarageStore.logPartService + evaluatePartHealth end-to-end', () => {
  beforeEach(() => {
    clearMemoryStorage();
    clearMemoryReceipts();
    resetStoreState();
  });

  it('clears an overdue part back to healthy after logging replacement or inspection at current odometer & date', () => {
    const nowIso = '2026-06-15T10:00:00.000Z';
    const vehicle = useGarageStore.getState().addVehicle({
      year: 2021,
      make: 'Nissan',
      model: 'X-Trail',
      odometerKm: 48000,
      currency: 'BDT',
    });

    // Make engine block overdue by both km (48000 - 40000 = 8000 > 5000) and time (> 6 months)
    useGarageStore.getState().updatePart(vehicle.id, 'mech-engine-block', {
      mechanicCheck: {
        lastCheckedAt: '2025-09-01T00:00:00.000Z',
        lastCheckedOdometerKm: 40000,
        nextCheckIntervalKm: 5000,
        nextCheckIntervalMonths: 6,
      },
    });

    // Make 12V battery overdue as well to verify inspection clears to stock
    useGarageStore.getState().updatePart(vehicle.id, 'mech-battery-12v', {
      status: 'attention',
      mechanicCheck: {
        lastCheckedAt: '2025-01-01T00:00:00.000Z',
        lastCheckedOdometerKm: 32000,
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
      },
    });

    const overdueEngine = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'mech-engine-block');
    expect(overdueEngine).toBeDefined();

    const beforeReplaceHealth = evaluatePartHealth(overdueEngine!, 48000, nowIso);
    expect(beforeReplaceHealth.isOverdue).toBe(true);
    expect(beforeReplaceHealth.effectiveStatus).toBe('attention');
    expect(beforeReplaceHealth.kmRemaining).toBe(-3000);

    // Log a replacement at current odometer and date
    const replaceRecord = useGarageStore
      .getState()
      .logPartService(vehicle.id, 'mech-engine-block', {
        action: 'replaced',
        date: nowIso,
        odometerKm: 48000,
        cost: 6500,
        currency: 'BDT',
        vendorName: 'Navana Auto Parts',
        mechanicName: 'Kamrul Hasan',
        notes: 'Replaced engine oil & OEM filter.',
      });
    expect(replaceRecord).not.toBeNull();

    const refreshedEngine = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'mech-engine-block');
    const afterReplaceHealth = evaluatePartHealth(refreshedEngine!, 48000, nowIso);
    expect(afterReplaceHealth.isOverdue).toBe(false);
    expect(afterReplaceHealth.isDueSoon).toBe(false);
    expect(afterReplaceHealth.kmRemaining).toBe(5000);
    expect(afterReplaceHealth.daysRemaining).toBeGreaterThan(150);
    expect(afterReplaceHealth.effectiveStatus).toBe('replaced');

    // Also log an inspection on the overdue attention battery
    const inspectRecord = useGarageStore
      .getState()
      .logPartService(vehicle.id, 'mech-battery-12v', {
        action: 'inspected',
        date: nowIso,
        odometerKm: 48000,
        mechanicName: 'Kamrul Hasan',
        notes: 'Load tested at 12.7V — healthy.',
      });
    expect(inspectRecord).not.toBeNull();

    const refreshedBattery = useGarageStore
      .getState()
      .vehicles[0]?.parts.find((p) => p.id === 'mech-battery-12v');
    const afterInspectHealth = evaluatePartHealth(refreshedBattery!, 48000, nowIso);
    expect(afterInspectHealth.isOverdue).toBe(false);
    expect(afterInspectHealth.isDueSoon).toBe(false);
    expect(afterInspectHealth.kmRemaining).toBe(10000);
    expect(afterInspectHealth.daysRemaining).toBeGreaterThan(150);
    expect(afterInspectHealth.effectiveStatus).toBe('stock');
  });
});
