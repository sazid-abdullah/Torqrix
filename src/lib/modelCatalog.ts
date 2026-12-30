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
export const CC0_CATALOG_JSON_URL =
  'https://raw.githubusercontent.com/mintdotgg/free-3d-models/main/catalog.json';
const CC0_THUMBNAIL_BASE = 'https://mint.gg';
const CC0_CATALOG_TIMEOUT_MS = 12_000;
const REMOTE_GLB_TIMEOUT_MS = 20_000;
const CC0_MAX_RESULTS = 12;
const HTTPS_PREFIX_RE = /^https:\/\//i;
const CC0_AUTOMOTIVE_NAME_RE =
  /\b(car|suv|sedan|hatchback|pickup|truck|coupe|jeep|van|minivan|wagon|convertible|roadster|supercar|race\s*car|sports\s*car|taxi|cab|offroad|4x4|crossover)\b/i;
const CC0_NON_VEHICLE_CAR_WORD_RE =
  /\b(cartoon|card|cards|cardboard|carpet|carrot|scarf)\b/i;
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

export interface Cc0CarModelResult {
  id: string;
  name: string;
  category: string;
  glbUrl: string;
  pageUrl: string;
  thumbnailUrl: string | null;
  triangles: number | null;
  sizeBytes: number | null;
  license: string;
}

let cachedCatalog: LocalModelCatalog | null = null;
let cachedCc0Catalog: Cc0CarModelResult[] | null = null;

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
 * an empty catalog on 404, offline failure, or invalid JSON without poisoning
 * the cache so subsequent calls recover once online.
 */
export async function loadLocalModelCatalog(
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
  forceRefresh = false,
): Promise<LocalModelCatalog> {
  if (!forceRefresh && cachedCatalog !== null) {
    return cachedCatalog;
  }

  if (typeof fetchImpl !== 'function') {
    return emptyCatalog();
  }

  try {
    const response = await fetchImpl(CATALOG_URL);
    if (!response || !response.ok) {
      return emptyCatalog();
    }
    const payload: unknown = await response.json();
    const parsed = parseLocalModelCatalog(payload);
    cachedCatalog = parsed;
    return parsed;
  } catch {
    return emptyCatalog();
  }
}

export function clearCatalogCache(): void {
  cachedCatalog = null;
}

export function clearCc0CatalogCache(): void {
  cachedCc0Catalog = null;
}

function sanitizeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !HTTPS_PREFIX_RE.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.hostname.length === 0) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function sanitizeCc0ThumbnailUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      return null;
    }
    try {
      const resolved = new URL(trimmed, CC0_THUMBNAIL_BASE);
      if (resolved.protocol !== 'https:' || resolved.hostname.length === 0) {
        return null;
      }
      return resolved.href;
    } catch {
      return null;
    }
  }
  return sanitizeHttpsUrl(trimmed);
}

function parseOptionalNonNegativeInt(...values: unknown[]): number | null {
  for (const raw of values) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.round(raw);
    }
  }
  return null;
}

function extractCc0CatalogArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (!raw || typeof raw !== 'object') {
    return [];
  }
  const envelope = raw as Record<string, unknown>;
  if (Array.isArray(envelope.models)) return envelope.models;
  if (Array.isArray(envelope.items)) return envelope.items;
  if (Array.isArray(envelope.results)) return envelope.results;
  return [];
}

function isAutomotiveCategory(normalizedCategory: string): boolean {
  if (!normalizedCategory) {
    return false;
  }
  if (
    normalizedCategory.includes('vehicle') ||
    normalizedCategory.includes('transport') ||
    normalizedCategory.includes('automotive')
  ) {
    return true;
  }
  if (
    normalizedCategory.includes('car') &&
    !CC0_NON_VEHICLE_CAR_WORD_RE.test(normalizedCategory)
  ) {
    return true;
  }
  return false;
}

/**
 * Parses and sanitizes the public CC0 car catalog JSON payload, supporting
 * either an array root or `{ models | items | results }` envelopes, and
 * filtering strictly to vehicle/car entries with valid `https:` `.GLB` links.
 */
