import { evaluatePartHealth } from './carResolver';
import type {
  PartServiceRecord,
  PartStatus,
  PartZone,
  Vehicle,
  VehiclePart,
} from '../types/vehicle';

export type MaintenanceUrgency = 'overdue' | 'attention' | 'repairing' | 'due_soon';

export interface MaintenanceQueueItem {
  partId: string;
  partName: string;
  zone: PartZone;
  category: string;
  urgency: MaintenanceUrgency;
  effectiveStatus: PartStatus;
  kmRemaining: number | null;
  daysRemaining: number | null;
  reason: string;
  score: number;
}

const URGENCY_RANK: Record<MaintenanceUrgency, number> = {
  overdue: 4,
  attention: 3,
  repairing: 2,
  due_soon: 1,
};

const INTEGER_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

const CSV_HEADER =
  'Date,Part,Zone,Action,Odometer_KM,Cost,Currency,Vendor,Mechanic,Workshop,Notes';
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const CSV_NEEDS_QUOTES_RE = /[",\n\r]/;

function formatInt(value: number): string {
  return INTEGER_FORMATTER.format(Math.round(Math.abs(value)));
}

function formatDays(days: number): string {
  const abs = Math.round(Math.abs(days));
  return abs === 1 ? '1 day' : `${formatInt(abs)} days`;
}

function getDueSoonThresholds(part: VehiclePart): {
  kmThreshold: number;
  daysThreshold: number;
} {
  const intervalKm = part.mechanicCheck.nextCheckIntervalKm;
  const kmThreshold =
    typeof intervalKm === 'number' && Number.isFinite(intervalKm) && intervalKm > 0
      ? Math.min(1000, Math.max(100, Math.round(intervalKm * 0.15)))
      : 0;

  const intervalMonths = part.mechanicCheck.nextCheckIntervalMonths;
  const daysThreshold =
    typeof intervalMonths === 'number' &&
    Number.isFinite(intervalMonths) &&
    intervalMonths > 0
      ? Math.min(30, Math.max(5, Math.round(intervalMonths * 30 * 0.2)))
      : 0;

  return { kmThreshold, daysThreshold };
}

function formatQueueReason(
  urgency: MaintenanceUrgency,
  kmRemaining: number | null,
  daysRemaining: number | null,
  part: VehiclePart,
): string {
  if (urgency === 'overdue') {
    const isKmOverdue = kmRemaining !== null && kmRemaining <= 0;
    const isDaysOverdue = daysRemaining !== null && daysRemaining <= 0;

    if (isKmOverdue && isDaysOverdue) {
      if (kmRemaining < 0 && daysRemaining < 0) {
        return `${formatInt(kmRemaining)} km & ${formatDays(daysRemaining)} overdue`;
      }
      if (kmRemaining < 0) {
        return `${formatInt(kmRemaining)} km overdue`;
      }
      if (daysRemaining < 0) {
        return `${formatDays(daysRemaining)} overdue`;
      }
      return 'Service interval reached';
    }

    if (isKmOverdue) {
      return kmRemaining < 0
        ? `${formatInt(kmRemaining)} km overdue`
        : 'Service due now (0 km remaining)';
    }

    if (isDaysOverdue) {
      return daysRemaining < 0 ? `${formatDays(daysRemaining)} overdue` : 'Service due today';
    }

    return 'Service overdue';
  }

  if (urgency === 'attention') {
    return 'Flagged for attention';
  }

  if (urgency === 'repairing') {
    return 'In workshop / repairing';
  }

  const { kmThreshold, daysThreshold } = getDueSoonThresholds(part);
  const isKmDueSoon =
    kmRemaining !== null && kmRemaining > 0 && kmRemaining <= kmThreshold;
  const isDaysDueSoon =
    daysRemaining !== null && daysRemaining > 0 && daysRemaining <= daysThreshold;

  if (isKmDueSoon && isDaysDueSoon) {
    return `${formatInt(kmRemaining)} km · ${formatDays(daysRemaining)} remaining`;
  }
  if (isKmDueSoon) {
    return `${formatInt(kmRemaining)} km remaining`;
  }
  if (isDaysDueSoon) {
    return `${formatDays(daysRemaining)} remaining`;
  }
  return 'Service due soon';
}

function computeUrgencyScore(
  urgency: MaintenanceUrgency,
  kmRemaining: number | null,
  daysRemaining: number | null,
): number {
  if (urgency === 'overdue') {
    const kmPast = kmRemaining !== null && kmRemaining <= 0 ? Math.abs(kmRemaining) : 0;
    const daysPast =
      daysRemaining !== null && daysRemaining <= 0 ? Math.abs(daysRemaining) : 0;
    const kmBoost = Math.round(60 * (1 - 1 / (1 + kmPast / 1500)));
    const daysBoost = Math.round(39 * (1 - 1 / (1 + daysPast / 30)));
    return 400 + kmBoost + daysBoost;
  }

  const kmProximity =
    kmRemaining !== null && kmRemaining > 0
      ? Math.round(30 / (1 + kmRemaining / 1000))
      : 0;
  const daysProximity =
    daysRemaining !== null && daysRemaining > 0
      ? Math.round(20 / (1 + daysRemaining / 30))
      : 0;

  if (urgency === 'attention') {
    return 300 + kmProximity + daysProximity;
  }

  if (urgency === 'repairing') {
    return 200 + kmProximity + daysProximity;
  }

  const dueSoonKmBoost =
    kmRemaining !== null && kmRemaining > 0
      ? Math.round(60 / (1 + kmRemaining / 500))
      : 0;
  const dueSoonDaysBoost =
    daysRemaining !== null && daysRemaining > 0
      ? Math.round(39 / (1 + daysRemaining / 15))
      : 0;
  return 100 + dueSoonKmBoost + dueSoonDaysBoost;
}

export function buildMaintenanceQueue(
  vehicle: Vehicle,
  nowIso?: string,
): MaintenanceQueueItem[] {
  const items: MaintenanceQueueItem[] = [];

  for (const part of vehicle.parts) {
    const health = evaluatePartHealth(part, vehicle.odometerKm, nowIso);

    let urgency: MaintenanceUrgency | null = null;
    if (health.isOverdue) {
      urgency = 'overdue';
    } else if (health.effectiveStatus === 'attention') {
      urgency = 'attention';
    } else if (health.effectiveStatus === 'repairing') {
      urgency = 'repairing';
    } else if (health.isDueSoon) {
      urgency = 'due_soon';
    }

    if (urgency === null) {
      continue;
    }

    items.push({
      partId: part.id,
      partName: part.name,
      zone: part.zone,
      category: part.category,
      urgency,
      effectiveStatus: health.effectiveStatus,
      kmRemaining: health.kmRemaining,
      daysRemaining: health.daysRemaining,
      reason: formatQueueReason(
        urgency,
        health.kmRemaining,
        health.daysRemaining,
        part,
      ),
      score: computeUrgencyScore(
        urgency,
        health.kmRemaining,
        health.daysRemaining,
      ),
    });
  }

  items.sort((a, b) => {
    const rankDiff = URGENCY_RANK[b.urgency] - URGENCY_RANK[a.urgency];
    if (rankDiff !== 0) {
      return rankDiff;
    }

    const aKm = a.kmRemaining ?? Number.POSITIVE_INFINITY;
    const bKm = b.kmRemaining ?? Number.POSITIVE_INFINITY;
    if (aKm !== bKm) {
      return aKm - bKm;
    }

    const aDays = a.daysRemaining ?? Number.POSITIVE_INFINITY;
    const bDays = b.daysRemaining ?? Number.POSITIVE_INFINITY;
    if (aDays !== bDays) {
      return aDays - bDays;
    }

    const nameDiff = a.partName.localeCompare(b.partName);
    if (nameDiff !== 0) {
      return nameDiff;
    }

    return a.partId.localeCompare(b.partId);
  });

  return items;
}

interface FlattenedServiceEntry {
  partName: string;
  partZone: PartZone;
  record: PartServiceRecord;
}

function escapeCsvCell(rawValue: string): string {
  const neutralized = CSV_FORMULA_PREFIX_RE.test(rawValue)
    ? `'${rawValue}`
    : rawValue;
  if (CSV_NEEDS_QUOTES_RE.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function exportServiceHistoryCsv(vehicle: Vehicle): string {
  const entries: FlattenedServiceEntry[] = [];

  for (const part of vehicle.parts) {
    for (const record of part.serviceHistory) {
      entries.push({
        partName: part.name,
        partZone: part.zone,
        record,
      });
    }
  }

  entries.sort((a, b) => {
    const aParsed = Date.parse(a.record.date);
    const bParsed = Date.parse(b.record.date);
    const aTime = Number.isFinite(aParsed) ? aParsed : Number.NEGATIVE_INFINITY;
    const bTime = Number.isFinite(bParsed) ? bParsed : Number.NEGATIVE_INFINITY;
    if (bTime !== aTime) {
      return bTime - aTime;
    }

    if (b.record.odometerKm !== a.record.odometerKm) {
      return b.record.odometerKm - a.record.odometerKm;
    }

    const partNameDiff = a.partName.localeCompare(b.partName);
    if (partNameDiff !== 0) {
      return partNameDiff;
    }

    return a.record.id.localeCompare(b.record.id);
  });

  const rows: string[] = [CSV_HEADER];

  for (const entry of entries) {
    const { record } = entry;
    const costCell =
      typeof record.cost === 'number' && Number.isFinite(record.cost)
        ? String(record.cost)
        : '';

    const cells = [
      record.date,
      entry.partName,
      entry.partZone,
      record.action,
      String(record.odometerKm),
      costCell,
      record.currency,
      record.vendorName ?? '',
      record.mechanicName ?? '',
      record.workshopName ?? '',
      record.notes ?? '',
    ];

    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return rows.join('\r\n');
}
