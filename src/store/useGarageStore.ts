import { create } from 'zustand';
import { createVehicleFromInput, generateSafeId } from '../lib/carResolver';
import {
  loadGarageState,
  saveGarageState,
  type PersistedGarageState,
} from '../lib/storage';
import type {
  CreateVehicleInput,
  NewPartServiceRecordInput,
  PartServiceRecord,
  PartStatus,
  Vehicle,
  VehiclePartPatch,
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

export const useGarageStore = create<GarageState>((set, get) => ({
  vehicles: [],
  activeVehicleId: null,
  viewMode: 'exterior',
  selectedPartId: null,
  hydrated: false,

  hydrate: async () => {
    const loaded = await loadGarageState();
    set({
      vehicles: loaded.vehicles,
      activeVehicleId: loaded.activeVehicleId,
      viewMode: loaded.viewMode,
      selectedPartId: loaded.selectedPartId,
      hydrated: true,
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
