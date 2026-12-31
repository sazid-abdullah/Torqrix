import type {
  BodyArchetype,
  CurrencyCode,
  CustomModelSource,
  MechanicCheck,
  ModelRotationYDeg,
  NormalizedAnchor,
  PartServiceRecord,
  PartStatus,
  PartVendor,
  PartZone,
  ServiceActionType,
  Vehicle,
  VehicleBodyProfile,
  VehicleCustomModelMeta,
  VehicleDimensions,
  VehiclePart,
  VehicleRenderSource,
  ViewMode,
} from '../types/vehicle';

export const TORQRIX_DB_NAME = 'torqrix_db';
export const TORQRIX_DB_VERSION = 1;
export const TORQRIX_KV_STORE = 'kv';
export const TORQRIX_GARAGE_KEY = 'torqrix:garage:v1';

export interface PersistedGarageState {
  version: 1;
  vehicles: Vehicle[];
  activeVehicleId: string | null;
  viewMode: ViewMode;
  selectedPartId: string | null;
}

export const DEFAULT_PERSISTED_GARAGE: PersistedGarageState = {
  version: 1,
  vehicles: [],
  activeVehicleId: null,
  viewMode: 'exterior',
  selectedPartId: null,
};

const VALID_ARCHETYPES = new Set<BodyArchetype>([
  'suv',
  'sedan',
  'hatchback',
  'pickup',
  'coupe',
]);
const VALID_VIEW_MODES = new Set<ViewMode>(['exterior', 'interior', 'xray']);
const VALID_PART_ZONES = new Set<PartZone>(['exterior', 'interior', 'mechanical']);
const VALID_PART_STATUSES = new Set<PartStatus>([
  'stock',
  'replaced',
  'repairing',
  'attention',
]);
const VALID_CURRENCIES = new Set<CurrencyCode>(['BDT', 'USD']);
const VALID_SERVICE_ACTIONS = new Set<ServiceActionType>([
  'inspected',
  'repaired',
  'replaced',
  'serviced',
]);
const VALID_MODEL_SOURCES = new Set<CustomModelSource>(['glb', 'sketchfab-embed']);
const VALID_ROTATIONS_Y = new Set<ModelRotationYDeg>([0, 90, 180, 270]);
const VALID_RENDER_SOURCES = new Set<VehicleRenderSource>(['procedural', 'custom']);
const SKETCHFAB_UID_STORAGE_RE = /^[a-f0-9]{16,64}$/i;
const HTTPS_URL_RE = /^https:\/\//i;
const DATA_URL_RE = /^data:/i;

const BODY_PROFILE_STORAGE_SPEC = {
  hoodHeightRatio: { min: 0.45, max: 0.85, fallback: 0.56 },
  hoodLengthRatio: { min: 0.18, max: 0.42, fallback: 0.3 },
  roofHeightRatio: { min: 0.85, max: 1.12, fallback: 1.0 },
  cabinLengthRatio: { min: 0.34, max: 0.68, fallback: 0.5 },
  windshieldRake: { min: 0.15, max: 0.55, fallback: 0.3 },
  rearSlope: { min: 0.08, max: 0.65, fallback: 0.28 },
  fenderFlare: { min: 0.0, max: 1.0, fallback: 0.45 },
  noseTaper: { min: 0.06, max: 0.32, fallback: 0.16 },
  groundClearanceRatio: { min: 0.7, max: 1.4, fallback: 1.0 },
} as const;

type BodyProfileNumericKey = keyof typeof BODY_PROFILE_STORAGE_SPEC;

const BODY_PROFILE_NUMERIC_KEYS = Object.keys(
  BODY_PROFILE_STORAGE_SPEC,
) as BodyProfileNumericKey[];

const memoryStore = new Map<string, string>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asOptionalNonNegativeNumber(value: unknown): number | undefined {
  return isFiniteNumber(value) && value >= 0 ? value : undefined;
}

