import type {
  BodyArchetype,
  ModelRotationYDeg,
  Vehicle,
} from '../types/vehicle';
import { MAX_GLB_BYTES, validateGlbBuffer } from './modelStore';

export interface CatalogCarModel {
  slug: string;
  name: string;
  path: string;
  archetype: BodyArchetype;
  make?: string;
  model?: string;
  year?: number;
  rotationYDeg: ModelRotationYDeg;
  sizeBytes: number;
  credit?: string;
  license?: string;
  updatedAt: string;
}

export interface LocalModelCatalog {
  version: 1;
  models: CatalogCarModel[];
}

const CATALOG_URL = './models/catalog.json';
const SAFE_CATALOG_MODEL_PATH_RE = /^\.\/models\/[a-z0-9][a-z0-9._-]*\.glb$/i;
const SLUG_RE = /^[a-z0-9-]+$/;
const VALID_ARCHETYPES = new Set<BodyArchetype>([
  'suv',
  'sedan',
  'hatchback',
  'pickup',
  'coupe',
]);
const VALID_ROTATIONS = new Set<ModelRotationYDeg>([0, 90, 180, 270]);

let cachedCatalog: LocalModelCatalog | null = null;

function emptyCatalog(): LocalModelCatalog {
  return { version: 1, models: [] };
}

function normalizeMatchKey(value: string | undefined): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function cleanOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRotationYDeg(raw: unknown): ModelRotationYDeg {
  if (
    typeof raw === 'number' &&
    VALID_ROTATIONS.has(raw as ModelRotationYDeg)
  ) {
    return raw as ModelRotationYDeg;
  }
  return 0;
}

/**
 * Allows ONLY safe relative bundled model paths matching
 * `/^\.\/models\/[a-z0-9][a-z0-9._-]*\.glb$/i` with no traversal segments.
 */
export function sanitizeCatalogModelPath(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..')) {
    return null;
  }
  if (!SAFE_CATALOG_MODEL_PATH_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Runtime-validates and sanitizes a local model catalog JSON payload,
 * silently dropping malformed entries without throwing.
 */
export function parseLocalModelCatalog(raw: unknown): LocalModelCatalog {
  if (!raw || typeof raw !== 'object') {
    return emptyCatalog();
  }
  const rec = raw as { version?: unknown; models?: unknown };
  if (rec.version !== 1 || !Array.isArray(rec.models)) {
    return emptyCatalog();
  }

  const seenSlugs = new Set<string>();
  const models: CatalogCarModel[] = [];

  for (const item of rec.models) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const entry = item as Record<string, unknown>;

    const rawSlug = typeof entry.slug === 'string' ? entry.slug.trim().toLowerCase() : '';
    if (!rawSlug || !SLUG_RE.test(rawSlug) || seenSlugs.has(rawSlug)) {
      continue;
    }

    const name = cleanOptionalString(entry.name);
    if (!name) {
      continue;
    }

    const safePath =
      typeof entry.path === 'string' ? sanitizeCatalogModelPath(entry.path) : null;
    if (!safePath) {
      continue;
    }

    const rawArchetype =
      typeof entry.archetype === 'string' ? entry.archetype.trim().toLowerCase() : '';
    if (!VALID_ARCHETYPES.has(rawArchetype as BodyArchetype)) {
      continue;
    }

    if (
      typeof entry.sizeBytes !== 'number' ||
      !Number.isFinite(entry.sizeBytes) ||
      entry.sizeBytes < 0 ||
      entry.sizeBytes > MAX_GLB_BYTES
    ) {
      continue;
    }

    const make = cleanOptionalString(entry.make);
    const model = cleanOptionalString(entry.model);
    const credit = cleanOptionalString(entry.credit);
    const license = cleanOptionalString(entry.license);
    const updatedAt = cleanOptionalString(entry.updatedAt) ?? '';

    let year: number | undefined;
    if (typeof entry.year === 'number' && Number.isFinite(entry.year)) {
      const rounded = Math.round(entry.year);
      if (rounded >= 1950 && rounded <= 2100) {
        year = rounded;
      }
    }

    seenSlugs.add(rawSlug);
    models.push({
      slug: rawSlug,
      name,
      path: safePath,
      archetype: rawArchetype as BodyArchetype,
      ...(make ? { make } : {}),
      ...(model ? { model } : {}),
      ...(year !== undefined ? { year } : {}),
      rotationYDeg: parseRotationYDeg(entry.rotationYDeg),
      sizeBytes: Math.round(entry.sizeBytes),
      ...(credit ? { credit } : {}),
      ...(license ? { license } : {}),
      updatedAt,
    });
  }

  return {
    version: 1,
    models,
  };
}

