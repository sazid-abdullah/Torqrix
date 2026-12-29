import type { NormalizedAnchor, VehicleDimensions } from '../types/vehicle';

export const TORQRIX_MODELS_DB_NAME = 'torqrix_models_db';
export const TORQRIX_MODELS_DB_VERSION = 1;
export const TORQRIX_MODELS_STORE = 'models';
export const MAX_GLB_BYTES = 25 * 1024 * 1024;
export const SKETCHFAB_UID_RE = /^[a-f0-9]{16,64}$/i;

const GLB_MAGIC_LE = 0x46546c67; // "glTF" in little-endian
const GLB_VERSION_2 = 2;
const SKETCHFAB_SEARCH_ENDPOINT = 'https://api.sketchfab.com/v3/search';
const SKETCHFAB_TIMEOUT_MS = 12_000;
const HTTPS_PREFIX_RE = /^https:\/\//i;

export interface GlbValidationResult {
  valid: boolean;
  error?: string;
}

export interface BoundingBoxTuple {
  min: [number, number, number];
  max: [number, number, number];
}

export interface NormalizationTransform {
  scale: number;
  offset: [number, number, number];
  autoYawRad: number;
  totalYawRad: number;
}

export interface SketchfabCarResult {
  uid: string;
  name: string;
  author: string;
  thumbnailUrl: string | null;
  viewerUrl: string;
  embedUrl: string;
  vertexCount: number | null;
  licenseLabel: string;
}

const KNOWN_MESH_KEYS = new Set<string>([
  'ext_hood',
  'ext_front_bumper',
  'ext_rear_bumper',
  'ext_grille',
  'ext_headlights',
  'ext_taillights',
  'ext_windshield',
  'ext_roof_sunroof',
  'ext_door_fl',
  'ext_door_fr',
  'ext_door_rl',
  'ext_door_rr',
  'ext_side_mirrors',
  'wheel_fl',
  'wheel_fr',
  'wheel_rl',
  'wheel_rr',
  'ext_brakes',
  'ext_exhaust',
  'int_steering_wheel',
  'int_instrument_cluster',
  'int_infotainment',
  'int_climate_panel',
  'int_gear_shifter',
  'int_seat_driver',
  'int_seat_passenger',
  'int_seat_rear',
  'int_pedals',
  'int_cabin_air_filter',
  'mech_engine_block',
  'mech_battery_12v',
  'mech_radiator',
  'mech_alternator',
  'mech_air_intake',
  'mech_transmission',
  'mech_suspension_struts',
  'mech_fuel_tank',
  'mech_catalytic_converter',
]);

const memoryModels = new Map<string, ArrayBuffer>();

function normalizeZero(value: number): number {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
}

function clampAxis(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, value));
  return normalizeZero(clamped);
}

export function validateGlbBuffer(
  buffer: ArrayBuffer,
  fileName?: string,
): GlbValidationResult {
  if (typeof fileName === 'string' && fileName.trim().length > 0) {
    if (!/\.glb$/i.test(fileName.trim())) {
      return {
        valid: false,
        error: 'Only binary .GLB (glTF 2.0) files are supported.',
      };
    }
  }

  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
    return {
      valid: false,
      error: 'The selected .GLB file is empty.',
    };
  }

  if (buffer.byteLength > MAX_GLB_BYTES) {
    return {
      valid: false,
      error: 'Model file exceeds the 25 MB offline .GLB limit.',
    };
  }

  if (buffer.byteLength < 12) {
    return {
      valid: false,
      error: 'File is too short to be a valid binary glTF (.GLB) header.',
    };
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC_LE) {
    return {
      valid: false,
      error: 'Invalid .GLB file: missing binary glTF magic header.',
    };
  }

  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION_2) {
    return {
      valid: false,
      error: `Unsupported glTF version (${version}). Please upload a glTF 2.0 .GLB file.`,
    };
  }

  return { valid: true };
}

/**
 * Computes a single-group Three.js transform (T * R_y * S) that scales the model's
 * longest horizontal span to `dimensions.lengthM`, aligns length along `+Z`
 * (auto-rotating +90° when X-span > Z-span * 1.15), centers X/Z on `0`,
 * and rests `minY` flush on `y = 0`.
 */
