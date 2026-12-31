import { useEffect, useMemo, useRef } from 'react';
import { Edges } from '@react-three/drei';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Vehicle, VehiclePart, ViewMode } from '../types/vehicle';
import {
  createAutomotiveTexturePack,
  disposeAutomotiveTexturePack,
} from './automotivePbrTextures';
import {
  buildLoftedCarGeometries,
  computeLoftedCarMetrics,
  disposeLoftedCarGeometries,
} from './carSurfaceLoft';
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
  clearcoat?: number;
  clearcoatRoughness?: number;
  envMapIntensity?: number;
  normalMap?: THREE.DataTexture;
  normalScale?: THREE.Vector2;
  roughnessMap?: THREE.DataTexture;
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
  tireTreadBumpMap: THREE.DataTexture;
  visual?: PartVisualState;
  events: Record<string, unknown>;
}

const SPOKE_INDICES = [0, 1, 2, 3, 4] as const;

function WheelAssembly({
  meshKey,
  position,
  radius,
  width,
  isLeft,
  isXray,
  tireTreadBumpMap,
  visual,
  events,
}: WheelAssemblyProps) {
  const sideSign = isLeft ? 1 : -1;
  const rimRadius = radius * 0.66;
  const shoulderTube = Math.min(width * 0.21, radius * 0.145);
  const treadWidth = Math.max(0.08, width - shoulderTube * 1.4);
  const sidewallMajorR = Math.max(rimRadius + 0.015, radius - shoulderTube);
  const sidewallOffset = width * 0.5 - shoulderTube;
  const rimFaceX = sideSign * (width * 0.43);
  const hubFaceX = sideSign * (width * 0.455);

  const tireColor = visual?.tintHex ?? SCENE_PALETTE.tireRubber;
  const sidewallColor = visual?.tintHex ?? SCENE_PALETTE.tireSidewall;
  const rimColor = visual?.tintHex ?? SCENE_PALETTE.alloyRim;
  const emissive = visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone;
  const emissiveIntensity = visual?.emissiveIntensity ?? 0;

  return (
    <group name={meshKey} position={position} {...events}>
      {/* Main tire tread carcass */}
      <mesh rotation={[0, 0, Math.PI / 2]} castShadow={!isXray} receiveShadow={!isXray}>
        <cylinderGeometry args={[radius, radius, treadWidth, 36]} />
        <meshStandardMaterial
          color={isXray ? SCENE_PALETTE.xrayGhostShell : tireColor}
          emissive={emissive}
          emissiveIntensity={emissiveIntensity}
          roughness={0.86}
          metalness={0.06}
          bumpMap={!isXray ? tireTreadBumpMap : undefined}
          bumpScale={0.018}
          transparent={isXray}
          opacity={isXray ? 0.16 : 1}
          depthWrite={!isXray}
        />
        {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={22} />}
      </mesh>

      {/* Sculpted rubber sidewall shoulder rings (outboard & inboard) */}
      {!isXray &&
        [-1, 1].map((faceSide) => (
          <mesh
            key={`sidewall-${faceSide}`}
            position={[faceSide * sidewallOffset, 0, 0]}
            rotation={[0, Math.PI / 2, 0]}
            castShadow
            receiveShadow
          >
            <torusGeometry args={[sidewallMajorR, shoulderTube, 14, 36]} />
            <meshStandardMaterial
              color={sidewallColor}
              emissive={emissive}
              emissiveIntensity={emissiveIntensity * 0.8}
              roughness={0.78}
              metalness={0.08}
            />
          </mesh>
        ))}

      {/* Recessed dark inner rim / brake barrel for genuine wheel depth */}
      <mesh
        position={[-sideSign * (width * 0.06), 0, 0]}
        rotation={[0, 0, Math.PI / 2]}
      >
        <cylinderGeometry args={[rimRadius * 0.96, rimRadius * 0.96, width * 0.78, 28]} />
        <meshStandardMaterial
          color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.rimInnerBarrel}
          emissive={emissive}
          emissiveIntensity={emissiveIntensity * 0.4}
          metalness={0.55}
          roughness={0.52}
          transparent={isXray}
          opacity={isXray ? 0.18 : 1}
          depthWrite={!isXray}
        />
      </mesh>

      {/* Machined outer metallic rim lip */}
      {!isXray && (
        <mesh position={[rimFaceX, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
          <torusGeometry args={[rimRadius, 0.015, 12, 32]} />
          <meshPhysicalMaterial
            color={visual?.tintHex ?? SCENE_PALETTE.chromeLight}
            emissive={emissive}
            emissiveIntensity={emissiveIntensity * 0.65}
            metalness={0.9}
            roughness={0.16}
            clearcoat={0.75}
            clearcoatRoughness={0.12}
            envMapIntensity={1.45}
          />
        </mesh>
      )}

      {/* Twin-5 (10-spoke) sculpted alloy face radiating from hub to rim lip */}
      {!isXray &&
        SPOKE_INDICES.map((idx) => {
          const baseAngle = (idx * Math.PI * 2) / 5;
          return (
            <group key={`spoke-pair-${idx}`} position={[rimFaceX - sideSign * 0.012, 0, 0]}>
              {[-0.14, 0.14].map((splay, pairIdx) => {
                const angle = baseAngle + splay;
                const midR = rimRadius * 0.54;
                return (
                  <mesh
                    key={pairIdx}
                    position={[0, Math.cos(angle) * midR, Math.sin(angle) * midR]}
                    rotation={[angle, 0, 0]}
                  >
                    <boxGeometry args={[0.022, rimRadius * 0.84, radius * 0.068]} />
                    <meshPhysicalMaterial
                      color={rimColor}
                      emissive={emissive}
                      emissiveIntensity={emissiveIntensity * 0.7}
                      metalness={0.88}
                      roughness={0.18}
                      clearcoat={0.65}
                      clearcoatRoughness={0.14}
                      envMapIntensity={1.4}
                    />
                  </mesh>
                );
              })}
            </group>
          );
        })}

      {/* Recessed center hub & metallic lug ring */}
      {!isXray && (
        <group position={[hubFaceX - sideSign * 0.014, 0, 0]}>
          <mesh rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[rimRadius * 0.25, rimRadius * 0.28, 0.026, 20]} />
            <meshPhysicalMaterial
              color={SCENE_PALETTE.trimDark}
              metalness={0.72}
              roughness={0.28}
              clearcoat={0.5}
              envMapIntensity={1.1}
            />
          </mesh>
          {SPOKE_INDICES.map((idx) => {
            const lugAngle = (idx * Math.PI * 2) / 5;
            const lugR = rimRadius * 0.15;
            return (
              <mesh
                key={`lug-${idx}`}
                position={[
                  sideSign * 0.012,
                  Math.cos(lugAngle) * lugR,
                  Math.sin(lugAngle) * lugR,
                ]}
                rotation={[0, 0, Math.PI / 2]}
              >
                <cylinderGeometry args={[0.009, 0.009, 0.012, 8]} />
                <meshStandardMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.92}
                  roughness={0.18}
                />
              </mesh>
            );
          })}
        </group>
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
  const { dimensions, archetype, paintColor, odometerKm, parts, bodyProfile } = vehicle;
  const props = ARCHETYPE_PROPORTIONS[archetype];

  const bpHoodHeight = bodyProfile?.hoodHeightRatio;
  const bpHoodLength = bodyProfile?.hoodLengthRatio;
  const bpRoofHeight = bodyProfile?.roofHeightRatio;
  const bpCabinLength = bodyProfile?.cabinLengthRatio;
  const bpWindshieldRake = bodyProfile?.windshieldRake;
  const bpRearSlope = bodyProfile?.rearSlope;
  const bpFenderFlare = bodyProfile?.fenderFlare;
  const bpNoseTaper = bodyProfile?.noseTaper;
  const bpGroundClearance = bodyProfile?.groundClearanceRatio;

  const lofted = useMemo(
    () => buildLoftedCarGeometries(archetype, dimensions, bodyProfile),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      archetype,
      dimensions.lengthM,
      dimensions.widthM,
      dimensions.heightM,
      dimensions.wheelbaseM,
      dimensions.wheelRadiusM,
      dimensions.groundClearanceM,
      bpHoodHeight,
      bpHoodLength,
      bpRoofHeight,
      bpCabinLength,
      bpWindshieldRake,
      bpRearSlope,
      bpFenderFlare,
      bpNoseTaper,
      bpGroundClearance,
    ],
  );

  useEffect(() => {
    return () => {
      disposeLoftedCarGeometries(lofted);
    };
  }, [lofted]);

  const metrics = useMemo(
    () => computeLoftedCarMetrics(archetype, dimensions, bodyProfile),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      archetype,
      dimensions.lengthM,
      dimensions.widthM,
      dimensions.heightM,
      dimensions.wheelbaseM,
      dimensions.wheelRadiusM,
      dimensions.groundClearanceM,
      bpHoodHeight,
      bpHoodLength,
      bpRoofHeight,
      bpCabinLength,
      bpWindshieldRake,
      bpRearSlope,
      bpFenderFlare,
      bpNoseTaper,
      bpGroundClearance,
    ],
  );

  const textures = useMemo(() => createAutomotiveTexturePack(), []);

  useEffect(() => {
    return () => {
      disposeAutomotiveTexturePack(textures);
    };
  }, [textures]);

  const paintNormalScale = useMemo(() => new THREE.Vector2(0.14, 0.14), []);
  const grilleNormalScale = useMemo(() => new THREE.Vector2(0.55, 0.55), []);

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

  const {
    W,
    halfL,
    halfW,
    gc,
    wr,
    wheelWidth,
    wheelTrackX,
    innerWheelWellX,
    zFrontAxle,
    zRearAxle,
    archInnerRadius,
    archHalfSpan,
    bodyW,
    halfBodyW,
    cabinW,
    roofW,
    beltY,
    roofY,
    greenhouseH,
    lowerBodyH,
    windshieldBaseZ,
    roofFrontZ,
    roofRearZ,
    cabinRearZ,
    noseFrontZ,
    tailRearZ,
    hoodCenterZ,
    pickupBedFloorY,
    cabinFloorY,
    frontNoseHalfW,
    rearTailHalfW,
  } = metrics;

  const frontFasciaW = Math.max(0.75, Math.min(bodyW, frontNoseHalfW * 2));
  const rearFasciaW = Math.max(0.75, Math.min(bodyW, rearTailHalfW * 2));

  const roofLength = Math.max(0.55, roofFrontZ - roofRearZ);
  const roofCenterZ = (roofFrontZ + roofRearZ) / 2;

  // Tumblehome angle for side glass & greenhouse pillars flush with sculpted upperCabinGeo
  const tumblehomeInset = (cabinW - roofW) / 2;
  const tumblehomeTilt = Math.atan2(tumblehomeInset, Math.max(0.18, greenhouseH));
  const midCabinHalfW = (cabinW + roofW) / 4;

  // Windshield plane geometry calculations (offset cleanly along outward normal)
  const wsDz = windshieldBaseZ - roofFrontZ;
  const wsDy = roofY - beltY;
  const wsLength = Math.hypot(wsDz, wsDy);
  const wsTiltX = -Math.atan2(wsDz, wsDy);
  const wsNormalY = wsDz / wsLength;
  const wsNormalZ = wsDy / wsLength;
  const wsCenterZ = (windshieldBaseZ + roofFrontZ) / 2;
  const wsCenterY = (beltY + roofY) / 2;

  // Rear window / C-D pillar geometry calculations
  const rwDz = roofRearZ - cabinRearZ;
  const rwDy = roofY - beltY;
  const rwLength = Math.hypot(rwDz, rwDy);
  const rwTiltX = Math.atan2(rwDz, rwDy);
  const rwCenterZ = (roofRearZ + cabinRearZ) / 2;
  const rwCenterY = (beltY + roofY) / 2;

  // Door bounds strictly between front & rear sculpted wheel arches so doors never clip arches
  const doorSeamGap = 0.028;
  const frontArchClearZ = zFrontAxle - archHalfSpan - 0.035;
  const rearArchClearZ = zRearAxle + archHalfSpan + 0.035;
  const frontDoorFrontZ = Math.min(windshieldBaseZ + 0.02, frontArchClearZ);
  const crewCabRearLimitZ = Math.max(cabinRearZ + 0.03, rearArchClearZ);
  const doorRearLimitZ = props.hasOpenBed
    ? crewCabRearLimitZ
    : Math.max(cabinRearZ + 0.04, rearArchClearZ);
  const usableDoorSpan = Math.max(0.5, frontDoorFrontZ - doorRearLimitZ - doorSeamGap);

  const frontDoorRatio = props.isTwoDoor ? 0.62 : props.hasOpenBed ? 0.54 : 0.53;
  const frontDoorLen = Math.max(0.32, usableDoorSpan * frontDoorRatio);
  const frontDoorRearZ = frontDoorFrontZ - frontDoorLen;
  const frontDoorCenterZ = (frontDoorFrontZ + frontDoorRearZ) / 2;

  const rearDoorFrontZ = frontDoorRearZ - doorSeamGap;
  const rearDoorRearZ = doorRearLimitZ;
  const rearDoorLen = Math.max(0.28, rearDoorFrontZ - rearDoorRearZ);
  const rearDoorCenterZ = (rearDoorFrontZ + rearDoorRearZ) / 2;

  // Door panel vertical bounds (cleanly between rocker cladding and beltline shoulder bevel)
  const doorBottomY = gc + (archetype === 'suv' || archetype === 'pickup' ? 0.115 : 0.095);
  const doorTopY = beltY - 0.048;
  const doorPanelH = Math.max(0.22, doorTopY - doorBottomY);
  const doorPanelCenterY = doorBottomY + doorPanelH / 2;

  // Flush front & rear fascia reference planes matched to each archetype's sculpted nose/tail taper
  const isSlopedNose = archetype === 'coupe' || archetype === 'sedan' || archetype === 'hatchback';
  const frontFasciaZ = noseFrontZ - (archetype === 'coupe' ? 0.022 : isSlopedNose ? 0.012 : 0.004);
  const rearFasciaZ = tailRearZ + (archetype === 'coupe' ? 0.018 : 0.008);

  // Pickup bed liner dimensions
  const bedLinerFrontZ = cabinRearZ - 0.04;
  const bedLinerRearZ = tailRearZ + 0.12;
  const bedLinerLen = Math.max(0.35, bedLinerFrontZ - bedLinerRearZ);
  const bedLinerCenterZ = (bedLinerFrontZ + bedLinerRearZ) / 2;

  // Cabin interior anchor basis (cleanly inside open sculpted cockpit tub)
  const dashZ = windshieldBaseZ - 0.09;
  const dashY = beltY - 0.11;
  const frontSeatZ = props.hasOpenBed
    ? frontDoorCenterZ - 0.18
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
    metalness = 0.42,
    roughness = 0.28,
    clearcoat = 1,
  ): MaterialSpec {
    const { visual } = getPartAndVisual(meshKey);
    if (isXray) {
      return {
        color: visual?.tintHex ?? SCENE_PALETTE.xrayGhostShell,
        emissive: visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone,
        emissiveIntensity: visual?.emissiveIntensity ?? 0,
        metalness: 0.15,
        roughness: 0.4,
        clearcoat: 0,
        envMapIntensity: 0.6,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      };
    }
    const usePaintPbr = clearcoat > 0.5;
    return {
      color: visual?.tintHex ?? baseColor,
      emissive: visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone,
      emissiveIntensity: visual?.emissiveIntensity ?? 0,
      metalness,
      roughness: usePaintPbr ? Math.min(0.42, roughness + 0.08) : roughness,
      clearcoat,
      clearcoatRoughness: usePaintPbr ? 0.12 : 0.45,
      envMapIntensity: usePaintPbr ? 1.25 : 0.85,
      normalMap: usePaintPbr ? textures.paintNormalMap : undefined,
      normalScale: usePaintPbr ? paintNormalScale : undefined,
      roughnessMap: usePaintPbr ? textures.paintRoughnessMap : undefined,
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

  // Automotive clearcoat physical material for lofted chassis & painted pillars
  const shellMaterialProps = isXray
    ? {
        color: SCENE_PALETTE.xrayGhostShell,
        metalness: 0.15,
        roughness: 0.42,
        clearcoat: 0,
        envMapIntensity: 0.55,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }
    : {
        color: paintColor,
        metalness: 0.42,
        roughness: 0.36,
        clearcoat: 1,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.25,
        normalMap: textures.paintNormalMap,
        normalScale: paintNormalScale,
        roughnessMap: textures.paintRoughnessMap,
      };

  const brakeVisual = getPartAndVisual('ext_brakes').visual;
  const grilleVisual = getPartAndVisual('ext_grille').visual;
  const headlightVisual = getPartAndVisual('ext_headlights').visual;
  const taillightVisual = getPartAndVisual('ext_taillights').visual;
  const windshieldVisual = getPartAndVisual('ext_windshield').visual;

  return (
    <group name="torqrix_vehicle_root">
      {/* ═══════════════════════════════════════════════════════════════════
          3D MULTI-STATION LOFTED BODY SHELL & WHEEL-ARCH CLADDING
      ═══════════════════════════════════════════════════════════════════ */}
      <group name="structural_chassis">
        {/* Continuous compound-curved lofted lower body with semicircular wheel arches */}
        <mesh
          geometry={lofted.lowerBodyGeo}
          castShadow={!isXray}
          receiveShadow={!isXray}
        >
          <meshPhysicalMaterial {...shellMaterialProps} />
          {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={22} />}
        </mesh>

        {/* Wheel-arch lip flares & lower rocker sill cladding hugging the lofted flanks */}
        <mesh
          geometry={lofted.fenderCladdingGeo}
          castShadow={!isXray}
          receiveShadow={!isXray}
        >
          <meshPhysicalMaterial
            color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.claddingDark}
            roughness={isXray ? 0.45 : 0.62}
            metalness={isXray ? 0.15 : 0.18}
            clearcoat={isXray ? 0 : 0.12}
            clearcoatRoughness={0.45}
            envMapIntensity={isXray ? 0.5 : 0.85}
            transparent={isXray}
            opacity={isXray ? 0.16 : 1}
            depthWrite={!isXray}
          />
          {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={24} />}
        </mesh>

        {/* Curved dark matte wheel-well splash liners & inboard wheel-well bulkheads */}
        {!isXray &&
          (() => {
            const wellInnerX = innerWheelWellX;
            const wellOuterX = Math.max(wellInnerX + 0.08, halfBodyW - 0.055);
            const wellDepth = wellOuterX - wellInnerX;
            const wellMidX = wellInnerX + wellDepth / 2;
            const linerRadius = Math.max(wr + 0.014, archInnerRadius - 0.005);
            const sillFloorY = gc + 0.015;
            const sillDelta = Math.max(
              -0.35,
              Math.min(0.82, (wr - sillFloorY) / linerRadius),
            );
            const archWrapBeta = Math.asin(sillDelta);
            const thetaStart = -archWrapBeta;
            const thetaLength = Math.PI + archWrapBeta * 2;
            const lowerBandH = Math.max(0, wr - sillFloorY);
            const lowerBandChord = linerRadius * Math.cos(archWrapBeta) * 2;

            return wheelConfigs.map((cfg) => {
              const side = cfg.isLeft ? 1 : -1;
              return (
                <group
                  key={`wheel-well-tub-${cfg.meshKey}`}
                  position={[0, 0, cfg.pos[2]]}
                >
                  {/* Curved upper semicircular wheel-arch splash barrel */}
                  <mesh
                    position={[side * wellMidX, wr, 0]}
                    rotation={[0, 0, Math.PI / 2]}
                  >
                    <cylinderGeometry
                      args={[
                        linerRadius,
                        linerRadius,
                        wellDepth,
                        24,
                        1,
                        true,
                        thetaStart,
                        thetaLength,
                      ]}
                    />
                    <meshStandardMaterial
                      color={SCENE_PALETTE.wheelWellLiner}
                      roughness={0.94}
                      metalness={0.04}
                      side={THREE.DoubleSide}
                    />
                  </mesh>
                  {/* Inboard vertical semicircular bulkhead preventing cross-well light bleed */}
                  <mesh
                    position={[side * (wellInnerX + 0.004), wr, 0]}
                    rotation={[0, Math.PI / 2, 0]}
                  >
                    <circleGeometry args={[linerRadius, 24, 0, Math.PI]} />
                    <meshStandardMaterial
                      color={SCENE_PALETTE.wheelWellLiner}
                      roughness={0.94}
                      metalness={0.04}
                      side={THREE.DoubleSide}
                    />
                  </mesh>
                  {/* Lower inboard chord seal between wheel hub and sill plane */}
                  {lowerBandH > 0.008 && (
                    <mesh
                      position={[
                        side * (wellInnerX + 0.004),
                        sillFloorY + lowerBandH / 2,
                        0,
                      ]}
                    >
                      <boxGeometry args={[0.01, lowerBandH, lowerBandChord]} />
                      <meshStandardMaterial
                        color={SCENE_PALETTE.wheelWellLiner}
                        roughness={0.94}
                        metalness={0.04}
                      />
                    </mesh>
                  )}
                </group>
              );
            });
          })()}

        {/* Recessed dark cargo bed liner for pickup trucks */}
        {props.hasOpenBed && !isXray && (
          <mesh
            position={[0, pickupBedFloorY + 0.008, bedLinerCenterZ]}
            receiveShadow
          >
            <boxGeometry args={[Math.max(0.6, bodyW - 0.32), 0.018, bedLinerLen]} />
            <meshStandardMaterial
              color={SCENE_PALETTE.bedLinerDark}
              roughness={0.88}
              metalness={0.12}
            />
          </mesh>
        )}

        {/* Compound-curved lofted greenhouse canopy & structural pillars (hidden in interior cutaway) */}
        {!isInterior && (
          <group name="greenhouse_structure">
            <mesh
              geometry={lofted.upperCabinGeo}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <meshPhysicalMaterial
                color={isXray ? SCENE_PALETTE.xrayGhostShell : SCENE_PALETTE.glassTint}
                roughness={isXray ? 0.4 : 0.06}
                metalness={isXray ? 0.15 : 0.15}
                clearcoat={isXray ? 0 : 1}
                clearcoatRoughness={0.05}
                envMapIntensity={isXray ? 0.55 : 1.4}
                transparent
                opacity={isXray ? 0.14 : 0.72}
                depthWrite={false}
              />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={22} />}
            </mesh>

            {/* Painted A-pillars following tumblehome taper */}
            {[-1, 1].map((side) => (
              <mesh
                key={`a-pillar-${side}`}
                position={[side * (midCabinHalfW + 0.006), wsCenterY, wsCenterZ + 0.008]}
                rotation={[wsTiltX, 0, side * tumblehomeTilt]}
              >
                <boxGeometry args={[0.052, wsLength * 0.96, 0.058]} />
                <meshPhysicalMaterial {...shellMaterialProps} />
              </mesh>
            ))}

            {/* Gloss-black B-pillars separating front & rear side windows */}
            {!isXray &&
              !props.isTwoDoor &&
              [-1, 1].map((side) => (
                <mesh
                  key={`b-pillar-${side}`}
                  position={[
                    side * (midCabinHalfW + 0.006),
                    beltY + greenhouseH * 0.48,
                    (frontDoorRearZ + rearDoorFrontZ) / 2,
                  ]}
                  rotation={[0, 0, side * tumblehomeTilt]}
                >
                  <boxGeometry args={[0.028, greenhouseH * 0.9, 0.072]} />
                  <meshPhysicalMaterial
                    color={SCENE_PALETTE.bPillarGloss}
                    roughness={0.14}
                    metalness={0.25}
                    clearcoat={1}
                    clearcoatRoughness={0.08}
                    envMapIntensity={1.2}
                  />
                </mesh>
              ))}

            {/* Painted C / D rear pillars following tumblehome taper */}
            {[-1, 1].map((side) => (
              <mesh
                key={`c-pillar-${side}`}
                position={[side * (midCabinHalfW + 0.006), rwCenterY, rwCenterZ - 0.008]}
                rotation={[rwTiltX, 0, side * tumblehomeTilt]}
              >
                <boxGeometry args={[0.064, rwLength * 0.96, 0.074]} />
                <meshPhysicalMaterial {...shellMaterialProps} />
              </mesh>
            ))}

            {/* Rear lip spoiler for coupe / hatchback / SUV */}
            {props.hasRearSpoiler && (
              <mesh
                position={[
                  0,
                  props.hasTrunkDeck ? beltY + 0.032 : roofY - 0.004,
                  props.hasTrunkDeck ? tailRearZ + 0.1 : roofRearZ - 0.055,
                ]}
              >
                <boxGeometry args={[roofW * 0.96, 0.04, 0.13]} />
                <meshPhysicalMaterial {...shellMaterialProps} />
              </mesh>
            )}
          </group>
        )}
      </group>

      {/* ═══════════════════════════════════════════════════════════════════
          EXTERIOR PARTS (19 CLICKABLE MESH GROUPS)
      ═══════════════════════════════════════════════════════════════════ */}
      <group name="exterior_parts">
        {/* 1. ext_hood (compound-curved lofted hood panel skin matching front deck) */}
        <group name="ext_hood" {...bindEvents('ext_hood', exteriorInteractive)}>
          <mesh
            geometry={lofted.hoodPanelGeo}
            castShadow={!isXray}
            receiveShadow={!isXray}
          >
            <meshPhysicalMaterial {...bodyMat('ext_hood')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
        </group>

        {/* 2. ext_front_bumper */}
        <group name="ext_front_bumper" {...bindEvents('ext_front_bumper', exteriorInteractive)}>
          <mesh
            position={[0, gc + lowerBodyH * 0.27, frontFasciaZ - 0.032]}
            castShadow={!isXray}
            receiveShadow={!isXray}
          >
            <boxGeometry args={[frontFasciaW * 0.88, lowerBodyH * 0.36, 0.072]} />
            <meshPhysicalMaterial {...bodyMat('ext_front_bumper')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Lower aerodynamic front chin splitter */}
          <mesh position={[0, gc + 0.044, frontFasciaZ - 0.026]}>
            <boxGeometry args={[frontFasciaW * 0.84, 0.046, 0.076]} />
            <meshPhysicalMaterial
              {...bodyMat('ext_front_bumper', SCENE_PALETTE.trimDark, 0.22, 0.65, 0.15)}
            />
          </mesh>
          {/* Recessed lower bumper intake opening */}
          {!isXray && (
            <mesh position={[0, gc + lowerBodyH * 0.21, frontFasciaZ + 0.005]}>
              <boxGeometry args={[frontFasciaW * 0.48, lowerBodyH * 0.14, 0.012]} />
              <meshStandardMaterial
                color={SCENE_PALETTE.grilleDark}
                roughness={0.72}
                metalness={0.25}
              />
            </mesh>
          )}
        </group>

        {/* 3. ext_rear_bumper */}
        <group name="ext_rear_bumper" {...bindEvents('ext_rear_bumper', exteriorInteractive)}>
          <mesh
            position={[0, gc + lowerBodyH * 0.27, rearFasciaZ + 0.032]}
            castShadow={!isXray}
            receiveShadow={!isXray}
          >
            <boxGeometry args={[rearFasciaW * 0.88, lowerBodyH * 0.36, 0.072]} />
            <meshPhysicalMaterial {...bodyMat('ext_rear_bumper')} />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Lower matte rear diffuser */}
          <mesh position={[0, gc + 0.048, rearFasciaZ + 0.024]}>
            <boxGeometry args={[rearFasciaW * 0.82, 0.056, 0.074]} />
            <meshPhysicalMaterial
              {...bodyMat('ext_rear_bumper', SCENE_PALETTE.trimDark, 0.2, 0.72, 0.12)}
            />
          </mesh>
        </group>

        {/* 4. ext_grille (procedural hexagonal honeycomb PBR mesh) */}
        <group name="ext_grille" {...bindEvents('ext_grille', exteriorInteractive)}>
          <mesh position={[0, gc + lowerBodyH * 0.6, frontFasciaZ - 0.006]}>
            <boxGeometry args={[frontFasciaW * 0.46, lowerBodyH * 0.24, 0.042]} />
            <meshPhysicalMaterial
              color={
                isXray
                  ? (grilleVisual?.tintHex ?? SCENE_PALETTE.xrayGhostShell)
                  : (grilleVisual?.tintHex ?? SCENE_PALETTE.envOverheadSoftbox)
              }
              emissive={grilleVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
              emissiveIntensity={grilleVisual?.emissiveIntensity ?? 0}
              map={!isXray ? textures.grilleMap : undefined}
              normalMap={!isXray ? textures.grilleNormalMap : undefined}
              normalScale={!isXray ? grilleNormalScale : undefined}
              metalness={isXray ? 0.15 : 0.48}
              roughness={isXray ? 0.4 : 0.42}
              clearcoat={isXray ? 0 : 0.3}
              clearcoatRoughness={0.35}
              envMapIntensity={isXray ? 0.55 : 0.95}
              transparent={isXray}
              opacity={isXray ? 0.16 : 1}
              depthWrite={!isXray}
            />
            {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
          </mesh>
          {/* Horizontal chrome grille slats */}
          {!isXray &&
            [-0.036, 0, 0.036].map((dy, idx) => (
              <mesh
                key={idx}
                position={[0, gc + lowerBodyH * 0.6 + dy, frontFasciaZ + 0.018]}
              >
                <boxGeometry args={[frontFasciaW * 0.42, 0.012, 0.012]} />
                <meshPhysicalMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.92}
                  roughness={0.16}
                  clearcoat={0.5}
                  envMapIntensity={1.45}
                />
              </mesh>
            ))}
        </group>

        {/* 5. ext_headlights (L & R pair with procedural dual-projector + LED DRL textures) */}
        <group name="ext_headlights" {...bindEvents('ext_headlights', exteriorInteractive)}>
          {[-1, 1].map((side) => (
            <mesh
              key={`headlight-${side}`}
              position={[
                side * (frontFasciaW * 0.365),
                gc + lowerBodyH * 0.61,
                frontFasciaZ - 0.018,
              ]}
            >
              <boxGeometry args={[frontFasciaW * 0.21, lowerBodyH * 0.15, 0.056]} />
              <meshPhysicalMaterial
                color={
                  isXray
                    ? (headlightVisual?.tintHex ?? SCENE_PALETTE.xrayGhostShell)
                    : (headlightVisual?.tintHex ?? SCENE_PALETTE.envOverheadSoftbox)
                }
                map={!isXray ? textures.headlightMap : undefined}
                emissive={
                  headlightVisual?.tintHex ??
                  (isXray ? SCENE_PALETTE.headlightGlow : SCENE_PALETTE.envOverheadSoftbox)
                }
                emissiveMap={!isXray ? textures.headlightEmissiveMap : undefined}
                emissiveIntensity={
                  headlightVisual && headlightVisual.emissiveIntensity > 0
                    ? Math.max(1.15, headlightVisual.emissiveIntensity + 0.6)
                    : 1.15
                }
                roughness={0.08}
                metalness={0.18}
                clearcoat={1}
                envMapIntensity={1.4}
                transparent={isXray}
                opacity={isXray ? 0.35 : 1}
              />
            </mesh>
          ))}
        </group>

        {/* 6. ext_taillights (L & R pair with procedural smoked LED blade textures) */}
        <group name="ext_taillights" {...bindEvents('ext_taillights', exteriorInteractive)}>
          {[-1, 1].map((side) => (
            <mesh
              key={`taillight-${side}`}
              position={[
                side * (rearFasciaW * 0.365),
                gc + lowerBodyH * 0.65,
                rearFasciaZ + 0.018,
              ]}
            >
              <boxGeometry args={[rearFasciaW * 0.22, lowerBodyH * 0.14, 0.056]} />
              <meshPhysicalMaterial
                color={
                  isXray
                    ? (taillightVisual?.tintHex ?? SCENE_PALETTE.xrayGhostShell)
                    : (taillightVisual?.tintHex ?? SCENE_PALETTE.envOverheadSoftbox)
                }
                map={!isXray ? textures.taillightMap : undefined}
                emissive={
                  taillightVisual?.tintHex ??
                  (isXray ? SCENE_PALETTE.taillightGlow : SCENE_PALETTE.envOverheadSoftbox)
                }
                emissiveMap={!isXray ? textures.taillightEmissiveMap : undefined}
                emissiveIntensity={
                  taillightVisual && taillightVisual.emissiveIntensity > 0
                    ? Math.max(1.15, taillightVisual.emissiveIntensity + 0.6)
                    : 1.1
                }
                roughness={0.1}
                metalness={0.18}
                clearcoat={1}
                envMapIntensity={1.35}
                transparent={isXray}
                opacity={isXray ? 0.35 : 1}
              />
            </mesh>
          ))}
        </group>

        {/* 7. ext_windshield (hidden in interior cutaway mode) */}
        {!isInterior && (
          <group name="ext_windshield" {...bindEvents('ext_windshield', exteriorInteractive)}>
            <mesh
              position={[
                0,
                wsCenterY + wsNormalY * 0.018,
                wsCenterZ + wsNormalZ * 0.018,
              ]}
              rotation={[wsTiltX, 0, 0]}
            >
              <boxGeometry args={[midCabinHalfW * 1.84, wsLength * 0.94, 0.022]} />
              <meshPhysicalMaterial
                color={
                  isXray
                    ? SCENE_PALETTE.xrayGhostShell
                    : (windshieldVisual?.tintHex ?? SCENE_PALETTE.glassTint)
                }
                emissive={windshieldVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
                emissiveIntensity={windshieldVisual?.emissiveIntensity ?? 0}
                metalness={0.15}
                roughness={0.06}
                clearcoat={isXray ? 0 : 1}
                clearcoatRoughness={0.05}
                envMapIntensity={1.4}
                transparent
                opacity={isXray ? 0.14 : 0.48}
                depthWrite={false}
              />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Wiper blades at windshield cowl */}
            {!isXray &&
              [-0.22, 0.2].map((dx, idx) => (
                <mesh
                  key={idx}
                  position={[dx, beltY + 0.025, windshieldBaseZ + 0.016]}
                  rotation={[0, 0, 0.08]}
                >
                  <boxGeometry args={[0.36, 0.018, 0.022]} />
                  <meshStandardMaterial color={SCENE_PALETTE.trimDark} roughness={0.8} />
                </mesh>
              ))}
          </group>
        )}

        {/* 8. ext_roof_sunroof (hidden in interior cutaway mode) */}
        {!isInterior && (
          <group name="ext_roof_sunroof" {...bindEvents('ext_roof_sunroof', exteriorInteractive)}>
            <mesh
              position={[0, roofY + 0.003, roofCenterZ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry args={[roofW * 0.88, 0.034, roofLength * 0.9]} />
              <meshPhysicalMaterial {...bodyMat('ext_roof_sunroof')} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Tinted panoramic sunroof physical glass inset */}
            <mesh position={[0, roofY + 0.023, roofCenterZ + roofLength * 0.05]}>
              <boxGeometry args={[roofW * 0.62, 0.014, roofLength * 0.46]} />
              <meshPhysicalMaterial
                color={SCENE_PALETTE.glassSunroof}
                metalness={0.15}
                roughness={0.06}
                clearcoat={isXray ? 0 : 1}
                clearcoatRoughness={0.04}
                envMapIntensity={1.4}
                transparent={isXray}
                opacity={isXray ? 0.2 : 0.94}
                depthWrite={!isXray}
              />
            </mesh>
            {/* SUV Roof Rails */}
            {props.hasRoofRails &&
              [-1, 1].map((side) => (
                <mesh
                  key={`rail-${side}`}
                  position={[side * (roofW * 0.42), roofY + 0.042, roofCenterZ]}
                >
                  <boxGeometry args={[0.042, 0.038, roofLength * 0.86]} />
                  <meshPhysicalMaterial
                    color={SCENE_PALETTE.chromeLight}
                    metalness={0.86}
                    roughness={0.2}
                    clearcoat={0.5}
                    envMapIntensity={1.35}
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
            {/* Sculpted flush door relief skin fitted between wheel arches */}
            <mesh
              position={[side * (halfBodyW + 0.005), doorPanelCenterY, frontDoorCenterZ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry args={[0.022, doorPanelH, frontDoorLen]} />
              <meshPhysicalMaterial {...bodyMat(meshKey)} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Flush metallic door handle */}
            {!isXray && !isInterior && (
              <mesh
                position={[
                  side * (halfBodyW + 0.024),
                  beltY - 0.13,
                  frontDoorRearZ + 0.15,
                ]}
              >
                <boxGeometry args={[0.022, 0.026, 0.14]} />
                <meshPhysicalMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.88}
                  roughness={0.2}
                  clearcoat={0.5}
                  envMapIntensity={1.35}
                />
              </mesh>
            )}
            {/* Front side window physical glass (hidden during interior cutaway) */}
            {!isInterior && (
              <mesh
                position={[
                  side * (midCabinHalfW + 0.012),
                  beltY + greenhouseH * 0.46,
                  frontDoorCenterZ - (props.hasOpenBed ? 0.08 : 0.04),
                ]}
                rotation={[0, 0, side * tumblehomeTilt]}
              >
                <boxGeometry
                  args={[
                    0.018,
                    greenhouseH * 0.8,
                    frontDoorLen * (props.hasOpenBed ? 0.76 : 0.82),
                  ]}
                />
                <meshPhysicalMaterial
                  color={
                    isXray
                      ? SCENE_PALETTE.xrayGhostShell
                      : (getPartAndVisual(meshKey).visual?.tintHex ?? SCENE_PALETTE.glassTint)
                  }
                  emissive={
                    getPartAndVisual(meshKey).visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone
                  }
                  emissiveIntensity={
                    (getPartAndVisual(meshKey).visual?.emissiveIntensity ?? 0) * 0.65
                  }
                  metalness={0.15}
                  roughness={0.06}
                  clearcoat={isXray ? 0 : 1}
                  clearcoatRoughness={0.05}
                  envMapIntensity={1.4}
                  transparent
                  opacity={isXray ? 0.12 : 0.36}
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
              position={[side * (halfBodyW + 0.005), doorPanelCenterY, rearDoorCenterZ]}
              castShadow={!isXray}
              receiveShadow={!isXray}
            >
              <boxGeometry args={[0.022, doorPanelH, rearDoorLen]} />
              <meshPhysicalMaterial {...bodyMat(meshKey)} />
              {isXray && <Edges color={SCENE_PALETTE.xrayWire} threshold={20} />}
            </mesh>
            {/* Rear door handle (omitted on 2-door coupe; included on crew-cab pickup) */}
            {!isXray && !isInterior && !props.isTwoDoor && (
              <mesh
                position={[
                  side * (halfBodyW + 0.024),
                  beltY - 0.13,
                  rearDoorRearZ + 0.15,
                ]}
              >
                <boxGeometry args={[0.022, 0.026, 0.13]} />
                <meshPhysicalMaterial
                  color={SCENE_PALETTE.chromeLight}
                  metalness={0.88}
                  roughness={0.2}
                  clearcoat={0.5}
                  envMapIntensity={1.35}
                />
              </mesh>
            )}
            {/* Rear side window physical glass (hidden during interior cutaway) */}
            {!isInterior && (
              <mesh
                position={[
                  side * (midCabinHalfW + 0.012),
                  beltY + greenhouseH * 0.45,
                  rearDoorCenterZ + 0.03,
                ]}
                rotation={[0, 0, side * tumblehomeTilt]}
              >
                <boxGeometry args={[0.018, greenhouseH * 0.76, rearDoorLen * 0.76]} />
                <meshPhysicalMaterial
                  color={
                    isXray
                      ? SCENE_PALETTE.xrayGhostShell
                      : (getPartAndVisual(meshKey).visual?.tintHex ?? SCENE_PALETTE.glassTint)
                  }
                  emissive={
                    getPartAndVisual(meshKey).visual?.emissiveHex ?? SCENE_PALETTE.emissiveNone
                  }
                  emissiveIntensity={
                    (getPartAndVisual(meshKey).visual?.emissiveIntensity ?? 0) * 0.65
                  }
                  metalness={0.15}
                  roughness={0.06}
                  clearcoat={isXray ? 0 : 1}
                  clearcoatRoughness={0.05}
                  envMapIntensity={1.4}
                  transparent
                  opacity={isXray ? 0.12 : 0.36}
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
              position={[side * (halfBodyW + 0.085), beltY + 0.035, frontDoorFrontZ - 0.1]}
            >
              <mesh position={[side * -0.04, -0.025, 0]}>
                <boxGeometry args={[0.095, 0.036, 0.055]} />
                <meshPhysicalMaterial
                  {...bodyMat('ext_side_mirrors', SCENE_PALETTE.trimDark, 0.28, 0.58, 0.15)}
                />
              </mesh>
              <mesh>
                <boxGeometry args={[0.135, 0.082, 0.074]} />
                <meshPhysicalMaterial {...bodyMat('ext_side_mirrors')} />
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
            tireTreadBumpMap={textures.tireTreadBumpMap}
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
            const inboardX = cfg.pos[0] + (cfg.isLeft ? -wheelWidth * 0.26 : wheelWidth * 0.26);
            return (
              <group key={`brake-${cfg.meshKey}`} position={[inboardX, wr, cfg.pos[2]]}>
                <mesh rotation={[0, 0, Math.PI / 2]}>
                  <cylinderGeometry args={[wr * 0.48, wr * 0.48, 0.034, 24]} />
                  <meshStandardMaterial
                    color={
                      brakeVisual?.tintHex ??
                      (isXray ? SCENE_PALETTE.brakeRotor : SCENE_PALETTE.envOverheadSoftbox)
                    }
                    map={!isXray ? textures.brakeRotorMap : undefined}
                    emissive={brakeVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
                    emissiveIntensity={brakeVisual?.emissiveIntensity ?? 0}
                    metalness={0.84}
                    roughness={0.28}
                  />
                </mesh>
                {/* Caliper block */}
                <mesh position={[0, wr * 0.14, cfg.pos[2] > 0 ? -wr * 0.34 : wr * 0.34]}>
                  <boxGeometry args={[0.068, wr * 0.3, wr * 0.22]} />
                  <meshStandardMaterial
                    color={brakeVisual?.tintHex ?? SCENE_PALETTE.brakeCaliper}
                    emissive={brakeVisual?.emissiveHex ?? SCENE_PALETTE.emissiveNone}
                    emissiveIntensity={brakeVisual?.emissiveIntensity ?? 0}
                    metalness={0.58}
                    roughness={0.34}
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
          <mesh position={[-halfW * 0.44, gc + 0.035, -halfL + 0.42]}>
            <boxGeometry args={[0.25, 0.13, 0.42]} />
            <meshStandardMaterial
              {...solidPartMat('ext_exhaust', SCENE_PALETTE.exhaustSteel, 0.68, 0.38)}
            />
          </mesh>
          {/* Chrome exhaust tailpipe tip */}
          <mesh
            position={[-halfW * 0.44, gc + 0.025, tailRearZ + 0.04]}
            rotation={[Math.PI / 2, 0, 0]}
          >
            <cylinderGeometry args={[0.046, 0.046, 0.26, 20]} />
            <meshPhysicalMaterial
              {...solidPartMat('ext_exhaust', SCENE_PALETTE.chromeLight, 0.92, 0.15)}
              clearcoat={0.5}
              envMapIntensity={1.45}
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
          <mesh position={[0, dashY - 0.05, dashZ + 0.04]}>
            <boxGeometry args={[Math.min(cabinW * 0.86, W * 0.7), 0.22, 0.32]} />
            <meshStandardMaterial
              color={SCENE_PALETTE.interiorDash}
              roughness={0.78}
              metalness={0.12}
            />
          </mesh>

          {/* 20. int_steering_wheel */}
          <group
            name="int_steering_wheel"
            position={[cabinW * 0.24, dashY + 0.07, dashZ - 0.14]}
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
            position={[cabinW * 0.24, dashY + 0.12, dashZ + 0.01]}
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
            position={[0, cabinFloorY + 0.18, frontSeatZ + 0.22]}
            {...bindEvents('int_gear_shifter', interiorInteractive)}
          >
            {/* Center console bridge */}
            <mesh>
              <boxGeometry args={[0.24, 0.22, 0.68]} />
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
            position={[cabinW * 0.24, cabinFloorY + 0.16, frontSeatZ]}
            {...bindEvents('int_seat_driver', interiorInteractive)}
          >
            {/* Cushion */}
            <mesh position={[0, 0, 0.06]}>
              <boxGeometry args={[0.44, 0.13, 0.46]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {/* Backrest */}
            <mesh position={[0, 0.28, -0.14]} rotation={[-0.18, 0, 0]}>
              <boxGeometry args={[0.42, 0.52, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {/* Headrest */}
            <mesh position={[0, 0.6, -0.2]}>
              <boxGeometry args={[0.23, 0.15, 0.1]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_driver', SCENE_PALETTE.interiorSeatAccent, 0.15, 0.78)}
              />
            </mesh>
          </group>

          {/* 26. int_seat_passenger */}
          <group
            name="int_seat_passenger"
            position={[-cabinW * 0.24, cabinFloorY + 0.16, frontSeatZ]}
            {...bindEvents('int_seat_passenger', interiorInteractive)}
          >
            <mesh position={[0, 0, 0.06]}>
              <boxGeometry args={[0.44, 0.13, 0.46]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_passenger', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.28, -0.14]} rotation={[-0.18, 0, 0]}>
              <boxGeometry args={[0.42, 0.52, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_passenger', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.6, -0.2]}>
              <boxGeometry args={[0.23, 0.15, 0.1]} />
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
              <boxGeometry args={[cabinW * 0.78, 0.14, 0.42]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            <mesh position={[0, 0.26, -0.13]} rotation={[-0.16, 0, 0]}>
              <boxGeometry args={[cabinW * 0.78, 0.46, 0.13]} />
              <meshStandardMaterial
                {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeat, 0.12, 0.82)}
              />
            </mesh>
            {[-0.3, 0.3].map((dx, idx) => (
              <mesh key={idx} position={[dx, 0.55, -0.18]}>
                <boxGeometry args={[0.21, 0.14, 0.09]} />
                <meshStandardMaterial
                  {...solidPartMat('int_seat_rear', SCENE_PALETTE.interiorSeatAccent, 0.15, 0.78)}
                />
              </mesh>
            ))}
          </group>

          {/* 28. int_pedals */}
          <group
            name="int_pedals"
            position={[cabinW * 0.24, cabinFloorY + 0.12, dashZ + 0.05]}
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
            position={[-cabinW * 0.24, dashY - 0.14, dashZ + 0.01]}
            {...bindEvents('int_cabin_air_filter', interiorInteractive)}
          >
            <mesh>
              <boxGeometry args={[0.3, 0.14, 0.22]} />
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
