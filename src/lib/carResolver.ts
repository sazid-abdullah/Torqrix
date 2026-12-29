import { DEFAULT_PART_TEMPLATES } from '../data/defaultParts';
import type {
  BodyArchetype,
  CarProfileInput,
  CreateVehicleInput,
  CurrencyCode,
  PartHealthEvaluation,
  PartStatus,
  ResolvedCarProfile,
  Vehicle,
  VehicleDimensions,
  VehiclePart,
} from '../types/vehicle';

const MIN_VEHICLE_YEAR = 1950;
const MS_PER_DAY = 86_400_000;
export const DEFAULT_PAINT_COLOR = '#1E293B';
const HEX_COLOR_RE = /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;

export const ARCHETYPE_BASE_DIMENSIONS: Record<BodyArchetype, VehicleDimensions> = {
  suv: {
    lengthM: 4.68,
    widthM: 1.84,
    heightM: 1.71,
    wheelbaseM: 2.71,
    groundClearanceM: 0.21,
    wheelRadiusM: 0.36,
  },
  sedan: {
    lengthM: 4.64,
    widthM: 1.78,
    heightM: 1.45,
    wheelbaseM: 2.7,
    groundClearanceM: 0.145,
    wheelRadiusM: 0.32,
  },
  hatchback: {
    lengthM: 4.05,
    widthM: 1.72,
    heightM: 1.5,
    wheelbaseM: 2.55,
    groundClearanceM: 0.14,
    wheelRadiusM: 0.3,
  },
  pickup: {
    lengthM: 5.33,
    widthM: 1.86,
    heightM: 1.82,
    wheelbaseM: 3.09,
    groundClearanceM: 0.24,
    wheelRadiusM: 0.39,
  },
  coupe: {
    lengthM: 4.58,
    widthM: 1.87,
    heightM: 1.33,
    wheelbaseM: 2.66,
    groundClearanceM: 0.125,
    wheelRadiusM: 0.33,
  },
};

interface ArchetypeRule {
  id: string;
  archetype: BodyArchetype;
  patterns: readonly RegExp[];
  dimensions?: VehicleDimensions;
}

/**
 * Ordered from most specific (multi-word & body overrides like "corolla cross")
 * to broader model & body-style keywords.
 */