export function computeNormalizationTransform(
  bounds: BoundingBoxTuple,
  dimensions: VehicleDimensions,
  extraYawDeg = 0,
): NormalizationTransform {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const extraYawRad = Number.isFinite(extraYawDeg)
    ? (extraYawDeg * Math.PI) / 180
    : 0;

  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(minZ) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    !Number.isFinite(maxZ)
  ) {
    return {
      scale: 1,
      offset: [0, 0, 0],
      autoYawRad: 0,
      totalYawRad: normalizeZero(extraYawRad),
    };
  }

  const sizeX = Math.max(0, maxX - minX);
  const sizeY = Math.max(0, maxY - minY);
  const sizeZ = Math.max(0, maxZ - minZ);
  const longestHorizontal = Math.max(sizeX, sizeZ);
  const fallbackSpan = longestHorizontal > 1e-6 ? longestHorizontal : sizeY;

  if (fallbackSpan <= 1e-6) {
    return {
      scale: 1,
      offset: [0, 0, 0],
      autoYawRad: 0,
      totalYawRad: normalizeZero(extraYawRad),
    };
  }

  const targetLength =
    Number.isFinite(dimensions.lengthM) && dimensions.lengthM > 0
      ? dimensions.lengthM
      : 4.6;
  const scale = targetLength / fallbackSpan;
  const autoYawRad = sizeX > sizeZ * 1.15 ? Math.PI / 2 : 0;
  const totalYawRad = autoYawRad + extraYawRad;

  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  const scaledCx = centerX * scale;
  const scaledCz = centerZ * scale;

  // Rotate scaled center by Three.js Y-rotation matrix so T * R_y * S places center at (0, _, 0)
  const cosY = Math.cos(totalYawRad);
  const sinY = Math.sin(totalYawRad);
  const rotatedCx = scaledCx * cosY + scaledCz * sinY;
  const rotatedCz = -scaledCx * sinY + scaledCz * cosY;

  const offset: [number, number, number] = [
    normalizeZero(-rotatedCx),
    normalizeZero(-minY * scale),
    normalizeZero(-rotatedCz),
  ];

  return {
    scale,
    offset,
    autoYawRad: normalizeZero(autoYawRad),
    totalYawRad: normalizeZero(totalYawRad),
  };
}

/**
 * Inverse of `anchorToWorld`, strictly clamped to the normalized vehicle bounding box:
 * x in [-1, 1], y in [0, 1], z in [-1, 1].
 */
export function worldToNormalizedAnchor(
  worldPoint: [number, number, number],
  dimensions: VehicleDimensions,
): NormalizedAnchor {
  const halfW =
    Number.isFinite(dimensions.widthM) && dimensions.widthM > 0
      ? dimensions.widthM / 2
      : 1;
  const height =
    Number.isFinite(dimensions.heightM) && dimensions.heightM > 0
      ? dimensions.heightM
      : 1;
  const halfL =
    Number.isFinite(dimensions.lengthM) && dimensions.lengthM > 0
      ? dimensions.lengthM / 2
      : 1;

  return [
    clampAxis(worldPoint[0] / halfW, -1, 1, 0),
    clampAxis(worldPoint[1] / height, 0, 1, 0),
    clampAxis(worldPoint[2] / halfL, -1, 1, 0),
  ];
}

function detectCornerSuffix(normalized: string): 'fl' | 'fr' | 'rl' | 'rr' | null {
  if (/(^|[_\s-])(fl|lf)($|[_\s-\d])/.test(normalized)) return 'fl';
  if (/(^|[_\s-])(fr|rf)($|[_\s-\d])/.test(normalized)) return 'fr';
  if (/(^|[_\s-])(rl|lr)($|[_\s-\d])/.test(normalized)) return 'rl';
  if (/(^|[_\s-])(rr)($|[_\s-\d])/.test(normalized)) return 'rr';

  const isFront = /\bfront\b|front_|_front/.test(normalized);
  const isRear = /\b(rear|back)\b|(rear|back)_|_(rear|back)/.test(normalized);
  const isLeft = /\bleft\b|left_|_left|(^|_)l($|_|\d)/.test(normalized);
  const isRight = /\bright\b|right_|_right|(^|_)r($|_|\d)/.test(normalized);

  if (isFront && isLeft) return 'fl';
  if (isFront && isRight) return 'fr';
  if (isRear && isLeft) return 'rl';
  if (isRear && isRight) return 'rr';
  return null;
}