function validateAnchor(raw: unknown): NormalizedAnchor | null {
  if (!Array.isArray(raw) || raw.length !== 3) {
    return null;
  }
  const [x, y, z] = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
    return null;
  }
  if (x < -1 || x > 1 || y < 0 || y > 1 || z < -1 || z > 1) {
    return null;
  }
  return [x, y, z];
}

function validateVendor(raw: unknown): PartVendor | undefined {
  if (!isRecord(raw) || typeof raw.storeName !== 'string') {
    return undefined;
  }
  const currency: CurrencyCode =
    typeof raw.currency === 'string' && VALID_CURRENCIES.has(raw.currency as CurrencyCode)
      ? (raw.currency as CurrencyCode)
      : 'BDT';

  return {
    storeName: raw.storeName,
    url: asOptionalString(raw.url),
    area: asOptionalString(raw.area),
    phone: asOptionalString(raw.phone),
    lastPrice: asOptionalNonNegativeNumber(raw.lastPrice),
    currency,
  };
}

function validateMechanicCheck(raw: unknown): MechanicCheck {
  if (!isRecord(raw)) {
    return {};
  }
  return {
    lastCheckedAt: asOptionalString(raw.lastCheckedAt),
    lastCheckedOdometerKm: asOptionalNonNegativeNumber(raw.lastCheckedOdometerKm),
    mechanicName: asOptionalString(raw.mechanicName),
    workshopName: asOptionalString(raw.workshopName),
    nextCheckIntervalKm: isPositiveNumber(raw.nextCheckIntervalKm)
      ? raw.nextCheckIntervalKm
      : undefined,
    nextCheckIntervalMonths: isPositiveNumber(raw.nextCheckIntervalMonths)
      ? raw.nextCheckIntervalMonths
      : undefined,
    notes: asOptionalString(raw.notes),
  };
}

function validateServiceRecord(raw: unknown): PartServiceRecord | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim().length === 0 ||
    typeof raw.date !== 'string' ||
    !isFiniteNumber(raw.odometerKm) ||
    raw.odometerKm < 0 ||
    typeof raw.action !== 'string' ||
    !VALID_SERVICE_ACTIONS.has(raw.action as ServiceActionType)
  ) {
    return null;
  }

  const currency: CurrencyCode =
    typeof raw.currency === 'string' && VALID_CURRENCIES.has(raw.currency as CurrencyCode)
      ? (raw.currency as CurrencyCode)
      : 'BDT';

  const resultingStatus =
    typeof raw.resultingStatus === 'string' &&
    VALID_PART_STATUSES.has(raw.resultingStatus as PartStatus)
      ? (raw.resultingStatus as PartStatus)
      : undefined;

  return {
    id: raw.id,
    date: raw.date,
    odometerKm: raw.odometerKm,
    action: raw.action as ServiceActionType,
    cost: asOptionalNonNegativeNumber(raw.cost),
    currency,
    vendorName: asOptionalString(raw.vendorName),
    mechanicName: asOptionalString(raw.mechanicName),
    workshopName: asOptionalString(raw.workshopName),
    notes: asOptionalString(raw.notes),
    resultingStatus,
  };
}

function validatePart(raw: unknown): VehiclePart | null {
  if (!isRecord(raw)) {
    return null;
  }
  const anchor = validateAnchor(raw.anchor);
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim().length === 0 ||
    typeof raw.name !== 'string' ||
    typeof raw.category !== 'string' ||
    typeof raw.meshKey !== 'string' ||
    typeof raw.zone !== 'string' ||
    !VALID_PART_ZONES.has(raw.zone as PartZone) ||
    typeof raw.status !== 'string' ||
    !VALID_PART_STATUSES.has(raw.status as PartStatus) ||
    !anchor
  ) {
    return null;
  }

  const historyRaw = Array.isArray(raw.serviceHistory) ? raw.serviceHistory : [];
  const serviceHistory: PartServiceRecord[] = [];
  for (const item of historyRaw) {
    const valid = validateServiceRecord(item);
    if (valid) {
      serviceHistory.push(valid);
    }
  }

  return {
    id: raw.id,
    name: raw.name,
    category: raw.category,
    zone: raw.zone as PartZone,
    meshKey: raw.meshKey,
    anchor,
    status: raw.status as PartStatus,
    partNumber: asOptionalString(raw.partNumber),
    brand: asOptionalString(raw.brand),
    installedAt: asOptionalString(raw.installedAt),
    installedOdometerKm: asOptionalNonNegativeNumber(raw.installedOdometerKm),
    vendor: validateVendor(raw.vendor),
    mechanicCheck: validateMechanicCheck(raw.mechanicCheck),
    serviceHistory,
    notes: asOptionalString(raw.notes),
  };
}

