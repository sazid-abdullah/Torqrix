import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  computeNormalizationTransform,
  matchMeshNameToPartKey,
  worldToNormalizedAnchor,
  type BoundingBoxTuple,
} from '../lib/modelStore';
import type {
  NormalizedAnchor,
  Vehicle,
  VehiclePart,
  ViewMode,
} from '../types/vehicle';
import {
  anchorToWorld,
  getPartVisualState,
  type PartVisualState,
} from './partColors';

export interface CustomGlbCarProps {
  vehicle: Vehicle;
  modelBuffer: ArrayBuffer;
  rotationYDeg: number;
  viewMode: ViewMode;
  selectedPartId: string | null;
  hoveredPartId: string | null;
  showPins: boolean;
  heatmapEnabled: boolean;
  pinAdjustMode: boolean;
  onSelectPart: (partId: string) => void;
  onHoverPart: (partId: string) => void;
  onUnhoverPart: (partId: string) => void;
  onMoveSelectedPin: (anchor: NormalizedAnchor) => void;
  onParseError: (message: string) => void;
  onModelReady?: () => void;
}

interface OriginalMaterialSnapshot {
  transparent: boolean;
  opacity: number;
  depthWrite: boolean;
  emissiveHex: number | null;
  emissiveIntensity: number | null;
}

interface ParsedGlbAsset {
  scene: THREE.Group;
  rawBounds: BoundingBoxTuple;
  materialSnapshots: Map<THREE.Material, OriginalMaterialSnapshot>;
  matchedKeyByMeshUuid: Map<string, string>;
}

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'envMap',
] as const;

function disposeObjectTree(root: THREE.Object3D): void {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;

    if (node.geometry && !disposedGeometries.has(node.geometry)) {
      disposedGeometries.add(node.geometry);
      node.geometry.dispose();
    }

    const materials = Array.isArray(node.material)
      ? node.material
      : node.material
        ? [node.material]
        : [];

    for (const mat of materials) {
      if (!mat || disposedMaterials.has(mat)) continue;
      disposedMaterials.add(mat);
      const record = mat as unknown as Record<string, unknown>;
      for (const slot of TEXTURE_SLOTS) {
        const tex = record[slot];
        if (tex instanceof THREE.Texture && !disposedTextures.has(tex)) {
          disposedTextures.add(tex);
          tex.dispose();
        }
      }
      mat.dispose();
    }
  });
}

function findMatchedMeshKey(
  node: THREE.Object3D | null,
  stopAt: THREE.Object3D,
): string | null {
  let cursor: THREE.Object3D | null = node;
  while (cursor) {
    if (cursor.name) {
      const matched = matchMeshNameToPartKey(cursor.name);
      if (matched) {
        return matched;
      }
    }
    if (cursor === stopAt) {
      break;
    }
    cursor = cursor.parent;
  }
  return null;
}

interface GlbHotspotPinProps {
  part: VehiclePart;
  position: [number, number, number];
  visual: PartVisualState;
  isSelected: boolean;
  isHovered: boolean;
  onSelectPart: (partId: string) => void;
  onHoverPart: (partId: string) => void;
  onUnhoverPart: (partId: string) => void;
}

