import { evaluatePartHealth } from './carResolver';
import {
  parsePersistedGarageState,
  type PersistedGarageState,
} from './storage';
import type { Vehicle } from '../types/vehicle';

export const MAX_BACKUP_IMPORT_BYTES = 10 * 1024 * 1024;

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTE_LENGTH = 16;
const IV_BYTE_LENGTH = 12;

export interface VehicleHealthSummary {
  totalParts: number;
  overdueCount: number;
  dueSoonCount: number;
  attentionCount: number;
  repairingCount: number;
  replacedCount: number;
  stockCount: number;
  totalServiceRecords: number;
  spendByCurrency: { BDT: number; USD: number };
  lastServiceDate: string | null;
}

export interface PlainBackupEnvelope {
  version: 1;
  encrypted: false;
  format: 'torqrix-garage-backup';
  exportedAt: string;
  data: PersistedGarageState;
}

export interface EncryptedBackupEnvelope {
  version: 1;
  encrypted: true;
  format: 'torqrix-encrypted-backup';
  exportedAt: string;
  salt: number[];
  iv: number[];
  data: number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isByteArray(value: unknown, minLength: number): value is number[] {
  if (!Array.isArray(value) || value.length < minLength) {
    return false;
  }
  return value.every(
    (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255,
  );
}

function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function summarizeVehicleHealth(
  vehicle: Vehicle,
  nowIso?: string,
): VehicleHealthSummary {
  let overdueCount = 0;
  let dueSoonCount = 0;
  let attentionCount = 0;
  let repairingCount = 0;
  let replacedCount = 0;
  let stockCount = 0;
  let totalServiceRecords = 0;
  let spendBdt = 0;
  let spendUsd = 0;
  let latestServiceMs: number | null = null;
  let lastServiceDate: string | null = null;

  for (const part of vehicle.parts) {
    const health = evaluatePartHealth(part, vehicle.odometerKm, nowIso);
    if (health.isOverdue) {
      overdueCount += 1;
    }
    if (health.isDueSoon) {
      dueSoonCount += 1;
    }

    if (health.effectiveStatus === 'attention') {
      attentionCount += 1;
    } else if (health.effectiveStatus === 'repairing') {
      repairingCount += 1;
    } else if (health.effectiveStatus === 'replaced') {
      replacedCount += 1;
    } else {
      stockCount += 1;
    }

    for (const record of part.serviceHistory) {
      totalServiceRecords += 1;
      if (typeof record.cost === 'number' && Number.isFinite(record.cost) && record.cost > 0) {
        if (record.currency === 'USD') {
          spendUsd += record.cost;
        } else {
          spendBdt += record.cost;
        }
      }
      const parsedMs = Date.parse(record.date);
      if (Number.isFinite(parsedMs) && (latestServiceMs === null || parsedMs > latestServiceMs)) {
        latestServiceMs = parsedMs;
        lastServiceDate = record.date;
      }
    }
  }

  return {
    totalParts: vehicle.parts.length,
    overdueCount,
    dueSoonCount,
    attentionCount,
    repairingCount,
    replacedCount,
    stockCount,
    totalServiceRecords,
    spendByCurrency: {
      BDT: roundMoney(spendBdt),
      USD: roundMoney(spendUsd),
    },
    lastServiceDate,
  };
}

export function exportBackupPayload(
  state: PersistedGarageState,
): PlainBackupEnvelope {
  const sanitized = parsePersistedGarageState(state);
  return {
    version: 1,
    encrypted: false,
    format: 'torqrix-garage-backup',
    exportedAt: new Date().toISOString(),
    data: sanitized,
  };
}

export function isEncryptedBackupPayload(
  raw: unknown,
): raw is EncryptedBackupEnvelope {
  if (!isRecord(raw) || raw.encrypted !== true) {
    return false;
  }
  return (
    isByteArray(raw.salt, SALT_BYTE_LENGTH) &&
    isByteArray(raw.iv, IV_BYTE_LENGTH) &&
    isByteArray(raw.data, 1)
  );
}

export function parsePlainBackupPayload(raw: unknown): PersistedGarageState {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      throw new Error('Backup file is not valid JSON.');
    }
  }