function validateDimensions(raw: unknown): VehicleDimensions | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isPositiveNumber(raw.lengthM) ||
    !isPositiveNumber(raw.widthM) ||
    !isPositiveNumber(raw.heightM) ||
    !isPositiveNumber(raw.wheelbaseM) ||
    !isPositiveNumber(raw.groundClearanceM) ||
    !isPositiveNumber(raw.wheelRadiusM)
  ) {
    return null;
  }
  return {
    lengthM: raw.lengthM,
    widthM: raw.widthM,
    heightM: raw.heightM,
    wheelbaseM: raw.wheelbaseM,
    groundClearanceM: raw.groundClearanceM,
    wheelRadiusM: raw.wheelRadiusM,
  };
}

function validateCustomModel(raw: unknown): VehicleCustomModelMeta | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  if (
    typeof raw.source !== 'string' ||
    !VALID_MODEL_SOURCES.has(raw.source as CustomModelSource) ||
    typeof raw.name !== 'string' ||
    raw.name.trim().length === 0 ||
    typeof raw.addedAt !== 'string' ||
    raw.addedAt.trim().length === 0 ||
    typeof raw.rotationYDeg !== 'number' ||
    !VALID_ROTATIONS_Y.has(raw.rotationYDeg as ModelRotationYDeg)
  ) {
    return undefined;
  }

  const source = raw.source as CustomModelSource;
  let sketchfabUid: string | undefined;
  if (typeof raw.sketchfabUid === 'string') {
    const trimmedUid = raw.sketchfabUid.trim();
    if (SKETCHFAB_UID_STORAGE_RE.test(trimmedUid)) {
      sketchfabUid = trimmedUid;
    }
  }
  if (source === 'sketchfab-embed' && !sketchfabUid) {
    return undefined;
  }

  let sketchfabUrl: string | undefined;
  if (typeof raw.sketchfabUrl === 'string' && HTTPS_URL_RE.test(raw.sketchfabUrl.trim())) {
    try {
      const parsed = new URL(raw.sketchfabUrl.trim());
      if (parsed.protocol === 'https:' && parsed.hostname.length > 0) {
        sketchfabUrl = parsed.href;
      }
    } catch {
      sketchfabUrl = undefined;
    }
  }

  return {
    source,
    name: raw.name.trim(),
    fileName: asOptionalString(raw.fileName),
    sizeBytes: asOptionalNonNegativeNumber(raw.sizeBytes),
    rotationYDeg: raw.rotationYDeg as ModelRotationYDeg,
    sketchfabUid,
    sketchfabAuthor: asOptionalString(raw.sketchfabAuthor),
    sketchfabUrl,
    addedAt: raw.addedAt,
  };
}

function asOptionalSafeMetaString(
  value: unknown,
  maxLength: number,
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || DATA_URL_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed.slice(0, maxLength);
}

