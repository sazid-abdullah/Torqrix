import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import {
  Box,
  Car,
  Gauge,
  Layers,
  Moon,
  Plus,
  Sun,
  Trash2,
  Wrench,
} from 'lucide-react';
import { DEFAULT_PAINT_COLOR } from './lib/carResolver';
import { SceneViewport } from './scene/SceneViewport';
import { useGarageStore } from './store/useGarageStore';
import type { CurrencyCode, ViewMode } from './types/vehicle';

type ThemeMode = 'dark' | 'light';

const VIEW_MODES: readonly { id: ViewMode; label: string }[] = [
  { id: 'exterior', label: 'Exterior' },
  { id: 'interior', label: 'Interior' },
  { id: 'xray', label: 'X-Ray' },
];

export function App() {
  const vehicles = useGarageStore((s) => s.vehicles);
  const activeVehicleId = useGarageStore((s) => s.activeVehicleId);
  const viewMode = useGarageStore((s) => s.viewMode);
  const selectedPartId = useGarageStore((s) => s.selectedPartId);
  const hydrated = useGarageStore((s) => s.hydrated);
  const hydrate = useGarageStore((s) => s.hydrate);
  const addVehicle = useGarageStore((s) => s.addVehicle);
  const setActiveVehicle = useGarageStore((s) => s.setActiveVehicle);
  const setViewMode = useGarageStore((s) => s.setViewMode);
  const selectPart = useGarageStore((s) => s.selectPart);
  const removeVehicle = useGarageStore((s) => s.removeVehicle);

  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [year, setYear] = useState('2021');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [paintColor, setPaintColor] = useState(DEFAULT_PAINT_COLOR);
  const [odometerKm, setOdometerKm] = useState('42000');
  const [currency, setCurrency] = useState<CurrencyCode>('BDT');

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

  function handleToggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  return (
    <div className="torqrix-app">
      <header className="brand-bar">
        <div className="brand-identity">
          <span className="brand-mark" aria-hidden="true">
            <Car size={20} />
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
            className="theme-toggle"
            onClick={handleToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      <main className="workspace-shell">
        <aside className="panel-card" aria-label="Garage controls">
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
                const dotStyle = {
                  '--vehicle-paint': vehicle.paintColor,
                } as CSSProperties;
                return (
                  <div key={vehicle.id} className="vehicle-chip-row" role="listitem">
                    <button
                      type="button"
                      className={`vehicle-chip ${isActive ? 'is-active' : ''}`}
                      onClick={() => setActiveVehicle(vehicle.id)}
                    >
                      <span className="vehicle-chip-main">
                        <span className="paint-dot" style={dotStyle} aria-hidden="true" />
                        <span className="vehicle-chip-name">{vehicle.displayName}</span>
                      </span>
                      <span className="vehicle-chip-meta">{vehicle.archetype}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-danger-btn"
                      onClick={() => removeVehicle(vehicle.id)}
                      aria-label={`Remove ${vehicle.displayName}`}
                      title={`Remove ${vehicle.displayName}`}
                    >
                      <Trash2 size={14} />
                    </button>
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

          <div className="divider" />

          <form className="vehicle-form" onSubmit={handleAddVehicle}>
            <div className="form-grid-2">
              <label className="field-group">
                <span className="field-label">Year</span>
                <input
                  className="field-input"
                  type="number"
                  min={1950}
                  max={2027}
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
                  <span className="garage-pill">
                    <Gauge size={14} aria-hidden="true" />
                    {activeVehicle.odometerKm.toLocaleString()} km · {activeVehicle.currency}
                  </span>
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

            {activeVehicle ? (
              <SceneViewport
                vehicle={activeVehicle}
                viewMode={viewMode}
                selectedPartId={selectedPartId}
                theme={theme}
                onSelectPart={selectPart}
              />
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
                <div className="axis-legend">
                  <span className="axis-chip">+Z Front [-1, 1]</span>
                  <span className="axis-chip">+Y Up [0, 1]</span>
                  <span className="axis-chip">±X Width [-1, 1]</span>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