const ARCHETYPE_RULES: readonly ArchetypeRule[] = [
  {
    id: 'suv-fullsize',
    archetype: 'suv',
    patterns: [
      /\bland\s*cruiser\b/i,
      /\bprado\b/i,
      /\bfortuner\b/i,
      /\bpatrol\b/i,
      /\brange\s*rover\b/i,
      /\bpajero\b/i,
      /\btahoe\b/i,
      /\bsuburban\b/i,
      /\bsequoia\b/i,
      /\bdefender\b/i,
    ],
    dimensions: {
      lengthM: 4.95,
      widthM: 1.97,
      heightM: 1.88,
      wheelbaseM: 2.85,
      groundClearanceM: 0.23,
      wheelRadiusM: 0.39,
    },
  },
  {
    id: 'pickup-fullsize',
    archetype: 'pickup',
    patterns: [
      /\bf[\s-]?150\b/i,
      /\bf[\s-]?250\b/i,
      /\bf[\s-]?350\b/i,
      /\btundra\b/i,
      /\bsilverado\b/i,
      /\bram\s*1500\b/i,
      /\bsierra\b/i,
    ],
    dimensions: {
      lengthM: 5.88,
      widthM: 2.03,
      heightM: 1.94,
      wheelbaseM: 3.69,
      groundClearanceM: 0.24,
      wheelRadiusM: 0.41,
    },
  },
  {
    id: 'pickup-midsize',
    archetype: 'pickup',
    patterns: [
      /\bhilux\b/i,
      /\branger\b/i,
      /\btacoma\b/i,
      /\bnavara\b/i,
      /\bl200\b/i,
      /\btriton\b/i,
      /\bd[\s-]?max\b/i,
      /\bamarok\b/i,
      /\bcolorado\b/i,
      /\bgladiator\b/i,
      /\bpickup\b/i,
      /\bdouble\s*cab\b/i,
      /\bsingle\s*cab\b/i,
      /\btruck\b/i,
    ],
  },
  {
    id: 'suv-crossover',
    archetype: 'suv',
    patterns: [
      /\bcorolla\s*cross\b/i,
      /\bx[\s-]?trail\b/i,
      /\bcr[\s-]?v\b/i,
      /\brav\s*4\b/i,
      /\bharrier\b/i,
      /\bvezel\b/i,
      /\bhr[\s-]?v\b/i,
      /\bc[\s-]?hr\b/i,
      /\boutlander\b/i,
      /\btucson\b/i,
      /\bsanta\s*fe\b/i,
      /\bsportage\b/i,
      /\bsorento\b/i,
      /\bcx[\s-]?[3579]\b/i,
      /\bforester\b/i,
      /\bhighlander\b/i,
      /\b4runner\b/i,
      /\brx\s*3[05]0\b/i,
      /\bnx\s*3[05]0\b/i,
      /\bseltos\b/i,
      /\bcreta\b/i,
      /\bwrangler\b/i,
      /\bcherokee\b/i,
      /\bcayenne\b/i,
      /\bmacan\b/i,
      /\bq[3578]\b/i,
      /\bx[1357]\b/i,
      /\bgl[ceas]\b/i,
      /\bsuv\b/i,
      /\bcrossover\b/i,
    ],
  },
  {
    id: 'coupe-sports',
    archetype: 'coupe',
    patterns: [
      /\bmustang\b/i,
      /\bsupra\b/i,
      /\b(?:gt|gr)?86\b/i,
      /\bbrz\b/i,
      /\bm[248]\b/i,
      /\b911\b/i,
      /\bcamaro\b/i,
      /\bchallenger\b/i,
      /\bcorvette\b/i,
      /\bcayman\b/i,
      /\bboxster\b/i,
      /\b3[57]0z\b/i,
      /\bgt[\s-]?r\b/i,
      /\brx[\s-]?[78]\b/i,
      /\bmx[\s-]?5\b/i,
      /\bmiata\b/i,
      /\br8\b/i,
      /\blc\s*500\b/i,
      /\brc\s*350\b/i,
      /\bsilvia\b/i,
      /\bcoupe\b/i,
      /\broadster\b/i,
      /\bconvertible\b/i,
    ],
  },
  {
    id: 'hatchback-compact',
    archetype: 'hatchback',
    patterns: [
      /\bfit\b/i,
      /\bjazz\b/i,
      /\baqua\b/i,
      /\byaris\b/i,
      /\bvitz\b/i,
      /\bswift\b/i,
      /\bgolf\b/i,
      /\bpolo\b/i,
      /\bi[123]0\b/i,
      /\bfiesta\b/i,
      /\bfocus\b/i,
      /\bdemio\b/i,
      /\bmazda\s*2\b/i,
      /\bmarch\b/i,
      /\bmicra\b/i,
      /\bnote\b/i,
      /\bpasso\b/i,
      /\bmini\s*cooper\b/i,
      /\bbaleno\b/i,
      /\balto\b/i,
      /\bwagon\s*r\b/i,
      /\bhatchback\b/i,
      /\bhatch\b/i,
    ],
  },
  {
    id: 'sedan-midsize',
    archetype: 'sedan',
    patterns: [
      /\bcamry\b/i,
      /\baccord\b/i,
      /\bmark\s*x\b/i,
      /\bcrown\b/i,
      /\bsonata\b/i,
      /\baltima\b/i,
      /\bpassat\b/i,
      /\b5\s*series\b/i,
      /\be[\s-]?class\b/i,
      /\ba6\b/i,
      /\bmodel\s*s\b/i,
    ],
    dimensions: {
      lengthM: 4.88,
      widthM: 1.84,
      heightM: 1.45,
      wheelbaseM: 2.83,
      groundClearanceM: 0.145,
      wheelRadiusM: 0.33,
    },
  },
  {
    id: 'sedan-compact',
    archetype: 'sedan',
    patterns: [
      /\bcorolla\b/i,
      /\bcivic\b/i,
      /\bpremio\b/i,
      /\ballion\b/i,
      /\baxio\b/i,
      /\bgrace\b/i,
      /\bcity\b/i,
      /\belantra\b/i,
      /\bmazda\s*3\b/i,
      /\bsentra\b/i,
      /\bsylphy\b/i,
      /\bprius\b/i,
      /\bjetta\b/i,
      /\bwrx\b/i,
      /\bimpreza\b/i,
      /\blancer\b/i,
      /\bsunny\b/i,
      /\bmodel\s*3\b/i,
      /\b3\s*series\b/i,
      /\bc[\s-]?class\b/i,
      /\ba4\b/i,
      /\bsedan\b/i,
      /\bsaloon\b/i,
    ],
  },
];

