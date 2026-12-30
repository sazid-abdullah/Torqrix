import { evaluatePartHealth } from '../lib/carResolver';
import type {
  BodyArchetype,
  NormalizedAnchor,
  PartStatus,
  VehicleDimensions,
  VehiclePart,
  ViewMode,
} from '../types/vehicle';

export type Vec3Tuple = [number, number, number];

export type CameraAngleId = 'front34' | 'rear34' | 'side' | 'top';

export interface PartVisualState {
  effectiveStatus: PartStatus;
  isOverdue: boolean;
  isDueSoon: boolean;
  tintHex: string | null;
  emissiveHex: string;
  emissiveIntensity: number;
  pinHex: string;
}

export interface CameraPreset {
  position: Vec3Tuple;
  target: Vec3Tuple;
}

export interface ArchetypeProportions {
  /** Beltline height ratio between groundClearance and roof height */
  beltRatio: number;
  /** Hood height ratio below beltline */
  hoodDropM: number;
  /** Front windshield base Z as ratio of half-length (+Z is front) */
  windshieldBaseZRatio: number;
  /** Front edge of roof Z as ratio of half-length */
  roofFrontZRatio: number;
  /** Rear edge of roof Z as ratio of half-length */
  roofRearZRatio: number;
  /** Rear greenhouse base Z as ratio of half-length */
  cabinRearZRatio: number;
  /** Greenhouse width narrowing factor relative to body width */
  cabinWidthRatio: number;
  /** Whether the archetype renders roof rails (SUV) */
  hasRoofRails: boolean;
  /** Whether the archetype renders an open rear cargo bed (pickup) */
  hasOpenBed: boolean;
  /** Whether the archetype renders a distinct rear trunk deck (sedan/coupe) */
  hasTrunkDeck: boolean;
  /** Whether the archetype renders a subtle rear lip spoiler (coupe/hatchback) */
  hasRearSpoiler: boolean;
  /** Whether the archetype uses a 2-door fastback door layout (coupe) */
  isTwoDoor: boolean;
}

/**
 * Centralized WebGL / Three.js material and lighting palette.
 * Keeps all hex values out of TSX UI chrome and cleanly isolated in src/scene/partColors.ts.
 */
export const SCENE_PALETTE = {
  // Diagnostic status & selection highlights
  statusReplaced: '#10B981',
  statusRepairing: '#F59E0B',
  statusAttention: '#EF4444',
  statusDueSoon: '#F59E0B',
  statusStockPin: '#94A3B8',
  selectedCyan: '#0EA5E9',
  hoverCyan: '#38BDF8',
  emissiveNone: '#000000',

  // Stage & lighting (dark + light canvas backgrounds)
  canvasBgDark: '#0B0F1A',
  canvasBgLight: '#E8EFF7',
  floorDark: '#131C30',
  floorLight: '#DCE6F2',
  gridCellDark: '#1E293B',
  gridSectionDark: '#0EA5E9',
  gridCellLight: '#94A3B8',
  gridSectionLight: '#0284C7',
  lightKey: '#F8FAFC',
  lightFill: '#BAE6FD',
  lightRim: '#38BDF8',
  hemiSkyDark: '#93C5FD',
  hemiGroundDark: '#0F172A',
  hemiSkyLight: '#FFFFFF',
  hemiGroundLight: '#94A3B8',
  contactShadowDark: '#020617',
  contactShadowLight: '#1E293B',

  // Offline procedural IBL studio Lightformer colors
  envBgDark: '#0D1526',
  envBgLight: '#D8E3F0',
  envOverheadSoftbox: '#FFFFFF',
  envSideStripCool: '#E0F2FE',
  envSideStripWarm: '#F8FAFC',
  envFrontRim: '#BAE6FD',
  envRearAccent: '#38BDF8',
  envGroundBounceDark: '#1E293B',
  envGroundBounceLight: '#CBD5E1',

  // Exterior materials
  trimDark: '#1F2937',
  claddingDark: '#141B29',
  wheelWellLiner: '#090D16',
  bPillarGloss: '#0F172A',
  bedLinerDark: '#131926',
  grilleDark: '#111827',
  chromeLight: '#CBD5E1',
  glassTint: '#1E3A5F',
  glassSunroof: '#0F172A',
  headlightGlow: '#F0F9FF',
  taillightGlow: '#DC2626',
  tireRubber: '#171C26',
  tireSidewall: '#1B2230',
  rimInnerBarrel: '#111827',
  alloyRim: '#94A3B8',
  brakeRotor: '#CBD5E1',
  brakeCaliper: '#475569',
  exhaustSteel: '#64748B',
  xrayGhostShell: '#38BDF8',
  xrayWire: '#38BDF8',

  // Interior materials
  interiorDash: '#1E293B',
  interiorSeat: '#283548',
  interiorSeatAccent: '#334155',
  interiorConsole: '#162033',
  interiorScreen: '#0EA5E9',
  interiorGaugeGlow: '#38BDF8',
  interiorPedal: '#94A3B8',
  interiorFilterBay: '#475569',

  // Mechanical materials
  mechEngineMetal: '#64748B',
  mechEngineCover: '#334155',
  mechBatteryCase: '#1E293B',
  mechBatteryPositive: '#DC2626',
  mechBatteryNegative: '#64748B',
  mechRadiatorCore: '#94A3B8',
  mechAlternator: '#CBD5E1',
  mechIntakePlastic: '#273449',
  mechTransmission: '#7C8BA1',
  mechSuspensionCoil: '#0EA5E9',
  mechSuspensionTube: '#94A3B8',
  mechFuelTank: '#475569',
  mechCatalyticSteel: '#A8B3C4',
} as const;