/**
 * Opportunistically maps common automotive mesh names from Sketchfab / Blender / CAD
 * `.GLB` files onto Torqrix semantic `meshKey` values. Returns `null` for generic names.
 */
export function matchMeshNameToPartKey(meshName: string): string | null {
  if (typeof meshName !== 'string') {
    return null;
  }
  const trimmed = meshName.trim();
  if (!trimmed) {
    return null;
  }

  // Split camelCase and normalize separators into underscores
  const normalized = trimmed
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!normalized) {
    return null;
  }

  if (KNOWN_MESH_KEYS.has(normalized)) {
    return normalized;
  }

  // Mechanical / powertrain
  if (/catalytic|cat_conv/.test(normalized)) return 'mech_catalytic_converter';
  if (/fuel_tank|gas_tank|petrol_tank/.test(normalized)) return 'mech_fuel_tank';
  if (/alternator/.test(normalized)) return 'mech_alternator';
  if (/radiator|coolant/.test(normalized)) return 'mech_radiator';
  if (/battery/.test(normalized)) return 'mech_battery_12v';
  if (/cabin_air|cabin_filter|pollen_filter/.test(normalized)) return 'int_cabin_air_filter';
  if (/air_intake|air_filter|airbox|intake_manifold/.test(normalized)) return 'mech_air_intake';
  if (/transmission|gearbox|transaxle/.test(normalized)) return 'mech_transmission';
  if (/suspension|strut|shock_absorber|coilover|spring_strut/.test(normalized)) {
    return 'mech_suspension_struts';
  }
  if (/(^|_)engine($|_)|cylinder_head|valve_cover|engine_block/.test(normalized)) {
    return 'mech_engine_block';
  }

  // Interior (check steering BEFORE generic wheel!)
  if (/steering/.test(normalized)) return 'int_steering_wheel';
  if (/instrument_cluster|speedometer|tachometer|gauge_cluster|odometer/.test(normalized)) {
    return 'int_instrument_cluster';
  }
  if (/infotainment|head_unit|nav_screen|multimedia|touchscreen|radio_screen/.test(normalized)) {
    return 'int_infotainment';
  }
  if (/climate|hvac|ac_vent|air_vent/.test(normalized)) return 'int_climate_panel';
  if (/shifter|gear_knob|gear_lever|gear_stick|center_console/.test(normalized)) {
    return 'int_gear_shifter';
  }
  if (/pedal/.test(normalized)) return 'int_pedals';
  if (/seat/.test(normalized)) {
    if (/rear|back|bench/.test(normalized)) return 'int_seat_rear';
    if (/passenger|right|(^|_)fr($|_)|(^|_)rf($|_)/.test(normalized)) {
      return 'int_seat_passenger';
    }
    return 'int_seat_driver';
  }

  // Exterior body, lighting, glass, wheels, brakes, exhaust
  if (/hood|bonnet/.test(normalized)) return 'ext_hood';
  if (/bumper/.test(normalized)) {
    if (/rear|back|(^|_)r($|_)/.test(normalized)) return 'ext_rear_bumper';
    return 'ext_front_bumper';
  }
  if (/grille|grill/.test(normalized)) return 'ext_grille';
  if (/headlight|headlamp|front_light|front_lamp/.test(normalized)) return 'ext_headlights';
  if (/taillight|tail_light|taillamp|rear_light|rear_lamp|brake_light/.test(normalized)) {
    return 'ext_taillights';
  }
  if (/windshield|windscreen|front_glass|wiper/.test(normalized)) return 'ext_windshield';
  if (/sunroof|moonroof|(^|_)roof($|_)/.test(normalized)) return 'ext_roof_sunroof';
  if (/mirror/.test(normalized)) return 'ext_side_mirrors';
  if (/exhaust|muffler|tailpipe|silencer/.test(normalized)) return 'ext_exhaust';
  if (/brake|caliper|rotor|disc_brake/.test(normalized)) return 'ext_brakes';

  if (/door/.test(normalized)) {
    const corner = detectCornerSuffix(normalized);
    if (corner) return `ext_door_${corner}`;
    if (/passenger|right/.test(normalized)) return 'ext_door_fr';
    if (/rear|back/.test(normalized)) return 'ext_door_rl';
    return 'ext_door_fl';
  }

  if (/wheel|tire|tyre|rim/.test(normalized)) {
    const corner = detectCornerSuffix(normalized);
    if (corner) return `wheel_${corner}`;
    if (/rear|back/.test(normalized)) {
      return /right/.test(normalized) ? 'wheel_rr' : 'wheel_rl';
    }
    if (/right/.test(normalized)) return 'wheel_fr';
    return 'wheel_fl';
  }

  return null;
}