export function parseCc0CarCatalog(raw: unknown): Cc0CarModelResult[] {
  const rawItems = extractCc0CatalogArray(raw);
  if (rawItems.length === 0) {
    return [];
  }

  const seenIds = new Set<string>();
  const results: Cc0CarModelResult[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const entry = item as Record<string, unknown>;

    const glbUrl =
      sanitizeHttpsUrl(entry.glbUrl) ?? sanitizeHttpsUrl(entry.glb_url);
    if (!glbUrl) {
      continue;
    }

    const name = cleanOptionalString(entry.name);
    if (!name) {
      continue;
    }

    const rawCategory = cleanOptionalString(entry.category) ?? '';
    const normalizedCategory = rawCategory.toLowerCase();
    if (
      !isAutomotiveCategory(normalizedCategory) &&
      !CC0_AUTOMOTIVE_NAME_RE.test(name)
    ) {
      continue;
    }

    const id =
      cleanOptionalString(entry.id) ??
      (typeof entry.id === 'number' && Number.isFinite(entry.id)
        ? String(entry.id)
        : undefined) ??
      cleanOptionalString(entry.slug) ??
      glbUrl;
    if (seenIds.has(id)) {
      continue;
    }

    const pageUrl =
      sanitizeHttpsUrl(entry.url) ??
      sanitizeHttpsUrl(entry.pageUrl) ??
      sanitizeHttpsUrl(entry.page) ??
      glbUrl;

    const thumbnailUrl =
      sanitizeCc0ThumbnailUrl(entry.imageUrl) ??
      sanitizeCc0ThumbnailUrl(entry.frontImageUrl) ??
      sanitizeCc0ThumbnailUrl(entry.previewImageUrl) ??
      sanitizeCc0ThumbnailUrl(entry.image) ??
      sanitizeCc0ThumbnailUrl(entry.frontImage) ??
      null;

    const triangles = parseOptionalNonNegativeInt(
      entry.triangles,
      entry.triangleCount,
    );
    const sizeBytes = parseOptionalNonNegativeInt(
      entry.glbBytes,
      entry.sizeBytes,
      entry.fileSize,
    );
    const license = cleanOptionalString(entry.license) ?? 'CC0 1.0';

    seenIds.add(id);
    results.push({
      id,
      name,
      category: rawCategory || 'Vehicles',
      glbUrl,
      pageUrl,
      thumbnailUrl,
      triangles,
      sizeBytes,
      license,
    });
  }

  return results;
}

function tokenizeCc0Query(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function rankCc0CarModels(
  catalog: Cc0CarModelResult[],
  query: string,
): Cc0CarModelResult[] {
  const tokens = tokenizeCc0Query(query);
  if (tokens.length === 0) {
    return catalog.slice(0, CC0_MAX_RESULTS);
  }

  const trimmedLower = query.trim().toLowerCase();
  const normalizedPhrase = tokens.join(' ');
  const scored: { item: Cc0CarModelResult; score: number; index: number }[] =
    [];

  for (let index = 0; index < catalog.length; index++) {
    const item = catalog[index];
    const nameLower = item.name.toLowerCase();
    const categoryLower = item.category.toLowerCase();
    const haystack = `${nameLower} ${categoryLower}`;
    const normalizedName = nameLower.replace(/[^a-z0-9]+/g, ' ').trim();
    const normalizedHaystack = haystack.replace(/[^a-z0-9]+/g, ' ').trim();

    let matchedTokenCount = 0;
    let nameTokenCount = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) {
        matchedTokenCount++;
        if (nameLower.includes(token)) {
          nameTokenCount++;
        }
      }
    }

    if (matchedTokenCount === 0) {
      continue;
    }

    let score = 0;
    if (normalizedName === normalizedPhrase) {
      score += 1000;
    }
    if (
      normalizedName.includes(normalizedPhrase) ||
      (trimmedLower.length > 0 && nameLower.includes(trimmedLower))
    ) {
      score += 500;
    } else if (
      normalizedHaystack.includes(normalizedPhrase) ||
      (trimmedLower.length > 0 && haystack.includes(trimmedLower))
    ) {
      score += 300;
    }

    if (nameTokenCount === tokens.length) {
      score += 200;
    } else if (matchedTokenCount === tokens.length) {
      score += 120;
    }

    score += nameTokenCount * 20;
    score += matchedTokenCount * 10;
    score += (matchedTokenCount / tokens.length) * 15;

    scored.push({ item, score, index });
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, CC0_MAX_RESULTS).map((entry) => entry.item);
}