/**
 * Exhaustive list of all 38 semantic meshKey values rendered by ProceduralCar.
 * Must stay 1-to-1 with DEFAULT_PART_TEMPLATES.
 */
export const PROCEDURAL_MESH_KEYS: readonly string[] = [
  // Exterior (19)
  'ext_hood',
  'ext_front_bumper',
  'ext_rear_bumper',
  'ext_grille',
  'ext_headlights',
  'ext_taillights',
  'ext_windshield',
  'ext_roof_sunroof',
  'ext_door_fl',
  'ext_door_fr',
  'ext_door_rl',
  'ext_door_rr',
  'ext_side_mirrors',
  'wheel_fl',
  'wheel_fr',
  'wheel_rl',
  'wheel_rr',
  'ext_brakes',
  'ext_exhaust',
  // Interior (10)
  'int_steering_wheel',
  'int_instrument_cluster',
  'int_infotainment',
  'int_climate_panel',
  'int_gear_shifter',
  'int_seat_driver',
  'int_seat_passenger',
  'int_seat_rear',
  'int_pedals',
  'int_cabin_air_filter',
  // Mechanical (9)
  'mech_engine_block',
  'mech_battery_12v',
  'mech_radiator',
  'mech_alternator',
  'mech_air_intake',
  'mech_transmission',
  'mech_suspension_struts',
  'mech_fuel_tank',
  'mech_catalytic_converter',
] as const;

export const ARCHETYPE_PROPORTIONS: Record<BodyArchetype, ArchetypeProportions> = {
  suv: {
    beltRatio: 0.51,
    hoodDropM: 0.04,
    windshieldBaseZRatio: 0.38,
    roofFrontZRatio: 0.22,
    roofRearZRatio: -0.74,
    cabinRearZRatio: -0.88,
    cabinWidthRatio: 0.86,
    hasRoofRails: true,
    hasOpenBed: false,
    hasTrunkDeck: false,
    hasRearSpoiler: true,
    isTwoDoor: false,
  },
  sedan: {
    beltRatio: 0.54,
    hoodDropM: 0.045,
    windshieldBaseZRatio: 0.36,
    roofFrontZRatio: 0.16,
    roofRearZRatio: -0.34,
    cabinRearZRatio: -0.58,
    cabinWidthRatio: 0.82,
    hasRoofRails: false,
    hasOpenBed: false,
    hasTrunkDeck: true,
    hasRearSpoiler: false,
    isTwoDoor: false,
  },
  hatchback: {
    beltRatio: 0.51,
    hoodDropM: 0.04,
    windshieldBaseZRatio: 0.38,
    roofFrontZRatio: 0.2,
    roofRearZRatio: -0.68,
    cabinRearZRatio: -0.88,
    cabinWidthRatio: 0.84,
    hasRoofRails: false,
    hasOpenBed: false,
    hasTrunkDeck: false,
    hasRearSpoiler: true,
    isTwoDoor: false,
  },
  pickup: {
    beltRatio: 0.52,
    hoodDropM: 0.04,
    windshieldBaseZRatio: 0.38,
    roofFrontZRatio: 0.22,
    roofRearZRatio: -0.18,
    cabinRearZRatio: -0.22,
    cabinWidthRatio: 0.85,
    hasRoofRails: false,
    hasOpenBed: true,
    hasTrunkDeck: false,
    hasRearSpoiler: false,
    isTwoDoor: false,
  },
  coupe: {
    beltRatio: 0.6,
    hoodDropM: 0.045,
    windshieldBaseZRatio: 0.28,
    roofFrontZRatio: 0.08,
    roofRearZRatio: -0.3,
    cabinRearZRatio: -0.66,
    cabinWidthRatio: 0.78,
    hasRoofRails: false,
    hasOpenBed: false,
    hasTrunkDeck: true,
    hasRearSpoiler: true,
    isTwoDoor: true,
  },
};

