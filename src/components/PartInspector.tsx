import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  ExternalLink,
  Eye,
  History,
  Phone,
  Save,
  ShoppingBag,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  QUICK_SERVICE_PRESETS,
  type QuickServicePreset,
} from '../data/demoGarage';
import { evaluatePartHealth } from '../lib/carResolver';
import {
  compressImageFileToDataUrl,
  deleteReceiptPhoto,
  formatCurrency,
  listReceiptPhotos,
  sanitizeVendorUrl,
  saveReceiptPhoto,
} from '../lib/receiptStore';
import { useGarageStore } from '../store/useGarageStore';
import type {
  CurrencyCode,
  PartStatus,
  ReceiptPhotoRecord,
  ServiceActionType,
  Vehicle,
  VehiclePart,
  ViewMode,
} from '../types/vehicle';

export interface PartInspectorProps {
  vehicle: Vehicle;
  part: VehiclePart;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  onClose: () => void;
}

const STATUS_OPTIONS: readonly { id: PartStatus; label: string }[] = [
  { id: 'stock', label: 'Stock' },
  { id: 'replaced', label: 'Replaced' },
  { id: 'repairing', label: 'Repairing' },
  { id: 'attention', label: 'Attention' },
];

const SERVICE_ACTION_OPTIONS: readonly { id: ServiceActionType; label: string }[] = [
  { id: 'inspected', label: 'Inspected' },
  { id: 'serviced', label: 'Serviced' },
  { id: 'repaired', label: 'Repaired' },
  { id: 'replaced', label: 'Replaced' },
];

function getTodayDateInput(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoToDateInput(iso?: string): string {
  if (!iso) return '';
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed).toISOString().slice(0, 10);
}