function hasIndexedDb(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
  } catch {
    return false;
  }
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; message?: string };
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    (typeof err.message === 'string' && /quota/i.test(err.message))
  );
}

function openModelsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      const request = globalThis.indexedDB.open(
        TORQRIX_MODELS_DB_NAME,
        TORQRIX_MODELS_DB_VERSION,
      );
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(TORQRIX_MODELS_STORE)) {
          db.createObjectStore(TORQRIX_MODELS_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Failed to open 3D model storage database.'));
    } catch (error) {
      reject(error);
    }
  });
}

async function idbPutModel(vehicleId: string, buffer: ArrayBuffer): Promise<void> {
  const db = await openModelsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_MODELS_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_MODELS_STORE);
      store.put(buffer, vehicleId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error('Failed to store .GLB model.');
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error('Model storage transaction aborted.');
        db.close();
        reject(err);
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbGetModel(vehicleId: string): Promise<ArrayBuffer | null> {
  const db = await openModelsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_MODELS_STORE, 'readonly');
      const store = tx.objectStore(TORQRIX_MODELS_STORE);
      const req = store.get(vehicleId);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof ArrayBuffer) {
          resolve(val.slice(0));
        } else if (ArrayBuffer.isView(val)) {
          const view = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
          resolve(view.slice().buffer);
        } else {
          resolve(null);
        }
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to load cached .GLB model.'));
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbDeleteModel(vehicleId: string): Promise<void> {
  const db = await openModelsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_MODELS_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_MODELS_STORE);
      store.delete(vehicleId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error('Failed to delete cached .GLB model.');
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error('Model delete aborted.');
        db.close();
        reject(err);
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

export async function saveVehicleModel(
  vehicleId: string,
  buffer: ArrayBuffer,
): Promise<void> {
  const cleanId = vehicleId.trim();
  if (!cleanId) {
    throw new Error('Vehicle ID is required to cache a custom 3D model.');
  }

  const validation = validateGlbBuffer(buffer);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Invalid .GLB model file.');
  }

  const copy = buffer.slice(0);
  if (hasIndexedDb()) {
    try {
      await idbPutModel(cleanId, copy);
      return;
    } catch (error) {
      if (isQuotaError(error)) {
        throw new Error(
          'Browser storage quota exceeded while saving .GLB model. Try a smaller file or remove old models.',
        );
      }
      // Fall through to in-memory map if IndexedDB is blocked in restricted contexts
    }
  }

  memoryModels.set(cleanId, copy);
}

export async function loadVehicleModel(vehicleId: string): Promise<ArrayBuffer | null> {
  const cleanId = vehicleId.trim();
  if (!cleanId) {
    return null;
  }

  if (hasIndexedDb()) {
    try {
      const fromIdb = await idbGetModel(cleanId);
      if (fromIdb) {
        return fromIdb;
      }
    } catch {
      // Fall through to in-memory fallback
    }
  }

  const cached = memoryModels.get(cleanId);
  return cached ? cached.slice(0) : null;
}

export async function deleteVehicleModel(vehicleId: string): Promise<void> {
  const cleanId = vehicleId.trim();
  if (!cleanId) {
    return;
  }
  memoryModels.delete(cleanId);

  if (hasIndexedDb()) {
    try {
      await idbDeleteModel(cleanId);
    } catch {
      // Ignore IDB cleanup failures in restricted contexts
    }
  }
}