function validateBodyProfile(raw: unknown): VehicleBodyProfile | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  let validNumericCount = 0;
  for (const key of BODY_PROFILE_NUMERIC_KEYS) {
    if (isFiniteNumber(raw[key])) {
      validNumericCount += 1;
    }
  }
  if (validNumericCount === 0) {
    return undefined;
  }

  const clampField = (key: BodyProfileNumericKey): number => {
    const spec = BODY_PROFILE_STORAGE_SPEC[key];
    const candidate = raw[key];
    const num = isFiniteNumber(candidate) ? candidate : spec.fallback;
    const clamped = Math.min(spec.max, Math.max(spec.min, num));
    return Math.round(clamped * 10000) / 10000;
  };

  return {
    hoodHeightRatio: clampField('hoodHeightRatio'),
    hoodLengthRatio: clampField('hoodLengthRatio'),
    roofHeightRatio: clampField('roofHeightRatio'),
    cabinLengthRatio: clampField('cabinLengthRatio'),
    windshieldRake: clampField('windshieldRake'),
    rearSlope: clampField('rearSlope'),
    fenderFlare: clampField('fenderFlare'),
    noseTaper: clampField('noseTaper'),
    groundClearanceRatio: clampField('groundClearanceRatio'),
    sourcePhotoName: asOptionalSafeMetaString(raw.sourcePhotoName, 160),
    fittedAt: asOptionalSafeMetaString(raw.fittedAt, 64),
    backendUsed: asOptionalSafeMetaString(raw.backendUsed, 64),
  };
}

function validateVehicle(raw: unknown): Vehicle | null {
  if (!isRecord(raw)) {
    return null;
  }
  const dimensions = validateDimensions(raw.dimensions);
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim().length === 0 ||
    !isFiniteNumber(raw.year) ||
    typeof raw.make !== 'string' ||
    typeof raw.model !== 'string' ||
    typeof raw.displayName !== 'string' ||
    typeof raw.archetype !== 'string' ||
    !VALID_ARCHETYPES.has(raw.archetype as BodyArchetype) ||
    !dimensions ||
    typeof raw.paintColor !== 'string' ||
    !isFiniteNumber(raw.odometerKm) ||
    raw.odometerKm < 0 ||
    typeof raw.currency !== 'string' ||
    !VALID_CURRENCIES.has(raw.currency as CurrencyCode) ||
    typeof raw.createdAt !== 'string' ||
    typeof raw.updatedAt !== 'string' ||
    !Array.isArray(raw.parts)
  ) {
    return null;
  }

  const parts: VehiclePart[] = [];
  for (const rawPart of raw.parts) {
    const validPart = validatePart(rawPart);
    if (validPart) {
      parts.push(validPart);
    }
  }

  const customModel = validateCustomModel(raw.customModel);
  const bodyProfile = validateBodyProfile(raw.bodyProfile);
  const rawRenderSource =
    typeof raw.renderSource === 'string' &&
    VALID_RENDER_SOURCES.has(raw.renderSource as VehicleRenderSource)
      ? (raw.renderSource as VehicleRenderSource)
      : undefined;
  const renderSource: VehicleRenderSource | undefined =
    rawRenderSource === 'custom' && !customModel ? undefined : rawRenderSource;

  return {
    id: raw.id,
    year: Math.trunc(raw.year),
    make: raw.make,
    model: raw.model,
    trim: asOptionalString(raw.trim),
    displayName: raw.displayName,
    archetype: raw.archetype as BodyArchetype,
    dimensions,
    paintColor: raw.paintColor,
    odometerKm: Math.round(raw.odometerKm),
    currency: raw.currency as CurrencyCode,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    parts,
    customModel,
    renderSource,
    bodyProfile,
  };
}