function getMaxVehicleYear(): number {
  return Math.max(2027, new Date().getFullYear() + 1);
}

export function sanitizeVehicleYear(rawYear?: number | string): number {
  const maxYear = getMaxVehicleYear();
  const fallbackYear = Math.min(maxYear, Math.max(MIN_VEHICLE_YEAR, new Date().getFullYear()));

  if (rawYear === undefined || rawYear === null) {
    return fallbackYear;
  }

  let parsed: number;
  if (typeof rawYear === 'number') {
    parsed = rawYear;
  } else {
    const trimmed = rawYear.trim();
    if (!trimmed) {
      return fallbackYear;
    }
    parsed = Number(trimmed);
  }

  if (!Number.isFinite(parsed)) {
    return fallbackYear;
  }

  const rounded = Math.trunc(parsed);
  if (rounded < MIN_VEHICLE_YEAR) {
    return MIN_VEHICLE_YEAR;
  }
  if (rounded > maxYear) {
    return maxYear;
  }
  return rounded;
}

export function sanitizePaintColor(rawColor?: string): string {
  if (typeof rawColor !== 'string') {
    return DEFAULT_PAINT_COLOR;
  }
  const trimmed = rawColor.trim();
  if (!HEX_COLOR_RE.test(trimmed)) {
    return DEFAULT_PAINT_COLOR;
  }
  return trimmed.toUpperCase();
}

