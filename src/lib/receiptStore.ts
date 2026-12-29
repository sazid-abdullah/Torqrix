import { generateSafeId } from './carResolver';
import type { CurrencyCode, ReceiptPhotoRecord } from '../types/vehicle';

export const TORQRIX_RECEIPTS_DB_NAME = 'torqrix_receipts_db';
export const TORQRIX_RECEIPTS_DB_VERSION = 1;
export const TORQRIX_RECEIPTS_STORE = 'receipts';
export const MAX_RECEIPT_RAW_BYTES = 5 * 1024 * 1024;
export const MAX_RECEIPT_DATA_URL_BYTES = 1_500_000;
export const ALLOWED_RECEIPT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_RECEIPT_MIME_TYPES);
const RECEIPT_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const HTTP_SCHEME_RE = /^https?:\/\//i;
const MAX_COMPRESSED_EDGE_PX = 1280;
const PRIMARY_JPEG_QUALITY = 0.78;
const FALLBACK_JPEG_QUALITY = 0.62;

export interface ReceiptValidationResult {
  valid: boolean;
  error?: string;
}

export interface SaveReceiptPhotoInput {
  id?: string;
  vehicleId: string;
  partId: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes?: number;
  createdAt?: string;
}

export interface CompressedReceiptResult {
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
  fileName: string;
}

const memoryReceipts = new Map<string, ReceiptPhotoRecord>();
let lastReceiptTimestampMs = 0;

function getStringByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length;
}

function estimateBase64DecodedBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const payload = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (payload.length === 0) return 0;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(1, Math.floor((payload.length * 3) / 4) - padding);
}

function nextReceiptTimestampIso(explicitIso?: string): string {
  if (explicitIso && Number.isFinite(Date.parse(explicitIso))) {
    return new Date(explicitIso).toISOString();
  }
  const now = Date.now();
  const nextMs = now > lastReceiptTimestampMs ? now : lastReceiptTimestampMs + 1;
  lastReceiptTimestampMs = nextMs;
  return new Date(nextMs).toISOString();
}

export function sanitizeVendorUrl(raw?: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !HTTP_SCHEME_RE.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.hostname.length === 0
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function formatCurrency(
  amount: number | undefined,
  currency: CurrencyCode,
): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return '—';
  }
  const symbol = currency === 'USD' ? '$' : '৳';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const hasFraction = !Number.isInteger(abs);
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(abs);
  return `${sign}${symbol}${formatted}`;
}

export function validateReceiptMimeAndSize(
  mimeType: string,
  sizeBytes: number,
): ReceiptValidationResult {
  const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  if (!ALLOWED_MIME_SET.has(normalizedMime)) {
    return {
      valid: false,
      error: 'Unsupported image format. Please upload a JPEG, PNG, or WebP photo.',
    };
  }
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return {
      valid: false,
      error: 'Receipt file is empty or unreadable.',
    };
  }
  if (sizeBytes > MAX_RECEIPT_RAW_BYTES) {
    return {
      valid: false,
      error: 'Receipt photo exceeds the 5 MB raw upload limit.',
    };
  }
  return { valid: true };
}

export function validateReceiptDataUrl(dataUrl: string): ReceiptValidationResult {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0) {
    return {
      valid: false,
      error: 'Receipt image data is empty.',
    };
  }
  const match = RECEIPT_DATA_URL_RE.exec(dataUrl);
  if (!match || match[2].trim().length === 0) {
    return {
      valid: false,
      error: 'Receipt data must be a base64-encoded JPEG, PNG, or WebP image.',
    };
  }
  const byteLength = getStringByteLength(dataUrl);
  if (byteLength > MAX_RECEIPT_DATA_URL_BYTES) {
    return {
      valid: false,
      error: 'Compressed receipt exceeds the 1.5 MB offline storage limit.',
    };
  }
  return { valid: true };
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

function openReceiptsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      const request = globalThis.indexedDB.open(
        TORQRIX_RECEIPTS_DB_NAME,
        TORQRIX_RECEIPTS_DB_VERSION,
      );
      request.onupgradeneeded = () => {
        const db = request.result;
        let store: IDBObjectStore;
        if (!db.objectStoreNames.contains(TORQRIX_RECEIPTS_STORE)) {
          store = db.createObjectStore(TORQRIX_RECEIPTS_STORE, { keyPath: 'id' });
        } else {
          store = request.transaction!.objectStore(TORQRIX_RECEIPTS_STORE);
        }
        if (!store.indexNames.contains('by_part')) {
          store.createIndex('by_part', ['vehicleId', 'partId'], { unique: false });
        }
        if (!store.indexNames.contains('by_vehicle')) {
          store.createIndex('by_vehicle', 'vehicleId', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Failed to open receipt storage database.'));
    } catch (error) {
      reject(error);
    }
  });
}

function sortReceiptsNewestFirst(records: ReceiptPhotoRecord[]): ReceiptPhotoRecord[] {
  return [...records].sort((a, b) => {
    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (Number.isFinite(diff) && diff !== 0) {
      return diff;
    }
    return b.id.localeCompare(a.id);
  });
}

