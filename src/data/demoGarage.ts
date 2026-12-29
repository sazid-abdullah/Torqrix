import { createVehicleFromInput } from '../lib/carResolver';
import type {
  PartServiceRecord,
  ServiceActionType,
  Vehicle,
  VehiclePart,
} from '../types/vehicle';

const MS_PER_DAY = 86_400_000;

export interface VehiclePaintSwatch {
  id: string;
  label: string;
  hex: string;
}

export const VEHICLE_PAINT_SWATCHES: readonly VehiclePaintSwatch[] = [
  { id: 'pearl-white', label: 'Pearl White', hex: '#F1F5F9' },
  { id: 'graphite-metallic', label: 'Graphite Metallic', hex: '#1E293B' },
  { id: 'electric-cyan', label: 'Electric Cyan', hex: '#0EA5E9' },
  { id: 'midnight-blue', label: 'Midnight Blue', hex: '#1D4ED8' },
  { id: 'crimson-red', label: 'Crimson Red', hex: '#B91C1C' },
  { id: 'obsidian-black', label: 'Obsidian Black', hex: '#0F172A' },
] as const;

export interface QuickServicePreset {
  id: string;
  label: string;
  action: ServiceActionType;
  notes: string;
  defaultCostBdt: number;
  defaultCostUsd: number;
  recommendedPartIds?: readonly string[];
}

export const QUICK_SERVICE_PRESETS: readonly QuickServicePreset[] = [
  {
    id: 'oil-filter-change',
    label: 'Oil & Filter Change',
    action: 'serviced',
    notes:
      'Drained motor oil, replaced oil filter element, inspected drain plug gasket, and refilled with full-synthetic oil.',
    defaultCostBdt: 5200,
    defaultCostUsd: 75,
    recommendedPartIds: ['mech-engine-block'],
  },
  {
    id: 'brake-pads-rotor-check',
    label: 'Brake Pads & Rotor Check',
    action: 'inspected',
    notes:
      'Measured brake pad thickness, checked ventilated rotors for runout and scoring, cleaned caliper slides, and checked fluid level.',
    defaultCostBdt: 2500,
    defaultCostUsd: 45,
    recommendedPartIds: ['ext-brake-assembly'],
  },
  {
    id: 'battery-12v-replacement',
    label: '12V Battery Replacement',
    action: 'replaced',
    notes:
      'Installed new 12V starter battery, cleaned terminal clamps, applied dielectric protectant, and verified alternator charging voltage.',
    defaultCostBdt: 11500,
    defaultCostUsd: 165,
    recommendedPartIds: ['mech-battery-12v'],
  },
  {
    id: 'tire-rotation-alignment',
    label: 'Tire Rotation & Alignment',
    action: 'serviced',
    notes:
      'Rotated all four tires, balanced wheels, performed four-wheel alignment, and set cold tire pressures to factory specification.',
    defaultCostBdt: 3200,
    defaultCostUsd: 85,
    recommendedPartIds: [
      'ext-wheel-fl',
      'ext-wheel-fr',
      'ext-wheel-rl',
      'ext-wheel-rr',
    ],
  },
  {
    id: 'ac-cabin-filter-swap',
    label: 'AC Cabin Filter Swap',
    action: 'replaced',
    notes:
      'Replaced activated-carbon cabin air filter behind glovebox and verified AC vent airflow and cooling output.',
    defaultCostBdt: 1800,
    defaultCostUsd: 35,
    recommendedPartIds: ['int-cabin-air-filter', 'int-climate-panel'],
  },
  {
    id: 'coolant-radiator-flush',
    label: 'Coolant & Radiator Flush',
    action: 'serviced',
    notes:
      'Flushed cooling circuit, pressure-tested radiator core and hoses, and refilled with OEM long-life coolant.',
    defaultCostBdt: 4500,
    defaultCostUsd: 110,
    recommendedPartIds: ['mech-radiator'],
  },
] as const;

type DemoPartPatch = Omit<
  Partial<VehiclePart>,
  'id' | 'name' | 'category' | 'zone' | 'meshKey' | 'anchor' | 'mechanicCheck'
> & {
  mechanicCheck?: Partial<VehiclePart['mechanicCheck']>;
  serviceHistory?: PartServiceRecord[];
};