/**
 * Searches the public CC0 1.0 remote car catalog JSON with 12s timeout and
 * success-only in-memory caching.
 */
export async function searchCc0CarModels(
  query: string,
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
  forceRefresh = false,
): Promise<Cc0CarModelResult[]> {
  if (!forceRefresh && cachedCc0Catalog !== null) {
    return rankCc0CarModels(cachedCc0Catalog, query);
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('Network search is unavailable in this environment.');
  }

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => controller.abort(), CC0_CATALOG_TIMEOUT_MS)
      : null;

  let response: Response;
  try {
    response = await fetchImpl(
      CC0_CATALOG_JSON_URL,
      controller ? { signal: controller.signal } : undefined,
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Free CC0 car catalog request timed out. Please try again.');
    }
    throw new Error(
      'Unable to reach the Free CC0 car catalog right now. Check your internet connection or upload a local .GLB file.',
    );
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }

  if (!response || !response.ok) {
    const status = response ? response.status : 'unknown';
    throw new Error(
      `Failed to load the Free CC0 car catalog (HTTP ${status}).`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Received an invalid response from the Free CC0 car catalog.');
  }

  const parsed = parseCc0CarCatalog(payload);
  cachedCc0Catalog = parsed;
  return rankCc0CarModels(parsed, query);
}

/**
 * Fetches and glTF-2.0-validates a remote `https://` `.GLB` file with
 * `Content-Length` guard and a 20s timeout.
 */
export async function fetchRemoteGlbBuffer(
  rawUrl: string,
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
): Promise<ArrayBuffer> {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error('Please enter an https:// .GLB URL.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL. Please enter a valid https:// .GLB URL.');
  }

  if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname.length === 0) {
    throw new Error('Only secure https:// .GLB URLs are supported.');
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('Network fetch is unavailable in this environment.');
  }

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => controller.abort(), REMOTE_GLB_TIMEOUT_MS)
      : null;

  try {
    let response: Response;
    try {
      response = await fetchImpl(
        parsedUrl.href,
        controller ? { signal: controller.signal } : undefined,
      );
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(
          'Remote .GLB download timed out after 20 seconds. Use direct Download .GLB and drag & drop it into Section 2.',
        );
      }
      throw new Error(
        'Direct browser fetch was blocked by CORS or a network error. Use "Download .GLB" directly, then drag & drop the file into Section 2.',
      );
    }

    if (!response || !response.ok) {
      const status = response ? response.status : 'unknown';
      throw new Error(
        `Failed to fetch remote .GLB (HTTP ${status}). Try downloading the .GLB directly and dragging it into Section 2.`,
      );
    }

    const contentLengthHeader =
      typeof response.headers?.get === 'function'
        ? response.headers.get('content-length')
        : null;
    if (contentLengthHeader !== null && contentLengthHeader.trim() !== '') {
      const declaredBytes = Number(contentLengthHeader.trim());
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_GLB_BYTES) {
        const maxMb = Math.round(MAX_GLB_BYTES / (1024 * 1024));
        throw new Error(
          `Remote .GLB exceeds the ${maxMb} MB offline limit (${(
            declaredBytes /
            (1024 * 1024)
          ).toFixed(1)} MB).`,
        );
      }
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(
          'Remote .GLB download timed out after 20 seconds. Use direct Download .GLB and drag & drop it into Section 2.',
        );
      }
      throw new Error(
        'Failed reading remote .GLB stream (CORS or network interruption). Download the .GLB directly and drag & drop it into Section 2.',
      );
    }

    const validation = validateGlbBuffer(buffer);
    if (!validation.valid) {
      throw new Error(
        validation.error ?? 'Remote file is not a valid glTF 2.0 .GLB model.',
      );
    }

    return buffer;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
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
