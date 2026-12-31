import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Box,
  Car,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Gauge,
  Layers,
  ListFilter,
  Moon,
  Pencil,
  Plus,
  Search,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { BackupReportModal } from './components/BackupReportModal';
import { ModelSourceModal } from './components/ModelSourceModal';
import { PartInspector } from './components/PartInspector';
import { createDemoVehicles, VEHICLE_PAINT_SWATCHES } from './data/demoGarage';
import { summarizeVehicleHealth } from './lib/backup';
import { DEFAULT_PAINT_COLOR, evaluatePartHealth } from './lib/carResolver';
import {
  buildMaintenanceQueue,
  type MaintenanceQueueItem,
} from './lib/maintenanceIntel';
import { deleteVehicleModel, type SketchfabCarResult } from './lib/modelStore';
import { deleteReceiptsForVehicle, formatCurrency } from './lib/receiptStore';
import { useGarageStore } from './store/useGarageStore';
import type {
  CurrencyCode,
  PartHealthEvaluation,
  PartZone,
  VehicleCustomModelMeta,
  VehiclePart,
  ViewMode,
} from './types/vehicle';

const SceneViewport = lazy(() =>
  import('./scene/SceneViewport').then((m) => ({ default: m.SceneViewport })),
);

type ThemeMode = 'dark' | 'light';
type ZoneFilter = 'all' | PartZone;
type StatusFilter =
  | 'all'
  | 'attention'
  | 'due_soon'
  | 'repairing'
  | 'replaced'
  | 'stock';

const VIEW_MODES: readonly { id: ViewMode; label: string }[] = [
  { id: 'exterior', label: 'Exterior' },
  { id: 'interior', label: 'Interior' },
  { id: 'xray', label: 'X-Ray' },
];

const ZONE_FILTERS: readonly { id: ZoneFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'exterior', label: 'Exterior' },
  { id: 'interior', label: 'Interior' },
  { id: 'mechanical', label: 'Mechanical' },
];

const STATUS_FILTERS: readonly { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'attention', label: 'Attention' },
  { id: 'due_soon', label: 'Due Soon' },
  { id: 'repairing', label: 'Repairing' },
  { id: 'replaced', label: 'Replaced' },
  { id: 'stock', label: 'Stock' },
];

function getDirectoryBadge(health: PartHealthEvaluation): {
  label: string;
  tone: 'attention' | 'repairing' | 'replaced' | 'stock';
} {
  if (health.isOverdue) {
    return { label: 'Overdue', tone: 'attention' };
  }
  if (health.effectiveStatus === 'attention') {
    return { label: 'Attention', tone: 'attention' };
  }
  if (health.effectiveStatus === 'repairing') {
    return { label: 'Repairing', tone: 'repairing' };
  }
  if (health.isDueSoon) {
    return { label: 'Due Soon', tone: 'repairing' };
  }
  if (health.effectiveStatus === 'replaced') {
    return { label: 'Replaced', tone: 'replaced' };
  }
  return { label: 'Stock', tone: 'stock' };
}

function getDirectorySubline(part: VehiclePart, health: PartHealthEvaluation): string {
  if (health.kmRemaining !== null) {
    return health.kmRemaining <= 0
      ? `${Math.abs(health.kmRemaining).toLocaleString()} km overdue`
      : `${health.kmRemaining.toLocaleString()} km left`;
  }
  if (health.daysRemaining !== null) {
    return health.daysRemaining <= 0
      ? `${Math.abs(health.daysRemaining)} d overdue`
      : `${health.daysRemaining} d left`;
  }
  if (part.brand) {
    return part.brand;
  }
  if (part.vendor?.storeName) {
    return part.vendor.storeName;
  }
  return part.category;
}

function getQueueUrgencyBadge(urgency: MaintenanceQueueItem['urgency']): {
  label: string;
  tone: 'attention' | 'repairing';
} {
  if (urgency === 'overdue') {
    return { label: 'Overdue', tone: 'attention' };
  }
  if (urgency === 'attention') {
    return { label: 'Attention', tone: 'attention' };
  }
  if (urgency === 'repairing') {
    return { label: 'Repairing', tone: 'repairing' };
  }
  return { label: 'Due Soon', tone: 'repairing' };
}