function isValidReceiptRecord(value: unknown): value is ReceiptPhotoRecord {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    typeof rec.vehicleId === 'string' &&
    typeof rec.partId === 'string' &&
    typeof rec.fileName === 'string' &&
    typeof rec.mimeType === 'string' &&
    typeof rec.sizeBytes === 'number' &&
    typeof rec.createdAt === 'string' &&
    typeof rec.dataUrl === 'string'
  );
}

async function idbPutReceipt(record: ReceiptPhotoRecord): Promise<void> {
  const db = await openReceiptsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_RECEIPTS_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_RECEIPTS_STORE);
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error('Failed to save receipt photo.');
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error('Receipt save transaction aborted.');
        db.close();
        reject(err);
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbListReceipts(
  vehicleId: string,
  partId: string,
): Promise<ReceiptPhotoRecord[]> {
  const db = await openReceiptsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_RECEIPTS_STORE, 'readonly');
      const store = tx.objectStore(TORQRIX_RECEIPTS_STORE);
      const req =
        typeof IDBKeyRange !== 'undefined' && store.indexNames.contains('by_part')
          ? store.index('by_part').getAll(IDBKeyRange.only([vehicleId, partId]))
          : store.getAll();

      req.onsuccess = () => {
        const rawList = Array.isArray(req.result) ? req.result : [];
        const matched = rawList.filter(
          (item): item is ReceiptPhotoRecord =>
            isValidReceiptRecord(item) &&
            item.vehicleId === vehicleId &&
            item.partId === partId,
        );
        resolve(sortReceiptsNewestFirst(matched));
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to load receipt photos.'));
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbDeleteReceipt(id: string): Promise<void> {
  const db = await openReceiptsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_RECEIPTS_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_RECEIPTS_STORE);
      store.delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error('Failed to delete receipt photo.');
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error('Receipt delete aborted.');
        db.close();
        reject(err);
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

async function idbDeleteReceiptsForVehicle(vehicleId: string): Promise<void> {
  const db = await openReceiptsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(TORQRIX_RECEIPTS_STORE, 'readwrite');
      const store = tx.objectStore(TORQRIX_RECEIPTS_STORE);
      const cursorReq = store.indexNames.contains('by_vehicle')
        ? store.index('by_vehicle').openCursor(IDBKeyRange.only(vehicleId))
        : store.openCursor();

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          return;
        }
        const value = cursor.value as Partial<ReceiptPhotoRecord> | undefined;
        if (value?.vehicleId === vehicleId) {
          cursor.delete();
        }
        cursor.continue();
      };
      cursorReq.onerror = () =>
        reject(cursorReq.error ?? new Error('Failed to clean up vehicle receipts.'));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error('Failed to clean up vehicle receipts.');
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error('Vehicle receipt cleanup aborted.');
        db.close();
        reject(err);
      };
    } catch (error) {
      db.close();
      reject(error);
    }
  });
}

export async function saveReceiptPhoto(
  input: SaveReceiptPhotoInput,
): Promise<ReceiptPhotoRecord> {
  const vehicleId = input.vehicleId.trim();
  const partId = input.partId.trim();
  if (!vehicleId || !partId) {
    throw new Error('Vehicle ID and Part ID are required to save a receipt photo.');
  }

  const normalizedMime = input.mimeType.trim().toLowerCase();
  if (!ALLOWED_MIME_SET.has(normalizedMime)) {
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, or WebP photo.');
  }

  const dataUrlCheck = validateReceiptDataUrl(input.dataUrl);
  if (!dataUrlCheck.valid) {
    throw new Error(dataUrlCheck.error ?? 'Invalid receipt image data.');
  }

  const resolvedSizeBytes =
    typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && input.sizeBytes > 0
      ? Math.round(input.sizeBytes)
      : estimateBase64DecodedBytes(input.dataUrl);

  const rawCheck = validateReceiptMimeAndSize(normalizedMime, resolvedSizeBytes);
  if (!rawCheck.valid) {
    throw new Error(rawCheck.error ?? 'Invalid receipt image metadata.');
  }

  const record: ReceiptPhotoRecord = {
    id: input.id && input.id.trim().length > 0 ? input.id.trim() : generateSafeId('rcp'),
    vehicleId,
    partId,
    fileName: input.fileName.trim() || 'receipt.jpg',
    mimeType: normalizedMime,
    sizeBytes: resolvedSizeBytes,
    createdAt: nextReceiptTimestampIso(input.createdAt),
    dataUrl: input.dataUrl,
  };

  if (hasIndexedDb()) {
    try {
      await idbPutReceipt(record);
      memoryReceipts.delete(record.id);
      return record;
    } catch (error) {
      if (isQuotaError(error)) {
        throw new Error(
          'Offline storage quota exceeded. Delete older receipt photos and try again.',
        );
      }
      // Fall back to in-memory map if IndexedDB is unavailable in restricted contexts
    }
  }

  memoryReceipts.set(record.id, record);
  return record;
}

