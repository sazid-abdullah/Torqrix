import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  Box,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  Globe,
  Link2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  fetchRemoteGlbBuffer,
  searchCc0CarModels,
  type Cc0CarModelResult,
} from '../lib/modelCatalog';
import {
  deleteVehicleModel,
  saveVehicleModel,
  searchSketchfabCars,
  validateGlbBuffer,
  type SketchfabCarResult,
} from '../lib/modelStore';
import {
  analyzeCarPhotoToTwinProfile,
  clampBodyProfileParams,
  probeComputeCapabilities,
  requestLocalNpuBridgeProfile,
  type AcceleratorBackend,
  type BodyProfileParams,
  type ComputeCapabilityReport,
  type PhotoTwinAnalysisResult,
  type RgbaImageInput,
} from '../lib/npuVisionPipeline';
import type {
  BodyArchetype,
  Vehicle,
  VehicleBodyProfile,
  VehicleCustomModelMeta,
} from '../types/vehicle';

export interface ModelSourceModalProps {
  vehicle: Vehicle;
  onClose: () => void;
  onUseProcedural: () => void;
  onUseCustomModel: () => void;
  onGlbUploaded: (meta: VehicleCustomModelMeta) => void;
  onSelectSketchfabEmbed: (result: SketchfabCarResult) => void;
  onRotateCustomModel: () => void;
  onResetPinPositions: () => void;
  onRemoveCustomModel: () => void;
  onApplyBodyProfile: (
    profile: VehicleBodyProfile | null,
    paintColor?: string,
  ) => void;
}

type ModelSourceTab = 'npu-photo' | 'cc0' | 'photo3d' | 'sketchfab';

const DEFAULT_LOFT_SLIDER_PROFILES: Readonly<
  Record<BodyArchetype, BodyProfileParams>
> = {
  suv: {
    hoodHeightRatio: 0.53,
    hoodLengthRatio: 0.31,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.62,
    windshieldRake: 0.22,
    rearSlope: 0.18,
    fenderFlare: 0.64,
    noseTaper: 0.12,
    groundClearanceRatio: 1.0,
  },
  sedan: {
    hoodHeightRatio: 0.54,
    hoodLengthRatio: 0.32,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.47,
    windshieldRake: 0.32,
    rearSlope: 0.38,
    fenderFlare: 0.28,
    noseTaper: 0.18,
    groundClearanceRatio: 1.0,
  },
  hatchback: {
    hoodHeightRatio: 0.52,
    hoodLengthRatio: 0.3,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.62,
    windshieldRake: 0.26,
    rearSlope: 0.26,
    fenderFlare: 0.38,
    noseTaper: 0.16,
    groundClearanceRatio: 1.0,
  },
  pickup: {
    hoodHeightRatio: 0.55,
    hoodLengthRatio: 0.31,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.35,
    windshieldRake: 0.2,
    rearSlope: 0.1,
    fenderFlare: 0.78,
    noseTaper: 0.1,
    groundClearanceRatio: 1.0,
  },
  coupe: {
    hoodHeightRatio: 0.6,
    hoodLengthRatio: 0.36,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.47,
    windshieldRake: 0.42,
    rearSlope: 0.54,
    fenderFlare: 0.68,
    noseTaper: 0.24,
    groundClearanceRatio: 1.0,
  },
};

type TuneSliderKey =
  | 'hoodHeightRatio'
  | 'roofHeightRatio'
  | 'windshieldRake'
  | 'fenderFlare'
  | 'noseTaper';

const NPU_TUNE_SLIDERS: readonly {
  key: TuneSliderKey;
  label: string;
  min: number;
  max: number;
  step: number;
  formatValue: (v: number) => string;
}[] = [
  {
    key: 'hoodHeightRatio',
    label: 'Hood Height',
    min: 0.45,
    max: 0.85,
    step: 0.01,
    formatValue: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'roofHeightRatio',
    label: 'Roofline Height',
    min: 0.85,
    max: 1.12,
    step: 0.01,
    formatValue: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'windshieldRake',
    label: 'Windshield Rake',
    min: 0.15,
    max: 0.55,
    step: 0.01,
    formatValue: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'fenderFlare',
    label: 'Fender Flare',
    min: 0.0,
    max: 1.0,
    step: 0.02,
    formatValue: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'noseTaper',
    label: 'Nose Taper',
    min: 0.06,
    max: 0.32,
    step: 0.01,
    formatValue: (v) => `${Math.round(v * 100)}%`,
  },
] as const;

const LOCAL_NPU_BRIDGE_COMMANDS =
  'pip install -r scripts/requirements-npu.txt\npython scripts/local-npu-bridge.py';

const ALLOWED_PHOTO_MIME_RE = /^image\/(jpeg|jpg|png|webp)$/i;
const ALLOWED_PHOTO_EXT_RE = /\.(jpe?g|png|webp)$/i;
const MAX_PHOTO_UPLOAD_BYTES = 15 * 1024 * 1024;

function getDefaultProfileForVehicle(archetype: BodyArchetype): BodyProfileParams {
  return { ...DEFAULT_LOFT_SLIDER_PROFILES[archetype] };
}

function getInitialDraftProfile(vehicle: Vehicle): BodyProfileParams {
  if (vehicle.bodyProfile) {
    return clampBodyProfileParams(vehicle.bodyProfile, vehicle.archetype);
  }
  return getDefaultProfileForVehicle(vehicle.archetype);
}

function formatBackendBadgeLabel(backend: AcceleratorBackend): string {
  switch (backend) {
    case 'openvino-npu':
      return 'Intel NPU (OpenVINO)';
    case 'openvino-igpu':
      return 'Intel iGPU (OpenVINO)';
    case 'webnn-npu':
      return 'WebNN NPU';
    case 'webnn-gpu':
      return 'WebNN GPU';
    case 'webgpu':
      return 'WebGPU';
    default:
      return 'On-Device CPU';
  }
}

async function decodeImageFileToRgba(file: File): Promise<RgbaImageInput> {
  const maxDim = 384;

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxDim / Math.max(1, bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        throw new Error('2D canvas context unavailable for on-device photo analysis.');
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      return { width, height, data: imageData.data };
    } finally {
      bitmap?.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error('Could not decode this photo. Try a standard JPG, PNG, or WebP file.'));
      el.src = objectUrl;
    });
    const srcW = img.naturalWidth || img.width || 1;
    const srcH = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('2D canvas context unavailable for on-device photo analysis.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return { width, height, data: imageData.data };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const CC0_QUICK_CHIPS = [
  'SUV',
  'Sedan',
  'Pickup',
  'Coupe',
  'Sports Car',
  'Hatchback',
] as const;

const HUNYUAN_3D_URL = 'https://huggingface.co/spaces/tencent/Hunyuan3D-2.1';
const TRELLIS_3D_URL = 'https://huggingface.co/spaces/trellis-community/TRELLIS';

function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return 'Unknown size';
  }
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatVertexCount(count: number | null): string {
  if (count === null) return '3D Mesh';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M verts`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k verts`;
  return `${count} verts`;
}

function formatTriangleCount(count: number | null): string | null {
  if (count === null) return null;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M tris`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k tris`;
  return `${count} tris`;
}

