import { describe, expect, it } from 'vitest';
import { DEFAULT_PART_TEMPLATES } from '../../data/defaultParts';
import {
  QUICK_SERVICE_PRESETS,
  VEHICLE_PAINT_SWATCHES,
  createDemoVehicles,
} from '../../data/demoGarage';
import type { ServiceActionType, Vehicle, VehiclePart } from '../../types/vehicle';
import { createVehicleFromInput, evaluatePartHealth } from '../carResolver';
import {
  buildMaintenanceQueue,
  exportServiceHistoryCsv,
} from '../maintenanceIntel';
import { parsePersistedGarageState } from '../storage';

const FIXED_NOW_ISO = '2026-06-15T12:00:00.000Z';
const HEX_COLOR_RE = /^#[0-9A-F]{6}$/;
const VALID_ACTIONS = new Set<ServiceActionType>([
  'inspected',
  'repaired',
  'replaced',
  'serviced',
]);

/**
 * Minimal strict RFC-4180 CSV parser for verifying exported rows, fields,
 * escaped double quotes, and embedded line breaks.
 */
function parseRfc4180Csv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i];

    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && csv[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else {
      field += ch;
    }
  }

  row.push(field);
  rows.push(row);
  return rows;
}

function patchVehiclePart(
  vehicle: Vehicle,
  partId: string,
  updater: (part: VehiclePart) => VehiclePart,
): Vehicle {
  return {
    ...vehicle,
    parts: vehicle.parts.map((part) => (part.id === partId ? updater(part) : part)),
  };
}

describe('demoGarage presets', () => {
  it('exposes the exact 6 paint swatches with valid hex colors', () => {
    expect(VEHICLE_PAINT_SWATCHES).toHaveLength(6);
    expect(
      VEHICLE_PAINT_SWATCHES.map((swatch) => [swatch.label, swatch.hex]),
    ).toEqual([
      ['Pearl White', '#F1F5F9'],
      ['Graphite Metallic', '#1E293B'],
      ['Electric Cyan', '#0EA5E9'],
      ['Midnight Blue', '#1D4ED8'],
      ['Crimson Red', '#B91C1C'],
      ['Obsidian Black', '#0F172A'],
    ]);

    const ids = new Set(VEHICLE_PAINT_SWATCHES.map((swatch) => swatch.id));
    expect(ids.size).toBe(6);
    for (const swatch of VEHICLE_PAINT_SWATCHES) {
      expect(HEX_COLOR_RE.test(swatch.hex)).toBe(true);
    }
  });

  it('exposes the exact 6 quick service presets with valid actions, costs, and part IDs', () => {
    const validPartIds = new Set(DEFAULT_PART_TEMPLATES.map((tpl) => tpl.id));
    expect(QUICK_SERVICE_PRESETS).toHaveLength(6);

    expect(
      QUICK_SERVICE_PRESETS.map((preset) => [
        preset.label,
        preset.recommendedPartIds,
      ]),
    ).toEqual([
      ['Oil & Filter Change', ['mech-engine-block']],
      ['Brake Pads & Rotor Check', ['ext-brake-assembly']],
      ['12V Battery Replacement', ['mech-battery-12v']],
      [
        'Tire Rotation & Alignment',
        ['ext-wheel-fl', 'ext-wheel-fr', 'ext-wheel-rl', 'ext-wheel-rr'],
      ],
      ['AC Cabin Filter Swap', ['int-cabin-air-filter', 'int-climate-panel']],
      ['Coolant & Radiator Flush', ['mech-radiator']],
    ]);

    const ids = new Set(QUICK_SERVICE_PRESETS.map((preset) => preset.id));
    expect(ids.size).toBe(6);

    for (const preset of QUICK_SERVICE_PRESETS) {
      expect(VALID_ACTIONS.has(preset.action)).toBe(true);
      expect(preset.notes.trim().length).toBeGreaterThan(10);
      expect(preset.defaultCostBdt).toBeGreaterThan(0);
      expect(preset.defaultCostUsd).toBeGreaterThan(0);
      for (const partId of preset.recommendedPartIds ?? []) {
        expect(validPartIds.has(partId)).toBe(true);
      }
    }
  });
});