export function clearMemoryModels(): void {
  memoryModels.clear();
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

export function buildSketchfabEmbedUrl(
  uid: string,
  theme: 'dark' | 'light' = 'dark',
): string | null {
  const trimmed = uid.trim();
  if (!SKETCHFAB_UID_RE.test(trimmed)) {
    return null;
  }
  const uiTheme = theme === 'light' ? 'default' : 'dark';
  return `https://sketchfab.com/models/${trimmed}/embed?autostart=1&ui_theme=${uiTheme}&ui_infos=0&ui_watermark_link=0`;
}

function pickThumbnailUrl(rawThumbnails: unknown): string | null {
  if (!rawThumbnails || typeof rawThumbnails !== 'object') {
    return null;
  }
  const images = (rawThumbnails as { images?: unknown }).images;
  if (!Array.isArray(images)) {
    return null;
  }

  const candidates: { url: string; width: number }[] = [];
  for (const img of images) {
    if (!img || typeof img !== 'object') continue;
    const rec = img as Record<string, unknown>;
    const safeUrl = sanitizeHttpsUrl(rec.url);
    if (!safeUrl) continue;
    const width =
      typeof rec.width === 'number' && Number.isFinite(rec.width) ? rec.width : 0;
    candidates.push({ url: safeUrl, width });
  }

  if (candidates.length === 0) {
    return null;
  }

  // Prefer a crisp medium thumbnail around 400-800px wide
  const sorted = [...candidates].sort((a, b) => a.width - b.width);
  const medium = sorted.find((c) => c.width >= 360 && c.width <= 900);
  return (medium ?? sorted[sorted.length - 1]).url;
}

export async function searchSketchfabCars(
  query: string,
  fetchImpl: typeof globalThis.fetch | undefined = globalThis.fetch,
): Promise<SketchfabCarResult[]> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return [];
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('Network search is unavailable in this environment.');
  }

  const url = `${SKETCHFAB_SEARCH_ENDPOINT}?type=models&q=${encodeURIComponent(
    trimmedQuery,
  )}&downloadable=true&count=8`;

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => controller.abort(), SKETCHFAB_TIMEOUT_MS)
      : null;

  let response: Response;
  try {
    response = await fetchImpl(
      url,
      controller ? { signal: controller.signal } : undefined,
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Sketchfab search timed out. Please try again.');
    }
    throw new Error(
      'Unable to reach Sketchfab right now. Check your internet connection or upload a local .GLB file.',
    );
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error('Sketchfab rate limit reached. Wait a moment and try again.');
    }
    throw new Error(`Sketchfab search failed (HTTP ${response.status}).`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Received an invalid response from Sketchfab.');
  }

  if (!payload || typeof payload !== 'object') {
    return [];
  }
  const rawResults = (payload as { results?: unknown }).results;
  if (!Array.isArray(rawResults)) {
    return [];
  }

  const results: SketchfabCarResult[] = [];
  for (const item of rawResults) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;

    const rawUid = typeof rec.uid === 'string' ? rec.uid.trim() : '';
    if (!SKETCHFAB_UID_RE.test(rawUid)) {
      continue;
    }

    const viewerUrl = sanitizeHttpsUrl(rec.viewerUrl);
    if (!viewerUrl) {
      continue;
    }

    const embedUrl = buildSketchfabEmbedUrl(rawUid, 'dark');
    if (!embedUrl) {
      continue;
    }

    const name =
      typeof rec.name === 'string' && rec.name.trim().length > 0
        ? rec.name.trim()
        : 'Untitled 3D Car';

    const userObj =
      rec.user && typeof rec.user === 'object'
        ? (rec.user as Record<string, unknown>)
        : null;
    const author =
      (typeof userObj?.displayName === 'string' && userObj.displayName.trim()) ||
      (typeof userObj?.username === 'string' && userObj.username.trim()) ||
      'Sketchfab Creator';

    const licenseObj =
      rec.license && typeof rec.license === 'object'
        ? (rec.license as Record<string, unknown>)
        : null;
    const licenseLabel =
      (typeof licenseObj?.label === 'string' && licenseObj.label.trim()) ||
      'Sketchfab License';

    const vertexCount =
      typeof rec.vertexCount === 'number' &&
      Number.isFinite(rec.vertexCount) &&
      rec.vertexCount >= 0
        ? Math.round(rec.vertexCount)
        : null;

    results.push({
      uid: rawUid,
      name,
      author,
      thumbnailUrl: pickThumbnailUrl(rec.thumbnails),
      viewerUrl,
      embedUrl,
      vertexCount,
      licenseLabel,
    });
  }

  return results;
}