export async function listReceiptPhotos(
  vehicleId: string,
  partId: string,
): Promise<ReceiptPhotoRecord[]> {
  let idbRecords: ReceiptPhotoRecord[] = [];
  if (hasIndexedDb()) {
    try {
      idbRecords = await idbListReceipts(vehicleId, partId);
    } catch {
      idbRecords = [];
    }
  }

  const merged = new Map<string, ReceiptPhotoRecord>();
  for (const record of idbRecords) {
    merged.set(record.id, record);
  }
  for (const record of memoryReceipts.values()) {
    if (record.vehicleId === vehicleId && record.partId === partId) {
      merged.set(record.id, record);
    }
  }

  return sortReceiptsNewestFirst(Array.from(merged.values()));
}

export async function deleteReceiptPhoto(id: string): Promise<void> {
  memoryReceipts.delete(id);
  if (hasIndexedDb()) {
    try {
      await idbDeleteReceipt(id);
    } catch {
      // Ignore cleanup failures if IDB is unavailable
    }
  }
}

export async function deleteReceiptsForVehicle(vehicleId: string): Promise<void> {
  for (const [id, record] of memoryReceipts.entries()) {
    if (record.vehicleId === vehicleId) {
      memoryReceipts.delete(id);
    }
  }

  if (hasIndexedDb()) {
    try {
      await idbDeleteReceiptsForVehicle(vehicleId);
    } catch {
      // Ignore cleanup failures if IDB is unavailable
    }
  }
}

export function clearMemoryReceipts(): void {
  memoryReceipts.clear();
  lastReceiptTimestampMs = 0;
}

function readFileAsDataUrl(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Unable to read receipt image file.'));
        }
      };
      reader.onerror = () => reject(new Error('Failed to read receipt image file.'));
      reader.readAsDataURL(file);
    });
  }

  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64 = globalThis.btoa(binary);
    return `data:${file.type};base64,${base64}`;
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unable to decode receipt image.'));
    img.src = src;
  });
}

function normalizeOutputFileName(originalName: string, outputMime: string): string {
  const trimmed = originalName.trim() || 'receipt.jpg';
  if (outputMime !== 'image/jpeg') {
    return trimmed;
  }
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx > 0) {
    return `${trimmed.slice(0, dotIdx)}.jpg`;
  }
  return `${trimmed}.jpg`;
}

export async function compressImageFileToDataUrl(
  file: File,
): Promise<CompressedReceiptResult> {
  const rawValidation = validateReceiptMimeAndSize(file.type, file.size);
  if (!rawValidation.valid) {
    throw new Error(rawValidation.error ?? 'Invalid receipt image file.');
  }

  const sourceDataUrl = await readFileAsDataUrl(file);

  const canUseCanvas =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    typeof Image !== 'undefined';

  if (canUseCanvas) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext?.('2d');
    if (ctx) {
      const image = await loadImageElement(sourceDataUrl);
      const naturalW = image.naturalWidth || image.width;
      const naturalH = image.naturalHeight || image.height;
      if (naturalW <= 0 || naturalH <= 0) {
        throw new Error('Receipt image dimensions are invalid.');
      }

      const longestEdge = Math.max(naturalW, naturalH);
      const scale =
        longestEdge > MAX_COMPRESSED_EDGE_PX ? MAX_COMPRESSED_EDGE_PX / longestEdge : 1;
      const targetW = Math.max(1, Math.round(naturalW * scale));
      const targetH = Math.max(1, Math.round(naturalH * scale));

      canvas.width = targetW;
      canvas.height = targetH;

      // White matte fill prevents black transparency artifacts when encoding PNG/WebP to JPEG
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(image, 0, 0, targetW, targetH);

      let compressedUrl = canvas.toDataURL('image/jpeg', PRIMARY_JPEG_QUALITY);
      if (!validateReceiptDataUrl(compressedUrl).valid) {
        compressedUrl = canvas.toDataURL('image/jpeg', FALLBACK_JPEG_QUALITY);
      }

      const finalValidation = validateReceiptDataUrl(compressedUrl);
      if (!finalValidation.valid) {
        throw new Error(
          finalValidation.error ?? 'Receipt image is too large to store offline.',
        );
      }

      return {
        dataUrl: compressedUrl,
        mimeType: 'image/jpeg',
        sizeBytes: estimateBase64DecodedBytes(compressedUrl),
        fileName: normalizeOutputFileName(file.name, 'image/jpeg'),
      };
    }
  }

  const fallbackValidation = validateReceiptDataUrl(sourceDataUrl);
  if (!fallbackValidation.valid) {
    throw new Error(
      fallbackValidation.error ?? 'Receipt image exceeds the offline storage limit.',
    );
  }

  return {
    dataUrl: sourceDataUrl,
    mimeType: file.type.trim().toLowerCase(),
    sizeBytes: file.size,
    fileName: file.name.trim() || 'receipt.jpg',
  };
}