export function generateSafeId(prefix = 'trq'): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  const timestamp = Date.now().toString(36);
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${timestamp}-${randomPart}`;
}

export function resolveCarProfile(input: CarProfileInput = {}): ResolvedCarProfile {
  const year = sanitizeVehicleYear(input.year);
  const make = (input.make ?? '').trim();
  const model = (input.model ?? '').trim();
  const trim = (input.trim ?? '').trim() || undefined;
  const paintColor = sanitizePaintColor(input.paintColor);

  const searchText = [make, model, trim ?? ''].join(' ').trim();

  let archetype: BodyArchetype = 'sedan';
  let dimensions: VehicleDimensions = { ...ARCHETYPE_BASE_DIMENSIONS.sedan };
  let matchedRule = 'fallback-sedan';

  if (searchText.length > 0) {
    for (const rule of ARCHETYPE_RULES) {
      if (rule.patterns.some((pattern) => pattern.test(searchText))) {
        archetype = rule.archetype;
        dimensions = { ...(rule.dimensions ?? ARCHETYPE_BASE_DIMENSIONS[rule.archetype]) };
        matchedRule = rule.id;
        break;
      }
    }
  }

  const labelParts = [String(year), make || 'Custom', model || 'Vehicle', trim].filter(
    (segment): segment is string => Boolean(segment && segment.length > 0),
  );

  return {
    year,
    make: make || 'Custom',
    model: model || 'Vehicle',
    trim,
    displayName: labelParts.join(' '),
    archetype,
    dimensions,
    paintColor,
    matchedRule,
  };
}

export function createDefaultParts(): VehiclePart[] {
  return DEFAULT_PART_TEMPLATES.map((template) => ({
    id: template.id,
    name: template.name,
    category: template.category,
    zone: template.zone,
    meshKey: template.meshKey,
    anchor: [template.anchor[0], template.anchor[1], template.anchor[2]],
    status: 'stock',
    mechanicCheck: {
      nextCheckIntervalKm: template.defaultCheckIntervalKm,
      nextCheckIntervalMonths: template.defaultCheckIntervalMonths,
    },
    serviceHistory: [],
  }));
}

export function createVehicleFromInput(input: CreateVehicleInput = {}): Vehicle {
  const profile = resolveCarProfile(input);
  const nowIso =
    input.createdAt && Number.isFinite(Date.parse(input.createdAt))
      ? new Date(input.createdAt).toISOString()
      : new Date().toISOString();

  const rawOdometer = typeof input.odometerKm === 'number' && Number.isFinite(input.odometerKm)
    ? Math.max(0, Math.round(input.odometerKm))
    : 0;

  const currency: CurrencyCode = input.currency === 'USD' ? 'USD' : 'BDT';

  return {
    id: input.id && input.id.trim().length > 0 ? input.id.trim() : generateSafeId('veh'),
    year: profile.year,
    make: profile.make,
    model: profile.model,
    trim: profile.trim,
    displayName: profile.displayName,
    archetype: profile.archetype,
    dimensions: { ...profile.dimensions },
    paintColor: profile.paintColor,
    odometerKm: rawOdometer,
    currency,
    createdAt: nowIso,
    updatedAt: nowIso,
    parts: createDefaultParts(),
  };
}

function addCalendarMonthsUtc(baseMs: number, monthsToAdd: number): number {
  const date = new Date(baseMs);
  const targetMonthIndex = date.getUTCMonth() + Math.trunc(monthsToAdd);
  const originalDay = date.getUTCDate();

  const target = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      targetMonthIndex,
      1,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );

  // Clamp day to last day of target month so Jan 31 + 1 month => Feb 28/29.
  const lastDayOfTargetMonth = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(originalDay, lastDayOfTargetMonth));
  return target.getTime();
}

export function evaluatePartHealth(
  part: VehiclePart,
  currentOdometerKm: number,
  nowIso?: string,
): PartHealthEvaluation {
  const safeOdometer =
    Number.isFinite(currentOdometerKm) && currentOdometerKm >= 0 ? currentOdometerKm : 0;

  const parsedNow = nowIso ? Date.parse(nowIso) : Date.now();
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();

  let kmRemaining: number | null = null;
  let kmDueSoonThreshold = 0;

  const intervalKm = part.mechanicCheck.nextCheckIntervalKm;
  const baselineOdometer =
    part.mechanicCheck.lastCheckedOdometerKm ?? part.installedOdometerKm;

  if (
    typeof intervalKm === 'number' &&
    Number.isFinite(intervalKm) &&
    intervalKm > 0 &&
    typeof baselineOdometer === 'number' &&
    Number.isFinite(baselineOdometer) &&
    baselineOdometer >= 0
  ) {
    const kmDrivenSinceCheck = Math.max(0, safeOdometer - baselineOdometer);
    kmRemaining = Math.round(intervalKm - kmDrivenSinceCheck);
    kmDueSoonThreshold = Math.min(1000, Math.max(100, Math.round(intervalKm * 0.15)));
  }

  let daysRemaining: number | null = null;
  let daysDueSoonThreshold = 0;

  const intervalMonths = part.mechanicCheck.nextCheckIntervalMonths;
  const baselineDateIso = part.mechanicCheck.lastCheckedAt ?? part.installedAt;

  if (
    typeof intervalMonths === 'number' &&
    Number.isFinite(intervalMonths) &&
    intervalMonths > 0 &&
    typeof baselineDateIso === 'string' &&
    baselineDateIso.trim().length > 0
  ) {
    const baselineMs = Date.parse(baselineDateIso);
    if (Number.isFinite(baselineMs)) {
      const dueMs = addCalendarMonthsUtc(baselineMs, intervalMonths);
      daysRemaining = Math.floor((dueMs - nowMs) / MS_PER_DAY);
      daysDueSoonThreshold = Math.min(30, Math.max(5, Math.round(intervalMonths * 30 * 0.2)));
    }
  }

  const isKmOverdue = kmRemaining !== null && kmRemaining <= 0;
  const isTimeOverdue = daysRemaining !== null && daysRemaining <= 0;
  const isOverdue = isKmOverdue || isTimeOverdue;

  const isKmDueSoon =
    !isOverdue && kmRemaining !== null && kmRemaining > 0 && kmRemaining <= kmDueSoonThreshold;
  const isTimeDueSoon =
    !isOverdue &&
    daysRemaining !== null &&
    daysRemaining > 0 &&
    daysRemaining <= daysDueSoonThreshold;
  const isDueSoon = !isOverdue && (isKmDueSoon || isTimeDueSoon);

  let effectiveStatus: PartStatus = part.status;
  if (part.status === 'repairing') {
    effectiveStatus = 'repairing';
  } else if (isOverdue || part.status === 'attention') {
    effectiveStatus = 'attention';
  }

  return {
    isOverdue,
    isDueSoon,
    kmRemaining,
    daysRemaining,
    effectiveStatus,
  };
}