describe('createDemoVehicles', () => {
  it('builds 2 fully hydrated demo vehicles with expected profiles and paint swatches', () => {
    const vehicles = createDemoVehicles(FIXED_NOW_ISO);
    const swatchHexes = new Set(VEHICLE_PAINT_SWATCHES.map((s) => s.hex));

    expect(vehicles).toHaveLength(2);
    expect(vehicles).toEqual(createDemoVehicles(FIXED_NOW_ISO));

    const [xtrail, corolla] = vehicles;
    expect(xtrail.id).toBe('demo-nissan-xtrail-2014');
    expect(xtrail.year).toBe(2014);
    expect(xtrail.make).toBe('Nissan');
    expect(xtrail.model).toBe('X-Trail');
    expect(xtrail.displayName).toBe('2014 Nissan X-Trail');
    expect(xtrail.archetype).toBe('suv');
    expect(xtrail.odometerKm).toBe(68400);
    expect(xtrail.currency).toBe('BDT');
    expect(swatchHexes.has(xtrail.paintColor)).toBe(true);
    expect(xtrail.parts).toHaveLength(DEFAULT_PART_TEMPLATES.length);

    expect(corolla.id).toBe('demo-toyota-corolla-2021');
    expect(corolla.year).toBe(2021);
    expect(corolla.make).toBe('Toyota');
    expect(corolla.model).toBe('Corolla');
    expect(corolla.displayName).toBe('2021 Toyota Corolla');
    expect(corolla.archetype).toBe('sedan');
    expect(corolla.odometerKm).toBe(34200);
    expect(corolla.currency).toBe('USD');
    expect(swatchHexes.has(corolla.paintColor)).toBe(true);
    expect(corolla.parts).toHaveLength(DEFAULT_PART_TEMPLATES.length);
  });

  it.each([
    FIXED_NOW_ISO,
    '2024-02-29T18:30:00.000Z',
    '2026-08-31T23:59:59.000Z',
    '2027-03-01T00:00:00.000Z',
  ])(
    'maintains deterministic health states, vendor details, anchors, and service history at %s',
    (nowIso) => {
      const vehicles = createDemoVehicles(nowIso);

      for (const vehicle of vehicles) {
        let overdueCount = 0;
        let dueSoonCount = 0;
        let repairingCount = 0;
        let replacedCount = 0;
        let totalHistoryRecords = 0;

        for (const part of vehicle.parts) {
          const [x, y, z] = part.anchor;
          expect(x).toBeGreaterThanOrEqual(-1);
          expect(x).toBeLessThanOrEqual(1);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(1);
          expect(z).toBeGreaterThanOrEqual(-1);
          expect(z).toBeLessThanOrEqual(1);

          totalHistoryRecords += part.serviceHistory.length;

          const health = evaluatePartHealth(part, vehicle.odometerKm, nowIso);
          if (health.isOverdue) {
            expect(health.effectiveStatus).toBe('attention');
            overdueCount += 1;
          }
          if (health.isDueSoon) {
            expect(health.isOverdue).toBe(false);
            expect(health.kmRemaining).not.toBeNull();
            expect(health.daysRemaining).not.toBeNull();
            expect(health.kmRemaining as number).toBeGreaterThan(0);
            expect(health.daysRemaining as number).toBeGreaterThan(0);
            dueSoonCount += 1;
          }
          if (part.status === 'repairing') {
            expect(health.isOverdue).toBe(false);
            expect(health.effectiveStatus).toBe('repairing');
            repairingCount += 1;
          }
          if (part.status === 'replaced') {
            expect(health.isOverdue).toBe(false);
            expect(health.isDueSoon).toBe(false);
            expect(health.effectiveStatus).toBe('replaced');
            expect(part.brand).toBeTruthy();
            expect(part.partNumber).toBeTruthy();
            expect(part.installedAt).toBeTruthy();
            expect(part.installedOdometerKm).toBeGreaterThan(0);
            expect(part.vendor).toBeDefined();
            expect(part.vendor?.storeName).toBeTruthy();
            expect(part.vendor?.area).toBeTruthy();
            expect(part.vendor?.phone).toBeTruthy();
            expect(part.vendor?.url).toMatch(/^https:\/\//);
            expect(part.vendor?.lastPrice).toBeGreaterThan(0);
            expect(part.vendor?.currency).toBe(vehicle.currency);
            expect(part.serviceHistory.length).toBeGreaterThanOrEqual(1);
            replacedCount += 1;
          }
        }

        expect(overdueCount).toBeGreaterThanOrEqual(1);
        expect(dueSoonCount).toBeGreaterThanOrEqual(1);
        expect(dueSoonCount).toBeLessThanOrEqual(2);
        expect(repairingCount).toBe(1);
        expect(replacedCount).toBe(2);
        expect(totalHistoryRecords).toBeGreaterThanOrEqual(7);
      }
    },
  );

  it('validates cleanly through parsePersistedGarageState without data loss', () => {
    const vehicles = createDemoVehicles(FIXED_NOW_ISO);
    const payload = {
      version: 1 as const,
      vehicles,
      activeVehicleId: vehicles[0].id,
      viewMode: 'exterior' as const,
      selectedPartId: 'mech-engine-block',
    };

    const parsed = parsePersistedGarageState(JSON.stringify(payload));
    expect(parsed.version).toBe(1);
    expect(parsed.vehicles).toHaveLength(2);
    expect(parsed.activeVehicleId).toBe(vehicles[0].id);
    expect(parsed.selectedPartId).toBe('mech-engine-block');

    for (let i = 0; i < vehicles.length; i += 1) {
      expect(parsed.vehicles[i].parts).toHaveLength(vehicles[i].parts.length);
      const originalRecords = vehicles[i].parts.reduce(
        (sum, p) => sum + p.serviceHistory.length,
        0,
      );
      const parsedRecords = parsed.vehicles[i].parts.reduce(
        (sum, p) => sum + p.serviceHistory.length,
        0,
      );
      expect(parsedRecords).toBe(originalRecords);
    }
  });
});

describe('buildMaintenanceQueue', () => {
  it('orders items by urgency precedence, then lowest kmRemaining, lowest daysRemaining, and partName', () => {
    let vehicle = createVehicleFromInput({
      id: 'veh-queue-test',
      year: 2020,
      make: 'Toyota',
      model: 'Corolla',
      odometerKm: 50000,
      currency: 'USD',
      createdAt: '2025-01-01T00:00:00.000Z',
    });

    // Overdue A: -2,000 km remaining (most overdue by km)
    vehicle = patchVehiclePart(vehicle, 'mech-engine-block', (part) => ({
      ...part,
      status: 'stock',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 43000,
        lastCheckedAt: '2026-04-01T00:00:00.000Z',
        nextCheckIntervalKm: 5000,
        nextCheckIntervalMonths: 6,
      },
    }));

    // Overdue B: -500 km remaining, also marked repairing -> 'overdue' precedence wins
    vehicle = patchVehiclePart(vehicle, 'ext-brake-assembly', (part) => ({
      ...part,
      status: 'repairing',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 39500,
        lastCheckedAt: '2026-04-01T00:00:00.000Z',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
      },
    }));

    // Overdue C: kmRemaining = null, daysRemaining = -15 (time-only overdue -> after numeric km)
    vehicle = patchVehiclePart(vehicle, 'mech-radiator', (part) => ({
      ...part,
      status: 'stock',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: undefined,
        lastCheckedAt: '2025-05-31T12:00:00.000Z',
        nextCheckIntervalKm: 20000,
        nextCheckIntervalMonths: 12,
      },
    }));

    // Attention A: kmRemaining = 4000, daysRemaining = null
    vehicle = patchVehiclePart(vehicle, 'ext-hood', (part) => ({
      ...part,
      status: 'attention',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 39000,
        lastCheckedAt: undefined,
        nextCheckIntervalKm: 15000,
        nextCheckIntervalMonths: 12,
      },
    }));

    // Attention B & C: both kmRemaining = null, daysRemaining = null -> tie-break by partName
    // 'Front Bumper' comes before 'Rear Bumper'
    vehicle = patchVehiclePart(vehicle, 'ext-rear-bumper', (part) => ({
      ...part,
      status: 'attention',
    }));
    vehicle = patchVehiclePart(vehicle, 'ext-front-bumper', (part) => ({
      ...part,
      status: 'attention',
    }));

    // Repairing (non-overdue): 'Driver Seat'
    vehicle = patchVehiclePart(vehicle, 'int-seat-driver', (part) => ({
      ...part,
      status: 'repairing',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 49500,
        lastCheckedAt: '2026-06-01T00:00:00.000Z',
        nextCheckIntervalKm: 20000,
        nextCheckIntervalMonths: 12,
      },
    }));

    // Due soon A: kmRemaining = 300, daysRemaining = 90
    vehicle = patchVehiclePart(vehicle, 'ext-windshield', (part) => ({
      ...part,
      status: 'stock',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 40300,
        lastCheckedAt: '2026-03-15T12:00:00.000Z',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
      },
    }));

    // Due soon B: kmRemaining = null, daysRemaining = 10
    vehicle = patchVehiclePart(vehicle, 'int-cabin-air-filter', (part) => ({
      ...part,
      status: 'stock',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: undefined,
        lastCheckedAt: '2025-12-25T12:00:00.000Z',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
      },
    }));

    // Due soon C: kmRemaining = null, daysRemaining = 20 (comes after 10 days)
    vehicle = patchVehiclePart(vehicle, 'mech-battery-12v', (part) => ({
      ...part,
      status: 'stock',
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: undefined,
        lastCheckedAt: '2026-01-04T12:00:00.000Z',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
      },
    }));

    // Healthy replaced part (MUST be excluded)
    vehicle = patchVehiclePart(vehicle, 'ext-exhaust', (part) => ({
      ...part,
      status: 'replaced',
      installedAt: '2026-05-01T00:00:00.000Z',
      installedOdometerKm: 49000,
      mechanicCheck: {
        ...part.mechanicCheck,
        lastCheckedOdometerKm: 49000,
        lastCheckedAt: '2026-05-01T00:00:00.000Z',
        nextCheckIntervalKm: 20000,
        nextCheckIntervalMonths: 12,
      },
    }));

    const queue = buildMaintenanceQueue(vehicle, FIXED_NOW_ISO);

    expect(queue.map((item) => item.partId)).toEqual([
      'mech-engine-block', // overdue (-2000 km)
      'ext-brake-assembly', // overdue (-500 km, repairing status overridden by overdue)
      'mech-radiator', // overdue (km null, -15 days)
      'ext-hood', // attention (4000 km)
      'ext-front-bumper', // attention (null, null, 'Front Bumper')
      'ext-rear-bumper', // attention (null, null, 'Rear Bumper')
      'int-seat-driver', // repairing
      'ext-windshield', // due_soon (300 km)
      'int-cabin-air-filter', // due_soon (km null, 10 days)
      'mech-battery-12v', // due_soon (km null, 20 days)
    ]);

    expect(queue.map((item) => item.urgency)).toEqual([
      'overdue',
      'overdue',
      'overdue',
      'attention',
      'attention',
      'attention',
      'repairing',
      'due_soon',
      'due_soon',
      'due_soon',
    ]);

    // Excludes healthy replaced and untouched stock parts
    expect(queue.some((item) => item.partId === 'ext-exhaust')).toBe(false);
    expect(queue.some((item) => item.partId === 'ext-grille')).toBe(false);

    // Reason formatting checks
    expect(queue[0].reason).toBe('2,000 km overdue');
    expect(queue[1].effectiveStatus).toBe('repairing');
    expect(queue[2].reason).toBe('15 days overdue');
    expect(queue[3].reason).toBe('Flagged for attention');
    expect(queue[6].reason).toBe('In workshop / repairing');
    expect(queue[7].reason).toBe('300 km remaining');
    expect(queue[8].reason).toBe('10 days remaining');

    // Urgency tiers strictly decrease in numeric score
    const overdueMin = Math.min(
      ...queue.filter((i) => i.urgency === 'overdue').map((i) => i.score),
    );
    const attentionMax = Math.max(
      ...queue.filter((i) => i.urgency === 'attention').map((i) => i.score),
    );
    const attentionMin = Math.min(
      ...queue.filter((i) => i.urgency === 'attention').map((i) => i.score),
    );
    const repairingScore = queue.find((i) => i.urgency === 'repairing')!.score;
    const dueSoonMax = Math.max(
      ...queue.filter((i) => i.urgency === 'due_soon').map((i) => i.score),
    );

    expect(overdueMin).toBeGreaterThan(attentionMax);
    expect(attentionMin).toBeGreaterThan(repairingScore);
    expect(repairingScore).toBeGreaterThan(dueSoonMax);
  });

  it('produces actionable prioritized queues for both demo vehicles', () => {
    const [xtrail, corolla] = createDemoVehicles(FIXED_NOW_ISO);

    const xtrailQueue = buildMaintenanceQueue(xtrail, FIXED_NOW_ISO);
    expect(xtrailQueue.map((i) => i.urgency)).toEqual([
      'overdue',
      'repairing',
      'due_soon',
      'due_soon',
    ]);
    expect(xtrailQueue.map((i) => i.partId)).toEqual([
      'mech-engine-block',
      'mech-suspension-struts',
      'ext-brake-assembly',
      'int-cabin-air-filter',
    ]);

    const corollaQueue = buildMaintenanceQueue(corolla, FIXED_NOW_ISO);
    expect(corollaQueue.map((i) => i.urgency)).toEqual([
      'overdue',
      'repairing',
      'due_soon',
      'due_soon',
    ]);
    expect(corollaQueue.map((i) => i.partId)).toEqual([
      'mech-air-intake',
      'int-climate-panel',
      'mech-engine-block',
      'ext-wheel-fl',
    ]);
  });
});