export function parsePersistedGarageState(raw: unknown): PersistedGarageState {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_PERSISTED_GARAGE, vehicles: [] };
    }
  }

  if (!isRecord(candidate) || !Array.isArray(candidate.vehicles)) {
    return { ...DEFAULT_PERSISTED_GARAGE, vehicles: [] };
  }

  const vehicles: Vehicle[] = [];
  const seenIds = new Set<string>();
  for (const entry of candidate.vehicles) {
    const valid = validateVehicle(entry);
    if (valid && !seenIds.has(valid.id)) {
      seenIds.add(valid.id);
      vehicles.push(valid);
    }
  }

  const viewMode: ViewMode =
    typeof candidate.viewMode === 'string' &&
    VALID_VIEW_MODES.has(candidate.viewMode as ViewMode)
      ? (candidate.viewMode as ViewMode)
      : 'exterior';

  const rawActiveId =
    typeof candidate.activeVehicleId === 'string' ? candidate.activeVehicleId : null;
  const activeVehicle =
    (rawActiveId ? vehicles.find((v) => v.id === rawActiveId) : undefined) ??
    vehicles[0] ??
    null;

  const rawSelectedPartId =
    typeof candidate.selectedPartId === 'string' ? candidate.selectedPartId : null;
  const selectedPartId =
    activeVehicle &&
    rawSelectedPartId &&
    activeVehicle.parts.some((p) => p.id === rawSelectedPartId)
      ? rawSelectedPartId
      : null;

  return {
    version: 1,
    vehicles,
    activeVehicleId: activeVehicle ? activeVehicle.id : null,
    viewMode,
    selectedPartId,
  };
}

function hasIndexedDb(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
  } catch {
    return false;
  }
}

function hasLocalStorage(): boolean {
  try {
    return (
      typeof globalThis.localStorage !== 'undefined' &&
      globalThis.localStorage !== null &&
      typeof globalThis.localStorage.getItem === 'function' &&
      typeof globalThis.localStorage.setItem === 'function'
    );
  } catch {
    return false;
  }
}

function openTorqrixDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      const request = globalThis.indexedDB.open(TORQRIX_DB_NAME, TORQRIX_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(TORQRIX_KV_STORE)) {
          db.createObjectStore(TORQRIX_KV_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbGet(key: string): Promise<string | null> {
  const db = await openTorqrixDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_KV_STORE, 'readonly');
      const store = tx.objectStore(TORQRIX_KV_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        resolve(typeof val === 'string' ? val : null);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB get failed'));
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbSet(key: string, value: string): Promise<void> {
  const db = await openTorqrixDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_KV_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_KV_STORE);
      store.put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('IndexedDB set failed'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openTorqrixDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_KV_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_KV_STORE);
      store.delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('IndexedDB delete failed'));
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('IndexedDB delete aborted'));
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

export async function readStorageRaw(key: string): Promise<string | null> {
  if (hasIndexedDb()) {
    try {
      const value = await idbGet(key);
      if (value !== null) {
        return value;
      }
    } catch {
      // Fall through to localStorage / memory fallback
    }
  }

  if (hasLocalStorage()) {
    try {
      const value = globalThis.localStorage.getItem(key);
      if (value !== null) {
        return value;
      }
    } catch {
      // Fall through to memory fallback
    }
  }

  return memoryStore.get(key) ?? null;
}

export async function writeStorageRaw(key: string, value: string): Promise<void> {
  memoryStore.set(key, value);

  let persisted = false;
  if (hasIndexedDb()) {
    try {
      await idbSet(key, value);
      persisted = true;
    } catch {
      persisted = false;
    }
  }

  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.setItem(key, value);
      persisted = true;
    } catch {
      // Memory fallback already updated
    }
  }

  if (!persisted) {
    memoryStore.set(key, value);
  }
}

export async function removeStorageRaw(key: string): Promise<void> {
  memoryStore.delete(key);

  if (hasIndexedDb()) {
    try {
      await idbDelete(key);
    } catch {
      // Ignore IDB cleanup failures
    }
  }

  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.removeItem(key);
    } catch {
      // Ignore localStorage cleanup failures
    }
  }
}

export function clearMemoryStorage(): void {
  memoryStore.clear();
}

export async function loadGarageState(): Promise<PersistedGarageState> {
  const raw = await readStorageRaw(TORQRIX_GARAGE_KEY);
  if (raw === null) {
    return { ...DEFAULT_PERSISTED_GARAGE, vehicles: [] };
  }
  return parsePersistedGarageState(raw);
}

export async function saveGarageState(state: PersistedGarageState): Promise<void> {
  const serialized = JSON.stringify(state);
  await writeStorageRaw(TORQRIX_GARAGE_KEY, serialized);
}