function resolveNowMs(nowIso?: string): number {
  const parsed = nowIso ? Date.parse(nowIso) : Date.now();
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function shiftDaysIso(nowMs: number, deltaDays: number): string {
  return new Date(nowMs + deltaDays * MS_PER_DAY).toISOString();
}

function applyPartPatches(
  parts: VehiclePart[],
  patchesById: Readonly<Record<string, DemoPartPatch>>,
): VehiclePart[] {
  return parts.map((part) => {
    const patch = patchesById[part.id];
    if (!patch) {
      return part;
    }
    const { mechanicCheck, serviceHistory, vendor, ...rest } = patch;
    return {
      ...part,
      ...rest,
      vendor: vendor ? { ...vendor } : part.vendor,
      mechanicCheck: mechanicCheck
        ? { ...part.mechanicCheck, ...mechanicCheck }
        : part.mechanicCheck,
      serviceHistory: serviceHistory
        ? serviceHistory.map((record) => ({ ...record }))
        : part.serviceHistory,
    };
  });
}

function buildDemoNissanXTrail(nowMs: number): Vehicle {
  const nowIso = new Date(nowMs).toISOString();
  const base = createVehicleFromInput({
    id: 'demo-nissan-xtrail-2014',
    year: 2014,
    make: 'Nissan',
    model: 'X-Trail',
    paintColor: VEHICLE_PAINT_SWATCHES[1].hex, // Graphite Metallic (#1E293B)
    odometerKm: 68400,
    currency: 'BDT',
    createdAt: shiftDaysIso(nowMs, -400),
  });

  const parts = applyPartPatches(base.parts, {
    // Overdue (both km & calendar interval exceeded; effectiveStatus -> 'attention')
    'mech-engine-block': {
      status: 'stock',
      brand: 'Nissan Genuine / Mobil 1',
      partNumber: '15208-65F0E',
      vendor: {
        storeName: 'Navana Auto Spares',
        area: 'Tejgaon, Dhaka',
        phone: '+880-1711-224488',
        url: 'https://navana-spares.example.com/nissan-15208-65f0e',
        lastPrice: 5400,
        currency: 'BDT',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -205),
        lastCheckedOdometerKm: 61600,
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 5000,
        nextCheckIntervalMonths: 6,
        notes: '0W-20 synthetic oil service overdue; next change was due at 66,600 km.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-oil-1',
          date: shiftDaysIso(nowMs, -360),
          odometerKm: 56800,
          action: 'serviced',
          cost: 5100,
          currency: 'BDT',
          vendorName: 'Navana Auto Spares',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Periodic 5,000 km synthetic oil and spin-on filter service.',
        },
        {
          id: 'srv-xtrail-oil-2',
          date: shiftDaysIso(nowMs, -205),
          odometerKm: 61600,
          action: 'serviced',
          cost: 5400,
          currency: 'BDT',
          vendorName: 'Navana Auto Spares',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Changed 0W-20 synthetic oil, genuine Nissan filter, and drain washer.',
        },
      ],
    },

    // Due soon #1 (by km: 450 km left, ~61+ days left)
    'ext-brake-assembly': {
      status: 'stock',
      brand: 'Akebono ProACT',
      partNumber: 'AN-792WK',
      vendor: {
        storeName: 'Banglamotor Genuine Parts',
        area: 'Banglamotor, Dhaka',
        phone: '+880-1715-884410',
        url: 'https://banglamotor-parts.example.com/akebono-an-792wk',
        lastPrice: 6800,
        currency: 'BDT',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -120),
        lastCheckedOdometerKm: 58850,
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Front pads measured 4.5 mm; re-inspect before 68,850 km.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-brake-1',
          date: shiftDaysIso(nowMs, -120),
          odometerKm: 58850,
          action: 'inspected',
          cost: 2200,
          currency: 'BDT',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Cleaned caliper guide pins, verified rotor thickness, pads wearing evenly.',
        },
      ],
    },

    // Due soon #2 (by time: 15-18 days left, 4,500 km left)
    'int-cabin-air-filter': {
      status: 'stock',
      brand: 'Denso Carbon',
      partNumber: 'DCC2014',
      vendor: {
        storeName: 'Dholaikhal Japanese Parts',
        area: 'Dholaikhal, Dhaka',
        phone: '+880-1912-661144',
        url: 'https://dholaikhal-parts.example.com/denso-dcc2014',
        lastPrice: 1850,
        currency: 'BDT',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -166),
        lastCheckedOdometerKm: 62900,
        mechanicName: 'Rafiqul Islam',
        workshopName: 'Gulshan Climate & Auto',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'High dust commute; schedule cabin pollen filter swap soon.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-cabin-1',
          date: shiftDaysIso(nowMs, -166),
          odometerKm: 62900,
          action: 'replaced',
          cost: 1850,
          currency: 'BDT',
          vendorName: 'Dholaikhal Japanese Parts',
          mechanicName: 'Rafiqul Islam',
          workshopName: 'Gulshan Climate & Auto',
          notes: 'Installed activated-carbon cabin filter and sanitized blower duct.',
        },
      ],
    },

    // Repairing (non-overdue baseline so it stays 'repairing' in queue)
    'mech-suspension-struts': {
      status: 'repairing',
      brand: 'KYB Excel-G',
      partNumber: '339368-LR',
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -10),
        lastCheckedOdometerKm: 68050,
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 20000,
        nextCheckIntervalMonths: 12,
        notes: 'Front-left strut top mount clunking over speed bumps; bushings on order.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-susp-1',
          date: shiftDaysIso(nowMs, -10),
          odometerKm: 68050,
          action: 'inspected',
          cost: 1500,
          currency: 'BDT',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Diagnosed worn front-left strut mount bearing; scheduled workshop repair.',
          resultingStatus: 'repairing',
        },
      ],
    },

    // Replaced #1 (healthy interval well ahead in km & days)
    'mech-battery-12v': {
      status: 'replaced',
      brand: 'Hamko Pro AGM',
      partNumber: 'DIN65-AGM',
      installedAt: shiftDaysIso(nowMs, -42),
      installedOdometerKm: 66900,
      vendor: {
        storeName: 'Motijheel Battery House',
        area: 'Motijheel, Dhaka',
        phone: '+880-1819-332190',
        url: 'https://motijheel-battery.example.com/hamko-din65-agm',
        lastPrice: 12400,
        currency: 'BDT',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -42),
        lastCheckedOdometerKm: 66900,
        mechanicName: 'Tariqul Alam',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Resting 12.7V, charging 14.2V; 24-month warranty registered.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-batt-1',
          date: shiftDaysIso(nowMs, -42),
          odometerKm: 66900,
          action: 'replaced',
          cost: 12400,
          currency: 'BDT',
          vendorName: 'Motijheel Battery House',
          mechanicName: 'Tariqul Alam',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Replaced aging starter battery with Hamko DIN65 AGM and cleaned clamps.',
          resultingStatus: 'replaced',
        },
      ],
    },

    // Replaced #2 (healthy interval well ahead in km & days)
    'ext-windshield': {
      status: 'replaced',
      brand: 'Bosch Aerotwin',
      partNumber: 'A864S',
      installedAt: shiftDaysIso(nowMs, -28),
      installedOdometerKm: 67350,
      vendor: {
        storeName: 'Uttara Auto Mart',
        area: 'Sector 7, Uttara, Dhaka',
        phone: '+880-1911-556677',
        url: 'https://uttara-automart.example.com/bosch-aerotwin-a864s',
        lastPrice: 3600,
        currency: 'BDT',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -28),
        lastCheckedOdometerKm: 67350,
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Fresh beam wiper blades fitted before monsoon; front glass chip-free.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-wiper-1',
          date: shiftDaysIso(nowMs, -28),
          odometerKm: 67350,
          action: 'replaced',
          cost: 3600,
          currency: 'BDT',
          vendorName: 'Uttara Auto Mart',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Fitted Bosch Aerotwin wiper pair and topped up windshield washer reservoir.',
          resultingStatus: 'replaced',
        },
      ],
    },

    // Additional healthy stock service history for richer timeline & reports
    'ext-wheel-fl': {
      status: 'stock',
      brand: 'Yokohama Geolandar SUV',
      partNumber: '225/65R17-102H',
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -65),
        lastCheckedOdometerKm: 65200,
        mechanicName: 'Kamrul Hasan',
        workshopName: 'Tejgaon Auto Care',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: '4-wheel rotation and laser alignment done; tread depth 6.2 mm.',
      },
      serviceHistory: [
        {
          id: 'srv-xtrail-tire-1',
          date: shiftDaysIso(nowMs, -65),
          odometerKm: 65200,
          action: 'serviced',
          cost: 3200,
          currency: 'BDT',
          vendorName: 'Banglamotor Tire Hub',
          mechanicName: 'Kamrul Hasan',
          workshopName: 'Tejgaon Auto Care',
          notes: 'Completed cross tire rotation, dynamic balancing, and four-wheel alignment.',
        },
      ],
    },
  });

  return {
    ...base,
    updatedAt: nowIso,
    parts,
  };
}