export function App() {
  const vehicles = useGarageStore((s) => s.vehicles);
  const activeVehicleId = useGarageStore((s) => s.activeVehicleId);
  const viewMode = useGarageStore((s) => s.viewMode);
  const selectedPartId = useGarageStore((s) => s.selectedPartId);
  const hydrated = useGarageStore((s) => s.hydrated);
  const hydrate = useGarageStore((s) => s.hydrate);
  const addVehicle = useGarageStore((s) => s.addVehicle);
  const setActiveVehicle = useGarageStore((s) => s.setActiveVehicle);
  const updateOdometer = useGarageStore((s) => s.updateOdometer);
  const setViewMode = useGarageStore((s) => s.setViewMode);
  const selectPart = useGarageStore((s) => s.selectPart);
  const setVehicleCustomModel = useGarageStore((s) => s.setVehicleCustomModel);
  const setVehicleRenderSource = useGarageStore((s) => s.setVehicleRenderSource);
  const updateVehicleBodyProfile = useGarageStore((s) => s.updateVehicleBodyProfile);
  const rotateVehicleCustomModel = useGarageStore((s) => s.rotateVehicleCustomModel);
  const updatePartAnchor = useGarageStore((s) => s.updatePartAnchor);
  const resetPartAnchors = useGarageStore((s) => s.resetPartAnchors);
  const replaceGarageState = useGarageStore((s) => s.replaceGarageState);
  const removeVehicle = useGarageStore((s) => s.removeVehicle);

  const maxVehicleYear = new Date().getFullYear() + 1;

  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [toolsModalMode, setToolsModalMode] = useState<'backup' | 'report' | null>(null);
  const [year, setYear] = useState('2021');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [paintColor, setPaintColor] = useState(DEFAULT_PAINT_COLOR);
  const [odometerKm, setOdometerKm] = useState('42000');
  const [currency, setCurrency] = useState<CurrencyCode>('BDT');
  const [confirmRemoveVehicleId, setConfirmRemoveVehicleId] = useState<string | null>(null);

  // Inline odometer quick-edit state
  const [editingOdometer, setEditingOdometer] = useState(false);
  const [odometerDraft, setOdometerDraft] = useState('');
  const [odometerError, setOdometerError] = useState<string | null>(null);

  // Compact Parts Directory filters
  const [partSearch, setPartSearch] = useState('');
  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const activeVehicle = useMemo(
    () => vehicles.find((v) => v.id === activeVehicleId) ?? vehicles[0] ?? null,
    [vehicles, activeVehicleId],
  );

  const selectedPart = useMemo(
    () => activeVehicle?.parts.find((p) => p.id === selectedPartId) ?? null,
    [activeVehicle, selectedPartId],
  );

  // Reset inline odometer editor when active vehicle changes
  useEffect(() => {
    setEditingOdometer(false);
    setOdometerError(null);
    if (activeVehicle) {
      setOdometerDraft(String(activeVehicle.odometerKm));
    }
  }, [activeVehicle?.id, activeVehicle?.odometerKm]);

  const evaluatedParts = useMemo(() => {
    if (!activeVehicle) return [];
    return activeVehicle.parts.map((part) => ({
      part,
      health: evaluatePartHealth(part, activeVehicle.odometerKm),
    }));
  }, [activeVehicle]);

  const healthSummary = useMemo(
    () => (activeVehicle ? summarizeVehicleHealth(activeVehicle) : null),
    [activeVehicle],
  );

  const maintenanceQueue = useMemo<MaintenanceQueueItem[]>(
    () => (activeVehicle ? buildMaintenanceQueue(activeVehicle) : []),
    [activeVehicle],
  );

  const demoVehicleIds = useMemo(
    () => createDemoVehicles().map((v) => v.id),
    [],
  );

  const allDemoVehiclesLoaded = useMemo(() => {
    const existingIds = new Set(vehicles.map((v) => v.id));
    return demoVehicleIds.every((id) => existingIds.has(id));
  }, [vehicles, demoVehicleIds]);

  const formattedTotalSpend = useMemo(() => {
    if (!activeVehicle || !healthSummary) return '—';
    const { BDT, USD } = healthSummary.spendByCurrency;
    if (BDT === 0 && USD === 0) {
      return formatCurrency(0, activeVehicle.currency);
    }
    return [
      BDT > 0 ? formatCurrency(BDT, 'BDT') : null,
      USD > 0 ? formatCurrency(USD, 'USD') : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }, [activeVehicle, healthSummary]);

  const partZoneCounts = useMemo(() => {
    if (!activeVehicle) {
      return { exterior: 0, interior: 0, mechanical: 0, total: 0 };
    }
    let exterior = 0;
    let interior = 0;
    let mechanical = 0;
    for (const part of activeVehicle.parts) {
      if (part.zone === 'exterior') exterior += 1;
      else if (part.zone === 'interior') interior += 1;
      else mechanical += 1;
    }
    return {
      exterior,
      interior,
      mechanical,
      total: activeVehicle.parts.length,
    };
  }, [activeVehicle]);

  const filteredDirectoryParts = useMemo(() => {
    const query = partSearch.trim().toLowerCase();
    return evaluatedParts.filter(({ part, health }) => {
      if (zoneFilter !== 'all' && part.zone !== zoneFilter) {
        return false;
      }
      if (statusFilter === 'attention' && health.effectiveStatus !== 'attention') {
        return false;
      }
      if (statusFilter === 'due_soon' && !health.isDueSoon) {
        return false;
      }
      if (statusFilter === 'repairing' && health.effectiveStatus !== 'repairing') {
        return false;
      }
      if (statusFilter === 'replaced' && health.effectiveStatus !== 'replaced') {
        return false;
      }
      if (statusFilter === 'stock' && health.effectiveStatus !== 'stock') {
        return false;
      }
      if (query.length > 0) {
        const haystack = [
          part.name,
          part.category,
          part.zone,
          part.brand ?? '',
          part.partNumber ?? '',
          part.vendor?.storeName ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) {
          return false;
        }
      }
      return true;
    });
  }, [evaluatedParts, partSearch, zoneFilter, statusFilter]);

  function handleAddVehicle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedOdometer = Number(odometerKm);
    addVehicle({
      year,
      make: make.trim() || 'Nissan',
      model: model.trim() || 'X-Trail',
      paintColor,
      odometerKm: Number.isFinite(parsedOdometer) ? parsedOdometer : 0,
      currency,
    });
    setMake('');
    setModel('');
  }

  function handleConfirmRemoveVehicle(vehicleId: string) {
    removeVehicle(vehicleId);
    void deleteReceiptsForVehicle(vehicleId);
    void deleteVehicleModel(vehicleId);
    setConfirmRemoveVehicleId(null);
  }

  function handleGlbUploaded(meta: VehicleCustomModelMeta) {
    if (!activeVehicle) return;
    setVehicleCustomModel(activeVehicle.id, meta, 'custom');
  }

  function handleSelectSketchfabEmbed(result: SketchfabCarResult) {
    if (!activeVehicle) return;
    if (activeVehicle.customModel?.source === 'glb') {
      void deleteVehicleModel(activeVehicle.id);
    }
    setVehicleCustomModel(
      activeVehicle.id,
      {
        source: 'sketchfab-embed',
        name: result.name,
        rotationYDeg: 0,
        sketchfabUid: result.uid,
        sketchfabAuthor: result.author,
        sketchfabUrl: result.viewerUrl,
        addedAt: new Date().toISOString(),
      },
      'custom',
    );
  }

  function handleLoadDemoGarage() {
    const demoVehicles = createDemoVehicles();
    if (vehicles.length === 0) {
      replaceGarageState({
        version: 1,
        vehicles: demoVehicles,
        activeVehicleId: demoVehicles[0]?.id ?? null,
        viewMode: 'exterior',
        selectedPartId: null,
      });
      return;
    }

    const existingIds = new Set(vehicles.map((v) => v.id));
    const missing = demoVehicles.filter((dv) => !existingIds.has(dv.id));
    if (missing.length > 0) {
      replaceGarageState({
        version: 1,
        vehicles: [...vehicles, ...missing],
        activeVehicleId: missing[0].id,
        viewMode,
        selectedPartId: null,
      });
      return;
    }

    const existingDemo = vehicles.find((v) =>
      demoVehicles.some((dv) => dv.id === v.id),
    );
    if (existingDemo) {
      setActiveVehicle(existingDemo.id);
    }
  }

  function handleQueueSelectItem(item: MaintenanceQueueItem) {
    selectPart(item.partId);
    if (item.zone === 'interior') {
      setViewMode('interior');
    } else if (item.zone === 'mechanical') {
      setViewMode('xray');
    } else {
      setViewMode('exterior');
    }
  }

  function handleStartOdometerEdit() {
    if (!activeVehicle) return;
    setOdometerDraft(String(activeVehicle.odometerKm));
    setOdometerError(null);
    setEditingOdometer(true);
  }

  function handleSaveOdometer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeVehicle) return;
    const parsed = Number(odometerDraft);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setOdometerError('Enter a valid non-negative km reading.');
      return;
    }
    updateOdometer(activeVehicle.id, Math.round(parsed));
    setEditingOdometer(false);
    setOdometerError(null);
  }

  function handleDirectorySelectPart(part: VehiclePart) {
    selectPart(part.id);
    if (part.zone === 'interior') {
      setViewMode('interior');
    } else if (part.zone === 'mechanical') {
      setViewMode('xray');
    } else if (part.zone === 'exterior' && viewMode === 'interior') {
      setViewMode('exterior');
    }
  }

  function handleToggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  const inspectorOpen = Boolean(activeVehicle && selectedPart);

  return (
    <div className="torqrix-app">
      <header className="brand-bar">
        <div className="brand-identity">
          <span className="brand-mark" aria-hidden="true">
            <img src="./logo.svg" alt="" className="brand-logo-img" />
          </span>
          <div className="brand-title-group">
            <h1 className="brand-name">Torqrix</h1>
            <span className="brand-tagline">Interactive 3D Car Digital Twin</span>
          </div>
        </div>

        <div className="brand-actions">
          <span className="garage-pill">
            <Layers size={14} aria-hidden="true" />
            {hydrated ? `${vehicles.length} in garage` : 'Loading garage...'}
          </span>
          <button
            type="button"
            className="brand-tool-btn"
            onClick={() => setToolsModalMode('backup')}
          >
            <Shield size={14} aria-hidden="true" />
            <span>Backup</span>
          </button>
          <button
            type="button"
            className="brand-tool-btn"
            onClick={() => setToolsModalMode('report')}
            disabled={!activeVehicle}
          >
            <FileText size={14} aria-hidden="true" />
            <span>Report</span>
          </button>
          <button
            type="button"
            className="theme-toggle"
            onClick={handleToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      <main className={`workspace-shell ${inspectorOpen ? 'has-inspector' : ''}`}>
        <aside className="panel-card garage-sidebar" aria-label="Garage controls">
          <div className="panel-header">
            <h2 className="panel-title">
              <Car size={16} aria-hidden="true" />
              Garage &amp; Vehicle Setup
            </h2>
          </div>

          {vehicles.length > 0 ? (
            <div className="vehicle-list" role="list" aria-label="Saved vehicles">
              {vehicles.map((vehicle) => {
                const isActive = activeVehicle?.id === vehicle.id;
                const isConfirmingRemove = confirmRemoveVehicleId === vehicle.id;
                const dotStyle = {
                  '--vehicle-paint': vehicle.paintColor,
                } as CSSProperties;
                return (
                  <div key={vehicle.id} className="vehicle-chip-row" role="listitem">
                    <button
                      type="button"
                      className={`vehicle-chip ${isActive ? 'is-active' : ''}`}
                      onClick={() => {
                        setActiveVehicle(vehicle.id);
                        setConfirmRemoveVehicleId(null);
                      }}
                    >
                      <span className="vehicle-chip-main">
                        <span className="paint-dot" style={dotStyle} aria-hidden="true" />
                        <span className="vehicle-chip-name">{vehicle.displayName}</span>
                      </span>
                      <span className="vehicle-chip-meta">{vehicle.archetype}</span>
                    </button>
                    {isConfirmingRemove ? (
                      <div className="inline-confirm-row" role="group" aria-label={`Confirm remove ${vehicle.displayName}`}>
                        <button
                          type="button"
                          className="danger-confirm-btn"
                          onClick={() => handleConfirmRemoveVehicle(vehicle.id)}
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          className="ghost-cancel-btn"
                          onClick={() => setConfirmRemoveVehicleId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="icon-danger-btn"
                        onClick={() => setConfirmRemoveVehicleId(vehicle.id)}
                        aria-label={`Remove ${vehicle.displayName}`}
                        title={`Remove ${vehicle.displayName}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="panel-subtitle">
              Add your first vehicle below to resolve its 3D body archetype and hydrate all
              default exterior, interior, and mechanical parts.
            </p>
          )}

          <div className="demo-cta-row demo-cta-row--sidebar">
            <button
              type="button"
              className="secondary-btn"
              onClick={handleLoadDemoGarage}
              disabled={allDemoVehiclesLoaded}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>
                {allDemoVehiclesLoaded ? 'Demo Cars Loaded' : 'Load Demo Cars'}
              </span>
            </button>
          </div>

          <div className="divider" />

          <form className="vehicle-form" onSubmit={handleAddVehicle}>
            <div className="form-grid-2">
              <label className="field-group">
                <span className="field-label">Year</span>
                <input
                  className="field-input"
                  type="number"
                  min={1950}
                  max={maxVehicleYear}
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                  required
                />
              </label>

              <label className="field-group">
                <span className="field-label">Currency</span>
                <select
                  className="field-select"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                >
                  <option value="BDT">BDT (৳)</option>
                  <option value="USD">USD ($)</option>
                </select>
              </label>
            </div>

            <div className="form-grid-2">
              <label className="field-group">
                <span className="field-label">Make</span>
                <input
                  className="field-input"
                  type="text"
                  placeholder="e.g. Nissan"
                  value={make}
                  onChange={(e) => setMake(e.target.value)}
                />
              </label>

              <label className="field-group">
                <span className="field-label">Model</span>
                <input
                  className="field-input"
                  type="text"
                  placeholder="e.g. X-Trail"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
            </div>

            <div className="form-grid-2">
              <label className="field-group">
                <span className="field-label">Odometer (km)</span>
                <input
                  className="field-input"
                  type="number"
                  min={0}
                  step={100}
                  value={odometerKm}
                  onChange={(e) => setOdometerKm(e.target.value)}
                />
              </label>

              <label className="field-group">
                <span className="field-label">Paint Color</span>
                <span className="color-picker-wrap">
                  <input
                    className="color-input"
                    type="color"
                    value={paintColor}
                    onChange={(e) => setPaintColor(e.target.value.toUpperCase())}
                    aria-label="Vehicle paint color"
                  />
                  <span className="color-code">{paintColor}</span>
                </span>
              </label>
            </div>

            <div
              className="paint-swatch-row"
              role="group"
              aria-label="Quick paint swatches"
            >
              {VEHICLE_PAINT_SWATCHES.map((swatch) => {
                const isActive =
                  paintColor.toUpperCase() === swatch.hex.toUpperCase();
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    className={`paint-swatch-btn ${isActive ? 'is-active' : ''}`}
                    style={{ '--vehicle-paint': swatch.hex } as CSSProperties}
                    aria-label={`${swatch.label} paint`}
                    aria-pressed={isActive}
                    title={swatch.label}
                    onClick={() => setPaintColor(swatch.hex.toUpperCase())}
                  />
                );
              })}
            </div>

            <button type="submit" className="primary-btn">
              <Plus size={16} aria-hidden="true" />
              Add Vehicle to Garage
            </button>
          </form>
        </aside>

        <section className="stage-column" aria-label="Vehicle overview and 3D stage">
          <div className="panel-card spec-strip">
            {activeVehicle ? (
              <>
                <div className="spec-header">
                  <div className="spec-title-wrap">
                    <span
                      className="paint-dot"
                      style={{ '--vehicle-paint': activeVehicle.paintColor } as CSSProperties}
                      aria-hidden="true"
                    />
                    <h2 className="spec-vehicle-name">{activeVehicle.displayName}</h2>
                    <span className="archetype-badge">{activeVehicle.archetype}</span>
                  </div>

                  <div className="odometer-control">
                    {editingOdometer ? (
                      <form className="odometer-edit-form" onSubmit={handleSaveOdometer}>
                        <label className="sr-only" htmlFor="inline-odometer-input">
                          Odometer in kilometers
                        </label>
                        <input
                          id="inline-odometer-input"
                          className="odometer-edit-input"
                          type="number"
                          min={0}
                          step={1}
                          value={odometerDraft}
                          onChange={(e) => {
                            setOdometerDraft(e.target.value);
                            setOdometerError(null);
                          }}
                          autoFocus
                        />
                        <span className="odometer-unit">km</span>
                        <button
                          type="submit"
                          className="odometer-save-btn"
                          aria-label="Save odometer"
                        >
                          <Check size={14} aria-hidden="true" />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          className="ghost-cancel-btn"
                          onClick={() => {
                            setEditingOdometer(false);
                            setOdometerError(null);
                          }}
                          aria-label="Cancel odometer edit"
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <div className="odometer-pill-group">
                        <span className="garage-pill">
                          <Gauge size={14} aria-hidden="true" />
                          <strong>{activeVehicle.odometerKm.toLocaleString()} km</strong>
                          <span>· {activeVehicle.currency}</span>
                        </span>
                        <button
                          type="button"
                          className="odometer-edit-btn"
                          onClick={handleStartOdometerEdit}
                          aria-label="Quick edit odometer"
                        >
                          <Pencil size={13} aria-hidden="true" />
                          <span>Edit km</span>
                        </button>
                      </div>
                    )}
                    {odometerError && (
                      <span className="inline-feedback inline-feedback--error" role="alert">
                        {odometerError}
                      </span>
                    )}
                  </div>
                </div>

                <div className="spec-metrics-grid">
                  <div className="metric-tile">
                    <span className="metric-label">Length × Width × Height</span>
                    <span className="metric-value">
                      {activeVehicle.dimensions.lengthM.toFixed(2)} ×{' '}
                      {activeVehicle.dimensions.widthM.toFixed(2)} ×{' '}
                      {activeVehicle.dimensions.heightM.toFixed(2)} m
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Wheelbase</span>
                    <span className="metric-value">
                      {activeVehicle.dimensions.wheelbaseM.toFixed(2)} m
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Ground Clearance</span>
                    <span className="metric-value">
                      {(activeVehicle.dimensions.groundClearanceM * 1000).toFixed(0)} mm
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Wheel Radius</span>
                    <span className="metric-value">
                      {(activeVehicle.dimensions.wheelRadiusM * 1000).toFixed(0)} mm
                    </span>
                  </div>
                </div>

                {healthSummary && (
                  <div
                    className="health-summary-strip"
                    role="region"
                    aria-label="Vehicle maintenance summary"
                  >
                    <button
                      type="button"
                      className={`health-summary-chip ${
                        healthSummary.overdueCount > 0
                          ? 'health-summary-chip--danger'
                          : ''
                      } ${statusFilter === 'attention' ? 'is-active' : ''}`}
                      onClick={() => setStatusFilter('attention')}
                    >
                      <AlertTriangle size={13} aria-hidden="true" />
                      <strong>{healthSummary.overdueCount}</strong> Overdue
                    </button>

                    <button
                      type="button"
                      className={`health-summary-chip ${
                        healthSummary.dueSoonCount > 0
                          ? 'health-summary-chip--warn'
                          : ''
                      } ${statusFilter === 'due_soon' ? 'is-active' : ''}`}
                      onClick={() => setStatusFilter('due_soon')}
                    >
                      <Clock size={13} aria-hidden="true" />
                      <strong>{healthSummary.dueSoonCount}</strong> Due Soon
                    </button>

                    <button
                      type="button"
                      className={`health-summary-chip ${
                        healthSummary.replacedCount > 0
                          ? 'health-summary-chip--ok'
                          : ''
                      } ${statusFilter === 'replaced' ? 'is-active' : ''}`}
                      onClick={() => setStatusFilter('replaced')}
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      <strong>{healthSummary.replacedCount}</strong> Replaced
                    </button>

                    <span className="health-summary-spend">
                      <Wallet size={13} aria-hidden="true" />
                      Total Spend: <strong>{formattedTotalSpend}</strong>
                    </span>
                  </div>
                )}

                <div className="zone-counts-row">
                  <span className="zone-pill">
                    <Wrench size={13} aria-hidden="true" />
                    Total Tracked Parts: <strong>{partZoneCounts.total}</strong>
                  </span>
                  <span className="zone-pill">
                    Exterior: <strong>{partZoneCounts.exterior}</strong>
                  </span>
                  <span className="zone-pill">
                    Interior: <strong>{partZoneCounts.interior}</strong>
                  </span>
                  <span className="zone-pill">
                    Mechanical: <strong>{partZoneCounts.mechanical}</strong>
                  </span>
                </div>
              </>
            ) : (
              <div className="spec-header">
                <div className="spec-title-wrap">
                  <h2 className="spec-vehicle-name">No Active Vehicle Selected</h2>
                </div>
                <span className="garage-pill">Add a vehicle to inspect resolved dimensions</span>
              </div>
            )}
          </div>

          <div className="panel-card viewport-card">
            <div className="viewport-toolbar">
              <h2 className="panel-title">
                <Box size={16} aria-hidden="true" />
                3D Digital Twin Viewport
              </h2>
              <div className="viewport-toolbar-controls">
                {activeVehicle && (
                  <button
                    type="button"
                    className={`model-trigger-btn ${
                      activeVehicle.renderSource === 'custom' && activeVehicle.customModel
                        ? 'is-custom-active'
                        : ''
                    }`}
                    onClick={() => setModelModalOpen(true)}
                  >
                    <Box size={14} aria-hidden="true" />
                    <span>3D Model</span>
                    {activeVehicle.renderSource === 'custom' &&
                      activeVehicle.customModel && (
                        <span className="model-trigger-tag">
                          {activeVehicle.customModel.source === 'glb'
                            ? 'GLB'
                            : 'Preview'}
                        </span>
                      )}
                  </button>
                )}

                <div className="view-mode-group" role="tablist" aria-label="3D view mode">
                  {VIEW_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      role="tab"
                      aria-selected={viewMode === mode.id}
                      className={`view-mode-btn ${viewMode === mode.id ? 'is-active' : ''}`}
                      onClick={() => setViewMode(mode.id)}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {activeVehicle ? (
              <Suspense
                fallback={
                  <div className="scene-viewport-wrap scene-loading-state" role="status">
                    <span className="viewport-icon-badge" aria-hidden="true">
                      <Box size={24} />
                    </span>
                    <strong className="viewport-heading">
                      Loading 3D Digital Twin...
                    </strong>
                    <span className="viewport-copy">
                      Initializing WebGL stage and interactive vehicle geometry.
                    </span>
                  </div>
                }
              >
                <SceneViewport
                  vehicle={activeVehicle}
                  viewMode={viewMode}
                  selectedPartId={selectedPartId}
                  theme={theme}
                  onSelectPart={selectPart}
                  onToggleViewMode={setViewMode}
                  shortcutsDisabled={modelModalOpen || toolsModalMode !== null}
                  onRotateCustomModel={() =>
                    rotateVehicleCustomModel(activeVehicle.id, 90)
                  }
                  onMovePartAnchor={(partId, anchor) =>
                    updatePartAnchor(activeVehicle.id, partId, anchor)
                  }
                  onSwitchToProcedural={() =>
                    setVehicleRenderSource(activeVehicle.id, 'procedural')
                  }
                  onOpenModelModal={() => setModelModalOpen(true)}
                />
              </Suspense>
            ) : (
              <div className="viewport-stage">
                <span className="viewport-icon-badge" aria-hidden="true">
                  <Box size={26} />
                </span>
                <h3 className="viewport-heading">
                  Add a Vehicle to Launch the 3D Digital Twin
                </h3>
                <p className="viewport-copy">
                  Create or select a vehicle in the left panel to render its interactive 3D
                  body archetype, explore Exterior / Interior / X-Ray cutaways, and inspect
                  all tracked part anchors.
                </p>
                <div className="demo-cta-row">
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleLoadDemoGarage}
                  >
                    <Sparkles size={15} aria-hidden="true" />
                    <span>Load Demo Garage</span>
                  </button>
                </div>
                <div className="axis-legend">
                  <span className="axis-chip">+Z Front [-1, 1]</span>
                  <span className="axis-chip">+Y Up [0, 1]</span>
                  <span className="axis-chip">±X Width [-1, 1]</span>
                </div>
              </div>
            )}
          </div>

          {activeVehicle && (
            <section
              className="maintenance-queue-card"
              aria-label="What's due next maintenance queue"
            >
              <div className="maintenance-queue-header">
                <h2 className="panel-title">
                  <Clock size={16} aria-hidden="true" />
                  What&apos;s Due Next
                </h2>
                <span className="maintenance-queue-count">
                  {maintenanceQueue.length > 0
                    ? `${maintenanceQueue.length} due`
                    : 'All clear'}
                </span>
              </div>

              {maintenanceQueue.length === 0 ? (
                <p className="maintenance-queue-empty">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>
                    All tracked parts are healthy and within their maintenance intervals.
                  </span>
                </p>
              ) : (
                <div className="queue-list">
                  {maintenanceQueue.slice(0, 6).map((item) => {
                    const badge = getQueueUrgencyBadge(item.urgency);
                    const isSelected = selectedPartId === item.partId;
                    return (
                      <button
                        key={item.partId}
                        type="button"
                        className={`queue-item-btn queue-item-btn--${item.urgency} ${
                          isSelected ? 'is-selected' : ''
                        }`}
                        onClick={() => handleQueueSelectItem(item)}
                        aria-pressed={isSelected}
                      >
                        <div className="queue-item-top">
                          <span className="queue-item-name">{item.partName}</span>
                          <span
                            className={`scene-status-chip scene-status-chip--${badge.tone}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <span className="queue-item-meta">
                          {item.zone} · {item.category}
                        </span>
                        <span className="queue-item-reason">{item.reason}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {activeVehicle && (
            <section
              className="panel-card parts-directory"
              aria-label="Searchable parts directory"
            >
              <div className="directory-header">
                <h2 className="panel-title">
                  <ListFilter size={16} aria-hidden="true" />
                  Parts Directory
                </h2>
                <span className="directory-count">
                  {filteredDirectoryParts.length} of {activeVehicle.parts.length} parts
                </span>
              </div>

              <div className="directory-controls">
                <div className="directory-search-wrap">
                  <Search
                    size={15}
                    className="directory-search-icon"
                    aria-hidden="true"
                  />
                  <input
                    className="directory-search-input"
                    type="search"
                    placeholder="Search part name, category, brand, OEM #, or vendor..."
                    value={partSearch}
                    onChange={(e) => setPartSearch(e.target.value)}
                    aria-label="Search vehicle parts"
                  />
                </div>

                <div className="filter-pill-groups">
                  <div className="filter-pill-row" role="group" aria-label="Filter by zone">
                    {ZONE_FILTERS.map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        aria-pressed={zoneFilter === z.id}
                        className={`filter-pill ${zoneFilter === z.id ? 'is-active' : ''}`}
                        onClick={() => setZoneFilter(z.id)}
                      >
                        {z.label}
                      </button>
                    ))}
                  </div>

                  <div className="filter-pill-row" role="group" aria-label="Filter by status">
                    {STATUS_FILTERS.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={statusFilter === s.id}
                        className={`filter-pill filter-pill--status-${s.id} ${
                          statusFilter === s.id ? 'is-active' : ''
                        }`}
                        onClick={() => setStatusFilter(s.id)}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredDirectoryParts.length === 0 ? (
                <div className="directory-empty">
                  <p className="panel-subtitle">
                    No parts match the current search and filters.
                  </p>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => {
                      setPartSearch('');
                      setZoneFilter('all');
                      setStatusFilter('all');
                    }}
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                <div className="parts-grid">
                  {filteredDirectoryParts.map(({ part, health }) => {
                    const badge = getDirectoryBadge(health);
                    const isSelected = selectedPartId === part.id;
                    return (
                      <button
                        key={part.id}
                        type="button"
                        className={`part-dir-card ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => handleDirectorySelectPart(part)}
                        aria-pressed={isSelected}
                      >
                        <div className="part-dir-top">
                          <span className="part-dir-name">{part.name}</span>
                          <span
                            className={`scene-status-chip scene-status-chip--${badge.tone}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="part-dir-bottom">
                          <span className="part-dir-zone">{part.zone}</span>
                          <span className="part-dir-sub">
                            {getDirectorySubline(part, health)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </section>

        {activeVehicle && selectedPart && (
          <PartInspector
            vehicle={activeVehicle}
            part={selectedPart}
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            onClose={() => selectPart(null)}
          />
        )}
      </main>

      {modelModalOpen && activeVehicle && (
        <ModelSourceModal
          vehicle={activeVehicle}
          onClose={() => setModelModalOpen(false)}
          onUseProcedural={() =>
            setVehicleRenderSource(activeVehicle.id, 'procedural')
          }
          onUseCustomModel={() =>
            setVehicleRenderSource(activeVehicle.id, 'custom')
          }
          onGlbUploaded={handleGlbUploaded}
          onSelectSketchfabEmbed={handleSelectSketchfabEmbed}
          onRotateCustomModel={() =>
            rotateVehicleCustomModel(activeVehicle.id, 90)
          }
          onResetPinPositions={() => resetPartAnchors(activeVehicle.id)}
          onRemoveCustomModel={() =>
            setVehicleCustomModel(activeVehicle.id, null, 'procedural')
          }
          onApplyBodyProfile={(profile, nextPaintColor) =>
            updateVehicleBodyProfile(activeVehicle.id, profile, nextPaintColor)
          }
        />
      )}

      {toolsModalMode && (
        <BackupReportModal
          mode={toolsModalMode}
          activeVehicle={activeVehicle}
          onClose={() => setToolsModalMode(null)}
        />
      )}
    </div>
  );
}
