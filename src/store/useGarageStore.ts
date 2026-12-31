import { create } from 'zustand';
import { DEFAULT_PART_TEMPLATES } from '../data/defaultParts';
import { createVehicleFromInput, generateSafeId } from '../lib/carResolver';
import { clampBodyProfileParams } from '../lib/npuVisionPipeline';
import {
  loadGarageState,
  parsePersistedGarageState,
  saveGarageState,
  type PersistedGarageState,
} from '../lib/storage';
import type {
  CreateVehicleInput,
  ModelRotationYDeg,
  NewPartServiceRecordInput,
  NormalizedAnchor,
  PartServiceRecord,
  PartStatus,
  Vehicle,
  VehicleBodyProfile,
  VehicleCustomModelMeta,
  VehiclePartPatch,
  VehicleRenderSource,
  ViewMode,
} from '../types/vehicle';

export interface GarageState {
  vehicles: Vehicle[];
  activeVehicleId: string | null;
  viewMode: ViewMode;
  selectedPartId: string | null;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  addVehicle: (input: CreateVehicleInput) => Vehicle;
  setActiveVehicle: (id: string | null) => void;
  updateOdometer: (vehicleId: string, km: number) => void;
  setViewMode: (mode: ViewMode) => void;
  selectPart: (partId: string | null) => void;
  updatePart: (vehicleId: string, partId: string, patch: VehiclePartPatch) => void;
  logPartService: (
    vehicleId: string,
    partId: string,
    record: NewPartServiceRecordInput,
  ) => PartServiceRecord | null;
  setVehicleCustomModel: (
    vehicleId: string,
    meta: VehicleCustomModelMeta | null,
    renderSource?: VehicleRenderSource,
  ) => void;
  setVehicleRenderSource: (vehicleId: string, source: VehicleRenderSource) => void;
  updateVehicleBodyProfile: (
    vehicleId: string,
    profile: VehicleBodyProfile | null,
    paintColor?: string,
  ) => void;
  rotateVehicleCustomModel: (vehicleId: string, deltaDeg?: number) => void;
  updatePartAnchor: (
    vehicleId: string,
    partId: string,
    anchor: NormalizedAnchor,
  ) => void;
  resetPartAnchors: (vehicleId: string) => void;
  replaceGarageState: (next: PersistedGarageState) => void;
  removeVehicle: (id: string) => void;
}

let pendingPersistence: Promise<void> = Promise.resolve();

function buildPersistedSnapshot(state: Pick<
  GarageState,
  'vehicles' | 'activeVehicleId' | 'viewMode' | 'selectedPartId'
>): PersistedGarageState {
  return {
    version: 1,
    vehicles: state.vehicles,
    activeVehicleId: state.activeVehicleId,
    viewMode: state.viewMode,
    selectedPartId: state.selectedPartId,
  };
}

function enqueuePersist(
  state: Pick<GarageState, 'vehicles' | 'activeVehicleId' | 'viewMode' | 'selectedPartId'>,
): void {
  const snapshot = buildPersistedSnapshot(state);
  pendingPersistence = pendingPersistence
    .catch(() => undefined)
    .then(() => saveGarageState(snapshot))
    .catch(() => undefined);
}

export function flushGaragePersistence(): Promise<void> {
  return pendingPersistence;
}

function resolveStatusAfterService(
  currentStatus: PartStatus,
  record: PartServiceRecord,
): PartStatus {
  if (record.resultingStatus) {
    return record.resultingStatus;
  }
  if (record.action === 'replaced') {
    return 'replaced';
  }
  if (currentStatus === 'attention' || currentStatus === 'repairing') {
    return 'stock';
  }
  return currentStatus;
}

function clampAnchorAxis(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, value));
  return clamped === 0 ? 0 : clamped;
}