/**
 * Converts normalized bounding-box coordinates (x in [-1, 1], y in [0, 1], z in [-1, 1])
 * into world meters following the GEMINI.md coordinate convention (+Z front, +Y up).
 */
export function anchorToWorld(
  anchor: NormalizedAnchor,
  dimensions: VehicleDimensions,
): Vec3Tuple {
  return [
    anchor[0] * (dimensions.widthM / 2),
    anchor[1] * dimensions.heightM,
    anchor[2] * (dimensions.lengthM / 2),
  ];
}

/**
 * Computes deterministic 3D material & hotspot visual state for a part.
 */
export function getPartVisualState(
  part: VehiclePart,
  currentOdometerKm: number,
  isSelected: boolean,
  isHovered: boolean,
  heatmapEnabled = true,
  nowIso?: string,
): PartVisualState {
  const health = evaluatePartHealth(part, currentOdometerKm, nowIso);
  const { effectiveStatus, isOverdue, isDueSoon } = health;

  let tintHex: string | null = null;
  let emissiveHex: string = SCENE_PALETTE.emissiveNone;
  let emissiveIntensity = 0;
  let pinHex: string = SCENE_PALETTE.statusStockPin;

  if (heatmapEnabled) {
    if (effectiveStatus === 'attention') {
      tintHex = SCENE_PALETTE.statusAttention;
      emissiveHex = SCENE_PALETTE.statusAttention;
      emissiveIntensity = 0.36;
      pinHex = SCENE_PALETTE.statusAttention;
    } else if (effectiveStatus === 'repairing') {
      tintHex = SCENE_PALETTE.statusRepairing;
      emissiveHex = SCENE_PALETTE.statusRepairing;
      emissiveIntensity = 0.32;
      pinHex = SCENE_PALETTE.statusRepairing;
    } else if (effectiveStatus === 'replaced') {
      tintHex = SCENE_PALETTE.statusReplaced;
      emissiveHex = SCENE_PALETTE.statusReplaced;
      emissiveIntensity = 0.24;
      pinHex = SCENE_PALETTE.statusReplaced;
    } else if (isDueSoon) {
      // Stock part approaching interval keeps base paint/material with a subtle amber cue
      tintHex = null;
      emissiveHex = SCENE_PALETTE.statusDueSoon;
      emissiveIntensity = 0.2;
      pinHex = SCENE_PALETTE.statusDueSoon;
    }
  }

  if (isHovered && !isSelected) {
    if (emissiveIntensity === 0) {
      emissiveHex = SCENE_PALETTE.hoverCyan;
      emissiveIntensity = 0.34;
    } else {
      emissiveIntensity = Math.min(0.85, emissiveIntensity + 0.2);
    }
  }

  if (isSelected) {
    tintHex = SCENE_PALETTE.selectedCyan;
    emissiveHex = SCENE_PALETTE.selectedCyan;
    emissiveIntensity = isHovered ? 0.65 : 0.52;
    pinHex = SCENE_PALETTE.selectedCyan;
  }

  return {
    effectiveStatus,
    isOverdue,
    isDueSoon,
    tintHex,
    emissiveHex,
    emissiveIntensity,
    pinHex,
  };
}

