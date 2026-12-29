import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { Grid, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Crosshair,
  MapPin,
  RotateCcw,
  RotateCw,
  Upload,
  X,
} from 'lucide-react';
import * as THREE from 'three';
import {
  buildSketchfabEmbedUrl,
  loadVehicleModel,
} from '../lib/modelStore';
import type {
  NormalizedAnchor,
  Vehicle,
  VehiclePart,
  ViewMode,
} from '../types/vehicle';
import { CustomGlbCar } from './CustomGlbCar';
import { ProceduralCar } from './ProceduralCar';
import {
  SCENE_PALETTE,
  getCameraPreset,
  getPartVisualState,
  type CameraAngleId,
} from './partColors';

export interface SceneViewportProps {
  vehicle: Vehicle;
  viewMode: ViewMode;
  selectedPartId: string | null;
  theme: 'dark' | 'light';
  onSelectPart: (partId: string | null) => void;
  onToggleViewMode?: (mode: ViewMode) => void;
  shortcutsDisabled?: boolean;
  onRotateCustomModel?: () => void;
  onMovePartAnchor?: (partId: string, anchor: NormalizedAnchor) => void;
  onSwitchToProcedural?: () => void;
  onOpenModelModal?: () => void;
}

const CAMERA_ANGLE_OPTIONS: readonly { id: CameraAngleId; label: string }[] = [
  { id: 'front34', label: 'Front' },
  { id: 'rear34', label: 'Rear' },
  { id: 'side', label: 'Side' },
  { id: 'top', label: 'Top' },
];

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class SceneErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'WebGL rendering context failed to initialize.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error captured cleanly by state fallback without crashing the host shell
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="scene-fallback" role="alert">
          <span className="viewport-icon-badge" aria-hidden="true">
            <AlertTriangle size={24} />
          </span>
          <h3 className="viewport-heading">3D WebGL Viewport Unavailable</h3>
          <p className="viewport-copy">
            {this.state.errorMessage ||
              'Unable to initialize WebGL on this device or browser session.'}
          </p>
          <button
            type="button"
            className="primary-btn"
            onClick={this.handleRetry}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Retry 3D View
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

interface CameraRigProps {
  vehicle: Vehicle;
  viewMode: ViewMode;
  selectedPart: VehiclePart | null;
  cameraAngle: CameraAngleId;
  resetNonce: number;
}

function CameraRig({
  vehicle,
  viewMode,
  selectedPart,
  cameraAngle,
  resetNonce,
}: CameraRigProps) {
  const { camera } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const targetCamPos = useRef(new THREE.Vector3());
  const targetLookAt = useRef(new THREE.Vector3());
  const isTransitioning = useRef(false);
  const initialized = useRef(false);
  const latestSelectedPartRef = useRef<VehiclePart | null>(selectedPart);
  const latestDimensionsRef = useRef(vehicle.dimensions);

  latestSelectedPartRef.current = selectedPart;
  latestDimensionsRef.current = vehicle.dimensions;

  const selectedPartId = selectedPart?.id ?? null;

  useEffect(() => {
    const preset = getCameraPreset(
      viewMode,
      latestDimensionsRef.current,
      latestSelectedPartRef.current,
      cameraAngle,
    );
    targetCamPos.current.set(...preset.position);
    targetLookAt.current.set(...preset.target);

    if (!initialized.current) {
      camera.position.copy(targetCamPos.current);
      if (controlsRef.current) {
        controlsRef.current.target.copy(targetLookAt.current);
        controlsRef.current.update();
      } else {
        camera.lookAt(targetLookAt.current);
      }
      initialized.current = true;
      isTransitioning.current = false;
      return;
    }

    isTransitioning.current = true;
  }, [camera, vehicle.id, viewMode, selectedPartId, cameraAngle, resetNonce]);

  useFrame((_state, delta) => {
    if (!isTransitioning.current) return;
    const controls = controlsRef.current;
    const alpha = 1 - Math.exp(-5.5 * Math.min(delta, 0.1));

    camera.position.lerp(targetCamPos.current, alpha);
    if (controls) {
      controls.target.lerp(targetLookAt.current, alpha);
      controls.update();
    } else {
      camera.lookAt(targetLookAt.current);
    }

    const posDone = camera.position.distanceTo(targetCamPos.current) < 0.015;
    const targetDone = controls
      ? controls.target.distanceTo(targetLookAt.current) < 0.015
      : true;

    if (posDone && targetDone) {
      camera.position.copy(targetCamPos.current);
      if (controls) {
        controls.target.copy(targetLookAt.current);
        controls.update();
      }
      isTransitioning.current = false;
    }
  });

  const handleOrbitStart = useCallback(() => {
    isTransitioning.current = false;
  }, []);

  const maxDist = Math.max(11, vehicle.dimensions.lengthM * 2.6);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minDistance={1.35}
      maxDistance={maxDist}
      minPolarAngle={0.08}
      maxPolarAngle={Math.PI * 0.485}
      onStart={handleOrbitStart}
    />
  );
}