  if (isEncryptedBackupPayload(candidate)) {
    throw new Error('This backup is password-encrypted. Decrypt it before importing.');
  }

  if (!isRecord(candidate)) {
    throw new Error('Backup file has an invalid structure.');
  }

  const innerData =
    candidate.format === 'torqrix-garage-backup' && isRecord(candidate.data)
      ? candidate.data
      : candidate;

  if (!isRecord(innerData) || !Array.isArray(innerData.vehicles)) {
    throw new Error('Backup file does not contain a valid Torqrix garage payload.');
  }

  const parsed = parsePersistedGarageState(innerData);
  if (parsed.vehicles.length === 0) {
    throw new Error('Backup file contains zero valid vehicles to restore.');
  }

  return parsed;
}

function getWebCrypto(): Crypto {
  if (
    typeof globalThis.crypto === 'undefined' ||
    !globalThis.crypto ||
    !globalThis.crypto.subtle ||
    typeof globalThis.crypto.getRandomValues !== 'function'
  ) {
    throw new Error(
      'WebCrypto encryption is unavailable in this environment (HTTPS or localhost required).',
    );
  }
  return globalThis.crypto;
}

async function deriveAesKey(
  cryptoApi: Crypto,
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    usages,
  );
}

export async function encryptBackupPayload(
  state: PersistedGarageState,
  password: string,
): Promise<EncryptedBackupEnvelope> {
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new Error('A non-empty password is required to encrypt your backup.');
  }

  const cryptoApi = getWebCrypto();
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTE_LENGTH));
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTE_LENGTH));
  cryptoApi.getRandomValues(salt);
  cryptoApi.getRandomValues(iv);

  const key = await deriveAesKey(cryptoApi, password, salt, ['encrypt']);
  const plainEnvelope = exportBackupPayload(state);
  const encoded = new TextEncoder().encode(JSON.stringify(plainEnvelope));

  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded,
  );

  return {
    version: 1,
    encrypted: true,
    format: 'torqrix-encrypted-backup',
    exportedAt: new Date().toISOString(),
    salt: Array.from(salt),
    iv: Array.from(iv),
    data: Array.from(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptBackupPayload(
  payload: unknown,
  password: string,
): Promise<PersistedGarageState> {
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new Error('Enter the backup password to decrypt this file.');
  }

  let candidate: unknown = payload;
  if (typeof payload === 'string') {
    try {
      candidate = JSON.parse(payload);
    } catch {
      throw new Error('Encrypted backup file is not valid JSON.');
    }
  }

  if (!isEncryptedBackupPayload(candidate)) {
    throw new Error('File is not a valid Torqrix encrypted backup.');
  }

  if (
    candidate.salt.length !== SALT_BYTE_LENGTH ||
    candidate.iv.length !== IV_BYTE_LENGTH
  ) {
    throw new Error('Encrypted backup metadata (salt or IV) is corrupted.');
  }

  const cryptoApi = getWebCrypto();
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTE_LENGTH));
  salt.set(candidate.salt);
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTE_LENGTH));
  iv.set(candidate.iv);
  const ciphertext = new Uint8Array(new ArrayBuffer(candidate.data.length));
  ciphertext.set(candidate.data);

  const key = await deriveAesKey(cryptoApi, password, salt, ['decrypt']);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await cryptoApi.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
  } catch {
    throw new Error(
      'Decryption failed. Verify your password and ensure the backup file has not been modified.',
    );
  }

  let parsedJson: unknown;
  try {
    const plaintext = new TextDecoder().decode(decryptedBuffer);
    parsedJson = JSON.parse(plaintext);
  } catch {
    throw new Error('Decrypted backup payload is corrupted JSON.');
  }

  return parsePlainBackupPayload(parsedJson);
}