/**
 * Computes camera position and look-at target for exterior, interior, and xray modes,
 * supporting studio camera angle presets and optional smooth focus zoom on a selected part.
 */
export function getCameraPreset(
  viewMode: ViewMode,
  dimensions: VehicleDimensions,
  focusedPart?: Pick<VehiclePart, 'anchor' | 'zone'> | null,
  angle: CameraAngleId = 'front34',
): CameraPreset {
  const span = Math.max(dimensions.lengthM, dimensions.widthM * 2.1, 3.6);

  if (focusedPart) {
    const [ax, ay, az] = anchorToWorld(focusedPart.anchor, dimensions);
    const targetY = Math.max(0.14, ay);

    if (viewMode === 'interior' || focusedPart.zone === 'interior') {
      const sideSign = ax >= 0 ? 1 : -1;
      return {
        position: [
          ax + sideSign * Math.max(1.1, dimensions.widthM * 0.68),
          Math.max(dimensions.heightM * 1.2 + 0.4, targetY + 1.05),
          az - Math.max(0.8, dimensions.lengthM * 0.2),
        ],
        target: [ax, targetY, az],
      };
    }

    const rawDirX = Math.abs(ax) > 0.16 ? Math.sign(ax) * 0.85 : 0.78;
    const rawDirZ = Math.abs(az) > 0.25 ? Math.sign(az) * 0.72 : 0.66;
    const norm = Math.hypot(rawDirX, rawDirZ) || 1;
    const dist = Math.max(1.85, span * 0.42);
    const verticalLift = viewMode === 'xray' ? 0.52 : 0.68;

    return {
      position: [
        ax + (rawDirX / norm) * dist,
        Math.max(0.65, targetY + verticalLift),
        az + (rawDirZ / norm) * dist,
      ],
      target: [ax, targetY, az],
    };
  }

  if (angle === 'rear34') {
    const heightY =
      viewMode === 'interior'
        ? dimensions.heightM * 1.48 + 0.5
        : viewMode === 'xray'
          ? dimensions.heightM * 0.82 + 0.36
          : dimensions.heightM * 1.05 + 0.55;
    const targetY =
      viewMode === 'xray'
        ? dimensions.heightM * 0.34
        : viewMode === 'interior'
          ? dimensions.heightM * 0.46
          : dimensions.heightM * 0.44;
    return {
      position: [-span * 0.78, heightY, -span * 0.9],
      target: [0, targetY, -0.06],
    };
  }

  if (angle === 'side') {
    const heightY =
      viewMode === 'interior'
        ? dimensions.heightM * 1.12 + 0.42
        : viewMode === 'xray'
          ? dimensions.heightM * 0.56 + 0.24
          : dimensions.heightM * 0.62 + 0.28;
    const targetY =
      viewMode === 'xray'
        ? dimensions.heightM * 0.34
        : viewMode === 'interior'
          ? dimensions.heightM * 0.46
          : dimensions.heightM * 0.44;
    return {
      position: [span * 1.18, heightY, 0],
      target: [0, targetY, 0],
    };
  }

  if (angle === 'top') {
    const heightY =
      viewMode === 'interior'
        ? span * 1.12 + dimensions.heightM * 0.5
        : span * 1.28 + dimensions.heightM * 0.5;
    return {
      position: [0, heightY, span * 0.16],
      target: [0, dimensions.heightM * 0.35, 0],
    };
  }

  if (viewMode === 'interior') {
    return {
      position: [
        dimensions.widthM * 1.05,
        dimensions.heightM * 1.62 + 0.55,
        -dimensions.lengthM * 0.44,
      ],
      target: [0, dimensions.heightM * 0.46, dimensions.lengthM * 0.08],
    };
  }

  if (viewMode === 'xray') {
    return {
      position: [span * 0.84, dimensions.heightM * 0.78 + 0.34, span * 0.64],
      target: [0, dimensions.heightM * 0.34, dimensions.lengthM * 0.1],
    };
  }

  // Default: 'exterior' front 3/4 studio hero angle
  return {
    position: [span * 0.78, dimensions.heightM * 1.05 + 0.55, span * 0.9],
    target: [0, dimensions.heightM * 0.44, 0.06],
  };
}