function stripGlbExtension(fileName: string): string {
  const cleaned = fileName.trim().replace(/\.glb$/i, '');
  return cleaned || 'Custom Car Model';
}

function defaultCc0QueryForArchetype(archetype: BodyArchetype): string {
  switch (archetype) {
    case 'suv':
      return 'SUV';
    case 'sedan':
      return 'Sedan';
    case 'pickup':
      return 'Pickup';
    case 'coupe':
      return 'Coupe';
    case 'hatchback':
      return 'Hatchback';
    default:
      return 'car';
  }
}

function deriveGlbMetaNameFromUrl(rawUrl: string): {
  name: string;
  fileName: string;
} {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1] ?? '';
    const decoded = decodeURIComponent(lastSegment).trim();
    if (decoded) {
      const fileName = /\.glb$/i.test(decoded) ? decoded : `${decoded}.glb`;
      return {
        name: stripGlbExtension(fileName),
        fileName,
      };
    }
  } catch {
    // Fall through to safe defaults
  }
  return {
    name: 'Remote Car Model',
    fileName: 'remote-car.glb',
  };
}

function buildVehicleSlug(vehicle: Vehicle): string {
  const raw = `${vehicle.make}-${vehicle.model}-${vehicle.year}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return raw || 'my-car';
}

function sanitizeCliQuotedArg(value: string): string {
  return value.replace(/["\r\n]/g, '').trim() || 'Unknown';
}

export function ModelSourceModal({
  vehicle,
  onClose,
  onUseProcedural,
  onUseCustomModel,
  onGlbUploaded,
  onSelectSketchfabEmbed,
  onRotateCustomModel,
  onResetPinPositions,
  onRemoveCustomModel,
  onApplyBodyProfile,
}: ModelSourceModalProps) {
  const defaultSketchfabQuery =
    `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim();
  const defaultCc0Query = defaultCc0QueryForArchetype(vehicle.archetype);

  const [dragActive, setDragActive] = useState(false);
  const [glbBusy, setGlbBusy] = useState(false);
  const [glbError, setGlbError] = useState<string | null>(null);
  const [glbNotice, setGlbNotice] = useState<string | null>(null);
  const [glbUrlInput, setGlbUrlInput] = useState('');
  const [confirmRemoveGlb, setConfirmRemoveGlb] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<ModelSourceTab>('npu-photo');

  // On-Device NPU / WebNN Photo-to-Twin state
  const [npuCapability, setNpuCapability] =
    useState<ComputeCapabilityReport | null>(null);
  const [npuProbing, setNpuProbing] = useState(false);
  const [npuDragActive, setNpuDragActive] = useState(false);
  const [npuAnalyzing, setNpuAnalyzing] = useState(false);
  const [npuError, setNpuError] = useState<string | null>(null);
  const [npuNotice, setNpuNotice] = useState<string | null>(null);
  const [npuPhotoName, setNpuPhotoName] = useState<string | null>(
    vehicle.bodyProfile?.sourcePhotoName ?? null,
  );
  const [npuResult, setNpuResult] = useState<PhotoTwinAnalysisResult | null>(
    null,
  );
  const [applyDetectedPaint, setApplyDetectedPaint] = useState(true);
  const [profileDraft, setProfileDraft] = useState<BodyProfileParams>(() =>
    getInitialDraftProfile(vehicle),
  );
  const [bridgeGuideOpen, setBridgeGuideOpen] = useState(false);
  const [copiedBridgeCmd, setCopiedBridgeCmd] = useState(false);
  const npuFileInputRef = useRef<HTMLInputElement>(null);

  const [cc0Query, setCc0Query] = useState(defaultCc0Query);
  const [cc0Searching, setCc0Searching] = useState(false);
  const [cc0Error, setCc0Error] = useState<string | null>(null);
  const [cc0HasSearched, setCc0HasSearched] = useState(false);
  const [cc0Results, setCc0Results] = useState<Cc0CarModelResult[]>([]);
  const [cc0LoadingId, setCc0LoadingId] = useState<string | null>(null);
  const [cc0CardError, setCc0CardError] = useState<{
    id: string;
    message: string;
  } | null>(null);

  const [query, setQuery] = useState(defaultSketchfabQuery);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [results, setResults] = useState<SketchfabCarResult[]>([]);

  const [copiedCli, setCopiedCli] = useState(false);

  const isMountedRef = useRef(true);
  const latestBodyProfileRef = useRef<VehicleBodyProfile | undefined>(
    vehicle.bodyProfile,
  );
  latestBodyProfileRef.current = vehicle.bodyProfile;
  const sessionRef = useRef(0);
  const npuProbeSeqRef = useRef(0);
  const npuAnalyzeSeqRef = useRef(0);
  const cc0SearchSeqRef = useRef(0);
  const sketchfabSearchSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const bridgeCopyTimerRef = useRef<number | null>(null);

  const runNpuProbe = useCallback(async () => {
    const session = sessionRef.current;
    const seq = ++npuProbeSeqRef.current;
    setNpuProbing(true);
    try {
      const report = await probeComputeCapabilities();
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        npuProbeSeqRef.current !== seq
      ) {
        return;
      }
      setNpuCapability(report);
    } catch {
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        npuProbeSeqRef.current !== seq
      ) {
        return;
      }
      setNpuCapability({
        preferredBackend: 'cpu-wasm',
        label: 'On-Device CPU',
        detail: 'Running local typed-array vision analysis inside your browser.',
        hasWebNnNpu: false,
        hasWebNnGpu: false,
        hasWebGpu: false,
        localBridgeOnline: false,
        localBridgeDevices: [],
      });
    } finally {
      if (
        isMountedRef.current &&
        sessionRef.current === session &&
        npuProbeSeqRef.current === seq
      ) {
        setNpuProbing(false);
      }
    }
  }, []);

  const importCarCliCommand = useMemo(() => {
    const slug = buildVehicleSlug(vehicle);
    const makeArg = sanitizeCliQuotedArg(vehicle.make);
    const modelArg = sanitizeCliQuotedArg(vehicle.model);
    const yearArg = Number.isFinite(vehicle.year)
      ? Math.round(vehicle.year)
      : 2024;
    return `npm run import:car -- --in raw.glb --slug ${slug} --archetype ${vehicle.archetype} --make "${makeArg}" --model "${modelArg}" --year ${yearArg}`;
  }, [vehicle]);

  const runCc0Search = useCallback(async (searchText: string) => {
    const session = sessionRef.current;
    const seq = ++cc0SearchSeqRef.current;
    setCc0Searching(true);
    setCc0Error(null);
    setCc0CardError(null);

    try {
      const items = await searchCc0CarModels(searchText);
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        cc0SearchSeqRef.current !== seq
      ) {
        return;
      }
      setCc0Results(items);
      setCc0HasSearched(true);
    } catch (error) {
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        cc0SearchSeqRef.current !== seq
      ) {
        return;
      }
      setCc0Error(
        error instanceof Error
          ? error.message
          : 'Unable to load the Free CC0 car library right now.',
      );
    } finally {
      if (
        isMountedRef.current &&
        sessionRef.current === session &&
        cc0SearchSeqRef.current === seq
      ) {
        setCc0Searching(false);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionRef.current += 1;
      npuProbeSeqRef.current += 1;
      npuAnalyzeSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (bridgeCopyTimerRef.current !== null) {
        window.clearTimeout(bridgeCopyTimerRef.current);
        bridgeCopyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    sessionRef.current += 1;
    npuProbeSeqRef.current += 1;
    npuAnalyzeSeqRef.current += 1;
    cc0SearchSeqRef.current += 1;
    sketchfabSearchSeqRef.current += 1;

    const nextSketchfab = `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim();
    const nextCc0 = defaultCc0QueryForArchetype(vehicle.archetype);

    setGlbBusy(false);
    setGlbError(null);
    setGlbNotice(null);
    setGlbUrlInput('');
    setConfirmRemoveGlb(false);

    const initialProfile = latestBodyProfileRef.current;
    setNpuDragActive(false);
    setNpuAnalyzing(false);
    setNpuError(null);
    setNpuNotice(null);
    setNpuResult(null);
    setNpuPhotoName(initialProfile?.sourcePhotoName ?? null);
    setApplyDetectedPaint(true);
    setProfileDraft(
      initialProfile
        ? clampBodyProfileParams(initialProfile, vehicle.archetype)
        : getDefaultProfileForVehicle(vehicle.archetype),
    );
    setCopiedBridgeCmd(false);

    setCc0Query(nextCc0);
    setCc0Error(null);
    setCc0Results([]);
    setCc0HasSearched(false);
    setCc0LoadingId(null);
    setCc0CardError(null);

    setQuery(nextSketchfab);
    setSearching(false);
    setSearchError(null);
    setResults([]);
    setHasSearched(false);
    setCopiedCli(false);

    void runNpuProbe();
    void runCc0Search(nextCc0);
  }, [
    vehicle.id,
    vehicle.year,
    vehicle.make,
    vehicle.model,
    vehicle.archetype,
    runNpuProbe,
    runCc0Search,
  ]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const isProceduralActive =
    vehicle.renderSource !== 'custom' || !vehicle.customModel;
  const hasCachedGlb = vehicle.customModel?.source === 'glb';
  const isGlbActive = vehicle.renderSource === 'custom' && hasCachedGlb;
  const isAnyModelTransferBusy = glbBusy || cc0LoadingId !== null;

  async function processGlbFile(file: File) {
    const session = sessionRef.current;
    setGlbError(null);
    setGlbNotice(null);
    setGlbBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const check = validateGlbBuffer(buffer, file.name);
      if (!check.valid) {
        if (isMountedRef.current && sessionRef.current === session) {
          setGlbError(check.error ?? 'Invalid .GLB file.');
        }
        return;
      }

      await saveVehicleModel(vehicle.id, buffer);
      if (!isMountedRef.current || sessionRef.current !== session) {
        return;
      }
      const meta: VehicleCustomModelMeta = {
        source: 'glb',
        name: stripGlbExtension(file.name),
        fileName: file.name,
        sizeBytes: buffer.byteLength,
        rotationYDeg: 0,
        addedAt: new Date().toISOString(),
      };
      onGlbUploaded(meta);
      setGlbNotice(
        `Cached "${file.name}" (${formatBytes(buffer.byteLength)}) offline in IndexedDB.`,
      );
      setConfirmRemoveGlb(false);
    } catch (error) {
      if (isMountedRef.current && sessionRef.current === session) {
        setGlbError(
          error instanceof Error
            ? error.message
            : 'Unable to save custom .GLB model offline.',
        );
      }
    } finally {
      if (isMountedRef.current && sessionRef.current === session) {
        setGlbBusy(false);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  async function handleImportGlbUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedUrl = glbUrlInput.trim();
    if (!trimmedUrl) {
      setGlbError('Enter a direct https:// .GLB URL to import.');
      return;
    }

    const session = sessionRef.current;
    setGlbError(null);
    setGlbNotice(null);
    setGlbBusy(true);
    try {
      const buffer = await fetchRemoteGlbBuffer(trimmedUrl);
      if (!isMountedRef.current || sessionRef.current !== session) {
        return;
      }

      await saveVehicleModel(vehicle.id, buffer);
      if (!isMountedRef.current || sessionRef.current !== session) {
        return;
      }

      const derived = deriveGlbMetaNameFromUrl(trimmedUrl);
      const meta: VehicleCustomModelMeta = {
        source: 'glb',
        name: derived.name,
        fileName: derived.fileName,
        sizeBytes: buffer.byteLength,
        rotationYDeg: 0,
        addedAt: new Date().toISOString(),
      };
      onGlbUploaded(meta);
      setGlbUrlInput('');
      setGlbNotice(
        `Fetched and cached "${derived.fileName}" (${formatBytes(buffer.byteLength)}) offline in IndexedDB.`,
      );
      setConfirmRemoveGlb(false);
    } catch (error) {
      if (isMountedRef.current && sessionRef.current === session) {
        setGlbError(
          error instanceof Error
            ? error.message
            : 'Unable to fetch remote .GLB file.',
        );
      }
    } finally {
      if (isMountedRef.current && sessionRef.current === session) {
        setGlbBusy(false);
      }
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file && !isAnyModelTransferBusy) {
      void processGlbFile(file);
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!isAnyModelTransferBusy) {
      setDragActive(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (isAnyModelTransferBusy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void processGlbFile(file);
    }
  }

  async function handleConfirmRemoveGlb() {
    const session = sessionRef.current;
    setGlbError(null);
    setGlbNotice(null);
    await deleteVehicleModel(vehicle.id);
    if (!isMountedRef.current || sessionRef.current !== session) {
      return;
    }
    onRemoveCustomModel();
    setConfirmRemoveGlb(false);
    setGlbNotice('Removed cached .GLB and restored Procedural Twin.');
  }

  function handleResetPins() {
    onResetPinPositions();
    setGlbNotice('Restored all 38 part pins to default archetype positions.');
  }

  function handleCc0SearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runCc0Search(cc0Query);
  }

  function handleCc0ChipClick(chipLabel: string) {
    setCc0Query(chipLabel);
    void runCc0Search(chipLabel);
  }

  async function handleLoadCc0Model(item: Cc0CarModelResult) {
    const session = sessionRef.current;
    setCc0LoadingId(item.id);
    setCc0CardError(null);
    setGlbError(null);
    setGlbNotice(null);

    try {
      const buffer = await fetchRemoteGlbBuffer(item.glbUrl);
      if (!isMountedRef.current || sessionRef.current !== session) {
        return;
      }

      await saveVehicleModel(vehicle.id, buffer);
      if (!isMountedRef.current || sessionRef.current !== session) {
        return;
      }

      const derived = deriveGlbMetaNameFromUrl(item.glbUrl);
      const meta: VehicleCustomModelMeta = {
        source: 'glb',
        name: item.name,
        fileName: derived.fileName,
        sizeBytes: buffer.byteLength,
        rotationYDeg: 0,
        addedAt: new Date().toISOString(),
      };
      onGlbUploaded(meta);
      setGlbNotice(
        `Loaded "${item.name}" (${formatBytes(buffer.byteLength)}) offline in IndexedDB.`,
      );
      setConfirmRemoveGlb(false);
      onClose();
    } catch (error) {
      if (isMountedRef.current && sessionRef.current === session) {
        setCc0CardError({
          id: item.id,
          message:
            error instanceof Error
              ? error.message
              : 'Direct fetch failed. Click "Download .GLB" beside this alert, then drop the file into Section 2.',
        });
      }
    } finally {
      if (isMountedRef.current && sessionRef.current === session) {
        setCc0LoadingId(null);
      }
    }
  }

  async function processNpuPhotoFile(file: File) {
    const validType =
      ALLOWED_PHOTO_MIME_RE.test(file.type) || ALLOWED_PHOTO_EXT_RE.test(file.name);
    if (!validType) {
      setNpuError('Please select a JPG, PNG, or WebP photo of your vehicle.');
      return;
    }
    if (file.size > MAX_PHOTO_UPLOAD_BYTES) {
      setNpuError('Photo exceeds the 15 MB on-device analysis limit.');
      return;
    }

    const session = sessionRef.current;
    const seq = ++npuAnalyzeSeqRef.current;
    setNpuAnalyzing(true);
    setNpuError(null);
    setNpuNotice(null);

    try {
      let analysis: PhotoTwinAnalysisResult | null = null;
      let fellBackFromBridge = false;

      if (npuCapability?.localBridgeOnline) {
        try {
          analysis = await requestLocalNpuBridgeProfile(file);
        } catch {
          fellBackFromBridge = true;
        }
      }

      if (!analysis) {
        const rgba = await decodeImageFileToRgba(file);
        if (
          !isMountedRef.current ||
          sessionRef.current !== session ||
          npuAnalyzeSeqRef.current !== seq
        ) {
          return;
        }
        analysis = await analyzeCarPhotoToTwinProfile(rgba, {
          hintArchetype: vehicle.archetype,
          preferredBackend: npuCapability?.preferredBackend,
        });
      }

      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        npuAnalyzeSeqRef.current !== seq
      ) {
        return;
      }

      setNpuResult(analysis);
      setNpuPhotoName(file.name);
      setProfileDraft(clampBodyProfileParams(analysis.profile, vehicle.archetype));
      setNpuNotice(
        fellBackFromBridge
          ? `Local bridge unavailable; analyzed "${file.name}" in-browser via ${formatBackendBadgeLabel(analysis.backendUsed)}.`
          : `Extracted proportions from "${file.name}" via ${formatBackendBadgeLabel(analysis.backendUsed)} (${Math.round(analysis.elapsedMs)} ms).`,
      );
    } catch (error) {
      if (
        isMountedRef.current &&
        sessionRef.current === session &&
        npuAnalyzeSeqRef.current === seq
      ) {
        setNpuError(
          error instanceof Error
            ? error.message
            : 'Unable to analyze car photo on-device.',
        );
      }
    } finally {
      if (
        isMountedRef.current &&
        sessionRef.current === session &&
        npuAnalyzeSeqRef.current === seq
      ) {
        setNpuAnalyzing(false);
      }
      if (npuFileInputRef.current) {
        npuFileInputRef.current.value = '';
      }
    }
  }

  function handleNpuPhotoInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file && !npuAnalyzing) {
      void processNpuPhotoFile(file);
    }
  }

  function handleNpuDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!npuAnalyzing) {
      setNpuDragActive(true);
    }
  }

  function handleNpuDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setNpuDragActive(false);
  }

  function handleNpuDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setNpuDragActive(false);
    if (npuAnalyzing) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void processNpuPhotoFile(file);
    }
  }

  function handleSliderChange(key: TuneSliderKey, rawValue: string) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    setProfileDraft((prev) =>
      clampBodyProfileParams({ ...prev, [key]: parsed }, vehicle.archetype),
    );
  }

  function handleApplyNpuProfile() {
    const clamped = clampBodyProfileParams(profileDraft, vehicle.archetype);
    const nextProfile: VehicleBodyProfile = {
      ...clamped,
      sourcePhotoName: npuPhotoName ?? undefined,
      fittedAt: new Date().toISOString(),
      backendUsed:
        npuResult?.backendUsed ??
        npuCapability?.preferredBackend ??
        'manual-sliders',
    };
    const nextPaint =
      applyDetectedPaint && npuResult ? npuResult.dominantPaintHex : undefined;
    onApplyBodyProfile(nextProfile, nextPaint);
    onClose();
  }

  function handleResetDefaultProportions() {
    const defaults = getDefaultProfileForVehicle(vehicle.archetype);
    setProfileDraft(defaults);
    setNpuResult(null);
    setNpuPhotoName(null);
    setNpuError(null);
    onApplyBodyProfile(null);
    setNpuNotice(
      `Restored default ${vehicle.archetype.toUpperCase()} lofted bodywork proportions.`,
    );
  }

  async function handleCopyBridgeCommands() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(LOCAL_NPU_BRIDGE_COMMANDS);
        if (isMountedRef.current) {
          setCopiedBridgeCmd(true);
          if (bridgeCopyTimerRef.current !== null) {
            window.clearTimeout(bridgeCopyTimerRef.current);
          }
          bridgeCopyTimerRef.current = window.setTimeout(() => {
            if (isMountedRef.current) {
              setCopiedBridgeCmd(false);
            }
            bridgeCopyTimerRef.current = null;
          }, 2000);
        }
      }
    } catch {
      // Ignore clipboard failures in restricted browser contexts
    }
  }

  async function handleCopyCliCommand() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(importCarCliCommand);
        if (isMountedRef.current) {
          setCopiedCli(true);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            if (isMountedRef.current) {
              setCopiedCli(false);
            }
            copyTimerRef.current = null;
          }, 2000);
        }
      }
    } catch {
      // Ignore clipboard failures in restricted browser contexts
    }
  }

  async function handleSearchSketchfab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchError('Enter a car make or model to search Sketchfab.');
      return;
    }

    const session = sessionRef.current;
    const seq = ++sketchfabSearchSeqRef.current;
    setSearching(true);
    setSearchError(null);
    try {
      const items = await searchSketchfabCars(trimmed);
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        sketchfabSearchSeqRef.current !== seq
      ) {
        return;
      }
      setResults(items);
      setHasSearched(true);
    } catch (error) {
      if (
        !isMountedRef.current ||
        sessionRef.current !== session ||
        sketchfabSearchSeqRef.current !== seq
      ) {
        return;
      }
      setSearchError(
        error instanceof Error
          ? error.message
          : 'Unable to search Sketchfab right now.',
      );
    } finally {
      if (
        isMountedRef.current &&
        sessionRef.current === session &&
        sketchfabSearchSeqRef.current === seq
      ) {
        setSearching(false);
      }
    }
  }

  return (
    <div
      className="model-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`3D Model Source for ${vehicle.displayName}`}
      onClick={onClose}
    >
      <div className="model-modal" onClick={(e) => e.stopPropagation()}>
        <div className="model-modal-header">
          <div className="model-modal-title-group">
            <h2 className="model-modal-title">
              <Box size={18} aria-hidden="true" />
              3D Model Source — {vehicle.displayName}
            </h2>
            <p className="model-modal-subtitle">
              Switch between Torqrix&apos;s instant built-in 38-mesh Procedural Twin,
              an offline-cached .GLB file or URL, Free CC0 cars, Photo-to-3D, or
              Sketchfab previews.
            </p>
          </div>
          <button
            type="button"
            className="inspector-close-btn"
            onClick={onClose}
            aria-label="Close 3D model manager"
            title="Close (Esc)"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="model-modal-body">
          {/* Section 1: Built-in Procedural Twin */}
          <section className="model-section" aria-label="Built-in Procedural Twin">
            <div className="model-section-head">
              <h3 className="model-section-title">
                <Cpu size={15} aria-hidden="true" />
                1. Procedural Twin (Built-In Offline)
              </h3>
              {isProceduralActive && (
                <span className="model-active-pill">
                  <Check size={12} aria-hidden="true" />
                  Active
                </span>
              )}
            </div>
            <div className="model-procedural-row">
              <p className="model-section-copy">
                Zero-latency procedural <strong>{vehicle.archetype.toUpperCase()}</strong>{' '}
                twin with all 38 clickable exterior, interior cutaway, and X-Ray
                mechanical meshes pre-aligned.
              </p>
              <button
                type="button"
                className={isProceduralActive ? 'secondary-btn' : 'primary-btn'}
                disabled={isProceduralActive}
                onClick={() => {
                  onUseProcedural();
                  onClose();
                }}
              >
                {isProceduralActive ? 'Currently Active' : 'Use Procedural Twin'}
              </button>
            </div>
          </section>

          {/* Section 2: Custom .GLB Upload + Direct HTTPS URL Import */}
          <section className="model-section" aria-label="Custom GLB Upload">
            <div className="model-section-head">
              <h3 className="model-section-title">
                <Upload size={15} aria-hidden="true" />
                2. Custom .GLB Upload (Offline Cached)
              </h3>
              {isGlbActive && (
                <span className="model-active-pill">
                  <Check size={12} aria-hidden="true" />
                  Active
                </span>
              )}
            </div>

            <div
              className={`glb-dropzone ${dragActive ? 'is-drag-active' : ''} ${
                isAnyModelTransferBusy ? 'is-busy' : ''
              }`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <input
                ref={fileInputRef}
                id={`glb-file-input-${vehicle.id}`}
                className="receipt-file-input"
                type="file"
                accept=".glb,model/gltf-binary"
                onChange={handleFileChange}
                disabled={isAnyModelTransferBusy}
              />
              <Upload size={22} className="glb-dropzone-icon" aria-hidden="true" />
              <div className="glb-dropzone-text">
                <strong>
                  {glbBusy
                    ? 'Validating & caching .GLB...'
                    : 'Drag & drop a binary .GLB car model here'}
                </strong>
                <span>
                  glTF 2.0 .glb up to 25 MB · auto-scaled to{' '}
                  {vehicle.dimensions.lengthM.toFixed(2)} m · stored offline in
                  IndexedDB
                </span>
              </div>
              <label
                htmlFor={`glb-file-input-${vehicle.id}`}
                className={`secondary-btn ${
                  isAnyModelTransferBusy ? 'is-disabled' : ''
                }`}
              >
                Choose .GLB File
              </label>
            </div>

            <form className="glb-url-form" onSubmit={handleImportGlbUrl}>
              <label
                htmlFor={`glb-url-input-${vehicle.id}`}
                className="glb-url-label"
              >
                <Link2 size={14} aria-hidden="true" />
                Or load from direct https:// .GLB URL
              </label>
              <div className="glb-url-row">
                <input
                  id={`glb-url-input-${vehicle.id}`}
                  className="field-input glb-url-input"
                  type="url"
                  placeholder="https://example.com/models/my-car.glb"
                  value={glbUrlInput}
                  onChange={(e) => setGlbUrlInput(e.target.value)}
                  disabled={isAnyModelTransferBusy}
                />
                <button
                  type="submit"
                  className="secondary-btn glb-url-btn"
                  disabled={isAnyModelTransferBusy}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>{glbBusy ? 'Loading...' : 'Import URL'}</span>
                </button>
              </div>
            </form>

            {glbError && (
              <p className="inline-feedback inline-feedback--error" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                {glbError}
              </p>
            )}

            {glbNotice && (
              <p className="inline-feedback inline-feedback--ok" role="status">
                <CheckCircle2 size={14} aria-hidden="true" />
                {glbNotice}
              </p>
            )}

            {hasCachedGlb && vehicle.customModel && (
              <div className="glb-active-card">
                <div className="glb-active-meta">
                  <strong className="glb-active-name">
                    {vehicle.customModel.fileName ?? vehicle.customModel.name}
                  </strong>
                  <span className="glb-active-sub">
                    {formatBytes(vehicle.customModel.sizeBytes)} · Yaw:{' '}
                    {vehicle.customModel.rotationYDeg}°
                  </span>
                </div>

                <div className="glb-active-actions">
                  {!isGlbActive && (
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => {
                        onUseCustomModel();
                        onClose();
                      }}
                    >
                      Use Uploaded .GLB
                    </button>
                  )}

                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={onRotateCustomModel}
                  >
                    <RotateCw size={14} aria-hidden="true" />
                    Rotate 90°
                  </button>

                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={handleResetPins}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Reset Pin Positions
                  </button>

                  {confirmRemoveGlb ? (
                    <div className="inline-confirm-row">
                      <button
                        type="button"
                        className="danger-confirm-btn"
                        onClick={() => void handleConfirmRemoveGlb()}
                      >
                        Confirm Remove
                      </button>
                      <button
                        type="button"
                        className="ghost-cancel-btn"
                        onClick={() => setConfirmRemoveGlb(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="receipt-delete-btn"
                      onClick={() => setConfirmRemoveGlb(true)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Remove .GLB
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Section 3: 4-Tab Real Car 3D Sources Hub */}
          <section className="model-section" aria-label="Real Car 3D Sources">
            <div className="model-section-head">
              <h3 className="model-section-title">
                <Globe size={15} aria-hidden="true" />
                3. Real Car 3D Sources
              </h3>
              <span className="model-hint-badge">
                On-Device NPU · CC0 · Photo-to-3D · Sketchfab
              </span>
            </div>

            <div
              className="model-source-tabs"
              role="tablist"
              aria-label="Real car 3D model sources"
            >
              <button
                type="button"
                role="tab"
                id="source-tab-npu-photo"
                aria-selected={activeTab === 'npu-photo'}
                aria-controls="source-panel-npu-photo"
                className={`model-source-tab ${
                  activeTab === 'npu-photo' ? 'is-active' : ''
                }`}
                onClick={() => setActiveTab('npu-photo')}
              >
                <Zap size={14} aria-hidden="true" />
                <span>On-Device Photo Twin (NPU)</span>
              </button>

              <button
                type="button"
                role="tab"
                id="source-tab-cc0"
                aria-selected={activeTab === 'cc0'}
                aria-controls="source-panel-cc0"
                className={`model-source-tab ${
                  activeTab === 'cc0' ? 'is-active' : ''
                }`}
                onClick={() => setActiveTab('cc0')}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>Free CC0 Cars</span>
              </button>

              <button
                type="button"
                role="tab"
                id="source-tab-photo3d"
                aria-selected={activeTab === 'photo3d'}
                aria-controls="source-panel-photo3d"
                className={`model-source-tab ${
                  activeTab === 'photo3d' ? 'is-active' : ''
                }`}
                onClick={() => setActiveTab('photo3d')}
              >
                <Camera size={14} aria-hidden="true" />
                <span>Free Photo-to-3D ($0)</span>
              </button>

              <button
                type="button"
                role="tab"
                id="source-tab-sketchfab"
                aria-selected={activeTab === 'sketchfab'}
                aria-controls="source-panel-sketchfab"
                className={`model-source-tab ${
                  activeTab === 'sketchfab' ? 'is-active' : ''
                }`}
                onClick={() => setActiveTab('sketchfab')}
              >
                <Globe size={14} aria-hidden="true" />
                <span>Sketchfab Preview</span>
              </button>
            </div>

            {/* Tab 0: On-Device Photo Twin (NPU / WebNN / OpenVINO) */}
            {activeTab === 'npu-photo' && (
              <div
                id="source-panel-npu-photo"
                role="tabpanel"
                aria-labelledby="source-tab-npu-photo"
                className="model-tab-panel"
              >
                <p className="model-section-copy">
                  Fit Torqrix&apos;s lofted 3D bodywork and metallic PBR paint
                  from a local side-profile photo — <strong>100% on-device</strong>,
                  zero cloud upload, zero paywall, and only tiny numeric ratios
                  saved in storage.
                </p>

                {/* Live Accelerator Status Bar */}
                <div className="npu-status-bar" role="status" aria-live="polite">
                  <div className="npu-status-meta">
                    <span
                      className={`npu-badge ${
                        npuCapability &&
                        npuCapability.preferredBackend !== 'cpu-wasm'
                          ? 'npu-badge--accelerated'
                          : ''
                      }`}
                    >
                      <Zap size={12} aria-hidden="true" />
                      <span>
                        {npuProbing && !npuCapability
                          ? 'Probing accelerator...'
                          : (npuCapability?.label ?? 'On-Device CPU')}
                      </span>
                    </span>
                    <span className="npu-status-detail">
                      {npuCapability?.detail ??
                        'Checking local Intel OpenVINO NPU bridge, WebNN, and WebGPU...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="secondary-btn npu-recheck-btn"
                    onClick={() => void runNpuProbe()}
                    disabled={npuProbing}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>{npuProbing ? 'Checking...' : 'Recheck'}</span>
                  </button>
                </div>

                {/* Photo Upload Dropzone */}
                <div
                  className={`npu-photo-dropzone ${
                    npuDragActive ? 'is-drag-active' : ''
                  } ${npuAnalyzing ? 'is-busy' : ''}`}
                  onDragOver={handleNpuDragOver}
                  onDragLeave={handleNpuDragLeave}
                  onDrop={handleNpuDrop}
                >
                  <input
                    ref={npuFileInputRef}
                    id={`npu-photo-input-${vehicle.id}`}
                    className="receipt-file-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleNpuPhotoInputChange}
                    disabled={npuAnalyzing}
                  />
                  <Camera
                    size={22}
                    className="glb-dropzone-icon"
                    aria-hidden="true"
                  />
                  <div className="glb-dropzone-text">
                    <strong>
                      {npuAnalyzing
                        ? 'Analyzing car silhouette & paint on-device...'
                        : 'Drop a side-profile car photo here (JPG, PNG, WebP)'}
                    </strong>
                    <span>
                      Processed locally in memory · photo bytes are never stored
                      in localStorage or sent to external servers
                    </span>
                  </div>
                  <label
                    htmlFor={`npu-photo-input-${vehicle.id}`}
                    className={`secondary-btn ${
                      npuAnalyzing ? 'is-disabled' : ''
                    }`}
                  >
                    Choose Car Photo
                  </label>
                </div>

                {npuError && (
                  <p
                    className="inline-feedback inline-feedback--error"
                    role="alert"
                  >
                    <AlertCircle size={14} aria-hidden="true" />
                    {npuError}
                  </p>
                )}

                {npuNotice && (
                  <p
                    className="inline-feedback inline-feedback--ok"
                    role="status"
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />
                    {npuNotice}
                  </p>
                )}

                {/* Extracted Photo-Twin Analysis Summary */}
                {npuResult && (
                  <div className="npu-result-card">
                    <div className="npu-result-grid">
                      <div className="npu-result-stat">
                        <span className="npu-result-label">Inferred Shape</span>
                        <strong className="npu-result-value">
                          {npuResult.inferredArchetype.toUpperCase()}
                        </strong>
                      </div>
                      <div className="npu-result-stat">
                        <span className="npu-result-label">Confidence</span>
                        <strong className="npu-result-value">
                          {Math.round(npuResult.confidence * 100)}%
                        </strong>
                      </div>
                      <div className="npu-result-stat">
                        <span className="npu-result-label">Detected Paint</span>
                        <span className="npu-paint-readout">
                          <span
                            className="npu-paint-chip"
                            style={
                              {
                                '--detected-paint': npuResult.dominantPaintHex,
                              } as CSSProperties
                            }
                            aria-hidden="true"
                          />
                          <code className="npu-paint-hex">
                            {npuResult.dominantPaintHex}
                          </code>
                        </span>
                      </div>
                      <div className="npu-result-stat">
                        <span className="npu-result-label">Backend</span>
                        <span className="npu-badge npu-badge--compact">
                          {formatBackendBadgeLabel(npuResult.backendUsed)} ·{' '}
                          {Math.round(npuResult.elapsedMs)} ms
                        </span>
                      </div>
                    </div>

                    <label className="npu-paint-checkbox">
                      <input
                        type="checkbox"
                        checked={applyDetectedPaint}
                        onChange={(e) =>
                          setApplyDetectedPaint(e.target.checked)
                        }
                      />
                      <span>
                        Apply detected paint color ({npuResult.dominantPaintHex}
                        ) to vehicle
                      </span>
                    </label>
                  </div>
                )}

                {/* Interactive Fine-Tune Sliders */}
                <div className="npu-sliders-panel">
                  <div className="npu-sliders-head">
                    <span className="npu-sliders-title">
                      <Sliders size={14} aria-hidden="true" />
                      Fine-Tune Lofted Bodywork Proportions
                    </span>
                    {vehicle.bodyProfile && (
                      <span className="sketchfab-meta-pill">
                        Custom Profile Active
                      </span>
                    )}
                  </div>

                  <div className="npu-slider-grid">
                    {NPU_TUNE_SLIDERS.map((slider) => {
                      const val = profileDraft[slider.key];
                      return (
                        <label
                          key={slider.key}
                          className="npu-slider-row"
                          htmlFor={`npu-slider-${vehicle.id}-${slider.key}`}
                        >
                          <span className="npu-slider-label-row">
                            <span className="npu-slider-name">
                              {slider.label}
                            </span>
                            <span className="npu-slider-val">
                              {slider.formatValue(val)}
                            </span>
                          </span>
                          <input
                            id={`npu-slider-${vehicle.id}-${slider.key}`}
                            className="npu-slider-input"
                            type="range"
                            min={slider.min}
                            max={slider.max}
                            step={slider.step}
                            value={val}
                            onChange={(e) =>
                              handleSliderChange(slider.key, e.target.value)
                            }
                          />
                        </label>
                      );
                    })}
                  </div>

                  <div className="npu-action-row">
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={handleApplyNpuProfile}
                      disabled={npuAnalyzing}
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>Apply to 3D Twin</span>
                    </button>

                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={handleResetDefaultProportions}
                      disabled={npuAnalyzing}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>Reset Default Proportions</span>
                    </button>
                  </div>
                </div>

                {/* Collapsible Optional Local Intel OpenVINO NPU Bridge Card */}
                <div className="npu-bridge-panel">
                  <button
                    type="button"
                    className="npu-bridge-toggle"
                    aria-expanded={bridgeGuideOpen}
                    onClick={() => setBridgeGuideOpen((open) => !open)}
                  >
                    <span className="npu-bridge-toggle-title">
                      {bridgeGuideOpen ? (
                        <ChevronDown size={15} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={15} aria-hidden="true" />
                      )}
                      <Terminal size={14} aria-hidden="true" />
                      <span>
                        Run Local Intel NPU Bridge (Optional — Windows 11)
                      </span>
                    </span>
                    <span className="sketchfab-meta-pill">
                      {npuCapability?.localBridgeOnline
                        ? `Online (${npuCapability.localBridgeDevices.join(', ') || 'CPU'})`
                        : '127.0.0.1:8765'}
                    </span>
                  </button>

                  {bridgeGuideOpen && (
                    <div className="npu-bridge-body">
                      <p className="photo3d-step-copy">
                        Offload contour extraction to your local Intel Core
                        Ultra NPU or Arc iGPU via OpenVINO on loopback{' '}
                        <code>127.0.0.1:8765</code> (never exposed to LAN):
                      </p>
                      <div className="photo3d-cli-box">
                        <div className="photo3d-cli-header">
                          <span className="photo3d-cli-label">
                            <Terminal size={13} aria-hidden="true" />
                            Windows 11 PowerShell / Terminal
                          </span>
                          <button
                            type="button"
                            className="secondary-btn photo3d-copy-btn"
                            onClick={() => void handleCopyBridgeCommands()}
                          >
                            {copiedBridgeCmd ? (
                              <>
                                <Check size={13} aria-hidden="true" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={13} aria-hidden="true" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="photo3d-cli-code">
                          <code>{LOCAL_NPU_BRIDGE_COMMANDS}</code>
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 1: Free CC0 Cars */}
            {activeTab === 'cc0' && (
              <div
                id="source-panel-cc0"
                role="tabpanel"
                aria-labelledby="source-tab-cc0"
                className="model-tab-panel"
              >
                <p className="model-section-copy">
                  Search public-domain <strong>CC0 1.0</strong> car meshes and cache
                  them offline into Torqrix in one click. If your browser blocks a
                  remote host via CORS, use the card&apos;s <strong>Download .GLB</strong>{' '}
                  button and drop it into Section 2 above.
                </p>

                <form
                  className="sketchfab-search-bar"
                  onSubmit={handleCc0SearchSubmit}
                >
                  <div className="directory-search-wrap sketchfab-search-input-wrap">
                    <Search
                      size={15}
                      className="directory-search-icon"
                      aria-hidden="true"
                    />
                    <input
                      className="directory-search-input"
                      type="search"
                      placeholder="e.g. SUV, Sedan, Sports Car..."
                      value={cc0Query}
                      onChange={(e) => setCc0Query(e.target.value)}
                      aria-label="Search Free CC0 car library"
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary-btn"
                    disabled={cc0Searching}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>{cc0Searching ? 'Loading...' : 'Search'}</span>
                  </button>
                </form>

                <div
                  className="cc0-quick-chips"
                  role="group"
                  aria-label="Quick CC0 car body filters"
                >
                  {CC0_QUICK_CHIPS.map((chip) => {
                    const isChipActive =
                      cc0Query.trim().toLowerCase() === chip.toLowerCase();
                    return (
                      <button
                        key={chip}
                        type="button"
                        className={`cc0-quick-chip ${
                          isChipActive ? 'is-active' : ''
                        }`}
                        onClick={() => handleCc0ChipClick(chip)}
                        disabled={cc0Searching}
                      >
                        {chip}
                      </button>
                    );
                  })}
                </div>

                {cc0Error && (
                  <p
                    className="inline-feedback inline-feedback--error"
                    role="alert"
                  >
                    <AlertCircle size={14} aria-hidden="true" />
                    {cc0Error}
                  </p>
                )}

                {cc0Searching && cc0Results.length === 0 && (
                  <p className="inspector-empty-state">
                    Loading Free CC0 1.0 car models...
                  </p>
                )}

                {cc0HasSearched &&
                  !cc0Searching &&
                  !cc0Error &&
                  cc0Results.length === 0 && (
                    <div className="cc0-empty-wrap">
                      <p className="inspector-empty-state">
                        No Free CC0 car models matched &ldquo;{cc0Query.trim()}
                        &rdquo;.
                      </p>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => {
                          setCc0Query('');
                          void runCc0Search('');
                        }}
                      >
                        Show All Free CC0 Cars
                      </button>
                    </div>
                  )}

                {cc0Results.length > 0 && (
                  <div className="sketchfab-grid">
                    {cc0Results.map((item) => {
                      const triLabel = formatTriangleCount(item.triangles);
                      const isThisLoading = cc0LoadingId === item.id;
                      const cardErr =
                        cc0CardError?.id === item.id
                          ? cc0CardError.message
                          : null;

                      return (
                        <article key={item.id} className="sketchfab-card">
                          <div className="sketchfab-thumb-wrap">
                            {item.thumbnailUrl ? (
                              <img
                                className="sketchfab-thumb"
                                src={item.thumbnailUrl}
                                alt={item.name}
                                loading="lazy"
                              />
                            ) : (
                              <div
                                className="sketchfab-thumb-placeholder"
                                aria-hidden="true"
                              >
                                <Box size={24} />
                              </div>
                            )}
                          </div>

                          <div className="sketchfab-card-body">
                            <h4
                              className="sketchfab-card-title"
                              title={item.name}
                            >
                              {item.name}
                            </h4>
                            <span className="sketchfab-card-author">
                              {item.category}
                            </span>

                            <div className="sketchfab-card-meta">
                              <span className="sketchfab-meta-pill">
                                {item.license}
                              </span>
                              {triLabel && (
                                <span className="sketchfab-meta-pill">
                                  {triLabel}
                                </span>
                              )}
                              {item.sizeBytes !== null && (
                                <span className="sketchfab-meta-pill">
                                  {formatBytes(item.sizeBytes)}
                                </span>
                              )}
                            </div>

                            {cardErr && (
                              <p
                                className="inline-feedback inline-feedback--error cc0-card-alert"
                                role="alert"
                              >
                                <AlertCircle size={14} aria-hidden="true" />
                                <span>
                                  {cardErr}
                                  {/download \.glb/i.test(cardErr) ? null : (
                                    <>
                                      {' '}
                                      Use <strong>Download .GLB</strong> below
                                      and drop it into Section 2.
                                    </>
                                  )}
                                </span>
                              </p>
                            )}

                            <div className="sketchfab-card-actions">
                              <button
                                type="button"
                                className="primary-btn sketchfab-action-btn"
                                disabled={isAnyModelTransferBusy}
                                onClick={() => void handleLoadCc0Model(item)}
                              >
                                <Upload size={14} aria-hidden="true" />
                                <span>
                                  {isThisLoading
                                    ? 'Caching .GLB...'
                                    : 'Load into Torqrix'}
                                </span>
                              </button>

                              <div className="cc0-secondary-links">
                                <a
                                  className="secondary-btn sketchfab-action-btn"
                                  href={item.glbUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  <Download size={14} aria-hidden="true" />
                                  <span>Download .GLB</span>
                                </a>

                                <a
                                  className="secondary-btn sketchfab-action-btn cc0-page-link"
                                  href={item.pageUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  <ExternalLink size={14} aria-hidden="true" />
                                  <span>Page</span>
                                </a>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Free Photo-to-3D ($0) */}
            {activeTab === 'photo3d' && (
              <div
                id="source-panel-photo3d"
                role="tabpanel"
                aria-labelledby="source-tab-photo3d"
                className="photo3d-guide"
              >
                <p className="model-section-copy">
                  Turn 1–4 photos of your exact real-world{' '}
                  <strong>{vehicle.displayName}</strong> into an offline textured{' '}
                  <code>.GLB</code> twin for <strong>$0</strong> — no Blender or
                  3D modeling experience required.
                </p>

                <ol className="photo3d-steps">
                  <li className="photo3d-step">
                    <div className="photo3d-step-head">
                      <span className="photo3d-step-num" aria-hidden="true">
                        1
                      </span>
                      <strong>
                        Generate a textured .GLB from 1–4 car photos
                      </strong>
                    </div>
                    <p className="photo3d-step-copy">
                      Upload clean 3/4 exterior shots of your car to a free open
                      image-to-3D Space and export the result as binary{' '}
                      <code>.GLB</code>:
                    </p>
                    <div className="photo3d-links">
                      <a
                        className="primary-btn photo3d-ext-btn"
                        href={HUNYUAN_3D_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        <span>Open Hunyuan3D-2.1</span>
                      </a>
                      <a
                        className="secondary-btn photo3d-ext-btn"
                        href={TRELLIS_3D_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        <span>Open TRELLIS</span>
                      </a>
                    </div>
                  </li>

                  <li className="photo3d-step">
                    <div className="photo3d-step-head">
                      <span className="photo3d-step-num" aria-hidden="true">
                        2
                      </span>
                      <strong>Drop your .GLB into Section 2 above</strong>
                    </div>
                    <p className="photo3d-step-copy">
                      Drag &amp; drop the exported <code>.GLB</code> into Section
                      2 for instant offline IndexedDB caching, auto-grounding to{' '}
                      {vehicle.dimensions.lengthM.toFixed(2)} m, X-Ray shell
                      opacity, and click-to-place calibration across all 38 part
                      pins.
                    </p>
                  </li>

                  <li className="photo3d-step">
                    <div className="photo3d-step-head">
                      <span className="photo3d-step-num" aria-hidden="true">
                        3
                      </span>
                      <strong>
                        Optional: Optimize &amp; bundle in this repo
                      </strong>
                    </div>
                    <p className="photo3d-step-copy">
                      To compress textures/geometry and auto-register this car in{' '}
                      <code>public/models/catalog.json</code> for every visit,
                      run:
                    </p>
                    <div className="photo3d-cli-box">
                      <div className="photo3d-cli-header">
                        <span className="photo3d-cli-label">
                          <Terminal size={13} aria-hidden="true" />
                          Local optimizer CLI
                        </span>
                        <button
                          type="button"
                          className="secondary-btn photo3d-copy-btn"
                          onClick={() => void handleCopyCliCommand()}
                        >
                          {copiedCli ? (
                            <>
                              <Check size={13} aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="photo3d-cli-code">
                        <code>{importCarCliCommand}</code>
                      </pre>
                    </div>
                  </li>
                </ol>
              </div>
            )}

            {/* Tab 3: Sketchfab Preview */}
            {activeTab === 'sketchfab' && (
              <div
                id="source-panel-sketchfab"
                role="tabpanel"
                aria-labelledby="source-tab-sketchfab"
                className="model-tab-panel"
              >
                <p className="model-section-copy">
                  Preview downloadable real-world car models instantly (public
                  API, no API key), or grab the <code>.GLB</code> from Sketchfab
                  and drop it into Section 2 above for offline 38-part heatmap
                  &amp; click-to-place pin calibration.
                </p>

                <form
                  className="sketchfab-search-bar"
                  onSubmit={handleSearchSketchfab}
                >
                  <div className="directory-search-wrap sketchfab-search-input-wrap">
                    <Search
                      size={15}
                      className="directory-search-icon"
                      aria-hidden="true"
                    />
                    <input
                      className="directory-search-input"
                      type="search"
                      placeholder="e.g. 2021 Nissan X-Trail"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      aria-label="Search downloadable car models on Sketchfab"
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary-btn"
                    disabled={searching}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>{searching ? 'Searching...' : 'Search'}</span>
                  </button>
                </form>

                {searchError && (
                  <p
                    className="inline-feedback inline-feedback--error"
                    role="alert"
                  >
                    <AlertCircle size={14} aria-hidden="true" />
                    {searchError}
                  </p>
                )}

                {hasSearched &&
                  !searching &&
                  !searchError &&
                  results.length === 0 && (
                    <p className="inspector-empty-state">
                      No downloadable Sketchfab models matched &ldquo;
                      {query.trim()}&rdquo;. Try a broader model name (e.g.
                      &ldquo;{vehicle.make} {vehicle.model}&rdquo;).
                    </p>
                  )}

                {results.length > 0 && (
                  <div className="sketchfab-grid">
                    {results.map((item) => (
                      <article key={item.uid} className="sketchfab-card">
                        <div className="sketchfab-thumb-wrap">
                          {item.thumbnailUrl ? (
                            <img
                              className="sketchfab-thumb"
                              src={item.thumbnailUrl}
                              alt={item.name}
                              loading="lazy"
                            />
                          ) : (
                            <div
                              className="sketchfab-thumb-placeholder"
                              aria-hidden="true"
                            >
                              <Box size={24} />
                            </div>
                          )}
                        </div>

                        <div className="sketchfab-card-body">
                          <h4
                            className="sketchfab-card-title"
                            title={item.name}
                          >
                            {item.name}
                          </h4>
                          <span className="sketchfab-card-author">
                            by {item.author}
                          </span>
                          <div className="sketchfab-card-meta">
                            <span className="sketchfab-meta-pill">
                              {formatVertexCount(item.vertexCount)}
                            </span>
                            <span
                              className="sketchfab-meta-pill"
                              title={item.licenseLabel}
                            >
                              {item.licenseLabel}
                            </span>
                          </div>

                          <div className="sketchfab-card-actions">
                            <button
                              type="button"
                              className="primary-btn sketchfab-action-btn"
                              onClick={() => {
                                onSelectSketchfabEmbed(item);
                                onClose();
                              }}
                            >
                              <Eye size={14} aria-hidden="true" />
                              <span>Preview 3D</span>
                            </button>

                            <a
                              className="secondary-btn sketchfab-action-btn"
                              href={item.viewerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <Download size={14} aria-hidden="true" />
                              <span>Download .GLB on Sketchfab</span>
                            </a>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