function normalizeRotationYDeg(deg: number): ModelRotationYDeg {
  const safe = Number.isFinite(deg) ? Math.round(deg / 90) * 90 : 0;
  const mod = ((safe % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) {
    return mod;
  }
  return 0;
}

const HEX_PAINT_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DATA_URL_META_RE = /^data:/i;

function sanitizeOptionalProfileMeta(
  value: string | undefined,
  maxLength: number,
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || DATA_URL_META_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed.slice(0, maxLength);
}

const DEFAULT_ANCHOR_BY_PART_ID = new Map<string, NormalizedAnchor>(
  DEFAULT_PART_TEMPLATES.map((tpl) => [tpl.id, tpl.anchor]),
);

export const useGarageStore = create<GarageState>((set, get) => ({
  vehicles: [],
  activeVehicleId: null,
  viewMode: 'exterior',
  selectedPartId: null,
  hydrated: false,

  hydrate: async () => {
    const loaded = await loadGarageState();
    set((current) => {
      if (current.vehicles.length === 0) {
        return {
          vehicles: loaded.vehicles,
          activeVehicleId: loaded.activeVehicleId,
          viewMode: loaded.viewMode,
          selectedPartId: loaded.selectedPartId,
          hydrated: true,
        };
      }

      const inMemoryById = new Map(current.vehicles.map((v) => [v.id, v]));
      const mergedVehicles: Vehicle[] = [];
      const seenIds = new Set<string>();

      for (const loadedVehicle of loaded.vehicles) {
        mergedVehicles.push(inMemoryById.get(loadedVehicle.id) ?? loadedVehicle);
        seenIds.add(loadedVehicle.id);
      }
      for (const memVehicle of current.vehicles) {
        if (!seenIds.has(memVehicle.id)) {
          mergedVehicles.push(memVehicle);
          seenIds.add(memVehicle.id);
        }
      }

      const activeVehicleId =
        current.activeVehicleId &&
        mergedVehicles.some((v) => v.id === current.activeVehicleId)
          ? current.activeVehicleId
          : loaded.activeVehicleId &&
              mergedVehicles.some((v) => v.id === loaded.activeVehicleId)
            ? loaded.activeVehicleId
            : (mergedVehicles[0]?.id ?? null);

      const activeVehicle =
        mergedVehicles.find((v) => v.id === activeVehicleId) ?? null;
      const selectedPartId =
        activeVehicle &&
        current.selectedPartId &&
        activeVehicle.parts.some((p) => p.id === current.selectedPartId)
          ? current.selectedPartId
          : null;

      const next = {
        vehicles: mergedVehicles,
        activeVehicleId,
        viewMode: current.viewMode,
        selectedPartId,
        hydrated: true,
      };
      enqueuePersist(next);
      return next;
    });
  },

  addVehicle: (input) => {
    const created = createVehicleFromInput(input);
    set((state) => {
      const nextVehicles = [...state.vehicles, created];
      const next = {
        vehicles: nextVehicles,
        activeVehicleId: created.id,
        selectedPartId: null,
      };
      enqueuePersist({
        ...state,
        ...next,
      });
      return next;
    });
    return created;
  },

  setActiveVehicle: (id) => {
    set((state) => {
      if (id !== null && !state.vehicles.some((v) => v.id === id)) {
        return state;
      }
      const next = {
        activeVehicleId: id,
        selectedPartId: null,
      };
      enqueuePersist({
        ...state,
        ...next,
      });
      return next;
    });
  },

  updateOdometer: (vehicleId, km) => {
    if (!Number.isFinite(km) || km < 0) {
      return;
    }
    const sanitizedKm = Math.round(km);
    const nowIso = new Date().toISOString();

    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        changed = true;
        return {
          ...vehicle,
          odometerKm: sanitizedKm,
          updatedAt: nowIso,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  setViewMode: (mode) => {
    set((state) => {
      const next = { viewMode: mode };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  selectPart: (partId) => {
    set((state) => {
      const next = { selectedPartId: partId };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  updatePart: (vehicleId, partId, patch) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        const nextParts = vehicle.parts.map((part) => {
          if (part.id !== partId) {
            return part;
          }
          changed = true;
          const { mechanicCheck: mechanicPatch, vendor: vendorPatch, ...restPatch } = patch;
          return {
            ...part,
            ...restPatch,
            vendor: vendorPatch !== undefined ? { ...vendorPatch } : part.vendor,
            mechanicCheck: mechanicPatch
              ? {
                  ...part.mechanicCheck,
                  ...mechanicPatch,
                }
              : part.mechanicCheck,
          };
        });

        if (!changed) {
          return vehicle;
        }
        return {
          ...vehicle,
          updatedAt: nowIso,
          parts: nextParts,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  logPartService: (vehicleId, partId, recordInput) => {
    const currentState = get();
    const targetVehicle = currentState.vehicles.find((v) => v.id === vehicleId);
    if (!targetVehicle) {
      return null;
    }
    const targetPart = targetVehicle.parts.find((p) => p.id === partId);
    if (!targetPart) {
      return null;
    }

    const nowIso = new Date().toISOString();
    const parsedDate =
      recordInput.date && Number.isFinite(Date.parse(recordInput.date))
        ? new Date(recordInput.date).toISOString()
        : nowIso;
    const safeOdometerKm =
      Number.isFinite(recordInput.odometerKm) && recordInput.odometerKm >= 0
        ? Math.round(recordInput.odometerKm)
        : targetVehicle.odometerKm;

    const record: PartServiceRecord = {
      id:
        recordInput.id && recordInput.id.trim().length > 0
          ? recordInput.id.trim()
          : generateSafeId('srv'),
      date: parsedDate,
      odometerKm: safeOdometerKm,
      action: recordInput.action,
      cost:
        typeof recordInput.cost === 'number' &&
        Number.isFinite(recordInput.cost) &&
        recordInput.cost >= 0
          ? recordInput.cost
          : undefined,
      currency: recordInput.currency ?? targetVehicle.currency,
      vendorName: recordInput.vendorName?.trim() || undefined,
      mechanicName: recordInput.mechanicName?.trim() || undefined,
      workshopName: recordInput.workshopName?.trim() || undefined,
      notes: recordInput.notes?.trim() || undefined,
      resultingStatus: recordInput.resultingStatus,
    };

    set((state) => {
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        const nextParts = vehicle.parts.map((part) => {
          if (part.id !== partId) {
            return part;
          }
          const nextStatus = resolveStatusAfterService(part.status, record);
          const nextVendor = record.vendorName
            ? {
                ...(part.vendor ?? {
                  storeName: record.vendorName,
                  currency: record.currency,
                }),
                storeName: record.vendorName,
                lastPrice: record.cost ?? part.vendor?.lastPrice,
                currency: record.currency,
              }
            : part.vendor;

          return {
            ...part,
            status: nextStatus,
            installedAt: record.action === 'replaced' ? record.date : part.installedAt,
            installedOdometerKm:
              record.action === 'replaced'
                ? record.odometerKm
                : part.installedOdometerKm,
            vendor: nextVendor,
            mechanicCheck: {
              ...part.mechanicCheck,
              lastCheckedAt: record.date,
              lastCheckedOdometerKm: record.odometerKm,
              mechanicName: record.mechanicName ?? part.mechanicCheck.mechanicName,
              workshopName: record.workshopName ?? part.mechanicCheck.workshopName,
              notes: record.notes ?? part.mechanicCheck.notes,
            },
            serviceHistory: [...part.serviceHistory, record],
          };
        });

        return {
          ...vehicle,
          odometerKm: Math.max(vehicle.odometerKm, record.odometerKm),
          updatedAt: nowIso,
          parts: nextParts,
        };
      });

      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });

    return record;
  },

  setVehicleCustomModel: (vehicleId, meta, renderSource) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        changed = true;
        if (meta === null) {
          return {
            ...vehicle,
            customModel: undefined,
            renderSource: renderSource === 'custom' ? 'procedural' : (renderSource ?? 'procedural'),
            updatedAt: nowIso,
          };
        }
        return {
          ...vehicle,
          customModel: {
            ...meta,
            rotationYDeg: normalizeRotationYDeg(meta.rotationYDeg),
          },
          renderSource: renderSource ?? 'custom',
          updatedAt: nowIso,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  setVehicleRenderSource: (vehicleId, source) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        if (source === 'custom' && !vehicle.customModel) {
          return vehicle;
        }
        changed = true;
        return {
          ...vehicle,
          renderSource: source,
          updatedAt: nowIso,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  updateVehicleBodyProfile: (vehicleId, profile, paintColor) => {
    const nowIso = new Date().toISOString();
    const validatedPaint =
      typeof paintColor === 'string' && HEX_PAINT_COLOR_RE.test(paintColor.trim())
        ? paintColor.trim().toUpperCase()
        : undefined;

    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        changed = true;

        let nextBodyProfile: VehicleBodyProfile | undefined;
        if (profile !== null) {
          const clamped = clampBodyProfileParams(profile, vehicle.archetype);
          nextBodyProfile = {
            ...clamped,
            sourcePhotoName: sanitizeOptionalProfileMeta(
              profile.sourcePhotoName,
              160,
            ),
            fittedAt:
              sanitizeOptionalProfileMeta(profile.fittedAt, 64) ?? nowIso,
            backendUsed: sanitizeOptionalProfileMeta(profile.backendUsed, 64),
          };
        }

        return {
          ...vehicle,
          bodyProfile: nextBodyProfile,
          paintColor: validatedPaint ?? vehicle.paintColor,
          renderSource: 'procedural' as VehicleRenderSource,
          updatedAt: nowIso,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  rotateVehicleCustomModel: (vehicleId, deltaDeg = 90) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId || !vehicle.customModel) {
          return vehicle;
        }
        changed = true;
        const nextRotation = normalizeRotationYDeg(
          vehicle.customModel.rotationYDeg + deltaDeg,
        );
        return {
          ...vehicle,
          customModel: {
            ...vehicle.customModel,
            rotationYDeg: nextRotation,
          },
          updatedAt: nowIso,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  updatePartAnchor: (vehicleId, partId, anchor) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        const nextParts = vehicle.parts.map((part) => {
          if (part.id !== partId) {
            return part;
          }
          changed = true;
          const clamped: NormalizedAnchor = [
            clampAnchorAxis(anchor[0], -1, 1, part.anchor[0]),
            clampAnchorAxis(anchor[1], 0, 1, part.anchor[1]),
            clampAnchorAxis(anchor[2], -1, 1, part.anchor[2]),
          ];
          return {
            ...part,
            anchor: clamped,
          };
        });

        if (!changed) {
          return vehicle;
        }
        return {
          ...vehicle,
          updatedAt: nowIso,
          parts: nextParts,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  resetPartAnchors: (vehicleId) => {
    const nowIso = new Date().toISOString();
    set((state) => {
      let changed = false;
      const nextVehicles = state.vehicles.map((vehicle) => {
        if (vehicle.id !== vehicleId) {
          return vehicle;
        }
        changed = true;
        const nextParts = vehicle.parts.map((part) => {
          const defaultAnchor = DEFAULT_ANCHOR_BY_PART_ID.get(part.id);
          if (!defaultAnchor) {
            return part;
          }
          return {
            ...part,
            anchor: [defaultAnchor[0], defaultAnchor[1], defaultAnchor[2]] as NormalizedAnchor,
          };
        });
        return {
          ...vehicle,
          updatedAt: nowIso,
          parts: nextParts,
        };
      });

      if (!changed) {
        return state;
      }
      const next = { vehicles: nextVehicles };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },

  replaceGarageState: (nextState) => {
    const sanitized = parsePersistedGarageState(nextState);
    set(() => {
      const next = {
        vehicles: sanitized.vehicles,
        activeVehicleId: sanitized.activeVehicleId,
        viewMode: sanitized.viewMode,
        selectedPartId: sanitized.selectedPartId,
        hydrated: true,
      };
      enqueuePersist(next);
      return next;
    });
  },

  removeVehicle: (id) => {
    set((state) => {
      const nextVehicles = state.vehicles.filter((v) => v.id !== id);
      if (nextVehicles.length === state.vehicles.length) {
        return state;
      }
      const nextActiveId =
        state.activeVehicleId === id
          ? (nextVehicles[0]?.id ?? null)
          : state.activeVehicleId;
      const next = {
        vehicles: nextVehicles,
        activeVehicleId: nextActiveId,
        selectedPartId: state.activeVehicleId === id ? null : state.selectedPartId,
      };
      enqueuePersist({ ...state, ...next });
      return next;
    });
  },
}));