function GlbHotspotPin({
  part,
  position,
  visual,
  isSelected,
  isHovered,
  onSelectPart,
  onHoverPart,
  onUnhoverPart,
}: GlbHotspotPinProps) {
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

  const coreScale = isSelected ? 1.38 : isHovered ? 1.2 : 1.05;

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
      <mesh scale={coreScale} renderOrder={20}>
        <sphereGeometry args={[0.048, 16, 16]} />
        <meshStandardMaterial
          color={visual.pinHex}
          emissive={visual.pinHex}
          emissiveIntensity={isSelected ? 1.2 : isHovered ? 0.9 : 0.65}
          roughness={0.25}
          metalness={0.1}
        />
      </mesh>
      <mesh ref={ringRef} renderOrder={21}>
        <ringGeometry args={[0.066, 0.092, 24]} />
        <meshBasicMaterial
          color={visual.pinHex}
          transparent
          opacity={isSelected ? 0.98 : isHovered ? 0.85 : 0.62}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

export function CustomGlbCar({
  vehicle,
  modelBuffer,
  rotationYDeg,
  viewMode,
  selectedPartId,
  hoveredPartId,
  showPins,
  heatmapEnabled,
  pinAdjustMode,
  onSelectPart,
  onHoverPart,
  onUnhoverPart,
  onMoveSelectedPin,
  onParseError,
  onModelReady,
}: CustomGlbCarProps) {
  const [parsed, setParsed] = useState<ParsedGlbAsset | null>(null);
  const onParseErrorRef = useRef(onParseError);
  onParseErrorRef.current = onParseError;
  const onModelReadyRef = useRef(onModelReady);
  onModelReadyRef.current = onModelReady;

  // Parse .GLB ArrayBuffer into an isolated Three.js scene and dispose cleanly on change/unmount
  useEffect(() => {
    let cancelled = false;
    let loadedRoot: THREE.Group | null = null;
    setParsed(null);

    const loader = new GLTFLoader();
    try {
      loader.parse(
        modelBuffer.slice(0),
        '',
        (gltf) => {
          if (cancelled) {
            disposeObjectTree(gltf.scene);
            return;
          }

          const root = gltf.scene;
          loadedRoot = root;
          root.updateMatrixWorld(true);

          const box = new THREE.Box3().setFromObject(root);
          const rawBounds: BoundingBoxTuple = box.isEmpty()
            ? { min: [0, 0, 0], max: [0, 0, 0] }
            : {
                min: [box.min.x, box.min.y, box.min.z],
                max: [box.max.x, box.max.y, box.max.z],
              };

          const materialSnapshots = new Map<THREE.Material, OriginalMaterialSnapshot>();
          const matchedKeyByMeshUuid = new Map<string, string>();
          const replacedOriginalMaterials = new Set<THREE.Material>();

          root.traverse((node) => {
            if (!(node instanceof THREE.Mesh)) return;
            node.castShadow = true;
            node.receiveShadow = true;

            const matchedKey = findMatchedMeshKey(node, root);
            if (matchedKey) {
              matchedKeyByMeshUuid.set(node.uuid, matchedKey);
            }

            // Clone materials per mesh so X-Ray ghosting and part highlights stay isolated
            if (Array.isArray(node.material)) {
              node.material = node.material.map((m) => {
                if (m) {
                  replacedOriginalMaterials.add(m);
                  return m.clone();
                }
                return m;
              });
            } else if (node.material) {
              replacedOriginalMaterials.add(node.material);
              node.material = node.material.clone();
            }

            const mats = Array.isArray(node.material)
              ? node.material
              : node.material
                ? [node.material]
                : [];

            for (const mat of mats) {
              if (!mat) continue;
              const stdMat = mat as THREE.MeshStandardMaterial;
              const hasEmissive =
                'emissive' in stdMat && stdMat.emissive instanceof THREE.Color;
              materialSnapshots.set(mat, {
                transparent: mat.transparent,
                opacity: mat.opacity,
                depthWrite: mat.depthWrite,
                emissiveHex: hasEmissive ? stdMat.emissive.getHex() : null,
                emissiveIntensity:
                  hasEmissive && typeof stdMat.emissiveIntensity === 'number'
                    ? stdMat.emissiveIntensity
                    : null,
              });
            }
          });

          // Dispose replaced original materials after traversal so meshes sharing an
          // original material clone from a live instance first. Textures are intentionally
          // preserved without disposal because cloned materials share those texture
          // references and disposeObjectTree() owns their full cleanup on unmount/change.
          for (const originalMat of replacedOriginalMaterials) {
            originalMat.dispose();
          }

          setParsed({
            scene: root,
            rawBounds,
            materialSnapshots,
            matchedKeyByMeshUuid,
          });
          onModelReadyRef.current?.();
        },
        (error) => {
          if (cancelled) return;
          const message =
            error instanceof Error && error.message
              ? error.message
              : 'Failed to parse .GLB binary model.';
          onParseErrorRef.current(message);
        },
      );
    } catch (error) {
      if (!cancelled) {
        onParseErrorRef.current(
          error instanceof Error
            ? error.message
            : 'Unable to initialize .GLB model loader.',
        );
      }
    }

    return () => {
      cancelled = true;
      if (loadedRoot) {
        disposeObjectTree(loadedRoot);
      }
    };
  }, [modelBuffer]);

  const partByMeshKey = useMemo(() => {
    const map = new Map<string, VehiclePart>();
    for (const part of vehicle.parts) {
      map.set(part.meshKey, part);
    }
    return map;
  }, [vehicle.parts]);

  const visualByPartId = useMemo(() => {
    const map = new Map<string, PartVisualState>();
    for (const part of vehicle.parts) {
      map.set(
        part.id,
        getPartVisualState(
          part,
          vehicle.odometerKm,
          part.id === selectedPartId,
          part.id === hoveredPartId,
          heatmapEnabled,
        ),
      );
    }
    return map;
  }, [vehicle.parts, vehicle.odometerKm, selectedPartId, hoveredPartId, heatmapEnabled]);

  const normTransform = useMemo(() => {
    if (!parsed) return null;
    return computeNormalizationTransform(
      parsed.rawBounds,
      vehicle.dimensions,
      rotationYDeg,
    );
  }, [parsed, vehicle.dimensions, rotationYDeg]);

  // Apply X-Ray translucency & opportunistic matched-part emissive highlights
  useEffect(() => {
    if (!parsed) return;
    const isXray = viewMode === 'xray';

    parsed.scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.castShadow = !isXray;
      node.receiveShadow = !isXray;

      const matchedKey = parsed.matchedKeyByMeshUuid.get(node.uuid);
      const matchedPart = matchedKey ? partByMeshKey.get(matchedKey) : undefined;
      const visual = matchedPart ? visualByPartId.get(matchedPart.id) : undefined;

      const mats = Array.isArray(node.material)
        ? node.material
        : node.material
          ? [node.material]
          : [];

      for (const mat of mats) {
        const snap = parsed.materialSnapshots.get(mat);
        if (!snap) continue;

        if (isXray) {
          mat.transparent = true;
          mat.opacity = 0.24;
          mat.depthWrite = false;
        } else {
          mat.transparent = snap.transparent;
          mat.opacity = snap.opacity;
          mat.depthWrite = snap.depthWrite;
        }

        const stdMat = mat as THREE.MeshStandardMaterial;
        if (snap.emissiveHex !== null && stdMat.emissive instanceof THREE.Color) {
          if (visual && visual.emissiveIntensity > 0) {
            stdMat.emissive.set(visual.emissiveHex);
            stdMat.emissiveIntensity = visual.emissiveIntensity;
          } else {
            stdMat.emissive.setHex(snap.emissiveHex);
            stdMat.emissiveIntensity = snap.emissiveIntensity ?? 1;
          }
        }

        mat.needsUpdate = true;
      }
    });
  }, [parsed, viewMode, partByMeshKey, visualByPartId]);

  const visiblePinParts = useMemo(() => {
    if (!showPins && !pinAdjustMode) return [];
    return vehicle.parts.filter((part) => {
      if (part.id === selectedPartId) return true;
      if (!showPins) return false;
      if (viewMode === 'exterior') return part.zone === 'exterior';
      if (viewMode === 'interior') return part.zone === 'interior';
      return part.zone === 'mechanical';
    });
  }, [showPins, pinAdjustMode, vehicle.parts, viewMode, selectedPartId]);

  function resolvePartFromEventObject(obj: THREE.Object3D): VehiclePart | null {
    if (!parsed) return null;
    const directKey = parsed.matchedKeyByMeshUuid.get(obj.uuid);
    const key = directKey ?? findMatchedMeshKey(obj, parsed.scene);
    if (!key) return null;
    return partByMeshKey.get(key) ?? null;
  }

  function handleMeshClick(e: ThreeEvent<MouseEvent>) {
    e.stopPropagation();

    if (pinAdjustMode && selectedPartId) {
      const nextAnchor = worldToNormalizedAnchor(
        [e.point.x, e.point.y, e.point.z],
        vehicle.dimensions,
      );
      onMoveSelectedPin(nextAnchor);
      return;
    }

    const matchedPart = resolvePartFromEventObject(e.object);
    if (matchedPart) {
      onSelectPart(matchedPart.id);
    }
  }

  function handleMeshPointerOver(e: ThreeEvent<PointerEvent>) {
    if (pinAdjustMode) return;
    const matchedPart = resolvePartFromEventObject(e.object);
    if (matchedPart) {
      e.stopPropagation();
      onHoverPart(matchedPart.id);
    }
  }

  function handleMeshPointerOut(e: ThreeEvent<PointerEvent>) {
    if (pinAdjustMode) return;
    const matchedPart = resolvePartFromEventObject(e.object);
    if (matchedPart) {
      e.stopPropagation();
      onUnhoverPart(matchedPart.id);
    }
  }

  return (
    <group name="torqrix_custom_glb_root">
      {parsed && normTransform && (
        <group
          position={normTransform.offset}
          rotation={[0, normTransform.totalYawRad, 0]}
          scale={normTransform.scale}
        >
          <primitive
            object={parsed.scene}
            onClick={handleMeshClick}
            onPointerOver={handleMeshPointerOver}
            onPointerOut={handleMeshPointerOut}
          />
        </group>
      )}

      {/* Interactive 3D Hotspot Pins for all 38 vehicle parts */}
      {visiblePinParts.length > 0 && (
        <group name="custom_glb_hotspot_pins">
          {visiblePinParts.map((part) => {
            const visual = visualByPartId.get(part.id);
            if (!visual) return null;
            const worldPos = anchorToWorld(part.anchor, vehicle.dimensions);
            return (
              <GlbHotspotPin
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
