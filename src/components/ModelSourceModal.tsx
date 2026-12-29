import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  Box,
  Check,
  CheckCircle2,
  Cpu,
  Download,
  Eye,
  Globe,
  RotateCcw,
  RotateCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  deleteVehicleModel,
  saveVehicleModel,
  searchSketchfabCars,
  validateGlbBuffer,
  type SketchfabCarResult,
} from '../lib/modelStore';
import type { Vehicle, VehicleCustomModelMeta } from '../types/vehicle';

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
}

function formatBytes(bytes?: number): string {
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

function stripGlbExtension(fileName: string): string {
  const cleaned = fileName.trim().replace(/\.glb$/i, '');
  return cleaned || 'Custom Car Model';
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
}: ModelSourceModalProps) {
  const defaultQuery = `${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim();

  const [dragActive, setDragActive] = useState(false);
  const [glbBusy, setGlbBusy] = useState(false);
  const [glbError, setGlbError] = useState<string | null>(null);
  const [glbNotice, setGlbNotice] = useState<string | null>(null);
  const [confirmRemoveGlb, setConfirmRemoveGlb] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState(defaultQuery);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [results, setResults] = useState<SketchfabCarResult[]>([]);

  useEffect(() => {
    setQuery(`${vehicle.year} ${vehicle.make} ${vehicle.model}`.trim());
    setGlbError(null);
    setGlbNotice(null);
    setConfirmRemoveGlb(false);
    setSearchError(null);
    setResults([]);
    setHasSearched(false);
  }, [vehicle.id, vehicle.year, vehicle.make, vehicle.model]);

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

  async function processGlbFile(file: File) {
    setGlbError(null);
    setGlbNotice(null);
    setGlbBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const check = validateGlbBuffer(buffer, file.name);
      if (!check.valid) {
        setGlbError(check.error ?? 'Invalid .GLB file.');
        return;
      }

      await saveVehicleModel(vehicle.id, buffer);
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
      setGlbError(
        error instanceof Error
          ? error.message
          : 'Unable to save custom .GLB model offline.',
      );
    } finally {
      setGlbBusy(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void processGlbFile(file);
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!glbBusy) {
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
    if (glbBusy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void processGlbFile(file);
    }
  }

  async function handleConfirmRemoveGlb() {
    setGlbError(null);
    setGlbNotice(null);
    await deleteVehicleModel(vehicle.id);
    onRemoveCustomModel();
    setConfirmRemoveGlb(false);
    setGlbNotice('Removed cached .GLB and restored Procedural Twin.');
  }

  function handleResetPins() {
    onResetPinPositions();
    setGlbNotice('Restored all 38 part pins to default archetype positions.');
  }

  async function handleSearchSketchfab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchError('Enter a car make or model to search Sketchfab.');
      return;
    }

    setSearching(true);
    setSearchError(null);
    try {
      const items = await searchSketchfabCars(trimmed);
      setResults(items);
      setHasSearched(true);
    } catch (error) {
      setSearchError(
        error instanceof Error
          ? error.message
          : 'Unable to search Sketchfab right now.',
      );
    } finally {
      setSearching(false);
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
              an offline-cached `.GLB` file, or real car models from Sketchfab.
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

          {/* Section 2: Custom .GLB Upload */}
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
                glbBusy ? 'is-busy' : ''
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
                disabled={glbBusy}
              />
              <Upload size={22} className="glb-dropzone-icon" aria-hidden="true" />
              <div className="glb-dropzone-text">
                <strong>
                  {glbBusy
                    ? 'Validating & caching .GLB...'
                    : 'Drag & drop a binary .GLB car model here'}
                </strong>
                <span>
                  glTF 2.0 `.glb` up to 25 MB · auto-scaled to{' '}
                  {vehicle.dimensions.lengthM.toFixed(2)} m · stored offline in
                  IndexedDB
                </span>
              </div>
              <label
                htmlFor={`glb-file-input-${vehicle.id}`}
                className={`secondary-btn ${glbBusy ? 'is-disabled' : ''}`}
              >
                Choose .GLB File
              </label>
            </div>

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

          {/* Section 3: Live Sketchfab Car Search */}
          <section className="model-section" aria-label="Search Sketchfab real car models">
            <div className="model-section-head">
              <h3 className="model-section-title">
                <Globe size={15} aria-hidden="true" />
                3. Search Sketchfab (Real Car Models)
              </h3>
              <span className="model-hint-badge">Public API · No API key</span>
            </div>

            <p className="model-section-copy">
              Preview downloadable real-world car models instantly, or grab the{' '}
              <code>.GLB</code> from Sketchfab and drop it into Section 2 above for
              offline 38-part heatmap &amp; click-to-place pin calibration.
            </p>

            <form className="sketchfab-search-bar" onSubmit={handleSearchSketchfab}>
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
              <button type="submit" className="primary-btn" disabled={searching}>
                <Search size={14} aria-hidden="true" />
                <span>{searching ? 'Searching...' : 'Search'}</span>
              </button>
            </form>

            {searchError && (
              <p className="inline-feedback inline-feedback--error" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                {searchError}
              </p>
            )}

            {hasSearched && !searching && !searchError && results.length === 0 && (
              <p className="inspector-empty-state">
                No downloadable Sketchfab models matched &ldquo;{query.trim()}&rdquo;.
                Try a broader model name (e.g. &ldquo;{vehicle.make} {vehicle.model}
                &rdquo;).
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
                        <div className="sketchfab-thumb-placeholder" aria-hidden="true">
                          <Box size={24} />
                        </div>
                      )}
                    </div>

                    <div className="sketchfab-card-body">
                      <h4 className="sketchfab-card-title" title={item.name}>
                        {item.name}
                      </h4>
                      <span className="sketchfab-card-author">by {item.author}</span>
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
          </section>
        </div>
      </div>
    </div>
  );
}