describe('exportServiceHistoryCsv', () => {
  it('outputs only the exact RFC-4180 header when no service history exists', () => {
    const emptyVehicle = createVehicleFromInput({
      id: 'veh-empty',
      year: 2022,
      make: 'Honda',
      model: 'Civic',
      odometerKm: 12000,
    });

    const csv = exportServiceHistoryCsv(emptyVehicle);
    expect(csv).toBe(
      'Date,Part,Zone,Action,Odometer_KM,Cost,Currency,Vendor,Mechanic,Workshop,Notes',
    );
  });

  it('sorts newest-first with deterministic tie-breakers, RFC-4180 quoting, and formula-injection neutralization', () => {
    let vehicle = createVehicleFromInput({
      id: 'veh-csv-test',
      year: 2021,
      make: 'Toyota',
      model: 'Corolla',
      odometerKm: 40000,
      currency: 'USD',
    });

    // Record 1: newest date, tests commas, quotes, embedded newlines, and =SUM(A1) / +cmd
    vehicle = patchVehiclePart(vehicle, 'mech-engine-block', (part) => ({
      ...part,
      serviceHistory: [
        {
          id: 'rec-newest',
          date: '2026-06-10T09:00:00.000Z',
          odometerKm: 39500,
          action: 'serviced',
          cost: 89.5,
          currency: 'USD',
          vendorName: '=SUM(A1)',
          mechanicName: '+cmd',
          workshopName: 'Auto, "Prime" Care',
          notes: 'Line 1\nLine 2, "checked"',
        },
      ],
    }));

    // Records 2 & 3: exact same timestamp; tie-break by odometerKm descending
    vehicle = patchVehiclePart(vehicle, 'ext-brake-assembly', (part) => ({
      ...part,
      serviceHistory: [
        {
          id: 'rec-tie-low-odo',
          date: '2026-05-01T10:00:00.000Z',
          odometerKm: 35000,
          action: 'inspected',
          cost: 40,
          currency: 'USD',
          vendorName: '-1+1',
          mechanicName: '@evil',
          workshopName: '\tleading-tab',
          notes: '\r=HYPERLINK("http://evil")',
        },
        {
          id: 'rec-tie-high-odo',
          date: '2026-05-01T10:00:00.000Z',
          odometerKm: 36000,
          action: 'replaced',
          currency: 'USD',
          vendorName: 'Clean Vendor',
          notes: '=SUM(A1,B1)',
        },
      ],
    }));

    // Records 4 & 5: exact same timestamp & odometerKm across two parts -> tie-break by partName ('12V Battery' < 'Front Bumper')
    vehicle = patchVehiclePart(vehicle, 'ext-front-bumper', (part) => ({
      ...part,
      serviceHistory: [
        {
          id: 'rec-same-b',
          date: '2026-04-01T10:00:00.000Z',
          odometerKm: 32000,
          action: 'repaired',
          cost: 120,
          currency: 'USD',
          notes: 'Clip replaced',
        },
      ],
    }));
    vehicle = patchVehiclePart(vehicle, 'mech-battery-12v', (part) => ({
      ...part,
      serviceHistory: [
        {
          id: 'rec-same-z',
          date: '2026-04-01T10:00:00.000Z',
          odometerKm: 32000,
          action: 'inspected',
          cost: 0,
          currency: 'USD',
          notes: 'Second by id',
        },
        {
          id: 'rec-same-a',
          date: '2026-04-01T10:00:00.000Z',
          odometerKm: 32000,
          action: 'inspected',
          cost: 0,
          currency: 'USD',
          notes: 'First by id',
        },
      ],
    }));

    const csv = exportServiceHistoryCsv(vehicle);

    // Uses CRLF line endings
    expect(csv).toContain('\r\n');

    // Verify raw CSV contains RFC-4180 quoted & neutralized cells BEFORE parsing
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain("'+cmd");
    expect(csv).toContain('"Auto, ""Prime"" Care"');
    expect(csv).toContain('"Line 1\nLine 2, ""checked"""');
    expect(csv).toContain('"\'=SUM(A1,B1)"');
    expect(csv).toContain('"\'\r=HYPERLINK(""http://evil"")"');

    const rows = parseRfc4180Csv(csv);
    expect(rows).toHaveLength(7); // 1 header + 6 records

    expect(rows[0]).toEqual([
      'Date',
      'Part',
      'Zone',
      'Action',
      'Odometer_KM',
      'Cost',
      'Currency',
      'Vendor',
      'Mechanic',
      'Workshop',
      'Notes',
    ]);

    // Row 1: newest
    expect(rows[1]).toEqual([
      '2026-06-10T09:00:00.000Z',
      'Engine Block & Oil System',
      'mechanical',
      'serviced',
      '39500',
      '89.5',
      'USD',
      "'=SUM(A1)",
      "'+cmd",
      'Auto, "Prime" Care',
      'Line 1\nLine 2, "checked"',
    ]);

    // Row 2: 2026-05-01 higher odometer (36000) before lower odometer (35000)
    expect(rows[2]).toEqual([
      '2026-05-01T10:00:00.000Z',
      'Brake Calipers & Rotors',
      'exterior',
      'replaced',
      '36000',
      '',
      'USD',
      'Clean Vendor',
      '',
      '',
      "'=SUM(A1,B1)",
    ]);

    // Row 3: 2026-05-01 lower odometer (35000), formula-injection cells neutralized
    expect(rows[3]).toEqual([
      '2026-05-01T10:00:00.000Z',
      'Brake Calipers & Rotors',
      'exterior',
      'inspected',
      '35000',
      '40',
      'USD',
      "'-1+1",
      "'@evil",
      "'\tleading-tab",
      '\'\r=HYPERLINK("http://evil")',
    ]);

    // Rows 4 & 5: '12V Battery' before 'Front Bumper', tie-broken by record.id ascending
    expect(rows[4][1]).toBe('12V Battery');
    expect(rows[4][10]).toBe('First by id');
    expect(rows[5][1]).toBe('12V Battery');
    expect(rows[5][10]).toBe('Second by id');

    // Row 6: 'Front Bumper'
    expect(rows[6][1]).toBe('Front Bumper');
    expect(rows[6][10]).toBe('Clip replaced');
  });

  it('exports rich newest-first CSV for demo vehicles', () => {
    const [xtrail] = createDemoVehicles(FIXED_NOW_ISO);
    const csv = exportServiceHistoryCsv(xtrail);
    const rows = parseRfc4180Csv(csv);

    const expectedRecordCount = xtrail.parts.reduce(
      (sum, part) => sum + part.serviceHistory.length,
      0,
    );
    expect(rows).toHaveLength(expectedRecordCount + 1);

    // Confirm descending timestamp order across all data rows
    for (let i = 2; i < rows.length; i += 1) {
      expect(Date.parse(rows[i - 1][0])).toBeGreaterThanOrEqual(
        Date.parse(rows[i][0]),
      );
    }
  });
});