function dateInputToIso(dateInput: string): string | undefined {
  const trimmed = dateInput.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(`${trimmed}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

function formatDisplayDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(parsed));
}

function sanitizePhoneForTel(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return hasLeadingPlus ? `+${digits}` : digits;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PartInspector({
  vehicle,
  part,
  viewMode,
  onChangeViewMode,
  onClose,
}: PartInspectorProps) {
  const updatePart = useGarageStore((s) => s.updatePart);
  const logPartService = useGarageStore((s) => s.logPartService);

  // Identity form state
  const [brand, setBrand] = useState(part.brand ?? '');
  const [partNumber, setPartNumber] = useState(part.partNumber ?? '');
  const [partNotes, setPartNotes] = useState(part.notes ?? '');
  const [identityNotice, setIdentityNotice] = useState<string | null>(null);

  // Vendor ("Where to Buy") form state
  const [storeName, setStoreName] = useState(part.vendor?.storeName ?? '');
  const [area, setArea] = useState(part.vendor?.area ?? '');
  const [phone, setPhone] = useState(part.vendor?.phone ?? '');
  const [vendorUrl, setVendorUrl] = useState(part.vendor?.url ?? '');
  const [lastPrice, setLastPrice] = useState(
    part.vendor?.lastPrice !== undefined ? String(part.vendor.lastPrice) : '',
  );
  const [vendorCurrency, setVendorCurrency] = useState<CurrencyCode>(
    part.vendor?.currency ?? vehicle.currency,
  );
  const [vendorError, setVendorError] = useState<string | null>(null);
  const [vendorNotice, setVendorNotice] = useState<string | null>(null);

  // Mechanic check & intervals state
  const [lastCheckedAt, setLastCheckedAt] = useState(
    isoToDateInput(part.mechanicCheck.lastCheckedAt),
  );
  const [lastCheckedOdometerKm, setLastCheckedOdometerKm] = useState(
    part.mechanicCheck.lastCheckedOdometerKm !== undefined
      ? String(part.mechanicCheck.lastCheckedOdometerKm)
      : '',
  );
  const [mechanicName, setMechanicName] = useState(part.mechanicCheck.mechanicName ?? '');
  const [workshopName, setWorkshopName] = useState(part.mechanicCheck.workshopName ?? '');
  const [nextCheckIntervalKm, setNextCheckIntervalKm] = useState(
    part.mechanicCheck.nextCheckIntervalKm !== undefined
      ? String(part.mechanicCheck.nextCheckIntervalKm)
      : '',
  );
  const [nextCheckIntervalMonths, setNextCheckIntervalMonths] = useState(
    part.mechanicCheck.nextCheckIntervalMonths !== undefined
      ? String(part.mechanicCheck.nextCheckIntervalMonths)
      : '',
  );
  const [mechanicNotes, setMechanicNotes] = useState(part.mechanicCheck.notes ?? '');
  const [mechanicError, setMechanicError] = useState<string | null>(null);
  const [mechanicNotice, setMechanicNotice] = useState<string | null>(null);

  // Log service form state
  const [serviceAction, setServiceAction] = useState<ServiceActionType>('serviced');
  const [serviceDate, setServiceDate] = useState(getTodayDateInput);
  const [serviceOdometerKm, setServiceOdometerKm] = useState(String(vehicle.odometerKm));
  const [serviceCost, setServiceCost] = useState('');
  const [serviceCurrency, setServiceCurrency] = useState<CurrencyCode>(
    part.vendor?.currency ?? vehicle.currency,
  );
  const [serviceVendorName, setServiceVendorName] = useState('');
  const [serviceMechanicName, setServiceMechanicName] = useState('');
  const [serviceWorkshopName, setServiceWorkshopName] = useState('');
  const [serviceNotes, setServiceNotes] = useState('');
  const [serviceResultingStatus, setServiceResultingStatus] = useState<'' | PartStatus>('');
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [serviceNotice, setServiceNotice] = useState<string | null>(null);

  // Receipt photos state
  const [receipts, setReceipts] = useState<ReceiptPhotoRecord[]>([]);
  const [receiptsLoading, setReceiptsLoading] = useState(false);
  const [receiptUploading, setReceiptUploading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [confirmDeleteReceiptId, setConfirmDeleteReceiptId] = useState<string | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<ReceiptPhotoRecord | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeTargetRef = useRef({ vehicleId: vehicle.id, partId: part.id });
  activeTargetRef.current = { vehicleId: vehicle.id, partId: part.id };

  // Reset notices and service log form only when switching vehicle or part
  useEffect(() => {
    setIdentityNotice(null);
    setVendorError(null);
    setVendorNotice(null);
    setMechanicError(null);
    setMechanicNotice(null);
    setServiceAction('serviced');
    setServiceDate(getTodayDateInput());
    setServiceOdometerKm(String(vehicle.odometerKm));
    setServiceCost('');
    setServiceCurrency(part.vendor?.currency ?? vehicle.currency);
    setServiceVendorName('');
    setServiceMechanicName('');
    setServiceWorkshopName('');
    setServiceNotes('');
    setServiceResultingStatus('');
    setServiceError(null);
    setServiceNotice(null);
    // Intentionally keyed only on vehicle.id and part.id so logging a service keeps its confirmation notice visible
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle.id, part.id]);

  // Keep service odometer draft aligned when vehicle odometer changes externally
  useEffect(() => {
    setServiceOdometerKm(String(vehicle.odometerKm));
  }, [vehicle.odometerKm]);

  // Sync Identity section when persisted identity fields change
  useEffect(() => {
    setBrand(part.brand ?? '');
    setPartNumber(part.partNumber ?? '');
    setPartNotes(part.notes ?? '');
  }, [vehicle.id, part.id, part.brand, part.partNumber, part.notes]);

  // Sync Vendor section when vendor updates (e.g. from logging service)
  useEffect(() => {
    setStoreName(part.vendor?.storeName ?? '');
    setArea(part.vendor?.area ?? '');
    setPhone(part.vendor?.phone ?? '');
    setVendorUrl(part.vendor?.url ?? '');
    setLastPrice(
      part.vendor?.lastPrice !== undefined ? String(part.vendor.lastPrice) : '',
    );
    setVendorCurrency(part.vendor?.currency ?? vehicle.currency);
  }, [
    vehicle.id,
    vehicle.currency,
    part.id,
    part.vendor?.storeName,
    part.vendor?.area,
    part.vendor?.phone,
    part.vendor?.url,
    part.vendor?.lastPrice,
    part.vendor?.currency,
  ]);

  // Sync Mechanic Check section when mechanicCheck updates
  useEffect(() => {
    setLastCheckedAt(isoToDateInput(part.mechanicCheck.lastCheckedAt));
    setLastCheckedOdometerKm(
      part.mechanicCheck.lastCheckedOdometerKm !== undefined
        ? String(part.mechanicCheck.lastCheckedOdometerKm)
        : '',
    );
    setMechanicName(part.mechanicCheck.mechanicName ?? '');
    setWorkshopName(part.mechanicCheck.workshopName ?? '');
    setNextCheckIntervalKm(
      part.mechanicCheck.nextCheckIntervalKm !== undefined
        ? String(part.mechanicCheck.nextCheckIntervalKm)
        : '',
    );
    setNextCheckIntervalMonths(
      part.mechanicCheck.nextCheckIntervalMonths !== undefined
        ? String(part.mechanicCheck.nextCheckIntervalMonths)
        : '',
    );
    setMechanicNotes(part.mechanicCheck.notes ?? '');
  }, [
    vehicle.id,
    part.id,
    part.mechanicCheck.lastCheckedAt,
    part.mechanicCheck.lastCheckedOdometerKm,
    part.mechanicCheck.mechanicName,
    part.mechanicCheck.workshopName,
    part.mechanicCheck.nextCheckIntervalKm,
    part.mechanicCheck.nextCheckIntervalMonths,
    part.mechanicCheck.notes,
  ]);

  // Load offline receipt photos for active vehicle + part
  useEffect(() => {
    let cancelled = false;
    setReceiptsLoading(true);
    setReceiptUploading(false);
    setReceiptError(null);
    setConfirmDeleteReceiptId(null);
    setPreviewReceipt(null);

    listReceiptPhotos(vehicle.id, part.id)
      .then((items) => {
        if (!cancelled) {
          setReceipts(items);
          setReceiptsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReceipts([]);
          setReceiptsLoading(false);
          setReceiptError('Unable to load offline receipt photos.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [vehicle.id, part.id]);

  // Close lightbox first or inspector drawer on Escape
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (previewReceipt) {
        setPreviewReceipt(null);
      } else {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, previewReceipt]);

  const health = useMemo(
    () => evaluatePartHealth(part, vehicle.odometerKm),
    [part, vehicle.odometerKm],
  );

  const focusSuggestion = useMemo((): { mode: ViewMode; label: string } | null => {
    if (part.zone === 'interior' && viewMode !== 'interior') {
      return { mode: 'interior', label: 'Switch to Interior View' };
    }
    if (part.zone === 'mechanical' && viewMode !== 'xray') {
      return { mode: 'xray', label: 'Switch to X-Ray View' };
    }
    if (part.zone === 'exterior' && viewMode === 'interior') {
      return { mode: 'exterior', label: 'Switch to Exterior View' };
    }
    return null;
  }, [part.zone, viewMode]);

  const healthBannerMeta = useMemo(() => {
    if (health.isOverdue) {
      return { tone: 'danger' as const, label: 'Overdue' };
    }
    if (health.effectiveStatus === 'attention') {
      return { tone: 'danger' as const, label: 'Needs Attention' };
    }
    if (health.effectiveStatus === 'repairing') {
      return { tone: 'warn' as const, label: 'Repairing' };
    }
    if (health.isDueSoon) {
      return { tone: 'warn' as const, label: 'Due Soon' };
    }
    if (health.effectiveStatus === 'replaced') {
      return { tone: 'ok' as const, label: 'Replaced · Healthy' };
    }
    return { tone: 'stock' as const, label: 'Stock · OK' };
  }, [health]);

  const safeVendorUrl = useMemo(() => sanitizeVendorUrl(vendorUrl), [vendorUrl]);
  const hasInvalidVendorUrl = vendorUrl.trim().length > 0 && safeVendorUrl === null;
  const safeTelHref = useMemo(() => sanitizePhoneForTel(phone), [phone]);
  const parsedLastPricePreview = useMemo(() => {
    if (!lastPrice.trim()) return undefined;
    const n = Number(lastPrice);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }, [lastPrice]);

  const sortedHistory = useMemo(() => {
    return [...part.serviceHistory]
      .map((record, index) => ({ record, index }))
      .sort((a, b) => {
        const dateDiff = Date.parse(b.record.date) - Date.parse(a.record.date);
        if (Number.isFinite(dateDiff) && dateDiff !== 0) {
          return dateDiff;
        }
        return b.index - a.index;
      })
      .map((entry) => entry.record);
  }, [part.serviceHistory]);

  const orderedQuickPresets = useMemo(() => {
    const recommended: QuickServicePreset[] = [];
    const others: QuickServicePreset[] = [];
    for (const preset of QUICK_SERVICE_PRESETS) {
      if (preset.recommendedPartIds?.includes(part.id)) {
        recommended.push(preset);
      } else {
        others.push(preset);
      }
    }
    return [...recommended, ...others];
  }, [part.id]);

  function handleApplyQuickPreset(preset: QuickServicePreset) {
    setServiceAction(preset.action);
    setServiceNotes(preset.notes);
    setServiceCost(
      String(
        serviceCurrency === 'USD' ? preset.defaultCostUsd : preset.defaultCostBdt,
      ),
    );
    setServiceError(null);
    setServiceNotice(null);
  }

  function handleStatusSelect(status: PartStatus) {
    updatePart(vehicle.id, part.id, { status });
  }

  function handleSaveIdentity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updatePart(vehicle.id, part.id, {
      brand: brand.trim() || undefined,
      partNumber: partNumber.trim() || undefined,
      notes: partNotes.trim() || undefined,
    });
    setIdentityNotice('Part identity saved.');
  }

  function handleSaveVendor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setVendorError(null);
    setVendorNotice(null);

    const trimmedUrl = vendorUrl.trim();
    const validatedUrl = trimmedUrl ? sanitizeVendorUrl(trimmedUrl) : null;
    if (trimmedUrl && !validatedUrl) {
      setVendorError('Store URL must start with http:// or https:// and be a valid URL.');
      return;
    }

    let parsedPrice: number | undefined;
    if (lastPrice.trim().length > 0) {
      const numeric = Number(lastPrice);
      if (!Number.isFinite(numeric) || numeric < 0) {
        setVendorError('Last price must be a non-negative number.');
        return;
      }
      parsedPrice = numeric;
    }

    updatePart(vehicle.id, part.id, {
      vendor: {
        storeName: storeName.trim(),
        area: area.trim() || undefined,
        phone: phone.trim() || undefined,
        url: validatedUrl ?? undefined,
        lastPrice: parsedPrice,
        currency: vendorCurrency,
      },
    });
    if (validatedUrl) {
      setVendorUrl(validatedUrl);
    }
    setVendorNotice('Vendor details saved.');
  }

  function handleSaveMechanicCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMechanicError(null);
    setMechanicNotice(null);

    let parsedCheckedOdo: number | undefined;
    if (lastCheckedOdometerKm.trim().length > 0) {
      const n = Number(lastCheckedOdometerKm);
      if (!Number.isFinite(n) || n < 0) {
        setMechanicError('Last checked odometer must be 0 or greater.');
        return;
      }
      parsedCheckedOdo = Math.round(n);
    }

    let parsedIntervalKm: number | undefined;
    if (nextCheckIntervalKm.trim().length > 0) {
      const n = Number(nextCheckIntervalKm);
      if (!Number.isFinite(n) || n <= 0) {
        setMechanicError('Check interval (km) must be greater than 0.');
        return;
      }
      parsedIntervalKm = Math.round(n);
    }

    let parsedIntervalMonths: number | undefined;
    if (nextCheckIntervalMonths.trim().length > 0) {
      const n = Number(nextCheckIntervalMonths);
      if (!Number.isFinite(n) || n <= 0) {
        setMechanicError('Check interval (months) must be greater than 0.');
        return;
      }
      parsedIntervalMonths = Math.round(n);
    }

    const parsedDateIso = lastCheckedAt.trim() ? dateInputToIso(lastCheckedAt) : undefined;
    if (lastCheckedAt.trim() && !parsedDateIso) {
      setMechanicError('Last checked date is invalid.');
      return;
    }

    updatePart(vehicle.id, part.id, {
      mechanicCheck: {
        lastCheckedAt: parsedDateIso,
        lastCheckedOdometerKm: parsedCheckedOdo,
        mechanicName: mechanicName.trim() || undefined,
        workshopName: workshopName.trim() || undefined,
        nextCheckIntervalKm: parsedIntervalKm,
        nextCheckIntervalMonths: parsedIntervalMonths,
        notes: mechanicNotes.trim() || undefined,
      },
    });
    setMechanicNotice('Mechanic check schedule saved.');
  }

  function handleLogService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServiceError(null);
    setServiceNotice(null);

    const parsedOdo = Number(serviceOdometerKm);
    if (!Number.isFinite(parsedOdo) || parsedOdo < 0) {
      setServiceError('Service odometer must be 0 or greater.');
      return;
    }

    let parsedCost: number | undefined;
    if (serviceCost.trim().length > 0) {
      const n = Number(serviceCost);
      if (!Number.isFinite(n) || n < 0) {
        setServiceError('Service cost must be 0 or greater.');
        return;
      }
      parsedCost = n;
    }

    const parsedDateIso = dateInputToIso(serviceDate) ?? new Date().toISOString();
    const logged = logPartService(vehicle.id, part.id, {
      action: serviceAction,
      date: parsedDateIso,
      odometerKm: Math.round(parsedOdo),
      cost: parsedCost,
      currency: serviceCurrency,
      vendorName: serviceVendorName.trim() || undefined,
      mechanicName: serviceMechanicName.trim() || undefined,
      workshopName: serviceWorkshopName.trim() || undefined,
      notes: serviceNotes.trim() || undefined,
      resultingStatus: serviceResultingStatus || undefined,
    });

    if (!logged) {
      setServiceError('Unable to record service event for this part.');
      return;
    }

    const nextOdometer = Math.max(vehicle.odometerKm, logged.odometerKm);
    setServiceAction('serviced');
    setServiceDate(getTodayDateInput());
    setServiceOdometerKm(String(nextOdometer));
    setServiceCost('');
    setServiceVendorName('');
    setServiceMechanicName('');
    setServiceWorkshopName('');
    setServiceNotes('');
    setServiceResultingStatus('');
    setServiceNotice(
      `Logged ${logged.action} at ${logged.odometerKm.toLocaleString()} km.`,
    );
  }

  async function handleReceiptUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    const targetVehicleId = vehicle.id;
    const targetPartId = part.id;
    const isStillActiveTarget = () =>
      activeTargetRef.current.vehicleId === targetVehicleId &&
      activeTargetRef.current.partId === targetPartId;

    setReceiptError(null);
    setReceiptUploading(true);
    try {
      const compressed = await compressImageFileToDataUrl(file);
      const saved = await saveReceiptPhoto({
        vehicleId: targetVehicleId,
        partId: targetPartId,
        fileName: compressed.fileName,
        mimeType: compressed.mimeType,
        sizeBytes: compressed.sizeBytes,
        dataUrl: compressed.dataUrl,
      });
      if (isStillActiveTarget()) {
        setReceipts((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      }
    } catch (error) {
      if (isStillActiveTarget()) {
        setReceiptError(
          error instanceof Error
            ? error.message
            : 'Unable to save receipt photo offline.',
        );
      }
    } finally {
      if (isStillActiveTarget()) {
        setReceiptUploading(false);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  async function handleConfirmDeleteReceipt(id: string) {
    setReceiptError(null);
    try {
      await deleteReceiptPhoto(id);
      setReceipts((prev) => prev.filter((item) => item.id !== id));
      setConfirmDeleteReceiptId(null);
      if (previewReceipt?.id === id) {
        setPreviewReceipt(null);
      }
    } catch {
      setReceiptError('Unable to delete receipt photo. Please try again.');
    }
  }

  return (
    <>
      <div
        className="inspector-scrim"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        className="inspector-drawer"
        aria-label={`Part Inspector: ${part.name}`}
      >
        <div className="inspector-header">
          <div className="inspector-header-main">
            <div className="inspector-title-row">
              <h2 className="inspector-title">{part.name}</h2>
              <button
                type="button"
                className="inspector-close-btn"
                onClick={onClose}
                aria-label="Close part inspector"
                title="Close (Esc)"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="inspector-meta-row">
              <span className="inspector-zone-badge">{part.zone}</span>
              <span className="inspector-category-text">{part.category}</span>
              {focusSuggestion && (
                <button
                  type="button"
                  className="focus-mode-btn"
                  onClick={() => onChangeViewMode(focusSuggestion.mode)}
                >
                  <Eye size={13} aria-hidden="true" />
                  <span>{focusSuggestion.label}</span>
                </button>
              )}
            </div>
          </div>

          <div
            className={`health-banner health-banner--${healthBannerMeta.tone}`}
            role="status"
            aria-live="polite"
          >
            <div className="health-banner-head">
              {healthBannerMeta.tone === 'danger' ? (
                <AlertTriangle size={15} aria-hidden="true" />
              ) : healthBannerMeta.tone === 'warn' ? (
                <Clock size={15} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} aria-hidden="true" />
              )}
              <span className="health-banner-pill">{healthBannerMeta.label}</span>
            </div>
            <div className="health-banner-metrics">
              {health.kmRemaining !== null && (
                <span className="health-metric-chip">
                  {health.kmRemaining <= 0
                    ? `${Math.abs(health.kmRemaining).toLocaleString()} km overdue`
                    : `${health.kmRemaining.toLocaleString()} km remaining`}
                </span>
              )}
              {health.daysRemaining !== null && (
                <span className="health-metric-chip">
                  {health.daysRemaining <= 0
                    ? `${Math.abs(health.daysRemaining)} days overdue`
                    : `${health.daysRemaining} days remaining`}
                </span>
              )}
              {health.kmRemaining === null && health.daysRemaining === null && (
                <span className="health-metric-empty">
                  No baseline check recorded yet — log a check or service below.
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="inspector-body">
          {/* Section 1: Status & Identity */}
          <section className="inspector-section" aria-label="Status and identity">
            <h3 className="inspector-section-title">
              <Wrench size={14} aria-hidden="true" />
              Status &amp; Identity
            </h3>

            <div
              className="status-btn-group"
              role="group"
              aria-label="Part status"
            >
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={part.status === opt.id}
                  className={`status-choice-btn status-choice-btn--${opt.id} ${
                    part.status === opt.id ? 'is-active' : ''
                  }`}
                  onClick={() => handleStatusSelect(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <form className="inspector-form" onSubmit={handleSaveIdentity}>
              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">OEM / Brand</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. Toyota Genuine"
                    value={brand}
                    onChange={(e) => {
                      setBrand(e.target.value);
                      setIdentityNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Part Number</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. 90915-YZZD2"
                    value={partNumber}
                    onChange={(e) => {
                      setPartNumber(e.target.value);
                      setIdentityNotice(null);
                    }}
                  />
                </label>
              </div>

              <label className="field-group">
                <span className="field-label">Part Notes</span>
                <textarea
                  className="field-textarea"
                  rows={2}
                  placeholder="Fitment specs, warranty info, paint code..."
                  value={partNotes}
                  onChange={(e) => {
                    setPartNotes(e.target.value);
                    setIdentityNotice(null);
                  }}
                />
              </label>

              <div className="inspector-form-footer">
                <button type="submit" className="secondary-btn">
                  <Save size={14} aria-hidden="true" />
                  Save Identity
                </button>
                {identityNotice && (
                  <span className="inline-feedback inline-feedback--ok" role="status">
                    <Check size={13} aria-hidden="true" />
                    {identityNotice}
                  </span>
                )}
              </div>
            </form>
          </section>

          {/* Section 2: Where to Buy */}
          <section className="inspector-section" aria-label="Where to buy">
            <h3 className="inspector-section-title">
              <ShoppingBag size={14} aria-hidden="true" />
              Where to Buy
            </h3>

            <form className="inspector-form" onSubmit={handleSaveVendor}>
              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Store / Vendor</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. Navana Auto Parts"
                    value={storeName}
                    onChange={(e) => {
                      setStoreName(e.target.value);
                      setVendorNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Local Area / Market</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. Tejgaon, Dhaka"
                    value={area}
                    onChange={(e) => {
                      setArea(e.target.value);
                      setVendorNotice(null);
                    }}
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Phone</span>
                  <input
                    className="field-input"
                    type="tel"
                    placeholder="+8801711000000"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      setVendorNotice(null);
                    }}
                  />
                </label>

                <div className="field-group">
                  <span className="field-label">Quick Contact</span>
                  <div className="vendor-action-links">
                    {safeTelHref ? (
                      <a className="inspector-link-btn" href={`tel:${safeTelHref}`}>
                        <Phone size={13} aria-hidden="true" />
                        <span>Call Store</span>
                      </a>
                    ) : (
                      <span className="inspector-muted-hint">Add valid phone</span>
                    )}
                    {safeVendorUrl && (
                      <a
                        className="inspector-link-btn inspector-link-btn--accent"
                        href={safeVendorUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>Open Store</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>

              <label className="field-group">
                <span className="field-label">Online Store URL</span>
                <input
                  className={`field-input ${hasInvalidVendorUrl ? 'is-invalid' : ''}`}
                  type="text"
                  inputMode="url"
                  spellCheck={false}
                  placeholder="https://example.com/part"
                  value={vendorUrl}
                  onChange={(e) => {
                    setVendorUrl(e.target.value);
                    setVendorError(null);
                    setVendorNotice(null);
                  }}
                />
                {hasInvalidVendorUrl && (
                  <span className="inline-feedback inline-feedback--error" role="alert">
                    <AlertCircle size={13} aria-hidden="true" />
                    Only http:// and https:// URLs are allowed.
                  </span>
                )}
              </label>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">
                    Last Price ({formatCurrency(parsedLastPricePreview, vendorCurrency)})
                  </span>
                  <input
                    className="field-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="e.g. 9500"
                    value={lastPrice}
                    onChange={(e) => {
                      setLastPrice(e.target.value);
                      setVendorError(null);
                      setVendorNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Currency</span>
                  <select
                    className="field-select"
                    value={vendorCurrency}
                    onChange={(e) => {
                      setVendorCurrency(e.target.value as CurrencyCode);
                      setVendorNotice(null);
                    }}
                  >
                    <option value="BDT">BDT (৳)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                </label>
              </div>

              {vendorError && (
                <p className="inline-feedback inline-feedback--error" role="alert">
                  <AlertCircle size={13} aria-hidden="true" />
                  {vendorError}
                </p>
              )}

              <div className="inspector-form-footer">
                <button type="submit" className="secondary-btn">
                  <Save size={14} aria-hidden="true" />
                  Save Vendor
                </button>
                {vendorNotice && (
                  <span className="inline-feedback inline-feedback--ok" role="status">
                    <Check size={13} aria-hidden="true" />
                    {vendorNotice}
                  </span>
                )}
              </div>
            </form>
          </section>

          {/* Section 3: Mechanic Check & Intervals */}
          <section className="inspector-section" aria-label="Mechanic check and intervals">
            <h3 className="inspector-section-title">
              <Calendar size={14} aria-hidden="true" />
              Mechanic Check &amp; Intervals
            </h3>

            <form className="inspector-form" onSubmit={handleSaveMechanicCheck}>
              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Last Checked Date</span>
                  <input
                    className="field-input"
                    type="date"
                    value={lastCheckedAt}
                    onChange={(e) => {
                      setLastCheckedAt(e.target.value);
                      setMechanicError(null);
                      setMechanicNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Checked Odometer (km)</span>
                  <input
                    className="field-input"
                    type="number"
                    min={0}
                    placeholder={String(vehicle.odometerKm)}
                    value={lastCheckedOdometerKm}
                    onChange={(e) => {
                      setLastCheckedOdometerKm(e.target.value);
                      setMechanicError(null);
                      setMechanicNotice(null);
                    }}
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Mechanic Name</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. Kamrul Hasan"
                    value={mechanicName}
                    onChange={(e) => {
                      setMechanicName(e.target.value);
                      setMechanicNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Workshop</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder="e.g. Tejgaon Auto Care"
                    value={workshopName}
                    onChange={(e) => {
                      setWorkshopName(e.target.value);
                      setMechanicNotice(null);
                    }}
                  />
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Interval (km)</span>
                  <input
                    className="field-input"
                    type="number"
                    min={1}
                    placeholder="e.g. 5000"
                    value={nextCheckIntervalKm}
                    onChange={(e) => {
                      setNextCheckIntervalKm(e.target.value);
                      setMechanicError(null);
                      setMechanicNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Interval (months)</span>
                  <input
                    className="field-input"
                    type="number"
                    min={1}
                    placeholder="e.g. 6"
                    value={nextCheckIntervalMonths}
                    onChange={(e) => {
                      setNextCheckIntervalMonths(e.target.value);
                      setMechanicError(null);
                      setMechanicNotice(null);
                    }}
                  />
                </label>
              </div>

              <label className="field-group">
                <span className="field-label">Mechanic Notes</span>
                <textarea
                  className="field-textarea"
                  rows={2}
                  placeholder="Wear measurement, pad thickness, voltage reading..."
                  value={mechanicNotes}
                  onChange={(e) => {
                    setMechanicNotes(e.target.value);
                    setMechanicNotice(null);
                  }}
                />
              </label>

              {mechanicError && (
                <p className="inline-feedback inline-feedback--error" role="alert">
                  <AlertCircle size={13} aria-hidden="true" />
                  {mechanicError}
                </p>
              )}

              <div className="inspector-form-footer">
                <button type="submit" className="secondary-btn">
                  <Save size={14} aria-hidden="true" />
                  Save Check &amp; Intervals
                </button>
                {mechanicNotice && (
                  <span className="inline-feedback inline-feedback--ok" role="status">
                    <Check size={13} aria-hidden="true" />
                    {mechanicNotice}
                  </span>
                )}
              </div>
            </form>
          </section>

          {/* Section 4: Log Service / Replacement */}
          <section className="inspector-section" aria-label="Log service or replacement">
            <h3 className="inspector-section-title">
              <ClipboardList size={14} aria-hidden="true" />
              Log Service / Replacement
            </h3>

            <div
              className="quick-preset-row"
              role="group"
              aria-label="Quick service templates"
            >
              {orderedQuickPresets.map((preset) => {
                const isRecommended = Boolean(
                  preset.recommendedPartIds?.includes(part.id),
                );
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`quick-preset-chip ${
                      isRecommended ? 'is-recommended' : ''
                    }`}
                    onClick={() => handleApplyQuickPreset(preset)}
                    title={
                      isRecommended
                        ? `Recommended for ${part.name} — pre-fills form`
                        : 'Pre-fill service form with template'
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <form className="inspector-form" onSubmit={handleLogService}>
              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Action</span>
                  <select
                    className="field-select"
                    value={serviceAction}
                    onChange={(e) => {
                      setServiceAction(e.target.value as ServiceActionType);
                      setServiceNotice(null);
                    }}
                  >
                    {SERVICE_ACTION_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field-group">
                  <span className="field-label">Date</span>
                  <input
                    className="field-input"
                    type="date"
                    value={serviceDate}
                    onChange={(e) => {
                      setServiceDate(e.target.value);
                      setServiceNotice(null);
                    }}
                    required
                  />
                </label>
              </div>

              <div className="form-grid-3">
                <label className="field-group">
                  <span className="field-label">Odometer (km)</span>
                  <input
                    className="field-input"
                    type="number"
                    min={0}
                    value={serviceOdometerKm}
                    onChange={(e) => {
                      setServiceOdometerKm(e.target.value);
                      setServiceError(null);
                      setServiceNotice(null);
                    }}
                    required
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Cost</span>
                  <input
                    className="field-input"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="Optional"
                    value={serviceCost}
                    onChange={(e) => {
                      setServiceCost(e.target.value);
                      setServiceError(null);
                      setServiceNotice(null);
                    }}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Currency</span>
                  <select
                    className="field-select"
                    value={serviceCurrency}
                    onChange={(e) => setServiceCurrency(e.target.value as CurrencyCode)}
                  >
                    <option value="BDT">BDT</option>
                    <option value="USD">USD</option>
                  </select>
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Vendor (optional)</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder={storeName || 'Parts store'}
                    value={serviceVendorName}
                    onChange={(e) => setServiceVendorName(e.target.value)}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Resulting Status</span>
                  <select
                    className="field-select"
                    value={serviceResultingStatus}
                    onChange={(e) =>
                      setServiceResultingStatus(e.target.value as '' | PartStatus)
                    }
                  >
                    <option value="">Auto from action</option>
                    <option value="stock">Stock</option>
                    <option value="replaced">Replaced</option>
                    <option value="repairing">Repairing</option>
                    <option value="attention">Attention</option>
                  </select>
                </label>
              </div>

              <div className="form-grid-2">
                <label className="field-group">
                  <span className="field-label">Mechanic (optional)</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder={mechanicName || 'Technician name'}
                    value={serviceMechanicName}
                    onChange={(e) => setServiceMechanicName(e.target.value)}
                  />
                </label>

                <label className="field-group">
                  <span className="field-label">Workshop (optional)</span>
                  <input
                    className="field-input"
                    type="text"
                    placeholder={workshopName || 'Garage / shop'}
                    value={serviceWorkshopName}
                    onChange={(e) => setServiceWorkshopName(e.target.value)}
                  />
                </label>
              </div>

              <label className="field-group">
                <span className="field-label">Service Notes (optional)</span>
                <textarea
                  className="field-textarea"
                  rows={2}
                  placeholder="Summary of work performed..."
                  value={serviceNotes}
                  onChange={(e) => setServiceNotes(e.target.value)}
                />
              </label>

              {serviceError && (
                <p className="inline-feedback inline-feedback--error" role="alert">
                  <AlertCircle size={13} aria-hidden="true" />
                  {serviceError}
                </p>
              )}

              {serviceNotice && (
                <div className="inspector-toast" role="status">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>{serviceNotice}</span>
                </div>
              )}

              <button type="submit" className="primary-btn">
                <ClipboardList size={15} aria-hidden="true" />
                Log Service Event
              </button>
            </form>
          </section>

          {/* Section 5: Service History Timeline */}
          <section className="inspector-section" aria-label="Service history timeline">
            <div className="inspector-section-head">
              <h3 className="inspector-section-title">
                <History size={14} aria-hidden="true" />
                Service History
              </h3>
              <span className="inspector-count-pill">{sortedHistory.length}</span>
            </div>

            {sortedHistory.length === 0 ? (
              <p className="inspector-empty-state">
                No service or replacement events logged for this part yet. Use the form above
                to build a chronological maintenance timeline.
              </p>
            ) : (
              <ol className="service-timeline">
                {sortedHistory.map((item) => (
                  <li key={item.id} className="timeline-item">
                    <div className="timeline-item-top">
                      <span className={`timeline-action-badge timeline-action-badge--${item.action}`}>
                        {item.action}
                      </span>
                      <span className="timeline-date">{formatDisplayDate(item.date)}</span>
                      <span className="timeline-odo">
                        {item.odometerKm.toLocaleString()} km
                      </span>
                      {item.cost !== undefined && (
                        <span className="timeline-cost">
                          {formatCurrency(item.cost, item.currency)}
                        </span>
                      )}
                    </div>
                    {(item.vendorName || item.mechanicName || item.workshopName) && (
                      <div className="timeline-meta">
                        {[
                          item.vendorName ? `Vendor: ${item.vendorName}` : null,
                          item.mechanicName ? `Mechanic: ${item.mechanicName}` : null,
                          item.workshopName ? `Workshop: ${item.workshopName}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                    {item.notes && <p className="timeline-notes">{item.notes}</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>

          {/* Section 6: Offline Receipt Photos */}
          <section className="inspector-section" aria-label="Offline receipt photos">
            <div className="inspector-section-head">
              <h3 className="inspector-section-title">
                <Camera size={14} aria-hidden="true" />
                Receipt Photos
              </h3>
              <span className="inspector-count-pill">{receipts.length}</span>
            </div>

            <div className="receipt-upload-row">
              <input
                ref={fileInputRef}
                id={`receipt-upload-${part.id}`}
                className="receipt-file-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleReceiptUpload}
                disabled={receiptUploading}
              />
              <label
                htmlFor={`receipt-upload-${part.id}`}
                className={`receipt-upload-btn ${receiptUploading ? 'is-disabled' : ''}`}
              >
                <Upload size={14} aria-hidden="true" />
                <span>
                  {receiptUploading ? 'Compressing & saving...' : 'Upload Receipt Photo'}
                </span>
              </label>
              <span className="receipt-upload-hint">
                JPEG, PNG, WebP · max 5 MB · stored offline in IndexedDB
              </span>
            </div>

            {receiptError && (
              <p className="inline-feedback inline-feedback--error" role="alert">
                <AlertCircle size={13} aria-hidden="true" />
                {receiptError}
              </p>
            )}

            {receiptsLoading ? (
              <p className="inspector-empty-state">Loading saved receipt photos...</p>
            ) : receipts.length === 0 ? (
              <p className="inspector-empty-state">
                No receipt photos attached to this part yet. Upload a workshop invoice or
                parts bill for offline access.
              </p>
            ) : (
              <div className="receipt-grid">
                {receipts.map((photo) => {
                  const isConfirming = confirmDeleteReceiptId === photo.id;
                  return (
                    <div key={photo.id} className="receipt-card">
                      <button
                        type="button"
                        className="receipt-thumb-btn"
                        onClick={() => setPreviewReceipt(photo)}
                        aria-label={`Preview receipt ${photo.fileName}`}
                      >
                        <img
                          className="receipt-thumb-img"
                          src={photo.dataUrl}
                          alt={photo.fileName}
                        />
                      </button>
                      <div className="receipt-card-meta">
                        <span className="receipt-file-name" title={photo.fileName}>
                          {photo.fileName}
                        </span>
                        <span className="receipt-file-sub">
                          {formatFileSize(photo.sizeBytes)} ·{' '}
                          {formatDisplayDate(photo.createdAt)}
                        </span>
                      </div>
                      <div className="receipt-card-actions">
                        {isConfirming ? (
                          <div className="inline-confirm-row">
                            <button
                              type="button"
                              className="danger-confirm-btn"
                              onClick={() => void handleConfirmDeleteReceipt(photo.id)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="ghost-cancel-btn"
                              onClick={() => setConfirmDeleteReceiptId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="receipt-delete-btn"
                            onClick={() => setConfirmDeleteReceiptId(photo.id)}
                            aria-label={`Delete receipt ${photo.fileName}`}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </aside>

      {previewReceipt && (
        <div
          className="receipt-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Receipt preview: ${previewReceipt.fileName}`}
          onClick={() => setPreviewReceipt(null)}
        >
          <div
            className="receipt-lightbox-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="receipt-lightbox-header">
              <div className="receipt-lightbox-title-wrap">
                <strong className="receipt-lightbox-title">
                  {previewReceipt.fileName}
                </strong>
                <span className="receipt-lightbox-sub">
                  {formatFileSize(previewReceipt.sizeBytes)} ·{' '}
                  {formatDisplayDate(previewReceipt.createdAt)}
                </span>
              </div>
              <button
                type="button"
                className="inspector-close-btn"
                onClick={() => setPreviewReceipt(null)}
                aria-label="Close receipt preview"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="receipt-lightbox-stage">
              <img
                className="receipt-lightbox-img"
                src={previewReceipt.dataUrl}
                alt={previewReceipt.fileName}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
