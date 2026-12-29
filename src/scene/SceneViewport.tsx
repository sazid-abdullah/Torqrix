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
  Crosshair,
  RotateCcw,
  X,
} from 'lucide-react';
import * as THREE from 'three';
import type { Vehicle, VehiclePart, ViewMode } from '../types/vehicle';
import { ProceduralCar } from './ProceduralCar';
import {
  SCENE_PALETTE,
  getCameraPreset,
  getPartVisualState,
} from './partColors';

export interface SceneViewportProps {
  vehicle: Vehicle;
  viewMode: ViewMode;
  selectedPartId: string | null;
  theme: 'dark' | 'light';
  onSelectPart: (partId: string | null) => void;
}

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
  resetNonce: number;
}

function CameraRig({ vehicle, viewMode, selectedPart, resetNonce }: CameraRigProps) {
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
  }, [camera, vehicle.id, viewMode, selectedPartId, resetNonce]);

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
}: SceneViewportProps) {
  const [showPins, setShowPins] = useState(true);
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [hoveredPartId, setHoveredPartId] = useState<string | null>(null);
  const [resetNonce, setResetNonce] = useState(0);

  useEffect(() => {
    document.body.style.cursor = hoveredPartId ? 'pointer' : 'auto';
    return () => {
      document.body.style.cursor = 'auto';
    };
  }, [hoveredPartId]);

  // Clear stale hover state when switching vehicles or modes
  useEffect(() => {
    setHoveredPartId(null);
  }, [vehicle.id, viewMode]);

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
    onSelectPart(null);
    setResetNonce((n) => n + 1);
  }, [onSelectPart]);

  const initialPreset = useMemo(
    () => getCameraPreset(viewMode, vehicle.dimensions, selectedPart),
    // Initial camera mount defaults; subsequent transitions handled by CameraRig
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vehicle.id],
  );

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
          onPointerMissed={() => onSelectPart(null)}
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

          <CameraRig
            vehicle={vehicle}
            viewMode={viewMode}
            selectedPart={selectedPart}
            resetNonce={resetNonce}
          />
        </Canvas>
      </SceneErrorBoundary>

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
      </div>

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
