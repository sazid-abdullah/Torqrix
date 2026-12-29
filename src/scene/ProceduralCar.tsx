import { useMemo, useRef } from 'react';
import { Edges } from '@react-three/drei';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Vehicle, VehiclePart, ViewMode } from '../types/vehicle';
import {
  ARCHETYPE_PROPORTIONS,
  SCENE_PALETTE,
  anchorToWorld,
  getPartVisualState,
  type PartVisualState,
} from './partColors';

export interface ProceduralCarProps {
  vehicle: Vehicle;
  viewMode: ViewMode;
  selectedPartId: string | null;
  hoveredPartId: string | null;
  showPins: boolean;
  heatmapEnabled: boolean;
  onSelectPart: (partId: string) => void;
  onHoverPart: (partId: string) => void;
  onUnhoverPart: (partId: string) => void;
}

interface MaterialSpec {
  color: string;
  emissive: string;
  emissiveIntensity: number;
  metalness: number;
  roughness: number;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
}

interface HotspotPinProps {
  part: VehiclePart;
  position: [number, number, number];
  visual: PartVisualState;
  isSelected: boolean;
  isHovered: boolean;
  onSelectPart: (partId: string) => void;
  onHoverPart: (partId: string) => void;
  onUnhoverPart: (partId: string) => void;
}

function HotspotPin({
  part,
  position,
  visual,
  isSelected,
  isHovered,
  onSelectPart,
  onHoverPart,
  onUnhoverPart,
}: HotspotPinProps) {
  const ringRef = useRef<THREE.Mesh>(null);

  useFrame((state) => {
    if (!ringRef.current) return;
    ringRef.current.lookAt(state.camera.position);
    if (isSelected) {
      const pulse = 1 + Math.sin(state.clock.elapsedTime * 5) * 0.18;
      ringRef.current.scale.setScalar(pulse);
    } else {
      ringRef.current.scale.setScalar(isHovered ? 1.25 : 1);
    }
  });

  const coreScale = isSelected ? 1.32 : isHovered ? 1.18 : 1;

  return (
    <group
      position={position}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        onSelectPart(part.id);
      }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        onHoverPart(part.id);
      }}
      onPointerOut={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        onUnhoverPart(part.id);
      }}
    >
      <mesh scale={coreScale}>
        <sphereGeometry args={[0.044, 16, 16]} />
        <meshStandardMaterial
          color={visual.pinHex}
          emissive={visual.pinHex}
          emissiveIntensity={isSelected ? 1.1 : isHovered ? 0.85 : 0.6}
          roughness={0.25}
          metalness={0.1}
        />
      </mesh>
      <mesh ref={ringRef}>
        <ringGeometry args={[0.062, 0.086, 24]} />
        <meshBasicMaterial
          color={visual.pinHex}
          transparent
          opacity={isSelected ? 0.95 : isHovered ? 0.8 : 0.55}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

interface WheelAssemblyProps {
  meshKey: string;
  position: [number, number, number];
  radius: number;
  width: number;
  isLeft: boolean;
  isXray: boolean;
  visual?: PartVisualState;
  events: Record<string, unknown>;
}

function WheelAssembly({
  meshKey,
  position,
  radius,
  width,
  isLeft,
  isXray,
  visual,
  events,
}: WheelAssemblyProps) {
  const rimRadius = radius * 0.62;
  const sideOffset = (isLeft ? 1 : -1) * (width * 0.44);
  const tireColor = visual?.tintHex ?? SCENE_PALETTE.tireRubber;
  const rimColor = visual?.tintHex ?? SCENE_PALETTE.alloyRim;
  const emissive = visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone;
  const emissiveIntensity = visual?.emissiveIntensity ?? 0;

  return (
    <group name={meshKey} position={position} {...events}>
      {/* Tire carcass */}
      <mesh rotation={[0, 0, Math.PI / 2]} castShadow={!isXray} receiveShadow={!isXray}>
        <cylinderGeometry args={[radius, radius, width, 28]} />
        <meshStandardMaterial
          color={isXray ? SCENE_PALETTE.xrayGhostShell : tireColor}
          emissive={emissive}
          emissiveIntensity={emissiveIntensity}
          roughness={0.85}
          metalness={0.08}
          transparent={isXray}
          opacity={isXray ? 0.16 : 1}
          depthWrite={!isXray}
        />
        {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={22} />}
      </mesh>

      {/* Alloy rim barrel */}
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[rimRadius, rimRadius, width + 0.012, 20]} />
        <meshStandardMaterial
          color={isXray ? SCENE_PALETTE.xrayGhostShell : rimColor}
          emissive={emissive}
          emissiveIntensity={emissiveIntensity * 0.7}
          metalness={0.78}
          roughness={0.28}
          transparent={isXray}
          opacity={isXray ? 0.2 : 1}
          depthWrite={!isXray}
        />
      </mesh>

      {/* Spokes on outboard wheel face */}
      {!isXray &&
        [0, 1, 2, 3, 4].map((idx) => (
          <mesh
            key={idx}
            position={[sideOffset, 0, 0]}
            rotation={[(idx * Math.PI) / 5, 0, 0]}
          >
            <boxGeometry args={[0.025, rimRadius * 1.72, radius * 0.13]} />
            <meshStandardMaterial
              color={SCENE_PALETTE.chromeLight}
              metalness={0.85}
              roughness={0.22}
            />
          </mesh>
        ))}

      {/* Center lug cap */}
      {!isXray && (
        <mesh position={[sideOffset + (isLeft ? 0.012 : -0.012), 0, 0]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[rimRadius * 0.24, rimRadius * 0.24, 0.02, 16]} />
          <meshStandardMaterial
            color={SCENE_PALETTE.trimDark}
            metalness={0.6}
            roughness={0.35}
          />
        </mesh>
      )}
    </group>
  );
}

