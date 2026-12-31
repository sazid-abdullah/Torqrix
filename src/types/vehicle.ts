export type BodyArchetype = 'suv' | 'sedan' | 'hatchback' | 'pickup' | 'coupe';

export type ViewMode = 'exterior' | 'interior' | 'xray';

export type PartZone = 'exterior' | 'interior' | 'mechanical';

export type PartStatus = 'stock' | 'replaced' | 'repairing' | 'attention';

export type CurrencyCode = 'BDT' | 'USD';

export type NormalizedAnchor = [number, number, number];

export type ServiceActionType = 'inspected' | 'repaired' | 'replaced' | 'serviced';

export type CustomModelSource = 'glb' | 'sketchfab-embed';

export type ModelRotationYDeg = 0 | 90 | 180 | 270;

export type VehicleRenderSource = 'procedural' | 'custom';

export interface VehicleCustomModelMeta {
  source: CustomModelSource;
  name: string;
  fileName?: string;
  sizeBytes?: number;
  rotationYDeg: ModelRotationYDeg;
  sketchfabUid?: string;
  sketchfabAuthor?: string;
  sketchfabUrl?: string;
  addedAt: string;
}

export interface PartVendor {
  url?: string;
  storeName: string;
  area?: string;
  phone?: string;
  lastPrice?: number;
  currency: CurrencyCode;
}

export interface MechanicCheck {
  lastCheckedAt?: string;
  lastCheckedOdometerKm?: number;
  mechanicName?: string;
  workshopName?: string;
  nextCheckIntervalKm?: number;
  nextCheckIntervalMonths?: number;
  notes?: string;
}

export interface PartServiceRecord {
  id: string;
  date: string;
  odometerKm: number;
  action: ServiceActionType;
  cost?: number;
  currency: CurrencyCode;
  vendorName?: string;
  mechanicName?: string;
  workshopName?: string;
  notes?: string;
  resultingStatus?: PartStatus;
}

export interface VehiclePart {
  id: string;
  name: string;
  category: string;
  zone: PartZone;
  meshKey: string;
  anchor: NormalizedAnchor;
  status: PartStatus;
  partNumber?: string;
  brand?: string;
  installedAt?: string;
  installedOdometerKm?: number;
  vendor?: PartVendor;
  mechanicCheck: MechanicCheck;
  serviceHistory: PartServiceRecord[];
  notes?: string;
}

export interface PartTemplate {
  id: string;
  name: string;
  category: string;
  zone: PartZone;
  meshKey: string;
  anchor: NormalizedAnchor;
  defaultCheckIntervalKm: number;
  defaultCheckIntervalMonths: number;
  description?: string;
}

export interface VehicleDimensions {
  lengthM: number;
  widthM: number;
  heightM: number;
  wheelbaseM: number;
  groundClearanceM: number;
  wheelRadiusM: number;
}

export interface VehicleBodyProfile {
  hoodHeightRatio: number;
  hoodLengthRatio: number;
  roofHeightRatio: number;
  cabinLengthRatio: number;
  windshieldRake: number;
  rearSlope: number;
  fenderFlare: number;
  noseTaper: number;
  groundClearanceRatio: number;
  sourcePhotoName?: string;
  fittedAt?: string;
  backendUsed?: string;
}

export interface Vehicle {
  id: string;
  year: number;
  make: string;
  model: string;
  trim?: string;
  displayName: string;
  archetype: BodyArchetype;
  dimensions: VehicleDimensions;
  paintColor: string;
  odometerKm: number;
  currency: CurrencyCode;
  createdAt: string;
  updatedAt: string;
  parts: VehiclePart[];
  customModel?: VehicleCustomModelMeta;
  renderSource?: VehicleRenderSource;
  bodyProfile?: VehicleBodyProfile;
}

export interface CarProfileInput {
  year?: number | string;
  make?: string;
  model?: string;
  trim?: string;
  paintColor?: string;
}

export interface ResolvedCarProfile {
  year: number;
  make: string;
  model: string;
  trim?: string;
  displayName: string;
  archetype: BodyArchetype;
  dimensions: VehicleDimensions;
  paintColor: string;
  matchedRule: string;
}

export interface CreateVehicleInput extends CarProfileInput {
  id?: string;
  odometerKm?: number;
  currency?: CurrencyCode;
  createdAt?: string;
}

export interface PartHealthEvaluation {
  isOverdue: boolean;
  isDueSoon: boolean;
  kmRemaining: number | null;
  daysRemaining: number | null;
  effectiveStatus: PartStatus;
}

export interface VehiclePartPatch {
  name?: string;
  category?: string;
  status?: PartStatus;
  partNumber?: string;
  brand?: string;
  installedAt?: string;
  installedOdometerKm?: number;
  vendor?: PartVendor;
  mechanicCheck?: Partial<MechanicCheck>;
  notes?: string;
}

export interface NewPartServiceRecordInput {
  id?: string;
  date?: string;
  odometerKm: number;
  action: ServiceActionType;
  cost?: number;
  currency?: CurrencyCode;
  vendorName?: string;
  mechanicName?: string;
  workshopName?: string;
  notes?: string;
  resultingStatus?: PartStatus;
}

export interface ReceiptPhotoMeta {
  id: string;
  vehicleId: string;
  partId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ReceiptPhotoRecord extends ReceiptPhotoMeta {
  dataUrl: string;
}