/**
 * Loads `./models/catalog.json` with in-memory caching, gracefully returning
 * an empty catalog on 404, offline failure, or invalid JSON.
 */
export async function loadLocalModelCatalog(
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
  forceRefresh = false,
): Promise<LocalModelCatalog> {
  if (!forceRefresh && cachedCatalog !== null) {
    return cachedCatalog;
  }

  if (typeof fetchImpl !== 'function') {
    cachedCatalog = emptyCatalog();
    return cachedCatalog;
  }

  try {
    const response = await fetchImpl(CATALOG_URL);
    if (!response || !response.ok) {
      cachedCatalog = emptyCatalog();
      return cachedCatalog;
    }
    const payload: unknown = await response.json();
    cachedCatalog = parseLocalModelCatalog(payload);
    return cachedCatalog;
  } catch {
    cachedCatalog = emptyCatalog();
    return cachedCatalog;
  }
}

export function clearCatalogCache(): void {
  cachedCatalog = null;
}

/**
 * Deterministic priority match for bundled local catalog models:
 * 1. Exact normalized `make` + `model` + `year` match
 * 2. Exact normalized `make` + `model` match (closest year if multiple, else first)
 * 3. Generic archetype fleet fallback (`entry.archetype === vehicle.archetype` with `!entry.make && !entry.model`)
 */
export function findCatalogModelForVehicle(
  catalog: LocalModelCatalog,
  vehicle: Pick<Vehicle, 'make' | 'model' | 'year' | 'archetype'>,
): CatalogCarModel | null {
  if (!catalog || !Array.isArray(catalog.models) || catalog.models.length === 0) {
    return null;
  }

  const targetMake = normalizeMatchKey(vehicle.make);
  const targetModel = normalizeMatchKey(vehicle.model);
  const targetYear =
    typeof vehicle.year === 'number' && Number.isFinite(vehicle.year)
      ? Math.round(vehicle.year)
      : null;

  if (targetMake && targetModel) {
    const makeModelMatches: CatalogCarModel[] = [];

    for (const entry of catalog.models) {
      const entryMake = normalizeMatchKey(entry.make);
      const entryModel = normalizeMatchKey(entry.model);
      if (!entryMake || !entryModel) {
        continue;
      }
      if (entryMake === targetMake && entryModel === targetModel) {
        if (targetYear !== null && entry.year === targetYear) {
          return entry;
        }
        makeModelMatches.push(entry);
      }
    }

    if (makeModelMatches.length > 0) {
      if (targetYear !== null) {
        let bestEntry = makeModelMatches[0];
        let bestDelta =
          bestEntry.year !== undefined
            ? Math.abs(bestEntry.year - targetYear)
            : Number.POSITIVE_INFINITY;

        for (let i = 1; i < makeModelMatches.length; i++) {
          const candidate = makeModelMatches[i];
          const delta =
            candidate.year !== undefined
              ? Math.abs(candidate.year - targetYear)
              : Number.POSITIVE_INFINITY;
          if (delta < bestDelta) {
            bestEntry = candidate;
            bestDelta = delta;
          }
        }
        return bestEntry;
      }
      return makeModelMatches[0];
    }
  }

  // Priority 3: Generic archetype fleet fallback (entries without specific make/model)
  for (const entry of catalog.models) {
    if (
      entry.archetype === vehicle.archetype &&
      !normalizeMatchKey(entry.make) &&
      !normalizeMatchKey(entry.model)
    ) {
      return entry;
    }
  }

  return null;
}

/**
 * Fetches and glTF-2.0-validates a bundled catalog `.GLB` file.
 */
export async function fetchCatalogGlbBuffer(
  entry: CatalogCarModel,
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
): Promise<ArrayBuffer> {
  const safePath = sanitizeCatalogModelPath(entry.path);
  if (!safePath) {
    throw new Error(`Rejected unsafe catalog model path "${entry.path}".`);
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch API is unavailable in this environment.');
  }

  const response = await fetchImpl(safePath);
  if (!response || !response.ok) {
    const status = response ? response.status : 'unknown';
    throw new Error(
      `Failed to fetch catalog model "${safePath}" (HTTP ${status}).`,
    );
  }

  const buffer = await response.arrayBuffer();
  const validation = validateGlbBuffer(buffer, safePath);
  if (!validation.valid) {
    throw new Error(validation.error ?? `Invalid catalog .GLB at "${safePath}".`);
  }

  return buffer;
}