export function ProceduralCar({
  vehicle,
  viewMode,
  selectedPartId,
  hoveredPartId,
  showPins,
  heatmapEnabled,
  onSelectPart,
  onHoverPart,
  onUnhoverPart,
}: ProceduralCarProps) {
  const { dimensions, archetype, paintColor, odometerKm, parts } = vehicle;
  const props = ARCHETYPE_PROPORTIONS[archetype];

  const partByMeshKey = useMemo(() => {
    const map = new Map<string, VehiclePart>();
    for (const part of parts) {
      map.set(part.meshKey, part);
    }
    return map;
  }, [parts]);

  const visualByPartId = useMemo(() => {
    const map = new Map<string, PartVisualState>();
    for (const part of parts) {
      map.set(
        part.id,
        getPartVisualState(
          part,
          odometerKm,
          part.id === selectedPartId,
          part.id === hoveredPartId,
          heatmapEnabled,
        ),
      );
    }
    return map;
  }, [parts, odometerKm, selectedPartId, hoveredPartId, heatmapEnabled]);

  const isExterior = viewMode === 'exterior';
  const isInterior = viewMode === 'interior';
  const isXray = viewMode === 'xray';

  // Core metric dimensions (world meters: +Z front, +Y up, +X left)
  const L = dimensions.lengthM;
  const W = dimensions.widthM;
  const H = dimensions.heightM;
  const halfL = L / 2;
  const halfW = W / 2;
  const gc = dimensions.groundClearanceM;
  const wr = dimensions.wheelRadiusM;
  const wheelWidth = Math.min(0.27, W * 0.145);
  const wheelTrackX = halfW - wheelWidth * 0.44;
  const halfWB = Math.min(dimensions.wheelbaseM / 2, halfL * 0.68);
  const zFrontAxle = halfWB;
  const zRearAxle = -halfWB;

  const beltY = gc + (H - gc) * props.beltRatio;
  const lowerBodyH = Math.max(0.28, beltY - gc);
  const lowerCenterY = gc + lowerBodyH / 2;
  const hoodY = beltY - props.hoodDropM;
  const roofY = H - 0.035;
  const greenhouseH = Math.max(0.32, roofY - beltY);

  const windshieldBaseZ = halfL * props.windshieldBaseZRatio;
  const roofFrontZ = halfL * props.roofFrontZRatio;
  const roofRearZ = halfL * props.roofRearZRatio;
  const cabinRearZ = halfL * props.cabinRearZRatio;
  const cabinW = W * props.cabinWidthRatio;
  const bodyW = W * 0.94;
  const halfBodyW = bodyW / 2;

  const hoodFrontZ = halfL * 0.92;
  const hoodLength = Math.max(0.5, hoodFrontZ - windshieldBaseZ);
  const hoodCenterZ = (hoodFrontZ + windshieldBaseZ) / 2;

  const roofLength = Math.max(0.55, roofFrontZ - roofRearZ);
  const roofCenterZ = (roofFrontZ + roofRearZ) / 2;

  // Windshield plane geometry calculations
  const wsDz = windshieldBaseZ - roofFrontZ;
  const wsDy = roofY - beltY;
  const wsLength = Math.hypot(wsDz, wsDy);
  const wsTiltX = -Math.atan2(wsDz, wsDy);
  const wsCenterZ = (windshieldBaseZ + roofFrontZ) / 2;
  const wsCenterY = (beltY + roofY) / 2;

  // Rear window / tailgate glass geometry calculations
  const rwDz = roofRearZ - cabinRearZ;
  const rwDy = roofY - beltY;
  const rwLength = Math.hypot(rwDz, rwDy);
  const rwTiltX = Math.atan2(rwDz, rwDy);
  const rwCenterZ = (roofRearZ + cabinRearZ) / 2;
  const rwCenterY = (beltY + roofY) / 2;

  // Door bounds along Z (crew-cab pickups split strictly within the cab ahead of cabinRearZ)
  const frontDoorFrontZ = windshieldBaseZ + 0.02;
  const crewCabRearLimitZ = cabinRearZ + 0.02;
  const doorSeamGap = 0.03;
  const crewCabUsableSpan = Math.max(
    0.04,
    frontDoorFrontZ - crewCabRearLimitZ - doorSeamGap,
  );

  const frontDoorRearZ = props.isTwoDoor
    ? Math.max(cabinRearZ + 0.25, -halfL * 0.26)
    : props.hasOpenBed
      ? frontDoorFrontZ - crewCabUsableSpan * 0.54
      : Math.max(-0.08 * halfL, (windshieldBaseZ + cabinRearZ) * 0.42);
  const frontDoorLen = props.hasOpenBed
    ? frontDoorFrontZ - frontDoorRearZ
    : Math.max(0.52, frontDoorFrontZ - frontDoorRearZ);
  const frontDoorCenterZ = (frontDoorFrontZ + frontDoorRearZ) / 2;

  const rearDoorFrontZ = frontDoorRearZ - doorSeamGap;
  const rearDoorRearZ = props.hasOpenBed
    ? crewCabRearLimitZ
    : Math.max(-halfL * 0.78, cabinRearZ - 0.06);
  const rearDoorLen = props.hasOpenBed
    ? rearDoorFrontZ - rearDoorRearZ
    : Math.max(0.45, rearDoorFrontZ - rearDoorRearZ);
  const rearDoorCenterZ = (rearDoorFrontZ + rearDoorRearZ) / 2;

  // Trunk / pickup bed Z bounds
  const rearDeckFrontZ = cabinRearZ;
  const rearDeckRearZ = -halfL * 0.92;
  const rearDeckLen = Math.max(0.24, rearDeckFrontZ - rearDeckRearZ);
  const rearDeckCenterZ = (rearDeckFrontZ + rearDeckRearZ) / 2;

  // Cabin interior anchor basis
  const cabinFloorY = gc + 0.08;
  const dashZ = windshieldBaseZ - 0.08;
  const dashY = beltY - 0.08;
  const frontSeatZ = props.hasOpenBed
    ? frontDoorCenterZ - 0.22
    : frontDoorCenterZ - 0.08;
  const rearSeatZ = Math.max(cabinRearZ + 0.28, rearDoorCenterZ - 0.04);

  function getPartAndVisual(meshKey: string): {
    part?: VehiclePart;
    visual?: PartVisualState;
  } {
    const part = partByMeshKey.get(meshKey);
    const visual = part ? visualByPartId.get(part.id) : undefined;
    return { part, visual };
  }

  function bindEvents(meshKey: string, interactive: boolean): Record<string, unknown> {
    if (!interactive) return {};
    const part = partByMeshKey.get(meshKey);
    if (!part) return {};
    return {
      onClick: (e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        onSelectPart(part.id);
      },
      onPointerOver: (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        onHoverPart(part.id);
      },
      onPointerOut: (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        onUnhoverPart(part.id);
      },
    };
  }

  function bodyMat(
    meshKey: string,
    baseColor: string = paintColor,
    metalness = 0.55,
    roughness = 0.28,
  ): MaterialSpec {
    const { visual } = getPartAndVisual(meshKey);
    if (isXray) {
      return {
        color: visual?.tintHex ?? SCENE_PALETTE.xrayGhostShell,
        emissive: visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone,
        emissiveIntensity: visual?.emissiveIntensity ?? 0,
        metalness: 0.15,
        roughness: 0.4,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      };
    }
    return {
      color: visual?.tintHex ?? baseColor,
      emissive: visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone,
      emissiveIntensity: visual?.emissiveIntensity ?? 0,
      metalness,
      roughness,
    };
  }

  function solidPartMat(
    meshKey: string,
    baseColor: string,
    metalness = 0.35,
    roughness = 0.5,
  ): MaterialSpec {
    const { visual } = getPartAndVisual(meshKey);
    return {
      color: visual?.tintHex ?? baseColor,
      emissive: visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone,
      emissiveIntensity: visual?.emissiveIntensity ?? 0,
      metalness,
      roughness,
    };
  }

  const exteriorInteractive = !isXray;
  const interiorInteractive = isInterior || isExterior;
  const mechanicalInteractive = isXray;

  // Determine which pins should be displayed based on active viewMode
  const visiblePinParts = useMemo(() => {
    if (!showPins) return [];
    return parts.filter((part) => {
      if (part.id === selectedPartId) return true;
      if (viewMode === 'exterior') return part.zone === 'exterior';
      if (viewMode === 'interior') return part.zone === 'interior';
      return part.zone === 'mechanical';
    });
  }, [showPins, parts, viewMode, selectedPartId]);

  const wheelConfigs: readonly {
    meshKey: string;
    pos: [number, number, number];
    isLeft: boolean;
  }[] = [
    { meshKey: 'wheel_fl', pos: [wheelTrackX, wr, zFrontAxle], isLeft: true },
    { meshKey: 'wheel_fr', pos: [-wheelTrackX, wr, zFrontAxle], isLeft: false },
    { meshKey: 'wheel_rl', pos: [wheelTrackX, wr, zRearAxle], isLeft: true },
    { meshKey: 'wheel_rr', pos: [-wheelTrackX, wr, zRearAxle], isLeft: false },
  ];

  // Structural shell material (non-part chassis skin, pillars, trunk deck, bed walls)
  const shellMaterialProps = isXray
    ? {
        color: SCENE_PALETTE.xrayGhostShell,
        metalness: 0.15,
        roughness: 0.45,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }
    : {
        color: paintColor,
        metalness: 0.55,
        roughness: 0.28,
      };

  const brakeVisual = getPartAndVisual('ext_brakes').visual;
  const headlightVisual = getPartAndVisual('ext_headlights').visual;
  const taillightVisual = getPartAndVisual('ext_taillights').visual;

  return (
    <group name="torqrix_vehicle_root">
      {/* ═══════════════════════════════════════════════════════════════════
          STRUCTURAL CHASSIS & ARCHETYPE BODY SHELL
      ═══════════════════════════════════════════════════════════════════ */}
      <group name="structural_chassis">
        {/* Flat underbody floor pan */}
        <mesh
          position={[0, gc + 0.04, 0]}
          castShadow={!isXray}
          receiveShadow
        >
          <boxGeometry args={[bodyW * 0.86, 0.08, L * 0.88]} />
          <meshStandardMaterial
            color={SCENE_PALETTE.trimDark}
            roughness={0.85}
            metalness={0.25}
            transparent={isXray}
            opacity={isXray ? 0.18 : 1}
            depthWrite={!isXray}
          />
        </mesh>

        {/* Front engine-bay side fenders (L & R) */}
        {[-1, 1].map((side) => (
          <mesh
            key={`fender-front-${side}`}
            position={[side * (halfBodyW - 0.06), lowerCenterY - 0.02, hoodCenterZ]}
            castShadow={!isXray}
            receiveShadow={!isXray}
          >
            <boxGeometry args={[0.12, lowerBodyH * 0.88, hoodLength]} />
            <meshStandardMaterial {...shellMaterialProps} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
        ))}

        {/* Rear quarter fenders / pickup bed side walls */}
        {props.hasOpenBed ? (
          <group name="pickup_open_bed">
            {/* Raised cargo bed floor */}
            <mesh
              position={[0, gc + 0.22, rearDeckCenterZ]}
              castShadow={!isXray}
              receiveShadow
            >
              <boxGeometry args={[bodyW * 0.9, 0.08, rearDeckLen]} />
              <meshStandardMaterial
                color={SCENE_PALETTE.trimDark}
                roughness={0.82}
                metalness={0.2}
                transparent={isXray}
                opacity={isXray ? 0.16 : 1}
                depthWrite={!isXray}
              />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Bed left & right inner/top rail walls */}
            {[-1, 1].map((side) => (
              <mesh
                key={`bed-wall-${side}`}
                position={[side * (halfBodyW - 0.055), beltY - 0.18, rearDeckCenterZ]}
                castShadow={!isXray}
              >
                <boxGeometry args={[0.11, Math.max(0.34, beltY - (gc + 0.2)), rearDeckLen]} />
                <meshStandardMaterial {...shellMaterialProps} />
                {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
              </mesh>
            ))}
            {/* Pickup rear tailgate panel */}
            <mesh
              position={[0, beltY - 0.2, rearDeckRearZ + 0.04]}
              castShadow={!isXray}
            >
              <boxGeometry args={[bodyW * 0.96, Math.max(0.36, beltY - (gc + 0.2)), 0.09]} />
              <meshStandardMaterial {...shellMaterialProps} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
          </group>
        ) : (
          <group name="rear_quarter_and_deck">
            {/* Rear quarter flanks (L & R) */}
            {[-1, 1].map((side) => (
              <mesh
                key={`fender-rear-${side}`}
                position={[side * (halfBodyW - 0.06), lowerCenterY, rearDeckCenterZ]}
                castShadow={!isXray}
              >
                <boxGeometry args={[0.12, lowerBodyH * 0.92, Math.max(0.32, rearDeckLen)]} />
                <meshStandardMaterial {...shellMaterialProps} />
                {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
              </mesh>
            ))}

            {/* Rear trunk deck (sedan / coupe) or rear cargo sill */}
            {props.hasTrunkDeck && (
              <mesh
                position={[0, beltY - 0.04, rearDeckCenterZ]}
                castShadow={!isXray}
              >
                <boxGeometry args={[bodyW * 0.9, 0.12, rearDeckLen]} />
                <meshStandardMaterial {...shellMaterialProps} />
                {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
              </mesh>
            )}

            {/* Rear deck vertical trunk fascia */}
            <mesh
              position={[0, lowerCenterY, rearDeckRearZ + 0.04]}
              castShadow={!isXray}
            >
              <boxGeometry args={[bodyW * 0.94, lowerBodyH * 0.88, 0.09]} />
              <meshStandardMaterial {...shellMaterialProps} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
          </group>
        )}

        {/* Greenhouse pillars & rear glass — hidden during interior cutaway for unobstructed cabin */}
        {!isInterior && (
          <group name="greenhouse_structure">
            {/* Rear window / hatchback tailgate glass */}
            <mesh
              position={[0, rwCenterY, rwCenterZ]}
              rotation={[rwTiltX, 0, 0]}
            >
              <boxGeometry args={[cabinW * 0.9, rwLength, 0.03]} />
              <meshStandardMaterial
                color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.glassTint}
                metalness={0.4}
                roughness={0.12}
                transparent
                opacity={isXray ? 0.14 : 0.62}
                depthWrite={false}
              />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>

            {/* A-pillars (L & R) */}
            {[-1, 1].map((side) => (
              <mesh
                key={`a-pillar-${side}`}
                position={[side * (cabinW / 2 - 0.03), wsCenterY, wsCenterZ]}
                rotation={[wsTiltX, 0, 0]}
              >
                <boxGeometry args={[0.065, wsLength, 0.065]} />
                <meshStandardMaterial {...shellMaterialProps} />
              </mesh>
            ))}

            {/* C / D rear pillars (L & R) */}
            {[-1, 1].map((side) => (
              <mesh
                key={`c-pillar-${side}`}
                position={[side * (cabinW / 2 - 0.035), rwCenterY, rwCenterZ]}
                rotation={[rwTiltX, 0, 0]}
              >
                <boxGeometry args={[0.08, rwLength, 0.08]} />
                <meshStandardMaterial {...shellMaterialProps} />
              </mesh>
            ))}

            {/* Rear lip spoiler for coupe / hatchback / SUV */}
            {props.hasRearSpoiler && (
              <mesh
                position={[
                  0,
                  props.hasTrunkDeck ? beltY + 0.05 : roofY - 0.02,
                  props.hasTrunkDeck ? rearDeckRearZ + 0.08 : roofRearZ - 0.06,
                ]}
              >
                <boxGeometry args={[cabinW * 0.94, 0.045, 0.14]} />
                <meshStandardMaterial {...shellMaterialProps} />
              </mesh>
            )}
          </group>
        )}
      </group>

      {/* ═══════════════════════════════════════════════════════════════════
          EXTERIOR PARTS (19 CLICKABLE MESH GROUPS)
      ═══════════════════════════════════════════════════════════════════ */}
      <group name="exterior_parts">
        {/* 1. ext_hood */}
        <group name="ext_hood" {...bindEvents('ext_hood', exteriorInteractive)}>
          <mesh
            position={[0, hoodY, hoodCenterZ]}
            rotation={[0.045, 0, 0]}
            castShadow={!isXray}
            receiveShadow={!isXray}
          >
            <boxGeometry args={[bodyW * 0.86, 0.08, hoodLength]} />
            <meshStandardMaterial {...bodyMat('ext_hood')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Subtle sculpted center hood bulge */}
          <mesh position={[0, hoodY + 0.045, hoodCenterZ - 0.04]} rotation={[0.04, 0, 0]}>
            <boxGeometry args={[bodyW * 0.42, 0.03, hoodLength * 0.72]} />
            <meshStandardMaterial {...bodyMat('ext_hood')} />
          </mesh>
        </group>

        {/* 2. ext_front_bumper */}
        <group name="ext_front_bumper" {...bindEvents('ext_front_bumper', exteriorInteractive)}>
          <mesh
            position={[0, gc + lowerBodyH * 0.34, halfL - 0.08]}
            castShadow={!isXray}
          >
            <boxGeometry args={[bodyW * 0.98, lowerBodyH * 0.56, 0.18]} />
            <meshStandardMaterial {...bodyMat('ext_front_bumper')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Front splitter trim */}
          <mesh position={[0, gc + 0.05, halfL - 0.05]}>
            <boxGeometry args={[bodyW * 0.92, 0.06, 0.16]} />
            <meshStandardMaterial {...bodyMat('ext_front_bumper', SCENE_PALETTE.trimDark, 0.2, 0.7)} />
          </mesh>
        </group>

        {/* 3. ext_rear_bumper */}
        <group name="ext_rear_bumper" {...bindEvents('ext_rear_bumper', exteriorInteractive)}>
          <mesh
            position={[0, gc + lowerBodyH * 0.34, -halfL + 0.08]}
            castShadow={!isXray}
          >
            <boxGeometry args={[bodyW * 0.98, lowerBodyH * 0.56, 0.18]} />
            <meshStandardMaterial {...bodyMat('ext_rear_bumper')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Lower diffuser */}
          <mesh position={[0, gc + 0.05, -halfL + 0.05]}>
            <boxGeometry args={[bodyW * 0.86, 0.07, 0.14]} />
            <meshStandardMaterial {...bodyMat('ext_rear_bumper', SCENE_PALETTE.trimDark, 0.2, 0.75)} />
          </mesh>
        </group>

        {/* 4. ext_grille */}
        <group name="ext_grille" {...bindEvents('ext_grille', exteriorInteractive)}>
          <mesh position={[0, gc + lowerBodyH * 0.62, halfL - 0.01]}>
            <boxGeometry args={[bodyW * 0.44, lowerBodyH * 0.34, 0.07]} />
            <meshStandardMaterial {...bodyMat('ext_grille', SCENE_PALETTE.grilleDark, 0.45, 0.4)} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Horizontal chrome grille slats */}
          {!isXray &&
            [-0.045, 0, 0.045].map((dy, idx) => (
              <mesh
                key={idx}
                position={[0, gc + lowerBodyH * 0.62 + dy, halfL + 0.028]}
              >
                <boxGeometry args={[bodyW * 0.4, 0.012, 0.015]} />
                <meshStandardMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.85}
                  roughness={0.2}
                />
              </mesh>
            ))}
        </group>

        {/* 5. ext_headlights (L & R pair) */}
        <group name="ext_headlights" {...bindEvents('ext_headlights', exteriorInteractive)}>
          {[-1, 1].map((side) => (
            <mesh
              key={`headlight-${side}`}
              position={[side * (halfBodyW - 0.22), gc + lowerBodyH * 0.68, halfL - 0.02]}
            >
              <boxGeometry args={[bodyW * 0.21, lowerBodyH * 0.2, 0.08]} />
              <meshStandardMaterial
                color={headlightVisual?.tintHex ?? SCENE_PALETTE.headlightGlow}
                emissive={headlightVisual?.tintHex ?? SCENE_PALETTE.headlightGlow}
                emissiveIntensity={
                  headlightVisual && headlightVisual.emissiveIntensity > 0
                    ? Math.max(0.85, headlightVisual.emissiveIntensity + 0.4)
                    : 0.75
                }
                roughness={0.15}
                metalness={0.2}
                transparent={isXray}
                opacity={isXray ? 0.35 : 1}
              />
            </mesh>
          ))}
        </group>

        {/* 6. ext_taillights (L & R pair) */}
        <group name="ext_taillights" {...bindEvents('ext_taillights', exteriorInteractive)}>
          {[-1, 1].map((side) => (
            <mesh
              key={`taillight-${side}`}
              position={[side * (halfBodyW - 0.22), gc + lowerBodyH * 0.72, -halfL + 0.02]}
            >
              <boxGeometry args={[bodyW * 0.22, lowerBodyH * 0.18, 0.08]} />
              <meshStandardMaterial
                color={taillightVisual?.tintHex ?? SCENE_PALETTE.taillightGlow}
                emissive={taillightVisual?.tintHex ?? SCENE_PALETTE.taillightGlow}
                emissiveIntensity={
                  taillightVisual && taillightVisual.emissiveIntensity > 0
                    ? Math.max(0.85, taillightVisual.emissiveIntensity + 0.4)
                    : 0.68
                }
                roughness={0.2}
                metalness={0.2}
                transparent={isXray}
                opacity={isXray ? 0.35 : 1}
              />
            </mesh>
          ))}
        </group>

        {/* 7. ext_windshield (hidden in interior cutaway mode) */}
        {!isInterior && (
          <group name="ext_windshield" {...bindEvents('ext_windshield', exteriorInteractive)}>
            <mesh position={[0, wsCenterY, wsCenterZ]} rotation={[wsTiltX, 0, 0]}>
              <boxGeometry args={[cabinW * 0.92, wsLength, 0.032]} />
              <meshStandardMaterial
                color={
                  isXray
                    ? SCENE_PALETTE.xrayGhostShell
                    : (getPartAndVisual('ext_windshield').visual?.tintHex ??
                      SCENE_PALETTE.glassTint)
                }
                emissive={
                  getPartAndVisual('ext_windshield').visual?.emissiveHex ??
                  SCENE_PALETTE.emissiveNone
                }
                emissiveIntensity={
                  getPartAndVisual('ext_windshield').visual?.emissiveIntensity ?? 0
                }
                metalness={0.35}
                roughness={0.08}
                transparent
                opacity={isXray ? 0.14 : 0.52}
                depthWrite={false}
              />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Wiper blades at windshield cowl */}
            {!isXray &&
              [-0.24, 0.22].map((dx, idx) => (
                <mesh
                  key={idx}
                  position={[dx, beltY + 0.03, windshieldBaseZ + 0.01]}
                  rotation={[0, 0, 0.08]}
                >
                  <boxGeometry args={[0.38, 0.02, 0.025]} />
                  <meshStandardMaterial color={SCENE_PALETTE.trimDark} roughness={0.8} />
                </mesh>
              ))}
          </group>
        )}

        {/* 8. ext_roof_sunroof (hidden in interior cutaway mode) */}
        {!isInterior && (
          <group name="ext_roof_sunroof" {...bindEvents('ext_roof_sunroof', exteriorInteractive)}>
            <mesh
              position={[0, roofY, roofCenterZ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry args={[cabinW * 0.94, 0.065, roofLength]} />
              <meshStandardMaterial {...bodyMat('ext_roof_sunroof')} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Tinted panoramic sunroof glass inset */}
            <mesh position={[0, roofY + 0.036, roofCenterZ + roofLength * 0.08]}>
              <boxGeometry args={[cabinW * 0.64, 0.016, roofLength * 0.48]} />
              <meshStandardMaterial
                color={SCENE_PALETTE.glassSunroof}
                metalness={0.7}
                roughness={0.1}
                transparent={isXray}
                opacity={isXray ? 0.2 : 0.92}
                depthWrite={!isXray}
              />
            </mesh>
            {/* SUV Roof Rails */}
            {props.hasRoofRails &&
              [-1, 1].map((side) => (
                <mesh
                  key={`rail-${side}`}
                  position={[side * (cabinW * 0.43), roofY + 0.055, roofCenterZ]}
                >
                  <boxGeometry args={[0.045, 0.045, roofLength * 0.88]} />
                  <meshStandardMaterial
                    color={SCENE_PALETTE.chromeLight}
                    metalness={0.75}
                    roughness={0.28}
                    transparent={isXray}
                    opacity={isXray ? 0.25 : 1}
                    depthWrite={!isXray}
                  />
                </mesh>
              ))}
          </group>
        )}

        {/* 9 & 10. ext_door_fl & ext_door_fr */}
        {[
          { meshKey: 'ext_door_fl', side: 1 },
          { meshKey: 'ext_door_fr', side: -1 },
        ].map(({ meshKey, side }) => (
          <group
            key={meshKey}
            name={meshKey}
            {...bindEvents(meshKey, exteriorInteractive)}
          >
            {/* Lower sculpted door skin (slightly lower in interior cutaway for clear view) */}
            <mesh
              position={[
                side * (halfBodyW - 0.03),
                isInterior ? gc + lowerBodyH * 0.36 : lowerCenterY,
                frontDoorCenterZ,
              ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry
                args={[
                  0.09,
                  isInterior ? lowerBodyH * 0.62 : lowerBodyH * 0.92,
                  frontDoorLen,
                ]}
              />
              <meshStandardMaterial {...bodyMat(meshKey)} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Flush door handle */}
            {!isXray && !isInterior && (
              <mesh
                position={[
                  side * (halfBodyW + 0.022),
                  beltY - 0.14,
                  frontDoorRearZ + 0.18,
                ]}
              >
                <boxGeometry args={[0.024, 0.03, 0.15]} />
                <meshStandardMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.8}
                  roughness={0.25}
                />
              </mesh>
            )}
            {/* Front side window glass (hidden during interior cutaway) */}
            {!isInterior && (
              <mesh
                position={[
                  side * (cabinW / 2 - 0.01),
                  beltY + greenhouseH * 0.45,
                  frontDoorCenterZ - (props.hasOpenBed ? 0.1 : 0.06),
                ]}
                rotation={[0, 0, side * 0.12]}
              >
                <boxGeometry
                  args={[
                    0.026,
                    greenhouseH * 0.84,
                    frontDoorLen * (props.hasOpenBed ? 0.74 : 0.82),
                  ]}
                />
                <meshStandardMaterial
                  color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.glassTint}
                  metalness={0.3}
                  roughness={0.12}
                  transparent
                  opacity={isXray ? 0.12 : 0.44}
                  depthWrite={false}
                />
              </mesh>
            )}
          </group>
        ))}

        {/* 11 & 12. ext_door_rl & ext_door_rr */}
        {[
          { meshKey: 'ext_door_rl', side: 1 },
          { meshKey: 'ext_door_rr', side: -1 },
        ].map(({ meshKey, side }) => (
          <group
            key={meshKey}
            name={meshKey}
            {...bindEvents(meshKey, exteriorInteractive)}
          >
            <mesh
              position={[
                side * (halfBodyW - 0.03),
                isInterior ? gc + lowerBodyH * 0.36 : lowerCenterY,
                rearDoorCenterZ,
              ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry
                args={[
                  0.09,
                  isInterior ? lowerBodyH * 0.62 : lowerBodyH * 0.92,
                  rearDoorLen,
                ]}
              />
              <meshStandardMaterial {...bodyMat(meshKey)} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Rear door handle (omitted on 2-door coupe; included on crew-cab pickup) */}
            {!isXray && !isInterior && !props.isTwoDoor && (
              <mesh
                position={[
                  side * (halfBodyW + 0.022),
                  beltY - 0.14,
                  rearDoorRearZ + 0.18,
                ]}
              >
                <boxGeometry args={[0.024, 0.03, 0.14]} />
                <meshStandardMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.8}
                  roughness={0.25}
                />
              </mesh>
            )}
            {/* Rear side window glass (included within crew-cab greenhouse; hidden in interior cutaway) */}
            {!isInterior && (
              <mesh
                position={[
                  side * (cabinW / 2 - 0.01),
                  beltY + greenhouseH * 0.44,
                  rearDoorCenterZ + 0.04,
                ]}
                rotation={[0, 0, side * 0.12]}
              >
                <boxGeometry args={[0.026, greenhouseH * 0.8, rearDoorLen * 0.76]} />
                <meshStandardMaterial
                  color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.glassTint}
                  metalness={0.3}
                  roughness={0.12}
                  transparent
                  opacity={isXray ? 0.12 : 0.44}
                  depthWrite={false}
                />
              </mesh>
            )}
          </group>
        ))}

        {/* 13. ext_side_mirrors (L & R pair) */}
        <group
          name="ext_side_mirrors"
          {...bindEvents('ext_side_mirrors', exteriorInteractive)}
        >
          {[-1, 1].map((side) => (
            <group
              key={`mirror-${side}`}
              position={[side * (halfBodyW + 0.09), beltY + 0.04, windshieldBaseZ - 0.1]}
            >
              <mesh position={[side * -0.04, -0.03, 0]}>
                <boxGeometry args={[0.1, 0.04, 0.06]} />
                <meshStandardMaterial
                  {...bodyMat('ext_side_mirrors', SCENE_PALETTE.trimDark, 0.3, 0.6)}
                />
              </mesh>
              <mesh>
                <boxGeometry args={[0.14, 0.09, 0.08]} />
                <meshStandardMaterial {...bodyMat('ext_side_mirrors')} />
              </mesh>
            </group>
          ))}
        </group>

        {/* 14-17. wheel_fl, wheel_fr, wheel_rl, wheel_rr */}
        {wheelConfigs.map((cfg) => (
          <WheelAssembly
            key={cfg.meshKey}
            meshKey={cfg.meshKey}
            position={cfg.pos}
            radius={wr}
            width={wheelWidth}
            isLeft={cfg.isLeft}
            isXray={isXray}
            visual={getPartAndVisual(cfg.meshKey).visual}
            events={bindEvents(cfg.meshKey, exteriorInteractive)}
          />
        ))}

        {/* 18. ext_brakes (4 inboard ventilated brake rotors + calipers) */}
        <group
          name="ext_brakes"
          {...bindEvents('ext_brakes', exteriorInteractive || isXray)}
        >
          {wheelConfigs.map((cfg) => {
            const inboardX = cfg.pos[0] + (cfg.isLeft ? -wheelWidth * 0.42 : wheelWidth * 0.42);
            return (
              <group key={`brake-${cfg.meshKey}`} position={[inboardX, wr, cfg.pos[2]]}>
                <mesh rotation={[0, 0, Math.PI / 2]}>
                  <cylinderGeometry args={[wr * 0.46, wr * 0.46, 0.036, 20]} />
                  <meshStandardMaterial
                    color={brakeVisual?.tintHex ?? SCENE_PALETTE.brakeRotor}
                    emissive={brakeVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
                    emissiveIntensity={brakeVisual?.emissiveIntensity ?? 0}
                    metalness={0.82}
                    roughness={0.32}
                  />
                </mesh>
                {/* Caliper block */}
                <mesh position={[0, wr * 0.14, cfg.pos[2] > 0 ? -wr * 0.34 : wr * 0.34]}>
                  <boxGeometry args={[0.07, wr * 0.3, wr * 0.22]} />
                  <meshStandardMaterial
                    color={brakeVisual?.tintHex ?? SCENE_PALETTE.brakeCaliper}
                    emissive={brakeVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
                    emissiveIntensity={brakeVisual?.emissiveIntensity ?? 0}
                    metalness={0.55}
                    roughness={0.38}
                  />
                </mesh>
              </group>
            );
          })}
        </group>

        {/* 19. ext_exhaust */}
        <group
          name="ext_exhaust"
          {...bindEvents('ext_exhaust', exteriorInteractive || isXray)}
        >
          {/* Rear silencer muffler canister */}
          <mesh position={[-halfW * 0.46, gc + 0.03, -halfL + 0.44]}>
            <boxGeometry args={[0.26, 0.14, 0.44]} />
            <meshStandardMaterial
              {...solidPartMat('ext_exhaust', SCENE_PALETTE.exhaustSteel, 0.65, 0.42)}
            />
          </mesh>
          {/* Chrome exhaust tailpipe tip */}
          <mesh
            position={[-halfW * 0.46, gc + 0.02, -halfL + 0.07]}
            rotation={[Math.PI / 2, 0, 0]}
          >
            <cylinderGeometry args={[0.048, 0.048, 0.28, 16]} />
            <meshStandardMaterial
              {...solidPartMat('ext_exhaust', SCENE_PALETTE.chromeLight, 0.88, 0.22)}
            />
          </mesh>
        </group>
      </group>

      {/* ═══════════════════════════════════════════════════════════════════
          INTERIOR PARTS (10 CLICKABLE MESH GROUPS)
      ═══════════════════════════════════════════════════════════════════ */}
      {!isXray && (
        <group name="interior_parts">
          {/* Structural cabin dashboard base (non-clickable background slab) */}
          <mesh position={[0, dashY - 0.06, dashZ + 0.06]}>
            <boxGeometry args={[cabinW * 0.9, 0.22, 0.34]} />
            <meshStandardMaterial
              color={SCENE_PALETTE.interiorDash}
              roughness={0.78}
              metalness={0.12}
            />
          </mesh>

          {/* 20. int_steering_wheel */}
          <group
            name="int_steering_wheel"
            position={[cabinW * 0.26, dashY + 0.06, dashZ - 0.14]}
            {...bindEvents('int_steering_wheel', interiorInteractive)}
          >
            {/* Column shaft */}
            <mesh position={[0, -0.04, 0.12]} rotation={[0.45, 0, 0]}>
              <cylinderGeometry args={[0.032, 0.038, 0.24, 14]} />
              <meshStandardMaterial
                {...solidPartMat('int_steering_wheel', SCENE_PALETTE.trimDark, 0.4, 0.6)}
              />
            </mesh>
            {/* Steering rim torus */}
            <mesh rotation={[0.38, 0, 0]}>
              <torusGeometry args={[0.16, 0.022, 12, 24]} />
              <meshStandardMaterial
                {...solidPartMat('int_steering_wheel', SCENE_PALETTE.interiorSeatAccent, 0.3, 0.55)}
              />
            </mesh>
            {/* Center airbag hub */}
            <mesh rotation={[0.38, 0, 0]}>
              <cylinderGeometry args={[0.055, 0.055, 0.04, 14]} />
              <meshStandardMaterial
                {...solidPartMat('int_steering_wheel', SCENE_PALETTE.interiorDash, 0.3, 0.6)}
              />
            </mesh>
          </group>

          {/* 21. int_instrument_cluster */}
          <group
            name="int_instrument_cluster"
            position={[cabinW * 0.26, dashY + 0.12, dashZ + 0.01]}
            {...bindEvents('int_instrument_cluster', interiorInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.32, 0.13, 0.11]} />
              <meshStandardMaterial
                {...solidPartMat('int_instrument_cluster', SCENE_PALETTE.interiorConsole, 0.25, 0.55)}
              />
            </mesh>
            <mesh position={[0, 0, -0.058]}>
              <boxGeometry args={[0.28, 0.09, 0.01]} />
              <meshStandardMaterial
                color={
                  getPartAndVisual('int_instrument_cluster').visual?.tintHex ??
                  SCENE_PALETTE.interiorGaugeGlow
                }
                emissive={
                  getPartAndVisual('int_instrument_cluster').visual?.tintHex ??
                  SCENE_PALETTE.interiorGaugeGlow
                }
                emissiveIntensity={0.65}
                roughness={0.2}
              />
            </mesh>
          </group>

          {/* 22. int_infotainment */}
          <group
            name="int_infotainment"
            position={[0, dashY + 0.13, dashZ + 0.02]}
            rotation={[-0.18, 0, 0]}
            {...bindEvents('int_infotainment', interiorInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.29, 0.17, 0.036]} />
              <meshStandardMaterial
                {...solidPartMat('int_infotainment', SCENE_PALETTE.trimDark, 0.4, 0.4)}
              />
            </mesh>
            <mesh position={[0, 0, -0.02]}>
              <boxGeometry args={[0.25, 0.135, 0.008]} />
              <meshStandardMaterial
                color={
                  getPartAndVisual('int_infotainment').visual?.tintHex ??
                  SCENE_PALETTE.interiorScreen
                }
                emissive={
                  getPartAndVisual('int_infotainment').visual?.tintHex ??
                  SCENE_PALETTE.interiorScreen
                }
                emissiveIntensity={0.7}
                roughness={0.15}
              />
            </mesh>
          </group>

          {/* 23. int_climate_panel */}
          <group
            name="int_climate_panel"
            position={[0, dashY - 0.04, dashZ - 0.04]}
            {...bindEvents('int_climate_panel', interiorInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.3, 0.12, 0.12]} />
              <meshStandardMaterial
                {...solidPartMat('int_climate_panel', SCENE_PALETTE.interiorSeatAccent, 0.35, 0.5)}
              />
            </mesh>
          </group>

          {/* 24. int_gear_shifter */}
          <group
            name="int_gear_shifter"
            position={[0, cabinFloorY + 0.18, frontSeatZ + 0.24]}
            {...bindEvents('int_gear_shifter', interiorInteractive)}
          >
            {/* Center console bridge */}
            <mesh>
              <boxGeometry args={[0.24, 0.22, 0.72]} />
              <meshStandardMaterial
                {...solidPartMat('int_gear_shifter', SCENE_PALETTE.interiorConsole, 0.2, 0.68)}
              />
            </mesh>
            {/* Selector lever & knob */}
            <mesh position={[0, 0.17, 0.08]} rotation={[-0.14, 0, 0]}>
              <cylinderGeometry args={[0.016, 0.02, 0.16, 12]} />
              <meshStandardMaterial
                {...solidPartMat('int_gear_shifter', SCENE_PALETTE.chromeLight, 0.85, 0.22)}
              />
            </mesh>
            <mesh position={[0, 0.25, 0.07]}>
              <sphereGeometry args={[0.036, 14, 14]} />
              <meshStandardMaterial
                {...solidPartMat('int_gear_shifter', SCENE_PALETTE.trimDark, 0.45, 0.4)}
              />
            </mesh>
          </group>

          {/* 25. int_seat_driver */}
          <group
            name="int_seat_driver"
            position={[cabinW * 0.26, cabinFloorY + 0.16, frontSeatZ]}
            {...bindEvents('int_seat_driver', interiorInteractive)}
          >
            {/* Cushion */}
            <mesh position={[0, 0, 0.06]}>
              <boxGeometry args={[0.46, 0.13, 0.48]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {/* Backrest */}
            <mesh position={[0, 0.28, -0.15]} rotation={[-0.18, 0, 0]}>
              <boxGeometry args={[0.44, 0.54, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {/* Headrest */}
            <mesh position={[0, 0.62, -0.21]}>
              <boxGeometry args={[0.24, 0.16, 0.1]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeatAccent, 0.15, 0.78)}
              />
            </mesh>
          </group>

          {/* 26. int_seat_passenger */}
          <group
            name="int_seat_passenger"
            position={[-cabinW * 0.26, cabinFloorY + 0.16, frontSeatZ]}
            {...bindEvents('int_seat_passenger', interiorInteractive)}
          >
            <mesh position={[0, 0, 0.06]}>
              <boxGeometry args={[0.46, 0.13, 0.48]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_passenger', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.28, -0.15]} rotation={[-0.18, 0, 0]}>
              <boxGeometry args={[0.44, 0.54, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_passenger', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.62, -0.21]}>
              <boxGeometry args={[0.24, 0.16, 0.1]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_passenger', SCENE_PALETTE.interiorSeatAccent, 0.15, 0.78)}
              />
            </mesh>
          </group>

          {/* 27. int_seat_rear */}
          <group
            name="int_seat_rear"
            position={[0, cabinFloorY + 0.18, rearSeatZ]}
            {...bindEvents('int_seat_rear', interiorInteractive)}
          >
            <mesh position={[0, 0, 0.06]}>
              <boxGeometry args={[cabinW * 0.82, 0.14, 0.44]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.27, -0.14]} rotation={[-0.16, 0, 0]}>
              <boxGeometry args={[cabinW * 0.82, 0.48, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {[-0.32, 0.32].map((dx, idx) => (
              <mesh key={idx} position={[dx, 0.57, -0.19]}>
                <boxGeometry args={[0.22, 0.14, 0.09]} />
                <meshStandardMaterial
                  {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeatAccent, 0.15, 0.78)}
                />
              </mesh>
            ))}
          </group>

          {/* 28. int_pedals */}
          <group
            name="int_pedals"
            position={[cabinW * 0.26, cabinFloorY + 0.12, dashZ + 0.06]}
            {...bindEvents('int_pedals', interiorInteractive)}
          >
            <mesh position={[0.06, 0, 0]} rotation={[0.45, 0, 0]}>
              <boxGeometry args={[0.075, 0.12, 0.025]} />
              <meshStandardMaterial
                {...solidPartMat('int_pedals', SCENE_PALETTE.interiorPedal, 0.75, 0.3)}
              />
            </mesh>
            <mesh position={[-0.06, -0.01, 0.02]} rotation={[0.5, 0, 0]}>
              <boxGeometry args={[0.055, 0.14, 0.025]} />
              <meshStandardMaterial
                {...solidPartMat('int_pedals', SCENE_PALETTE.interiorPedal, 0.75, 0.3)}
              />
            </mesh>
          </group>

          {/* 29. int_cabin_air_filter */}
          <group
            name="int_cabin_air_filter"
            position={[-cabinW * 0.27, dashY - 0.15, dashZ + 0.02]}
            {...bindEvents('int_cabin_air_filter', interiorInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.32, 0.14, 0.22]} />
              <meshStandardMaterial
                {...solidPartMat('int_cabin_air_filter', SCENE_PALETTE.interiorFilterBay, 0.25, 0.65)}
              />
            </mesh>
          </group>
        </group>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          MECHANICAL PARTS (9 OPAQUE CLICKABLE MESH GROUPS IN X-RAY MODE)
      ═══════════════════════════════════════════════════════════════════ */}
      {isXray && (
        <group name="mechanical_parts">
          {/* 30. mech_engine_block */}
          <group
            name="mech_engine_block"
            position={[0, gc + 0.36, hoodCenterZ - 0.02]}
            {...bindEvents('mech_engine_block', mechanicalInteractive)}
          >
            {/* Main block */}
            <mesh castShadow>
              <boxGeometry args={[0.52, 0.36, 0.56]} />
              <meshStandardMaterial
                {...solidPartMat('mech_engine_block', SCENE_PALETTE.mechEngineMetal, 0.78, 0.32)}
              />
            </mesh>
            {/* Valve cover */}
            <mesh position={[0, 0.21, 0]}>
              <boxGeometry args={[0.42, 0.09, 0.48]} />
              <meshStandardMaterial
                {...solidPartMat('mech_engine_block', SCENE_PALETTE.mechEngineCover, 0.45, 0.45)}
              />
            </mesh>
            {/* 4 intake runners */}
            {[-0.15, -0.05, 0.05, 0.15].map((dz, idx) => (
              <mesh key={idx} position={[0, 0.26, dz]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.026, 0.026, 0.36, 12]} />
                <meshStandardMaterial
                  {...solidPartMat('mech_engine_block', SCENE_PALETTE.chromeLight, 0.85, 0.25)}
                />
              </mesh>
            ))}
          </group>

          {/* 31. mech_battery_12v */}
          <group
            name="mech_battery_12v"
            position={[halfW * 0.48, gc + 0.38, hoodCenterZ + 0.18]}
            {...bindEvents('mech_battery_12v', mechanicalInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.26, 0.22, 0.2]} />
              <meshStandardMaterial
                {...solidPartMat('mech_battery_12v', SCENE_PALETTE.mechBatteryCase, 0.2, 0.65)}
              />
            </mesh>
            {/* Positive (+) terminal */}
            <mesh position={[0.07, 0.13, 0.04]}>
              <cylinderGeometry args={[0.018, 0.018, 0.05, 12]} />
              <meshStandardMaterial color={SCENE_PALETTE.mechBatteryPositive} roughness={0.35} />
            </mesh>
            {/* Negative (-) terminal */}
            <mesh position={[-0.07, 0.13, 0.04]}>
              <cylinderGeometry args={[0.018, 0.018, 0.05, 12]} />
              <meshStandardMaterial color={SCENE_PALETTE.mechBatteryNegative} roughness={0.35} />
            </mesh>
          </group>

          {/* 32. mech_radiator */}
          <group
            name="mech_radiator"
            position={[0, gc + 0.34, halfL - 0.28]}
            {...bindEvents('mech_radiator', mechanicalInteractive)}
          >
            <mesh>
              <boxGeometry args={[bodyW * 0.56, 0.38, 0.08]} />
              <meshStandardMaterial
                {...solidPartMat('mech_radiator', SCENE_PALETTE.mechRadiatorCore, 0.72, 0.35)}
              />
            </mesh>
            {/* Dual cooling fan rings */}
            {[-0.2, 0.2].map((dx, idx) => (
              <mesh key={idx} position={[dx, 0, -0.055]} rotation={[Math.PI / 2, 0, 0]}>
                <cylinderGeometry args={[0.14, 0.14, 0.04, 18]} />
                <meshStandardMaterial
                  {...solidPartMat('mech_radiator', SCENE_PALETTE.trimDark, 0.3, 0.6)}
                />
              </mesh>
            ))}
          </group>

          {/* 33. mech_alternator */}
          <group
            name="mech_alternator"
            position={[-halfW * 0.34, gc + 0.34, hoodCenterZ + 0.14]}
            {...bindEvents('mech_alternator', mechanicalInteractive)}
          >
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.095, 0.095, 0.18, 18]} />
              <meshStandardMaterial
                {...solidPartMat('mech_alternator', SCENE_PALETTE.mechAlternator, 0.85, 0.28)}
              />
            </mesh>
            {/* Pulley */}
            <mesh position={[0, 0, 0.11]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.055, 0.055, 0.04, 16]} />
              <meshStandardMaterial
                {...solidPartMat('mech_alternator', SCENE_PALETTE.trimDark, 0.7, 0.3)}
              />
            </mesh>
          </group>

          {/* 34. mech_air_intake */}
          <group
            name="mech_air_intake"
            position={[-halfW * 0.48, gc + 0.42, hoodCenterZ + 0.02]}
            {...bindEvents('mech_air_intake', mechanicalInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.24, 0.19, 0.32]} />
              <meshStandardMaterial
                {...solidPartMat('mech_air_intake', SCENE_PALETTE.mechIntakePlastic, 0.2, 0.7)}
              />
            </mesh>
            {/* Intake duct to engine */}
            <mesh position={[0.16, 0.04, -0.02]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.048, 0.048, 0.28, 14]} />
              <meshStandardMaterial
                {...solidPartMat('mech_air_intake', SCENE_PALETTE.mechIntakePlastic, 0.25, 0.65)}
              />
            </mesh>
          </group>

          {/* 35. mech_transmission */}
          <group
            name="mech_transmission"
            position={[0, gc + 0.22, windshieldBaseZ - 0.12]}
            {...bindEvents('mech_transmission', mechanicalInteractive)}
          >
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.19, 0.12, 0.78, 18]} />
              <meshStandardMaterial
                {...solidPartMat('mech_transmission', SCENE_PALETTE.mechTransmission, 0.75, 0.36)}
              />
            </mesh>
            {/* Driveshaft extension */}
            <mesh position={[0, -0.03, -0.68]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.035, 0.035, 0.9, 12]} />
              <meshStandardMaterial
                {...solidPartMat('mech_transmission', SCENE_PALETTE.exhaustSteel, 0.78, 0.35)}
              />
            </mesh>
          </group>

          {/* 36. mech_suspension_struts (4 corner coil-over assemblies) */}
          <group
            name="mech_suspension_struts"
            {...bindEvents('mech_suspension_struts', mechanicalInteractive)}
          >
            {wheelConfigs.map((cfg) => {
              const strutX = cfg.pos[0] + (cfg.isLeft ? -wheelWidth * 0.78 : wheelWidth * 0.78);
              const strutHeight = Math.max(0.36, beltY - wr + 0.08);
              return (
                <group
                  key={`strut-${cfg.meshKey}`}
                  position={[strutX, wr + strutHeight * 0.42, cfg.pos[2]]}
                >
                  {/* Damper cylinder */}
                  <mesh>
                    <cylinderGeometry args={[0.032, 0.028, strutHeight, 12]} />
                    <meshStandardMaterial
                      {...solidPartMat(
                        'mech_suspension_struts',
                        SCENE_PALETTE.mechSuspensionTube,
                        0.82,
                        0.28,
                      )}
                    />
                  </mesh>
                  {/* Coil rings */}
                  {[-0.1, -0.03, 0.04, 0.11].map((dy, idx) => (
                    <mesh key={idx} position={[0, dy, 0]} rotation={[Math.PI / 2, 0, 0]}>
                      <torusGeometry args={[0.062, 0.013, 8, 18]} />
                      <meshStandardMaterial
                        {...solidPartMat(
                          'mech_suspension_struts',
                          SCENE_PALETTE.mechSuspensionCoil,
                          0.55,
                          0.35,
                        )}
                      />
                    </mesh>
                  ))}
                </group>
              );
            })}
          </group>

          {/* 37. mech_fuel_tank */}
          <group
            name="mech_fuel_tank"
            position={[0, gc + 0.14, zRearAxle + 0.28]}
            {...bindEvents('mech_fuel_tank', mechanicalInteractive)}
          >
            <mesh>
              <boxGeometry args={[bodyW * 0.56, 0.22, 0.54]} />
              <meshStandardMaterial
                {...solidPartMat('mech_fuel_tank', SCENE_PALETTE.mechFuelTank, 0.42, 0.52)}
              />
            </mesh>
            {/* Fuel pump hatch ring on top */}
            <mesh position={[0, 0.12, 0]}>
              <cylinderGeometry args={[0.09, 0.09, 0.03, 16]} />
              <meshStandardMaterial
                {...solidPartMat('mech_fuel_tank', SCENE_PALETTE.chromeLight, 0.75, 0.3)}
              />
            </mesh>
          </group>

          {/* 38. mech_catalytic_converter */}
          <group
            name="mech_catalytic_converter"
            position={[halfW * 0.14, gc + 0.09, -0.08]}
            {...bindEvents('mech_catalytic_converter', mechanicalInteractive)}
          >
            {/* Catalytic converter canister */}
            <mesh rotation={[Math.PI / 2, 0, 0]} scale={[1.35, 1, 0.8]}>
              <cylinderGeometry args={[0.085, 0.085, 0.44, 16]} />
              <meshStandardMaterial
                {...solidPartMat(
                  'mech_catalytic_converter',
                  SCENE_PALETTE.mechCatalyticSteel,
                  0.82,
                  0.32,
                )}
              />
            </mesh>
            {/* Mid-exhaust routing pipe */}
            <mesh position={[0, 0, 0.45]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.03, 0.03, 0.65, 12]} />
              <meshStandardMaterial
                {...solidPartMat('mech_catalytic_converter', SCENE_PALETTE.exhaustSteel, 0.75, 0.38)}
              />
            </mesh>
            <mesh position={[-halfW * 0.22, -0.01, -0.58]} rotation={[Math.PI / 2, 0.38, 0]}>
              <cylinderGeometry args={[0.03, 0.03, 0.88, 12]} />
              <meshStandardMaterial
                {...solidPartMat('mech_catalytic_converter', SCENE_PALETTE.exhaustSteel, 0.75, 0.38)}
              />
            </mesh>
          </group>
        </group>
      )}

      {/* ═══════════════════════════════════════════════════════════════════
          TOGGLEABLE 3D ANCHOR HOTSPOT PINS
      ═══════════════════════════════════════════════════════════════════ */}
      {showPins && (
        <group name="hotspot_pins">
          {visiblePinParts.map((part) => {
            const visual = visualByPartId.get(part.id);
            if (!visual) return null;
            const worldPos = anchorToWorld(part.anchor, dimensions);
            return (
              <HotspotPin
                key={part.id}
                part={part}
                position={worldPos}
                visual={visual}
                isSelected={part.id === selectedPartId}
                isHovered={part.id === hoveredPartId}
                onSelectPart={onSelectPart}
                onHoverPart={onHoverPart}
                onUnhoverPart={onUnhoverPart}
              />
            );
          })}
        </group>
      )}
    </group>
  );
}