function buildDemoToyotaCorolla(nowMs: number): Vehicle {
  const nowIso = new Date(nowMs).toISOString();
  const base = createVehicleFromInput({
    id: 'demo-toyota-corolla-2021',
    year: 2021,
    make: 'Toyota',
    model: 'Corolla',
    paintColor: VEHICLE_PAINT_SWATCHES[3].hex, // Midnight Blue (#1D4ED8)
    odometerKm: 34200,
    currency: 'USD',
    createdAt: shiftDaysIso(nowMs, -380),
  });

  const parts = applyPartPatches(base.parts, {
    // Overdue (both km & calendar interval exceeded; effectiveStatus -> 'attention')
    'mech-air-intake': {
      status: 'stock',
      brand: 'Toyota Genuine',
      partNumber: '17801-F0020',
      vendor: {
        storeName: 'Pacific Toyota Parts',
        area: 'San Jose, CA',
        phone: '+1-408-555-0142',
        url: 'https://pacific-toyota-parts.example.com/17801-f0020',
        lastPrice: 32,
        currency: 'USD',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -198),
        lastCheckedOdometerKm: 23050,
        mechanicName: 'Elena Alvarez',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Engine air filter past 10,000 km interval; replace element and clean MAF.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-air-1',
          date: shiftDaysIso(nowMs, -198),
          odometerKm: 23050,
          action: 'replaced',
          cost: 32,
          currency: 'USD',
          vendorName: 'Pacific Toyota Parts',
          mechanicName: 'Elena Alvarez',
          workshopName: 'Bayview Precision Auto',
          notes: 'Replaced pleated engine air filter and vacuumed intake box.',
        },
      ],
    },

    // Due soon #1 (by km: 400 km left, ~71+ days left)
    'mech-engine-block': {
      status: 'stock',
      brand: 'Toyota 0W-16 Full Synthetic',
      partNumber: '90915-YZZN1',
      vendor: {
        storeName: 'Pacific Toyota Parts',
        area: 'San Jose, CA',
        phone: '+1-408-555-0142',
        url: 'https://pacific-toyota-parts.example.com/90915-yzzn1',
        lastPrice: 78,
        currency: 'USD',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -110),
        lastCheckedOdometerKm: 29600,
        mechanicName: 'Elena Alvarez',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 5000,
        nextCheckIntervalMonths: 6,
        notes: 'Next 0W-16 full-synthetic oil service due at 34,600 km.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-oil-1',
          date: shiftDaysIso(nowMs, -285),
          odometerKm: 24500,
          action: 'serviced',
          cost: 75,
          currency: 'USD',
          vendorName: 'Pacific Toyota Parts',
          mechanicName: 'Elena Alvarez',
          workshopName: 'Bayview Precision Auto',
          notes: 'Routine 0W-16 synthetic oil & OEM filter change.',
        },
        {
          id: 'srv-corolla-oil-2',
          date: shiftDaysIso(nowMs, -110),
          odometerKm: 29600,
          action: 'serviced',
          cost: 78,
          currency: 'USD',
          vendorName: 'Pacific Toyota Parts',
          mechanicName: 'Elena Alvarez',
          workshopName: 'Bayview Precision Auto',
          notes: 'Changed 0W-16 synthetic oil, filter cartridge, and drain plug gasket.',
        },
      ],
    },

    // Due soon #2 (by time: 19-22 days left, 3,200 km left)
    'ext-wheel-fl': {
      status: 'stock',
      brand: 'Michelin Primacy MXM4',
      partNumber: '205/55R16-91H',
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -162),
        lastCheckedOdometerKm: 27400,
        mechanicName: 'Marcus Chen',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Six-month tire rotation and tread audit coming up.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-tire-1',
          date: shiftDaysIso(nowMs, -162),
          odometerKm: 27400,
          action: 'serviced',
          cost: 85,
          currency: 'USD',
          vendorName: 'West Coast Tire & Wheel',
          mechanicName: 'Marcus Chen',
          workshopName: 'Bayview Precision Auto',
          notes: 'Rotated all four tires, checked TPMS sensors, and set 33 PSI cold.',
        },
      ],
    },

    // Repairing (non-overdue baseline so it stays 'repairing' in queue)
    'int-climate-panel': {
      status: 'repairing',
      brand: 'Denso HVAC',
      partNumber: '87103-02260',
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -7),
        lastCheckedOdometerKm: 33950,
        mechanicName: 'Marcus Chen',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 15000,
        nextCheckIntervalMonths: 12,
        notes: 'Intermittent blower resistor hum on fan speed 3; replacement resistor ordered.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-hvac-1',
          date: shiftDaysIso(nowMs, -7),
          odometerKm: 33950,
          action: 'inspected',
          cost: 65,
          currency: 'USD',
          mechanicName: 'Marcus Chen',
          workshopName: 'Bayview Precision Auto',
          notes: 'Diagnosed HVAC blower resistor voltage drop on speed 3; booked repair.',
          resultingStatus: 'repairing',
        },
      ],
    },

    // Replaced #1 (healthy interval well ahead in km & days)
    'ext-brake-assembly': {
      status: 'replaced',
      brand: 'Brembo Prime Ceramic',
      partNumber: 'P83174N',
      installedAt: shiftDaysIso(nowMs, -38),
      installedOdometerKm: 32800,
      vendor: {
        storeName: 'Summit Brake & Chassis',
        area: 'Santa Clara, CA',
        phone: '+1-408-555-0198',
        url: 'https://summit-brake.example.com/brembo-p83174n',
        lastPrice: 240,
        currency: 'USD',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -38),
        lastCheckedOdometerKm: 32800,
        mechanicName: 'Elena Alvarez',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Front ceramic pads installed, rotors resurfaced, DOT 3 fluid flushed.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-brake-1',
          date: shiftDaysIso(nowMs, -38),
          odometerKm: 32800,
          action: 'replaced',
          cost: 240,
          currency: 'USD',
          vendorName: 'Summit Brake & Chassis',
          mechanicName: 'Elena Alvarez',
          workshopName: 'Bayview Precision Auto',
          notes: 'Replaced front brake pads with Brembo ceramic kit and bled calipers.',
          resultingStatus: 'replaced',
        },
      ],
    },

    // Replaced #2 (healthy interval well ahead in km & days)
    'int-cabin-air-filter': {
      status: 'replaced',
      brand: 'Bosch HEPA',
      partNumber: '6089C',
      installedAt: shiftDaysIso(nowMs, -24),
      installedOdometerKm: 33400,
      vendor: {
        storeName: 'Bay Area Auto Supply',
        area: 'Sunnyvale, CA',
        phone: '+1-408-555-0174',
        url: 'https://bayarea-autosupply.example.com/bosch-6089c',
        lastPrice: 36,
        currency: 'USD',
      },
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -24),
        lastCheckedOdometerKm: 33400,
        mechanicName: 'Marcus Chen',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 10000,
        nextCheckIntervalMonths: 6,
        notes: 'Installed HEPA cabin air filter; clean airflow verified across all vents.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-cabin-1',
          date: shiftDaysIso(nowMs, -24),
          odometerKm: 33400,
          action: 'replaced',
          cost: 36,
          currency: 'USD',
          vendorName: 'Bay Area Auto Supply',
          mechanicName: 'Marcus Chen',
          workshopName: 'Bayview Precision Auto',
          notes: 'Swapped Bosch HEPA cabin filter behind glovebox.',
          resultingStatus: 'replaced',
        },
      ],
    },

    // Additional healthy stock service history for richer timeline & reports
    'mech-radiator': {
      status: 'stock',
      brand: 'Toyota Super Long Life Coolant',
      partNumber: '00272-SLLC2',
      mechanicCheck: {
        lastCheckedAt: shiftDaysIso(nowMs, -80),
        lastCheckedOdometerKm: 31200,
        mechanicName: 'Elena Alvarez',
        workshopName: 'Bayview Precision Auto',
        nextCheckIntervalKm: 20000,
        nextCheckIntervalMonths: 12,
        notes: 'Coolant concentration tested clean; radiator cap holds 108 kPa.',
      },
      serviceHistory: [
        {
          id: 'srv-corolla-rad-1',
          date: shiftDaysIso(nowMs, -80),
          odometerKm: 31200,
          action: 'inspected',
          cost: 45,
          currency: 'USD',
          mechanicName: 'Elena Alvarez',
          workshopName: 'Bayview Precision Auto',
          notes: 'Inspected radiator core, coolant hoses, freeze protection, and fan cycling.',
        },
      ],
    },
  });

  return {
    ...base,
    updatedAt: nowIso,
    parts,
  };
}

export function createDemoVehicles(nowIso?: string): Vehicle[] {
  const nowMs = resolveNowMs(nowIso);
  return [buildDemoNissanXTrail(nowMs), buildDemoToyotaCorolla(nowMs)];
}