function formatStatusLabel(status: string, isDueSoon: boolean): string {
  if (status === 'stock' && isDueSoon) return 'Due Soon';
  if (status === 'replaced') return 'Replaced';
  if (status === 'repairing') return 'Repairing';
  if (status === 'attention') return 'Attention';
  return 'Stock';
}

export function SceneViewport({
  vehicle,
  viewMode,
  selectedPartId,
  theme,
  onSelectPart,
  onToggleViewMode,
  shortcutsDisabled = false,
  onRotateCustomModel,
  onMovePartAnchor,
  onSwitchToProcedural,
  onOpenModelModal,
}: SceneViewportProps) {
  const [showPins, setShowPins] = useState(true);
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [hoveredPartId, setHoveredPartId] = useState<string | null>(null);
  const [cameraAngle, setCameraAngle] = useState<CameraAngleId>('front34');
  const [resetNonce, setResetNonce] = useState(0);

  const [glbBuffer, setGlbBuffer] = useState<ArrayBuffer | null>(null);
  const [glbLoading, setGlbLoading] = useState(false);
  const [glbError, setGlbError] = useState<string | null>(null);
  const [pinAdjustMode, setPinAdjustMode] = useState(false);

  const isCustomGlb =
    vehicle.renderSource === 'custom' && vehicle.customModel?.source === 'glb';

  const sketchfabEmbedUrl = useMemo(() => {
    if (
      vehicle.renderSource !== 'custom' ||
      vehicle.customModel?.source !== 'sketchfab-embed' ||
      !vehicle.customModel.sketchfabUid
    ) {
      return null;
    }
    return buildSketchfabEmbedUrl(vehicle.customModel.sketchfabUid, theme);
  }, [vehicle.renderSource, vehicle.customModel, theme]);

  // Load offline-cached .GLB binary buffer from dedicated IndexedDB when active
  useEffect(() => {
    let cancelled = false;

    if (!isCustomGlb) {
      setGlbBuffer(null);
      setGlbLoading(false);
      setGlbError(null);
      setPinAdjustMode(false);
      return;
    }

    setGlbLoading(true);
    setGlbError(null);

    loadVehicleModel(vehicle.id)
      .then((buffer) => {
        if (cancelled) return;
        if (!buffer) {
          setGlbBuffer(null);
          setGlbError(
            'Cached .GLB model was not found in this browser — showing Procedural Twin.',
          );
        } else {
          setGlbBuffer(buffer);
          setGlbError(null);
        }
        setGlbLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setGlbBuffer(null);
        setGlbError(
          'Unable to load cached .GLB from IndexedDB — showing Procedural Twin.',
        );
        setGlbLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isCustomGlb, vehicle.id, vehicle.customModel?.addedAt]);

  const renderingCustomGlb =
    isCustomGlb && glbBuffer !== null && glbError === null;

  useEffect(() => {
    if (!renderingCustomGlb || !selectedPartId) {
      setPinAdjustMode(false);
    }
  }, [renderingCustomGlb, selectedPartId]);

  useEffect(() => {
    if (pinAdjustMode && selectedPartId) {
      document.body.style.cursor = 'crosshair';
    } else if (hoveredPartId) {
      document.body.style.cursor = 'pointer';
    } else {
      document.body.style.cursor = 'auto';
    }
    return () => {
      document.body.style.cursor = 'auto';
    };
  }, [hoveredPartId, pinAdjustMode, selectedPartId]);

  // Clear stale hover state when switching vehicles or modes
  useEffect(() => {
    setHoveredPartId(null);
  }, [vehicle.id, viewMode]);

  // Reset studio camera angle when switching vehicles
  useEffect(() => {
    setCameraAngle('front34');
  }, [vehicle.id]);

  const selectedPart = useMemo(
    () => vehicle.parts.find((p) => p.id === selectedPartId) ?? null,
    [vehicle.parts, selectedPartId],
  );

  const hoveredPart = useMemo(
    () => vehicle.parts.find((p) => p.id === hoveredPartId) ?? null,
    [vehicle.parts, hoveredPartId],
  );

  const inspectedPart = hoveredPart ?? selectedPart;
  const inspectedVisual = useMemo(() => {
    if (!inspectedPart) return null;
    return getPartVisualState(
      inspectedPart,
      vehicle.odometerKm,
      inspectedPart.id === selectedPartId,
      inspectedPart.id === hoveredPartId,
      heatmapEnabled,
    );
  }, [inspectedPart, vehicle.odometerKm, selectedPartId, hoveredPartId, heatmapEnabled]);

  const handleHoverPart = useCallback((partId: string) => {
    setHoveredPartId(partId);
  }, []);

  const handleUnhoverPart = useCallback((partId: string) => {
    setHoveredPartId((prev) => (prev === partId ? null : prev));
  }, []);

  const handleSelectPart = useCallback(
    (partId: string) => {
      onSelectPart(partId);
    },
    [onSelectPart],
  );

  const handleResetView = useCallback(() => {
    setPinAdjustMode(false);
    onSelectPart(null);
    setCameraAngle('front34');
    setResetNonce((n) => n + 1);
  }, [onSelectPart]);

  const handleSelectCameraAngle = useCallback(
    (angle: CameraAngleId) => {
      setPinAdjustMode(false);
      onSelectPart(null);
      setCameraAngle(angle);
      setResetNonce((n) => n + 1);
    },
    [onSelectPart],
  );

  // Global desktop keyboard shortcuts for 3D viewport navigation
  useEffect(() => {
    if (shortcutsDisabled || sketchfabEmbedUrl) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"]') !== null
        ) {
          return;
        }
      }

      switch (event.key) {
        case '1':
          onToggleViewMode?.('exterior');
          break;
        case '2':
          onToggleViewMode?.('interior');
          break;
        case '3':
          onToggleViewMode?.('xray');
          break;
        case 'p':
        case 'P':
          setShowPins((prev) => !prev);
          break;
        case 'h':
        case 'H':
          setHeatmapEnabled((prev) => !prev);
          break;
        case 'r':
        case 'R':
          handleResetView();
          break;
        default:
          break;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsDisabled, sketchfabEmbedUrl, onToggleViewMode, handleResetView]);

  const handleGlbParseError = useCallback((message: string) => {
    setGlbError(message);
    setPinAdjustMode(false);
  }, []);

  const handleMoveSelectedPin = useCallback(
    (anchor: NormalizedAnchor) => {
      if (!selectedPartId) return;
      onMovePartAnchor?.(selectedPartId, anchor);
    },
    [selectedPartId, onMovePartAnchor],
  );

  const initialPreset = useMemo(
    () => getCameraPreset(viewMode, vehicle.dimensions, selectedPart, cameraAngle),
    // Initial camera mount defaults; subsequent transitions handled by CameraRig
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vehicle.id],
  );

  // Sandboxed Sketchfab 3D Preview Embed Mode
  if (sketchfabEmbedUrl && vehicle.customModel) {
    return (
      <div
        className="scene-viewport-wrap sketchfab-embed-wrap"
        aria-label={`Sketchfab 3D preview of ${vehicle.customModel.name}`}
      >
        <div className="sketchfab-embed-bar">
          <div className="sketchfab-embed-meta">
            <span className="model-active-pill">Sketchfab 3D Preview</span>
            <strong className="sketchfab-embed-name">{vehicle.customModel.name}</strong>
            {vehicle.customModel.sketchfabAuthor && (
              <span className="sketchfab-embed-author">
                by {vehicle.customModel.sketchfabAuthor}
              </span>
            )}
          </div>
          <div className="sketchfab-embed-actions">
            {onSwitchToProcedural && (
              <button
                type="button"
                className="primary-btn sketchfab-bar-btn"
                onClick={onSwitchToProcedural}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back to Interactive Twin</span>
              </button>
            )}
            {onOpenModelModal && (
              <button
                type="button"
                className="secondary-btn sketchfab-bar-btn"
                onClick={onOpenModelModal}
              >
                <Upload size={14} aria-hidden="true" />
                <span>Upload .GLB</span>
              </button>
            )}
          </div>
        </div>

        <iframe
          className="sketchfab-embed-iframe"
          src={sketchfabEmbedUrl}
          title={`Sketchfab 3D Preview: ${vehicle.customModel.name}`}
          sandbox="allow-scripts allow-same-origin allow-popups"
          allow="autoplay; fullscreen; xr-spatial-tracking"
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  const isDark = theme === 'dark';
  const canvasBg = isDark ? SCENE_PALETTE.canvasBgDark : SCENE_PALETTE.canvasBgLight;
  const floorColor = isDark ? SCENE_PALETTE.floorDark : SCENE_PALETTE.floorLight;
  const gridCell = isDark ? SCENE_PALETTE.gridCellDark : SCENE_PALETTE.gridCellLight;
  const gridSection = isDark ? SCENE_PALETTE.gridSectionDark : SCENE_PALETTE.gridSectionLight;
  const hemiSky = isDark ? SCENE_PALETTE.hemiSkyDark : SCENE_PALETTE.hemiSkyLight;
  const hemiGround = isDark ? SCENE_PALETTE.hemiGroundDark : SCENE_PALETTE.hemiGroundLight;

  const badgeStatusKey =
    inspectedVisual?.effectiveStatus === 'stock' && inspectedVisual.isDueSoon
      ? 'repairing'
      : (inspectedVisual?.effectiveStatus ?? 'stock');

  return (
    <div className="scene-viewport-wrap" aria-label="Interactive 3D vehicle canvas">
      <SceneErrorBoundary resetKey={`${vehicle.id}-${resetNonce}`}>
        <Canvas
          shadows
          dpr={[1, 2]}
          camera={{
            position: initialPreset.position,
            fov: 40,
            near: 0.1,
            far: 120,
          }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
          onPointerMissed={() => {
            if (!pinAdjustMode) {
              onSelectPart(null);
            }
          }}
        >
          <color attach="background" args={[canvasBg]} />

          {/* Studio 3-point + hemisphere lighting */}
          <ambientLight intensity={isDark ? 0.55 : 0.75} />
          <hemisphereLight args={[hemiSky, hemiGround, isDark ? 0.55 : 0.7]} />
          <directionalLight
            position={[5.5, 8.5, 6.5]}
            intensity={isDark ? 1.55 : 1.75}
            color={SCENE_PALETTE.lightKey}
            castShadow
            shadow-mapSize-width={1024}
            shadow-mapSize-height={1024}
            shadow-camera-near={1}
            shadow-camera-far={24}
            shadow-camera-left={-5}
            shadow-camera-right={5}
            shadow-camera-top={5}
            shadow-camera-bottom={-5}
          />
          <directionalLight
            position={[-6, 4.5, -3.5]}
            intensity={0.65}
            color={SCENE_PALETTE.lightFill}
          />
          <directionalLight
            position={[0, 2.2, -7.5]}
            intensity={isDark ? 0.75 : 0.4}
            color={SCENE_PALETTE.lightRim}
          />

          {/* Matte studio contact plane + infinite fading diagnostic grid */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.004, 0]} receiveShadow>
            <planeGeometry args={[36, 36]} />
            <meshStandardMaterial color={floorColor} roughness={0.94} metalness={0.06} />
          </mesh>
          <Grid
            position={[0, 0.001, 0]}
            args={[24, 24]}
            cellSize={0.5}
            cellThickness={0.65}
            cellColor={gridCell}
            sectionSize={2}
            sectionThickness={1.1}
            sectionColor={gridSection}
            fadeDistance={18}
            fadeStrength={1.6}
            infiniteGrid
          />

          {renderingCustomGlb && glbBuffer ? (
            <CustomGlbCar
              vehicle={vehicle}
              modelBuffer={glbBuffer}
              rotationYDeg={vehicle.customModel?.rotationYDeg ?? 0}
              viewMode={viewMode}
              selectedPartId={selectedPartId}
              hoveredPartId={hoveredPartId}
              showPins={showPins}
              heatmapEnabled={heatmapEnabled}
              pinAdjustMode={pinAdjustMode}
              onSelectPart={handleSelectPart}
              onHoverPart={handleHoverPart}
              onUnhoverPart={handleUnhoverPart}
              onMoveSelectedPin={handleMoveSelectedPin}
              onParseError={handleGlbParseError}
            />
          ) : (
            <ProceduralCar
              vehicle={vehicle}
              viewMode={viewMode}
              selectedPartId={selectedPartId}
              hoveredPartId={hoveredPartId}
              showPins={showPins}
              heatmapEnabled={heatmapEnabled}
              onSelectPart={handleSelectPart}
              onHoverPart={handleHoverPart}
              onUnhoverPart={handleUnhoverPart}
            />
          )}

          <CameraRig
            vehicle={vehicle}
            viewMode={viewMode}
            selectedPart={selectedPart}
            cameraAngle={cameraAngle}
            resetNonce={resetNonce}
          />
        </Canvas>
      </SceneErrorBoundary>

      {/* Studio Camera Angle Presets */}
      <div
        className="camera-angle-bar"
        role="group"
        aria-label="Camera angles"
      >
        {CAMERA_ANGLE_OPTIONS.map((opt) => {
          const isActive = !selectedPart && cameraAngle === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`camera-angle-btn ${isActive ? 'is-active' : ''}`}
              aria-pressed={isActive}
              onClick={() => handleSelectCameraAngle(opt.id)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Desktop Keyboard Shortcut Hint Bar */}
      <div className="kbd-hint-bar" aria-label="Keyboard shortcuts">
        <span className="kbd-hint-item">
          <kbd className="kbd-key">1</kbd>–<kbd className="kbd-key">3</kbd> Views
        </span>
        <span className="kbd-hint-item">
          <kbd className="kbd-key">P</kbd> Pins
        </span>
        <span className="kbd-hint-item">
          <kbd className="kbd-key">H</kbd> Heatmap
        </span>
        <span className="kbd-hint-item">
          <kbd className="kbd-key">R</kbd> Reset
        </span>
      </div>

      {/* Top-Left HUD Controls */}
      <div className="scene-hud-top-left" role="toolbar" aria-label="Viewport tools">
        <button
          type="button"
          className={`scene-hud-btn ${showPins ? 'is-active' : ''}`}
          aria-pressed={showPins}
          onClick={() => setShowPins((prev) => !prev)}
        >
          <Crosshair size={14} aria-hidden="true" />
          <span>Hotspot Pins</span>
        </button>
        <button
          type="button"
          className={`scene-hud-btn ${heatmapEnabled ? 'is-active' : ''}`}
          aria-pressed={heatmapEnabled}
          onClick={() => setHeatmapEnabled((prev) => !prev)}
        >
          <Activity size={14} aria-hidden="true" />
          <span>Heatmap</span>
        </button>
        <button
          type="button"
          className="scene-hud-btn"
          onClick={handleResetView}
        >
          <RotateCcw size={14} aria-hidden="true" />
          <span>Reset View</span>
        </button>

        {renderingCustomGlb && onRotateCustomModel && (
          <button
            type="button"
            className="scene-hud-btn"
            onClick={onRotateCustomModel}
            title="Rotate custom .GLB 90° to align front with +Z"
          >
            <RotateCw size={14} aria-hidden="true" />
            <span>Rotate 90°</span>
          </button>
        )}

        {renderingCustomGlb && onMovePartAnchor && (
          <button
            type="button"
            className={`scene-hud-btn ${
              pinAdjustMode ? 'scene-hud-btn--accent is-active' : ''
            }`}
            aria-pressed={pinAdjustMode}
            disabled={!selectedPart}
            onClick={() => setPinAdjustMode((prev) => !prev)}
            title={
              selectedPart
                ? `Click on the .GLB surface to move ${selectedPart.name}'s 3D pin`
                : 'Select a part first to move its 3D pin'
            }
          >
            <MapPin size={14} aria-hidden="true" />
            <span>{pinAdjustMode ? 'Placing Pin...' : 'Move Pin'}</span>
          </button>
        )}
      </div>

      {/* Top-Right Status / Calibration / Error Notices */}
      {(glbLoading || glbError || (renderingCustomGlb && pinAdjustMode && selectedPart)) && (
        <div className="scene-hud-top-right" aria-live="polite">
          {glbLoading && (
            <div className="scene-hint-pill">Loading cached .GLB model...</div>
          )}

          {glbError && (
            <div className="scene-glb-banner" role="alert">
              <div className="scene-glb-banner-text">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{glbError}</span>
              </div>
              <div className="scene-glb-banner-actions">
                {onSwitchToProcedural && (
                  <button
                    type="button"
                    className="scene-clear-btn"
                    onClick={onSwitchToProcedural}
                  >
                    Use Procedural Twin
                  </button>
                )}
                {onOpenModelModal && (
                  <button
                    type="button"
                    className="scene-clear-btn"
                    onClick={onOpenModelModal}
                  >
                    3D Model
                  </button>
                )}
              </div>
            </div>
          )}

          {renderingCustomGlb && pinAdjustMode && selectedPart && (
            <div className="scene-pin-banner" role="status">
              <MapPin size={14} aria-hidden="true" />
              <span>
                Click anywhere on the car to place <strong>{selectedPart.name}</strong>&apos;s
                pin
              </span>
              <button
                type="button"
                className="scene-clear-btn"
                onClick={() => setPinAdjustMode(false)}
              >
                Done
              </button>
            </div>
          )}
        </div>
      )}

      {/* Bottom-Left Status Legend */}
      <div className="scene-legend" aria-label="Part status legend">
        <span className="scene-legend-item">
          <span className="legend-dot legend-dot--stock" aria-hidden="true" />
          Stock
        </span>
        <span className="scene-legend-item">
          <span className="legend-dot legend-dot--replaced" aria-hidden="true" />
          Replaced
        </span>
        <span className="scene-legend-item">
          <span className="legend-dot legend-dot--repairing" aria-hidden="true" />
          Repairing
        </span>
        <span className="scene-legend-item">
          <span className="legend-dot legend-dot--attention" aria-hidden="true" />
          Attention
        </span>
        <span className="scene-legend-item">
          <span className="legend-dot legend-dot--selected" aria-hidden="true" />
          Selected
        </span>
      </div>

      {/* Bottom-Right Hover / Selected Part Pill */}
      <div className="scene-hud-bottom-right" aria-live="polite">
        {inspectedPart && inspectedVisual ? (
          <div className="scene-selected-pill">
            <div className="scene-selected-main">
              <div className="scene-selected-header">
                <span className="scene-selected-name">{inspectedPart.name}</span>
                <span
                  className={`scene-status-chip scene-status-chip--${badgeStatusKey}`}
                >
                  {formatStatusLabel(
                    inspectedVisual.effectiveStatus,
                    inspectedVisual.isDueSoon,
                  )}
                </span>
              </div>
              <span className="scene-selected-meta">
                {inspectedPart.zone.toUpperCase()} · {inspectedPart.category}
                {hoveredPart && selectedPart && hoveredPart.id !== selectedPart.id
                  ? ' · Hover preview'
                  : ''}
              </span>
            </div>
            {selectedPart && (
              <button
                type="button"
                className="scene-clear-btn"
                onClick={() => onSelectPart(null)}
                aria-label="Clear selected part"
              >
                <X size={13} aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>
        ) : (
          <div className="scene-hint-pill">
            Drag to orbit · Scroll to zoom · Click any part or pin
          </div>
        )}
      </div>
    </div>
  );
}
