import * as THREE from 'three';
import type { BodyArchetype, VehicleDimensions } from '../types/vehicle';
import type { SculptedCarMetrics } from './carBodyGeometry';
import { ARCHETYPE_PROPORTIONS } from './partColors';

export interface BodyProfileParams {
  hoodHeightRatio: number;      // clamped [0.45, 0.85]
  hoodLengthRatio: number;      // clamped [0.18, 0.42]
  roofHeightRatio: number;      // clamped [0.85, 1.12]
  cabinLengthRatio: number;     // clamped [0.34, 0.68]
  windshieldRake: number;       // clamped [0.15, 0.55]
  rearSlope: number;            // clamped [0.08, 0.65]
  fenderFlare: number;          // clamped [0.0, 1.0]
  noseTaper: number;            // clamped [0.06, 0.32]
  groundClearanceRatio: number; // clamped [0.7, 1.4]
}

export interface BodyProfileFieldBound {
  readonly min: number;
  readonly max: number;
}

export const BODY_PROFILE_BOUNDS: Record<keyof BodyProfileParams, BodyProfileFieldBound> = {
  hoodHeightRatio: { min: 0.45, max: 0.85 },
  hoodLengthRatio: { min: 0.18, max: 0.42 },
  roofHeightRatio: { min: 0.85, max: 1.12 },
  cabinLengthRatio: { min: 0.34, max: 0.68 },
  windshieldRake: { min: 0.15, max: 0.55 },
  rearSlope: { min: 0.08, max: 0.65 },
  fenderFlare: { min: 0.0, max: 1.0 },
  noseTaper: { min: 0.06, max: 0.32 },
  groundClearanceRatio: { min: 0.7, max: 1.4 },
} as const;

export interface LoftedCarMetrics extends SculptedCarMetrics {
  profile: BodyProfileParams;
  frontNoseHalfW: number;
  rearTailHalfW: number;
}

export interface LoftedCarGeometries {
  lowerBodyGeo: THREE.BufferGeometry;
  fenderCladdingGeo: THREE.BufferGeometry;
  upperCabinGeo: THREE.BufferGeometry;
  hoodPanelGeo: THREE.BufferGeometry;
}

const DEFAULT_BODY_PROFILES: Record<BodyArchetype, BodyProfileParams> = {
  suv: {
    hoodHeightRatio: 0.53,
    hoodLengthRatio: 0.31,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.62,
    windshieldRake: 0.22,
    rearSlope: 0.18,
    fenderFlare: 0.64,
    noseTaper: 0.12,
    groundClearanceRatio: 1.0,
  },
  sedan: {
    hoodHeightRatio: 0.54,
    hoodLengthRatio: 0.32,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.47,
    windshieldRake: 0.32,
    rearSlope: 0.38,
    fenderFlare: 0.28,
    noseTaper: 0.18,
    groundClearanceRatio: 1.0,
  },
  hatchback: {
    hoodHeightRatio: 0.52,
    hoodLengthRatio: 0.3,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.62,
    windshieldRake: 0.26,
    rearSlope: 0.26,
    fenderFlare: 0.38,
    noseTaper: 0.16,
    groundClearanceRatio: 1.0,
  },
  pickup: {
    hoodHeightRatio: 0.55,
    hoodLengthRatio: 0.31,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.35,
    windshieldRake: 0.2,
    rearSlope: 0.1,
    fenderFlare: 0.78,
    noseTaper: 0.1,
    groundClearanceRatio: 1.0,
  },
  coupe: {
    hoodHeightRatio: 0.6,
    hoodLengthRatio: 0.36,
    roofHeightRatio: 1.0,
    cabinLengthRatio: 0.47,
    windshieldRake: 0.42,
    rearSlope: 0.54,
    fenderFlare: 0.68,
    noseTaper: 0.24,
    groundClearanceRatio: 1.0,
  },
};

const ARCH_CLEARANCE_M = 0.065;
const ARCH_APRON_MARGIN_Z = 0.018;
const HOOD_LIFT_TOP_M = 0.0055;
const HOOD_THICKNESS_M = 0.0085;

type Point3 = readonly [number, number, number];

interface PatchData {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function getTumblehomeFactor(archetype: BodyArchetype): number {
  switch (archetype) {
    case 'coupe':
      return 0.15;
    case 'sedan':
      return 0.12;
    case 'hatchback':
      return 0.11;
    case 'suv':
      return 0.09;
    case 'pickup':
      return 0.08;
  }
}

function getRearTaperRatio(archetype: BodyArchetype): number {
  switch (archetype) {
    case 'coupe':
      return 0.85;
    case 'sedan':
      return 0.78;
    case 'hatchback':
      return 0.72;
    case 'suv':
      return 0.64;
    case 'pickup':
      return 0.62;
  }
}

function getRoofCrownLift(archetype: BodyArchetype): number {
  switch (archetype) {
    case 'coupe':
      return 0.024;
    case 'sedan':
      return 0.021;
    case 'hatchback':
      return 0.02;
    case 'suv':
      return 0.016;
    case 'pickup':
      return 0.015;
  }
}

/**
 * Returns realistic default body-profile parameters for each archetype.
 * Both `roofHeightRatio` and `groundClearanceRatio` are fixed at 1.0 so default
 * builds strictly respect `dimensions.heightM` and `dimensions.groundClearanceM`.
 */
export function getDefaultBodyProfile(archetype: BodyArchetype): BodyProfileParams {
  return { ...DEFAULT_BODY_PROFILES[archetype] };
}

/**
 * Fills missing or non-finite custom fields from the archetype default and clamps
 * every field strictly to `BODY_PROFILE_BOUNDS`.
 */
export function sanitizeBodyProfileParams(
  archetype: BodyArchetype,
  raw?: Partial<BodyProfileParams>,
): BodyProfileParams {
  const defaults = DEFAULT_BODY_PROFILES[archetype];
  const sanitizeField = (key: keyof BodyProfileParams): number => {
    const candidate = raw?.[key];
    const value =
      typeof candidate === 'number' && Number.isFinite(candidate)
        ? candidate
        : defaults[key];
    const bound = BODY_PROFILE_BOUNDS[key];
    return clamp(value, bound.min, bound.max);
  };

  return {
    hoodHeightRatio: sanitizeField('hoodHeightRatio'),
    hoodLengthRatio: sanitizeField('hoodLengthRatio'),
    roofHeightRatio: sanitizeField('roofHeightRatio'),
    cabinLengthRatio: sanitizeField('cabinLengthRatio'),
    windshieldRake: sanitizeField('windshieldRake'),
    rearSlope: sanitizeField('rearSlope'),
    fenderFlare: sanitizeField('fenderFlare'),
    noseTaper: sanitizeField('noseTaper'),
    groundClearanceRatio: sanitizeField('groundClearanceRatio'),
  };
}

/**
 * Evaluates the plan-view horizontal taper multiplier in (0, 1] along longitudinal Z.
 * Mid-body stays at 1.0; front nose & rear tail wrap smoothly inward controlled by `noseTaper`.
 */
function evaluatePlanScale(
  z: number,
  archetype: BodyArchetype,
  profile: BodyProfileParams,
  zRearAxle: number,
  zFrontAxle: number,
  tailRearZ: number,
  noseFrontZ: number,
): number {
  const rearScale = getRearTaperRatio(archetype);

  if (z > zFrontAxle) {
    const span = Math.max(0.15, noseFrontZ - zFrontAxle);
    const u = clamp((z - zFrontAxle) / span, 0, 1);
    const mainTaper = profile.noseTaper * Math.pow(u, 1.35);
    // Subtle bumper corner wrap in the final 10% of front overhang
    const cornerWrap = 0.085 * Math.pow(smoothstep(0.84, 1.0, u), 1.6);
    return Math.max(0.45, 1 - mainTaper - cornerWrap);
  }

  if (z < zRearAxle) {
    const span = Math.max(0.15, zRearAxle - tailRearZ);
    const u = clamp((zRearAxle - z) / span, 0, 1);
    const mainTaper = profile.noseTaper * rearScale * Math.pow(u, 1.35);
    const cornerWrap = 0.065 * Math.pow(smoothstep(0.86, 1.0, u), 1.6);
    return Math.max(0.5, 1 - mainTaper - cornerWrap);
  }

  return 1.0;
}

/**
 * Computes consistent physical metrics for the 3D multi-station lofted vehicle
 * body and all 38 interactive part assemblies when custom `BodyProfileParams` are applied.
 */
export function computeLoftedCarMetrics(
  archetype: BodyArchetype,
  dimensions: VehicleDimensions,
  customProfile?: Partial<BodyProfileParams>,
): LoftedCarMetrics {
  const profile = sanitizeBodyProfileParams(archetype, customProfile);
  const props = ARCHETYPE_PROPORTIONS[archetype];

  const L = dimensions.lengthM;
  const W = dimensions.widthM;
  const H = dimensions.heightM;
  const halfL = L / 2;
  const halfW = W / 2;
  const wr = dimensions.wheelRadiusM;

  const baseGc = Math.max(0.06, dimensions.groundClearanceM);
  const gc = clamp(
    baseGc * profile.groundClearanceRatio,
    0.055,
    Math.min(wr * 0.94, H * 0.34),
  );

  const bodyW = W * 0.92;
  const halfBodyW = bodyW / 2;

  const wheelWidth = Math.min(0.27, W * 0.145);
  const wheelTrackX = Math.min(
    halfW - wheelWidth * 0.5 - 0.004,
    halfBodyW + 0.014 - wheelWidth * 0.5,
  );
  const innerWheelWellX = Math.max(0.25, wheelTrackX - wheelWidth * 0.5 - 0.025);

  const halfWB = Math.min(dimensions.wheelbaseM / 2, halfL * 0.68);
  const zFrontAxle = halfWB;
  const zRearAxle = -halfWB;

  const noseFrontZ = halfL - 0.022;
  const tailRearZ = -halfL + 0.022;

  const maxSafeArchR = Math.min(
    noseFrontZ - Math.abs(zFrontAxle) - 0.075,
    halfWB - 0.22,
  );
  const archRadius = Math.min(
    wr + ARCH_CLEARANCE_M,
    Math.max(wr + 0.028, maxSafeArchR),
  );
  const archInnerRadius = Math.max(wr + 0.022, archRadius - 0.008);
  const archHalfSpan = archRadius + 0.015;

  const archTopY = wr + archRadius;
  const minSafeBeltY = archTopY + 0.06;
  const crownLift = getRoofCrownLift(archetype);

  const targetH = H * profile.roofHeightRatio;
  const rawRoofY = targetH - crownLift - 0.006;
  const roofY = Math.max(minSafeBeltY + 0.24, rawRoofY);

  const rawBeltY = gc + (roofY - gc) * profile.hoodHeightRatio;
  const beltY = clamp(rawBeltY, minSafeBeltY, Math.max(minSafeBeltY, roofY - 0.22));

  const hoodCowlDrop =
    archetype === 'coupe' ? 0.042 : archetype === 'sedan' ? 0.038 : 0.03;
  const hoodY = Math.max(archTopY + 0.048, beltY - hoodCowlDrop);

  const baseFrontDrop =
    archetype === 'coupe'
      ? 0.115
      : archetype === 'sedan' || archetype === 'hatchback'
        ? 0.088
        : 0.052;
  const heightSlopeMod = clamp(1.22 - profile.hoodHeightRatio * 0.45, 0.72, 1.15);
  const hoodFrontY = Math.max(gc + 0.22, hoodY - baseFrontDrop * heightSlopeMod);

  const greenhouseH = Math.max(0.22, roofY - beltY);
  const lowerBodyH = Math.max(0.28, beltY - gc);
  const lowerCenterY = gc + lowerBodyH / 2;

  const rawWindshieldBaseZ = halfL - L * profile.hoodLengthRatio;
  const windshieldBaseZ = clamp(
    rawWindshieldBaseZ,
    tailRearZ + L * 0.36,
    noseFrontZ - 0.42,
  );

  const minRearMargin = archetype === 'pickup' ? 0.24 : 0.14;
  const rawCabinRearZ = windshieldBaseZ - L * profile.cabinLengthRatio;
  const cabinRearZ = clamp(
    rawCabinRearZ,
    tailRearZ + minRearMargin,
    windshieldBaseZ - Math.max(0.7, L * 0.22),
  );

  const cabinSpan = Math.max(0.65, windshieldBaseZ - cabinRearZ);
  const minRoofLen = Math.max(0.28, cabinSpan * 0.24);
  let wsRun = cabinSpan * clamp(profile.windshieldRake * 0.72, 0.08, 0.46);
  let rwRun = cabinSpan * clamp(profile.rearSlope * 0.65, 0.05, 0.46);
  const maxCombinedRun = Math.max(0.16, cabinSpan - minRoofLen);
  if (wsRun + rwRun > maxCombinedRun) {
    const scale = maxCombinedRun / (wsRun + rwRun);
    wsRun *= scale;
    rwRun *= scale;
  }

  const roofFrontZ = windshieldBaseZ - wsRun;
  const roofRearZ = cabinRearZ + rwRun;

  const cabinW = W * props.cabinWidthRatio;
  const tumblehomeFactor = getTumblehomeFactor(archetype);
  const roofW = cabinW * (1 - tumblehomeFactor);

  const hoodFrontZ = Math.max(
    windshieldBaseZ + 0.3,
    noseFrontZ - (archetype === 'pickup' || archetype === 'suv' ? 0.115 : 0.15),
  );
  const hoodLength = Math.max(0.3, hoodFrontZ - windshieldBaseZ);
  const hoodCenterZ = (hoodFrontZ + windshieldBaseZ) / 2;
  const hoodSlopeX = Math.atan2(hoodY - hoodFrontY, hoodLength);

  const cabinFloorY = gc + 0.075;
  const pickupBedFloorY = Math.min(
    beltY - 0.12,
    Math.max(archTopY + 0.032, gc + 0.24),
  );

  const frontNoseScale = evaluatePlanScale(
    noseFrontZ - 0.04,
    archetype,
    profile,
    zRearAxle,
    zFrontAxle,
    tailRearZ,
    noseFrontZ,
  );
  const rearTailScale = evaluatePlanScale(
    tailRearZ + 0.04,
    archetype,
    profile,
    zRearAxle,
    zFrontAxle,
    tailRearZ,
    noseFrontZ,
  );

  const frontNoseHalfW = halfBodyW * frontNoseScale;
  const rearTailHalfW = halfBodyW * rearTailScale;

  return {
    L,
    W,
    H,
    halfL,
    halfW,
    gc,
    wr,
    wheelWidth,
    wheelTrackX,
    innerWheelWellX,
    zFrontAxle,
    zRearAxle,
    archRadius,
    archInnerRadius,
    archHalfSpan,
    bodyW,
    halfBodyW,
    cabinW,
    roofW,
    tumblehomeFactor,
    beltY,
    hoodY,
    hoodFrontY,
    roofY,
    greenhouseH,
    lowerBodyH,
    lowerCenterY,
    windshieldBaseZ,
    roofFrontZ,
    roofRearZ,
    cabinRearZ,
    noseFrontZ,
    tailRearZ,
    hoodFrontZ,
    hoodLength,
    hoodCenterZ,
    hoodSlopeX,
    pickupBedFloorY,
    cabinFloorY,
    profile,
    frontNoseHalfW,
    rearTailHalfW,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// ANALYTIC 3D AUTOMOTIVE SURFACE EVALUATOR
// ═══════════════════════════════════════════════════════════════════════════

interface BodySurfaceEvaluator {
  planScale(z: number): number;
  fenderBlister(z: number): number;
  sillY(z: number): number;
  archBottomY(z: number): number;
  isInsideArchZ(z: number): boolean;
  shoulderY(z: number): number;
  deckCrown(z: number): number;
  shoulderHalfW(z: number): number;
  flankPoint(z: number, v: number): [number, number];
  flankOuterXAtY(z: number, y: number): number;
  deckSurfaceY(x: number, z: number): number;
  maxBodyOuterX: number;
}

function archBlisterWeight(z: number, zAxle: number, archRadius: number): number {
  const dist = Math.abs(z - zAxle);
  const support = archRadius * 1.1;
  if (dist >= support) return 0;
  const u = dist / support;
  const c = Math.cos((u * Math.PI) / 2);
  return c * c;
}

function createBodySurfaceEvaluator(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
): BodySurfaceEvaluator {
  const { profile } = m;
  const isRugged = archetype === 'suv' || archetype === 'pickup';
  const approachLift = isRugged ? 0.048 : 0.024;
  const departureLift = isRugged ? 0.052 : 0.026;

  // Reserve outer headroom for fender cladding so total assembly stays <= halfW
  const claddingReserve = 0.009 + profile.fenderFlare * 0.009;
  const maxBodyOuterX = Math.max(m.halfBodyW + 0.004, m.halfW - claddingReserve - 0.003);
  const maxFlareAmp = Math.max(0.004, maxBodyOuterX - m.halfBodyW);
  const desiredFlareAmp = 0.007 + profile.fenderFlare * 0.025;
  const flareAmp = Math.min(desiredFlareAmp, maxFlareAmp);

  const planScale = (z: number): number =>
    evaluatePlanScale(
      z,
      archetype,
      profile,
      m.zRearAxle,
      m.zFrontAxle,
      m.tailRearZ,
      m.noseFrontZ,
    );

  const fenderBlister = (z: number): number => {
    const frontW = archBlisterWeight(z, m.zFrontAxle, m.archRadius);
    const rearW = archBlisterWeight(z, m.zRearAxle, m.archRadius);
    const rearHaunchBoost = archetype === 'coupe' ? 1.12 : archetype === 'suv' ? 1.04 : 1.0;
    return Math.min(maxFlareAmp, flareAmp * Math.max(frontW, rearW * rearHaunchBoost));
  };

  const sillY = (z: number): number => {
    const baseSill = m.gc + 0.006;
    const frontStart = m.zFrontAxle + m.archRadius + ARCH_APRON_MARGIN_Z;
    const rearStart = m.zRearAxle - m.archRadius - ARCH_APRON_MARGIN_Z;

    if (z > frontStart) {
      const u = smoothstep(frontStart, m.noseFrontZ, z);
      const chinCurl = 0.042 * Math.pow(smoothstep(0.75, 1.0, u), 1.5);
      return baseSill + approachLift * u + chinCurl;
    }
    if (z < rearStart) {
      const u = smoothstep(rearStart, m.tailRearZ, z);
      const rearCurl = 0.038 * Math.pow(smoothstep(0.75, 1.0, u), 1.5);
      return baseSill + departureLift * u + rearCurl;
    }
    return baseSill;
  };

  const isInsideArchZ = (z: number): boolean => {
    return (
      Math.abs(z - m.zFrontAxle) < m.archRadius - 1e-4 ||
      Math.abs(z - m.zRearAxle) < m.archRadius - 1e-4
    );
  };

  const archBottomY = (z: number): number => {
    let y = sillY(z);
    const df = Math.abs(z - m.zFrontAxle);
    if (df <= m.archRadius + 1e-5) {
      const dy = Math.sqrt(Math.max(0, m.archRadius * m.archRadius - df * df));
      y = Math.max(y, m.wr + dy);
    }
    const dr = Math.abs(z - m.zRearAxle);
    if (dr <= m.archRadius + 1e-5) {
      const dy = Math.sqrt(Math.max(0, m.archRadius * m.archRadius - dr * dr));
      y = Math.max(y, m.wr + dy);
    }
    return y;
  };

  const shoulderY = (z: number): number => {
    const beltFront = m.beltY;
    const beltRear =
      beltFront +
      (archetype === 'coupe'
        ? 0.024
        : archetype === 'hatchback'
          ? 0.018
          : archetype === 'sedan'
            ? 0.01
            : 0.006);

    let y: number;

    if (z >= m.windshieldBaseZ) {
      // Hood & sculpted aerodynamic front nose
      if (z <= m.hoodFrontZ) {
        const u = clamp(
          (z - m.windshieldBaseZ) / Math.max(0.15, m.hoodFrontZ - m.windshieldBaseZ),
          0,
          1,
        );
        // Smooth convex hood curve from cowl down to hood leading edge
        const archLift = (archetype === 'coupe' ? 0.018 : 0.013) * Math.sin(u * Math.PI);
        y = lerp(m.hoodY, m.hoodFrontY, Math.pow(u, 1.15)) + archLift;
      } else {
        // Nose upper roll-down into front bumper fascia
        const u = clamp(
          (z - m.hoodFrontZ) / Math.max(0.05, m.noseFrontZ - m.hoodFrontZ),
          0,
          1,
        );
        const noseTipFraction =
          archetype === 'coupe' ? 0.56 : isRugged ? 0.72 : 0.64;
        const noseBase = sillY(m.noseFrontZ);
        const noseTipY = Math.max(
          noseBase + 0.16,
          noseBase + (m.hoodFrontY - noseBase) * noseTipFraction,
        );
        y = lerp(m.hoodFrontY, noseTipY, Math.pow(u, 1.65));
      }
    } else if (z >= m.cabinRearZ) {
      // Continuous sculpted beltline across cabin doors
      const u = clamp(
        (m.windshieldBaseZ - z) / Math.max(0.2, m.windshieldBaseZ - m.cabinRearZ),
        0,
        1,
      );
      const haunchCurve =
        archetype === 'coupe'
          ? 0.016 * Math.pow(u, 1.8)
          : archetype === 'hatchback'
            ? 0.01 * u
            : 0;
      y = lerp(beltFront, beltRear, smoothstep(0, 1, u)) + haunchCurve;
    } else {
      // Archetype-distinct rear deck / trunk / tailgate / pickup bed rail
      const rearSpan = Math.max(0.1, m.cabinRearZ - m.tailRearZ);
      const u = clamp((m.cabinRearZ - z) / rearSpan, 0, 1);
      const tailLipU = archetype === 'pickup' ? 0.9 : 0.82;
      const tailBase = sillY(m.tailRearZ);

      if (u <= tailLipU) {
        const s = u / tailLipU;
        if (archetype === 'sedan') {
          y = lerp(beltRear, beltRear - 0.042, Math.pow(s, 1.25));
        } else if (archetype === 'coupe') {
          // Muscular fastback haunch with subtle ducktail kick
          y = beltRear + 0.012 * Math.sin(s * Math.PI) - 0.018 * s;
        } else if (archetype === 'pickup') {
          // Level commanding pickup bed rail all the way to tailgate
          y = lerp(beltRear, beltRear - 0.01, s);
        } else {
          // SUV & hatchback crisp rear shoulder
          y = lerp(beltRear, beltRear - 0.024, Math.pow(s, 1.4));
        }
      } else {
        const s = (u - tailLipU) / Math.max(0.05, 1 - tailLipU);
        const lipY =
          archetype === 'sedan'
            ? beltRear - 0.042
            : archetype === 'coupe'
              ? beltRear - 0.018
              : archetype === 'pickup'
                ? beltRear - 0.01
                : beltRear - 0.024;
        const tailEndY = Math.max(
          tailBase + 0.16,
          tailBase + (lipY - tailBase) * (isRugged ? 0.68 : 0.62),
        );
        y = lerp(lipY, tailEndY, Math.pow(s, 1.55));
      }
    }

    // Always maintain clean painted fender metal above front & rear wheel arches
    const minArchClearY = archBottomY(z) + 0.044;
    return Math.max(y, minArchClearY);
  };

  const deckCrown = (z: number): number => {
    const frontFade = 1 - smoothstep(m.hoodFrontZ, m.noseFrontZ, z);
    const rearFade = 1 - smoothstep(m.tailRearZ + 0.14, m.tailRearZ, z);
    const baseCrown =
      archetype === 'coupe'
        ? 0.036
        : archetype === 'sedan' || archetype === 'hatchback'
          ? 0.032
          : 0.026;
    return baseCrown * frontFade * rearFade;
  };

  const shoulderHalfW = (z: number): number => {
    const baseW = m.halfBodyW * planScale(z);
    return Math.min(maxBodyOuterX, baseW * 0.875 + fenderBlister(z) * 0.15);
  };

  // Sculpted 3D cross-section profile across v in [0, 1] from bottom edge to shoulder crest
  const flankPoint = (z: number, v: number): [number, number] => {
    const y0 = archBottomY(z);
    const y1 = shoulderY(z);
    const y = lerp(y0, y1, v);

    const baseW = m.halfBodyW * planScale(z);
    const blister = fenderBlister(z);
    const inArch = isInsideArchZ(z);

    // Rocker tuck-in at bottom, convex lower door swell, crisp shoulder crease at v~0.76, tumble-in to v=1
    const rockerTuck = inArch ? 0.014 : 0.068;
    let widthFactor: number;
    let blisterFactor: number;

    if (v <= 0.16) {
      const t = v / 0.16;
      widthFactor = lerp(1 - rockerTuck, 0.978, smoothstep(0, 1, t));
      blisterFactor = lerp(inArch ? 0.82 : 0.4, 0.72, t);
    } else if (v <= 0.54) {
      const t = (v - 0.16) / 0.38;
      widthFactor = lerp(0.978, 1.004, Math.sin(t * Math.PI * 0.5));
      blisterFactor = lerp(0.72, 1.0, smoothstep(0, 1, t));
    } else if (v <= 0.76) {
      // Subtle sculpted waist concavity leading into the crisp shoulder character line
      const t = (v - 0.54) / 0.22;
      const creaseBump = 0.008 * Math.sin(t * Math.PI);
      widthFactor = lerp(1.004, 0.988, t) + creaseBump;
      blisterFactor = lerp(1.0, 0.82, t);
    } else {
      // Upper shoulder roll-in toward beltline / hood side crease
      const t = (v - 0.76) / 0.24;
      widthFactor = lerp(0.988, 0.875, Math.pow(t, 1.35));
      blisterFactor = lerp(0.82, 0.15, Math.pow(t, 1.2));
    }

    const x = Math.min(maxBodyOuterX, Math.max(0.08, baseW * widthFactor + blister * blisterFactor));
    return [x, y];
  };

  const flankOuterXAtY = (z: number, y: number): number => {
    const y0 = archBottomY(z);
    const y1 = shoulderY(z);
    const v = clamp((y - y0) / Math.max(0.04, y1 - y0), 0, 1);
    return flankPoint(z, v)[0];
  };

  const deckSurfaceY = (x: number, z: number): number => {
    const shW = Math.max(0.12, shoulderHalfW(z));
    const u = clamp(Math.abs(x) / shW, 0, 1);
    const crown = deckCrown(z) * Math.pow(Math.cos(u * Math.PI * 0.5), 1.35);

    // Subtle sculpted power-dome bulge along central hood ahead of windshield
    let powerDome = 0;
    if (z > m.windshieldBaseZ && z < m.hoodFrontZ) {
      const zNorm =
        (z - m.windshieldBaseZ) / Math.max(0.15, m.hoodFrontZ - m.windshieldBaseZ);
      const zEnv = Math.sin(clamp(zNorm, 0, 1) * Math.PI);
      const xEnv = Math.exp(-Math.pow(u / 0.42, 2));
      const domeAmp =
        archetype === 'coupe' ? 0.011 : isRugged ? 0.009 : 0.006;
      powerDome = domeAmp * zEnv * xEnv;
    }

    return shoulderY(z) + crown + powerDome;
  };

  return {
    planScale,
    fenderBlister,
    sillY,
    archBottomY,
    isInsideArchZ,
    shoulderY,
    deckCrown,
    shoulderHalfW,
    flankPoint,
    flankOuterXAtY,
    deckSurfaceY,
    maxBodyOuterX,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// INDEXED PATCH LOFTING & MERGING PRIMITIVES
// ═══════════════════════════════════════════════════════════════════════════

function finalizeIndexedPatch(
  positions: number[],
  uvs: number[],
  indices: number[],
): PatchData {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const normalAttr = geo.getAttribute('normal');
  const normals = new Array<number>(positions.length);
  for (let i = 0; i < normalAttr.count; i++) {
    let nx = normalAttr.getX(i);
    let ny = normalAttr.getY(i);
    let nz = normalAttr.getZ(i);
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len < 1e-6) {
      nx = 0;
      ny = 1;
      nz = 0;
    } else {
      nx /= len;
      ny /= len;
      nz /= len;
    }
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;
  }

  geo.dispose();
  return { positions, normals, uvs, indices };
}

/**
 * Lofts a smooth indexed surface strip across `M` ordered station rings (each of length `K`).
 * When station `i` increases toward `+Z` and point `j` traverses CCW viewed from `-Z`
 * (bottom-left -> up left flank -> across top +X to -X -> down right flank -> bottom),
 * quad winding `(p00, p01, p11)` + `(p00, p11, p10)` produces strictly outward normals.
 */
function buildLoftPatch(
  rings: readonly (readonly Point3[])[],
  closedCrossSection: boolean,
  uScaleCoords?: readonly number[],
): PatchData {
  const numStations = rings.length;
  const ringLen = rings[0].length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Precompute longitudinal arc-length fallback in meters
  const uValues = new Array<number>(numStations);
  if (uScaleCoords && uScaleCoords.length === numStations) {
    for (let i = 0; i < numStations; i++) {
      uValues[i] = uScaleCoords[i];
    }
  } else {
    uValues[0] = 0;
    for (let i = 1; i < numStations; i++) {
      const a = rings[i - 1][0];
      const b = rings[i][0];
      uValues[i] = uValues[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
  }

  // If closed, emit an extra seam vertex at j = ringLen with continuous meter UV coordinate
  const cols = closedCrossSection ? ringLen + 1 : ringLen;

  for (let i = 0; i < numStations; i++) {
    const ring = rings[i];
    let arcV = 0;
    for (let j = 0; j < cols; j++) {
      const pt = ring[j % ringLen];
      if (j > 0) {
        const prev = ring[(j - 1) % ringLen];
        arcV += Math.hypot(pt[0] - prev[0], pt[1] - prev[1], pt[2] - prev[2]);
      }
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(uValues[i], arcV);
    }
  }

  for (let i = 0; i < numStations - 1; i++) {
    const rowA = i * cols;
    const rowB = (i + 1) * cols;
    for (let j = 0; j < cols - 1; j++) {
      const p00 = rowA + j;
      const p01 = rowA + j + 1;
      const p10 = rowB + j;
      const p11 = rowB + j + 1;
      indices.push(p00, p01, p11);
      indices.push(p00, p11, p10);
    }
  }

  return finalizeIndexedPatch(positions, uvs, indices);
}

/**
 * Builds a clean fan cap closing a station ring (`flipWinding = false` for front +Z cap,
 * `flipWinding = true` for rear -Z cap given a ring ordered CCW when viewed from -Z).
 */
function buildCapPatch(
  ring: readonly Point3[],
  center: Point3,
  flipWinding: boolean,
): PatchData {
  const n = ring.length;
  const positions: number[] = [center[0], center[1], center[2]];
  const uvs: number[] = [center[0], center[1]];
  const indices: number[] = [];

  for (let j = 0; j < n; j++) {
    const p = ring[j];
    positions.push(p[0], p[1], p[2]);
    uvs.push(p[0], p[1]);
  }

  for (let j = 0; j < n; j++) {
    const a = 1 + j;
    const b = 1 + ((j + 1) % n);
    if (flipWinding) {
      indices.push(0, b, a);
    } else {
      indices.push(0, a, b);
    }
  }

  return finalizeIndexedPatch(positions, uvs, indices);
}

/**
 * Mirrors a patch cleanly across the X = 0 symmetry plane (`x -> -x`, reversing winding)
 * so left & right assemblies are bit-for-bit symmetric with outward-facing normals.
 */
function mirrorPatchAcrossX(src: PatchData): PatchData {
  const vCount = src.positions.length / 3;
  const positions = new Array<number>(src.positions.length);
  const normals = new Array<number>(src.normals.length);
  const uvs = src.uvs.slice();
  const indices = new Array<number>(src.indices.length);

  for (let i = 0; i < vCount; i++) {
    positions[i * 3] = -src.positions[i * 3];
    positions[i * 3 + 1] = src.positions[i * 3 + 1];
    positions[i * 3 + 2] = src.positions[i * 3 + 2];

    normals[i * 3] = -src.normals[i * 3];
    normals[i * 3 + 1] = src.normals[i * 3 + 1];
    normals[i * 3 + 2] = src.normals[i * 3 + 2];
  }

  for (let t = 0; t < src.indices.length; t += 3) {
    indices[t] = src.indices[t];
    indices[t + 1] = src.indices[t + 2];
    indices[t + 2] = src.indices[t + 1];
  }

  return { positions, normals, uvs, indices };
}

function mergePatchesToGeometry(patches: readonly PatchData[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const p of patches) {
    totalVerts += p.positions.length / 3;
    totalIndices += p.indices.length;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const useUint32 = totalVerts > 65535;
  const indices = useUint32
    ? new Uint32Array(totalIndices)
    : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (const p of patches) {
    const pVerts = p.positions.length / 3;
    positions.set(p.positions, vOffset * 3);
    normals.set(p.normals, vOffset * 3);
    uvs.set(p.uvs, vOffset * 2);

    for (let k = 0; k < p.indices.length; k++) {
      indices[iOffset + k] = p.indices[k] + vOffset;
    }

    vOffset += pVerts;
    iOffset += p.indices.length;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

// ═══════════════════════════════════════════════════════════════════════════
// LONGITUDINAL STATION GENERATOR (24–28 STATIONS FROM tailRearZ TO noseFrontZ)
// ═══════════════════════════════════════════════════════════════════════════

function buildLongitudinalStations(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
): number[] {
  const stations: number[] = [];

  // Rear tail wrap
  stations.push(m.tailRearZ);
  stations.push(m.tailRearZ + 0.055);
  if (archetype === 'pickup') {
    stations.push(m.tailRearZ + 0.11);
  }

  // Rear wheel arch (7 angular stations: 180°, 150°, 120°, 90°, 60°, 30°, 0° + outer aprons)
  const archAngles = [
    Math.PI,
    (5 * Math.PI) / 6,
    (2 * Math.PI) / 3,
    Math.PI / 2,
    Math.PI / 3,
    Math.PI / 6,
    0,
  ] as const;

  const rearBackApron = Math.max(
    m.tailRearZ + 0.12,
    m.zRearAxle - m.archRadius - ARCH_APRON_MARGIN_Z,
  );
  stations.push(rearBackApron);
  for (const ang of archAngles) {
    stations.push(m.zRearAxle + m.archRadius * Math.cos(ang));
  }
  const rearFrontApron = m.zRearAxle + m.archRadius + ARCH_APRON_MARGIN_Z;
  stations.push(rearFrontApron);

  // Mid-cabin rocker stations between rear and front wheel arches
  const frontBackApron = m.zFrontAxle - m.archRadius - ARCH_APRON_MARGIN_Z;
  if (frontBackApron > rearFrontApron + 0.35) {
    stations.push(lerp(rearFrontApron, frontBackApron, 0.34));
    stations.push(lerp(rearFrontApron, frontBackApron, 0.66));
  } else if (frontBackApron > rearFrontApron + 0.12) {
    stations.push((rearFrontApron + frontBackApron) / 2);
  }

  // Front wheel arch (7 angular stations + outer aprons)
  stations.push(frontBackApron);
  for (const ang of archAngles) {
    stations.push(m.zFrontAxle + m.archRadius * Math.cos(ang));
  }
  const frontFrontApron = Math.min(
    m.noseFrontZ - 0.12,
    m.zFrontAxle + m.archRadius + ARCH_APRON_MARGIN_Z,
  );
  stations.push(frontFrontApron);

  // Front overhang, hood leading edge & rounded nose wrap
  if (m.hoodFrontZ > frontFrontApron + 0.06 && m.hoodFrontZ < m.noseFrontZ - 0.065) {
    stations.push(m.hoodFrontZ);
  }
  stations.push(m.noseFrontZ - 0.055);
  stations.push(m.noseFrontZ);

  // Exact structural landmarks for clean cockpit & pickup bed transitions
  stations.push(m.cabinRearZ);
  stations.push(m.windshieldBaseZ);

  // Sort ascending and deduplicate any points closer than 8mm while keeping landmarks intact
  stations.sort((a, b) => a - b);
  const pinned = new Set<number>([
    m.tailRearZ,
    m.noseFrontZ,
    m.cabinRearZ,
    m.windshieldBaseZ,
    ...(archetype === 'pickup' ? [m.tailRearZ + 0.11] : []),
  ]);

  const deduped: number[] = [];
  for (const z of stations) {
    const clampedZ = clamp(z, m.tailRearZ, m.noseFrontZ);
    if (deduped.length === 0) {
      deduped.push(clampedZ);
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (clampedZ - prev < 0.008) {
      if (pinned.has(z) && !pinned.has(prev)) {
        deduped[deduped.length - 1] = clampedZ;
      }
      continue;
    }
    deduped.push(clampedZ);
  }

  return deduped;
}

function sliceStations(allZ: readonly number[], zMin: number, zMax: number): number[] {
  const out: number[] = [];
  for (const z of allZ) {
    if (z >= zMin - 1e-4 && z <= zMax + 1e-4) {
      out.push(clamp(z, zMin, zMax));
    }
  }
  if (out.length === 0 || out[0] > zMin + 1e-4) {
    out.unshift(zMin);
  } else {
    out[0] = zMin;
  }
  if (out[out.length - 1] < zMax - 1e-4) {
    out.push(zMax);
  } else {
    out[out.length - 1] = zMax;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// GEOMETRY 1: MULTI-STATION 3D LOFTED LOWER BODY
// ═══════════════════════════════════════════════════════════════════════════

const FLANK_V_LEVELS = [0, 0.16, 0.36, 0.54, 0.76, 0.9, 1.0] as const;
const DECK_U_LEVELS = [-0.68, -0.35, 0, 0.35, 0.68] as const;

/**
 * Builds a full-width multi-station lofted section (front nose/hood or rear trunk/tailgate)
 * with smooth outer flanks, compound-curved crowned top deck, crisp bottom belly, and
 * gently bowed/flat end caps.
 */
function buildFullWidthLoftSection(
  zList: readonly number[],
  surface: BodySurfaceEvaluator,
  rearCapBowZ: number,
  frontCapBowZ: number,
): PatchData[] {
  const outerRings: Point3[][] = [];
  const bottomRings: Point3[][] = [];
  const fullLoopRings: Point3[][] = [];

  for (const z of zList) {
    const leftPts: Point3[] = [];
    for (const v of FLANK_V_LEVELS) {
      const [x, y] = surface.flankPoint(z, v);
      leftPts.push([x, y, z]);
    }

    const shW = surface.shoulderHalfW(z);
    const deckPts: Point3[] = [];
    for (const u of DECK_U_LEVELS) {
      const x = -u * shW; // traverses +X -> 0 -> -X
      const y = surface.deckSurfaceY(x, z);
      deckPts.push([x, y, z]);
    }

    const rightPts: Point3[] = [];
    for (let k = FLANK_V_LEVELS.length - 1; k >= 0; k--) {
      const [x, y] = surface.flankPoint(z, FLANK_V_LEVELS[k]);
      rightPts.push([-x, y, z]);
    }

    // Outer smooth skin: bottom-left -> up left flank -> across crowned deck -> down right flank
    const outerSkin = [...leftPts, ...deckPts, ...rightPts];
    outerRings.push(outerSkin);

    // Underside strip: bottom-right -> center-bottom -> bottom-left
    const bRight = rightPts[rightPts.length - 1];
    const bLeft = leftPts[0];
    const bCenter: Point3 = [0, bLeft[1], z];
    bottomRings.push([bRight, bCenter, bLeft]);

    // Full closed loop for end caps (no duplicate start/end)
    fullLoopRings.push([...outerSkin, bCenter]);
  }

  const patches: PatchData[] = [
    buildLoftPatch(outerRings, false, zList),
    buildLoftPatch(bottomRings, false, zList),
  ];

  // Rear cap (z = zList[0], outward -Z)
  const zRear = zList[0];
  const rearCenterY = (surface.archBottomY(zRear) + surface.shoulderY(zRear)) * 0.52;
  patches.push(
    buildCapPatch(fullLoopRings[0], [0, rearCenterY, zRear + rearCapBowZ], true),
  );

  // Front cap (z = zList[last], outward +Z)
  const zFront = zList[zList.length - 1];
  const frontCenterY = (surface.archBottomY(zFront) + surface.shoulderY(zFront)) * 0.52;
  patches.push(
    buildCapPatch(
      fullLoopRings[fullLoopRings.length - 1],
      [0, frontCenterY, zFront + frontCapBowZ],
      false,
    ),
  );

  return patches;
}

/**
 * Builds the left sculpted flank wall (mirrored cleanly to right) along the open cockpit
 * and/or pickup cargo bed, matching the exact outer cross-section of the full-width sections.
 */
function buildCockpitFlankPair(
  zList: readonly number[],
  surface: BodySurfaceEvaluator,
): PatchData[] {
  const wallThickness = 0.085;
  const outerRings: Point3[][] = [];
  const topRailRings: Point3[][] = [];
  const innerWallRings: Point3[][] = [];
  const bottomRings: Point3[][] = [];
  const capLoops: Point3[][] = [];

  for (const z of zList) {
    const outerPts: Point3[] = [];
    for (const v of FLANK_V_LEVELS) {
      const [x, y] = surface.flankPoint(z, v);
      outerPts.push([x, y, z]);
    }

    const topOuter = outerPts[outerPts.length - 1];
    const botOuter = outerPts[0];
    const xInner = Math.max(0.2, topOuter[0] - wallThickness);
    const topInner: Point3 = [xInner, topOuter[1], z];
    const botInner: Point3 = [xInner, botOuter[1], z];

    outerRings.push(outerPts);
    topRailRings.push([topOuter, topInner]);
    innerWallRings.push([topInner, botInner]);
    bottomRings.push([botInner, botOuter]);
    capLoops.push([...outerPts, topInner, botInner]);
  }

  const leftPatches: PatchData[] = [
    buildLoftPatch(outerRings, false, zList),
    buildLoftPatch(topRailRings, false, zList),
    buildLoftPatch(innerWallRings, false, zList),
    buildLoftPatch(bottomRings, false, zList),
  ];

  // Rear & front end caps for left flank
  const zRear = zList[0];
  const [rxTop, ryTop] = surface.flankPoint(zRear, 1);
  const ryBot = surface.archBottomY(zRear);
  leftPatches.push(
    buildCapPatch(
      capLoops[0],
      [Math.max(0.24, rxTop - wallThickness * 0.5), (ryBot + ryTop) * 0.5, zRear],
      true,
    ),
  );

  const zFront = zList[zList.length - 1];
  const [fxTop, fyTop] = surface.flankPoint(zFront, 1);
  const fyBot = surface.archBottomY(zFront);
  leftPatches.push(
    buildCapPatch(
      capLoops[capLoops.length - 1],
      [Math.max(0.24, fxTop - wallThickness * 0.5), (fyBot + fyTop) * 0.5, zFront],
      false,
    ),
  );

  const rightPatches = leftPatches.map(mirrorPatchAcrossX);
  return [...leftPatches, ...rightPatches];
}

/**
 * Builds an axis-aligned closed lofted slab (used for recessed pickup bed floor).
 */
function buildClosedLoftSlab(
  zStations: readonly number[],
  halfWFn: (z: number) => number,
  bottomYFn: (z: number) => number,
  topYFn: (z: number) => number,
): PatchData[] {
  const topRings: Point3[][] = [];
  const leftRings: Point3[][] = [];
  const rightRings: Point3[][] = [];
  const botRings: Point3[][] = [];
  const loops: Point3[][] = [];

  for (const z of zStations) {
    const hw = halfWFn(z);
    const y0 = bottomYFn(z);
    const y1 = Math.max(y0 + 0.014, topYFn(z));
    const bl: Point3 = [hw, y0, z];
    const tl: Point3 = [hw, y1, z];
    const tr: Point3 = [-hw, y1, z];
    const br: Point3 = [-hw, y0, z];

    leftRings.push([bl, tl]);
    topRings.push([tl, tr]);
    rightRings.push([tr, br]);
    botRings.push([br, bl]);
    loops.push([bl, tl, tr, br]);
  }

  const z0 = zStations[0];
  const z1 = zStations[zStations.length - 1];
  return [
    buildLoftPatch(leftRings, false, zStations),
    buildLoftPatch(topRings, false, zStations),
    buildLoftPatch(rightRings, false, zStations),
    buildLoftPatch(botRings, false, zStations),
    buildCapPatch(loops[0], [0, (bottomYFn(z0) + topYFn(z0)) * 0.5, z0], true),
    buildCapPatch(
      loops[loops.length - 1],
      [0, (bottomYFn(z1) + topYFn(z1)) * 0.5, z1],
      false,
    ),
  ];
}

/**
 * Builds the contoured underbody floor pan sealing the full cockpit width between
 * front and rear wheel wells while stepping cleanly inboard around all 4 wheel pockets.
 */
function buildContouredFloorPanPatches(
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): PatchData[] {
  const zStart = Math.max(m.tailRearZ + 0.18, m.zRearAxle - m.archRadius * 0.85);
  const zEnd = Math.min(m.noseFrontZ - 0.18, m.zFrontAxle + m.archRadius * 0.85);
  const bottomYAt = (z: number): number => Math.max(m.gc + 0.008, surface.sillY(z) + 0.004);
  const topYAt = (z: number): number => Math.max(bottomYAt(z) + 0.04, m.cabinFloorY);

  const narrowHW = Math.max(0.24, m.innerWheelWellX);
  const midFlankBottomX = surface.flankPoint(0, 0)[0];
  const wideHW = Math.max(narrowHW, midFlankBottomX - 0.03);

  const wellClearZ = m.archRadius + 0.025;
  const rearWellFront = Math.max(zStart + 0.06, m.zRearAxle + wellClearZ);
  const frontWellBack = Math.min(zEnd - 0.06, m.zFrontAxle - wellClearZ);

  const patches: PatchData[] = [];

  // Continuous narrow center chassis tunnel from rear to front (always inboard of all 4 wheels)
  patches.push(
    ...buildClosedLoftSlab(
      [zStart, rearWellFront, frontWellBack, zEnd],
      () => narrowHW,
      bottomYAt,
      topYAt,
    ),
  );

  // Wide cabin floor wings sealing full width between rear & front wheel wells
  if (frontWellBack > rearWellFront + 0.14 && wideHW > narrowHW + 0.015) {
    patches.push(
      ...buildClosedLoftSlab(
        [rearWellFront, (rearWellFront + frontWellBack) * 0.5, frontWellBack],
        () => wideHW,
        bottomYAt,
        topYAt,
      ),
    );
  }

  return patches;
}

function buildLowerBodyGeometry(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): THREE.BufferGeometry {
  const allStations = buildLongitudinalStations(archetype, m);
  const patches: PatchData[] = [];

  // 1. Front full-width sculpted nose & engine bay (windshieldBaseZ -> noseFrontZ)
  const frontZ = sliceStations(allStations, m.windshieldBaseZ, m.noseFrontZ);
  patches.push(...buildFullWidthLoftSection(frontZ, surface, 0, 0.01));

  // 2. Rear full-width sculpted deck / trunk / tailgate
  const rearEndZ = archetype === 'pickup' ? m.tailRearZ + 0.11 : m.cabinRearZ;
  const rearZ = sliceStations(allStations, m.tailRearZ, rearEndZ);
  patches.push(...buildFullWidthLoftSection(rearZ, surface, -0.01, 0));

  // 3. Open cockpit (& pickup open bed) left + right sculpted flanks
  const flankZ = sliceStations(allStations, rearEndZ, m.windshieldBaseZ);
  patches.push(...buildCockpitFlankPair(flankZ, surface));

  // 4. Recessed pickup cargo bed floor strictly above rear wheel-arch clearance
  if (archetype === 'pickup' && m.cabinRearZ > rearEndZ + 0.12) {
    const bedZ = sliceStations(allStations, rearEndZ - 0.01, m.cabinRearZ + 0.01);
    const archTopY = m.wr + m.archRadius;
    const bedBottomY = Math.max(archTopY + 0.016, m.pickupBedFloorY - 0.022);
    const bedTopY = Math.min(m.beltY - 0.05, Math.max(bedBottomY + 0.022, m.pickupBedFloorY));
    patches.push(
      ...buildClosedLoftSlab(
        bedZ,
        (z) => Math.max(0.28, surface.shoulderHalfW(z) - 0.065),
        () => bedBottomY,
        () => bedTopY,
      ),
    );
  }

  // 5. Contoured underbody floor pan clearing all 4 wheel wells
  patches.push(...buildContouredFloorPanPatches(m, surface));

  return mergePatchesToGeometry(patches);
}

// ═══════════════════════════════════════════════════════════════════════════
// GEOMETRY 2: CURVED ARCH LIP FLARES & ROCKER SILL CLADDING
// ═══════════════════════════════════════════════════════════════════════════

function buildWheelArchFlarePatchSet(
  zAxle: number,
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): PatchData[] {
  const isRugged = archetype === 'suv' || archetype === 'pickup';
  const flare = m.profile.fenderFlare;
  const rInner = Math.max(m.wr + 0.024, m.archRadius - 0.002);
  const bandW = (isRugged ? 0.034 : 0.022) + flare * (isRugged ? 0.022 : 0.014);
  const rOuter = rInner + bandW;

  const lipProj = 0.007 + flare * 0.011;
  const maxCladdingX = m.halfW - 0.002;

  const numArcSteps = 14;
  // Build stations from rear lower sill up over semicircular arch down to front lower sill
  interface ArchStation {
    zIn: number;
    yIn: number;
    zOut: number;
    yOut: number;
    uMeter: number;
  }

  const stations: ArchStation[] = [];
  const sillBottom = Math.max(m.gc + 0.005, surface.sillY(zAxle - rOuter));
  const sillFrontBottom = Math.max(m.gc + 0.005, surface.sillY(zAxle + rOuter));

  // Rear lower apron start (strictly |z - zAxle| >= m.archRadius for zero wheel intrusion)
  const hasRearApron = sillBottom < m.wr - 0.018;
  if (hasRearApron) {
    const backInnerZ = zAxle - m.archRadius - 0.012;
    const backOuterZ = Math.max(m.tailRearZ + 0.04, backInnerZ - bandW * 0.85);
    stations.push({
      zIn: backInnerZ,
      yIn: sillBottom,
      zOut: backOuterZ,
      yOut: sillBottom,
      uMeter: 0,
    });
  }

  let accumU = hasRearApron ? Math.max(0.05, m.wr - sillBottom) : 0;
  for (let i = 0; i <= numArcSteps; i++) {
    const theta = Math.PI - (i / numArcSteps) * Math.PI;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const zIn = zAxle + rInner * c;
    const yIn = Math.max(m.gc + 0.005, m.wr + rInner * s);
    const zOut = clamp(zAxle + rOuter * c, m.tailRearZ + 0.03, m.noseFrontZ - 0.03);
    const yOut = Math.max(
      m.gc + 0.005,
      Math.min(surface.shoulderY(zOut) - 0.006, m.wr + rOuter * s),
    );
    if (i > 0) {
      accumU += ((rInner + rOuter) * 0.5 * Math.PI) / numArcSteps;
    }
    stations.push({ zIn, yIn, zOut, yOut, uMeter: accumU });
  }

  const hasFrontApron = sillFrontBottom < m.wr - 0.018;
  if (hasFrontApron) {
    const frontInnerZ = zAxle + m.archRadius + 0.012;
    const frontOuterZ = Math.min(m.noseFrontZ - 0.04, frontInnerZ + bandW * 0.85);
    stations.push({
      zIn: frontInnerZ,
      yIn: sillFrontBottom,
      zOut: frontOuterZ,
      yOut: sillFrontBottom,
      uMeter: accumU + Math.max(0.05, m.wr - sillFrontBottom),
    });
  }

  // Loft a 6-point rounded lip cross-section along the arch stations on the LEFT (+X) side
  // Winding check: station index increases roughly +Z (rear->front).
  // Cross-section order CCW when viewed from -Z:
  // inner-recess -> inner-lip-outer -> mid-outer-face -> outer-chamfer -> outer-tuck-in -> inner-back
  const outerRings: Point3[][] = [];
  const capLoops: Point3[][] = [];
  const uMeters = stations.map((st) => st.uMeter);

  for (const st of stations) {
    const bodyXIn = surface.flankOuterXAtY(st.zIn, st.yIn);
    const bodyXOut = surface.flankOuterXAtY(st.zOut, st.yOut);
    const xBase = Math.max(bodyXIn, bodyXOut);
    const xProud = Math.min(maxCladdingX, xBase + lipProj);
    const xTuck = Math.max(0.2, Math.min(bodyXIn, bodyXOut) - 0.018);

    const zMid = (st.zIn + st.zOut) * 0.5;
    const yMid = (st.yIn + st.yOut) * 0.5;

    const p0: Point3 = [xTuck, st.yIn, st.zIn];
    const p1: Point3 = [xProud - 0.003, st.yIn, st.zIn];
    const p2: Point3 = [xProud, yMid, zMid];
    const p3: Point3 = [xProud - 0.003, st.yOut, st.zOut];
    const p4: Point3 = [xTuck, st.yOut, st.zOut];

    // Check normal orientation!
    // At arch apex (theta = PI/2), station moves +Z.
    // p0->p1 goes +X (normal = (1,0,0) x (0,0,1) = (0,-1,0) downward toward wheel: OUTWARD!).
    // p1->p2->p3 goes +Y (normal = (0,1,0) x (0,0,1) = (+1,0,0) outboard +X: OUTWARD!).
    // p3->p4 goes -X (normal = (-1,0,0) x (0,0,1) = (0,+1,0) upward above flare: OUTWARD!).
    // p4->p0 goes -Y (normal = (0,-1,0) x (0,0,1) = (-1,0,0) inboard tucked inside fender: OUTWARD!).
    outerRings.push([p0, p1, p2, p3, p4]);
    capLoops.push([p0, p1, p2, p3, p4]);
  }

  const leftPatches: PatchData[] = [buildLoftPatch(outerRings, true, uMeters)];

  // Close rear and front bottom ends of the arch lip
  const firstLoop = capLoops[0];
  const lastLoop = capLoops[capLoops.length - 1];
  const avgPt = (pts: readonly Point3[]): Point3 => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of pts) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    return [sx / pts.length, sy / pts.length, sz / pts.length];
  };
  leftPatches.push(buildCapPatch(firstLoop, avgPt(firstLoop), true));
  leftPatches.push(buildCapPatch(lastLoop, avgPt(lastLoop), false));

  return leftPatches;
}

function buildRockerSkirtLeftPatches(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): PatchData[] {
  const isRugged = archetype === 'suv' || archetype === 'pickup';
  const flare = m.profile.fenderFlare;
  const skirtStartZ = m.zRearAxle + m.archRadius + 0.014;
  const skirtEndZ = m.zFrontAxle - m.archRadius - 0.014;
  if (skirtEndZ <= skirtStartZ + 0.1) return [];

  const numSteps = 7;
  const zList: number[] = [];
  for (let i = 0; i <= numSteps; i++) {
    zList.push(lerp(skirtStartZ, skirtEndZ, i / numSteps));
  }

  const skirtH = (isRugged ? 0.062 : 0.044) + flare * 0.014;
  const skirtProj = 0.005 + flare * 0.007;
  const maxSkirtX = m.halfW - 0.003;

  const rings: Point3[][] = [];
  for (const z of zList) {
    const yBot = Math.max(m.gc + 0.004, surface.sillY(z) - 0.002);
    const yMid = yBot + skirtH * 0.52;
    const yTop = yBot + skirtH;

    const xBot = surface.flankOuterXAtY(z, yBot);
    const xTop = surface.flankOuterXAtY(z, yTop);
    const xTuck = Math.max(0.2, Math.min(xBot, xTop) - 0.022);
    const xOutBot = Math.min(maxSkirtX, xBot + skirtProj);
    const xOutMid = Math.min(maxSkirtX, Math.max(xBot, xTop) + skirtProj + 0.002);
    const xOutTop = Math.min(maxSkirtX, xTop + skirtProj * 0.6);

    rings.push([
      [xTuck, yBot, z],
      [xOutBot, yBot, z],
      [xOutMid, yMid, z],
      [xOutTop, yTop, z],
      [xTuck, yTop, z],
    ]);
  }

  const avgPt = (pts: readonly Point3[]): Point3 => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const p of pts) {
      sx += p[0];
      sy += p[1];
      sz += p[2];
    }
    return [sx / pts.length, sy / pts.length, sz / pts.length];
  };

  return [
    buildLoftPatch(rings, true, zList),
    buildCapPatch(rings[0], avgPt(rings[0]), true),
    buildCapPatch(rings[rings.length - 1], avgPt(rings[rings.length - 1]), false),
  ];
}

function buildFenderCladdingGeometry(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): THREE.BufferGeometry {
  const leftPatches: PatchData[] = [
    ...buildWheelArchFlarePatchSet(m.zRearAxle, archetype, m, surface),
    ...buildWheelArchFlarePatchSet(m.zFrontAxle, archetype, m, surface),
    ...buildRockerSkirtLeftPatches(archetype, m, surface),
  ];
  const rightPatches = leftPatches.map(mirrorPatchAcrossX);
  return mergePatchesToGeometry([...leftPatches, ...rightPatches]);
}

// ═══════════════════════════════════════════════════════════════════════════
// GEOMETRY 3: COMPOUND-CURVED LOFTED GREENHOUSE CANOPY
// ═══════════════════════════════════════════════════════════════════════════

function buildUpperCabinGeometry(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): THREE.BufferGeometry {
  const baseY = m.beltY - 0.012;
  const crownLift = getRoofCrownLift(archetype);
  const maxAllowedRoofTop = m.H * m.profile.roofHeightRatio - 0.002;
  const railTopY = Math.min(m.roofY, maxAllowedRoofTop - crownLift);
  const greenhouseH = Math.max(0.2, railTopY - baseY);

  // 16 longitudinal stations spanning rear window -> roof canopy -> raked windshield
  const rawZ: number[] = [];
  const pushSpan = (z0: number, z1: number, count: number, includeStart: boolean): void => {
    const startIdx = includeStart ? 0 : 1;
    for (let i = startIdx; i <= count; i++) {
      rawZ.push(lerp(z0, z1, i / count));
    }
  };

  pushSpan(m.cabinRearZ, m.roofRearZ, 5, true);
  pushSpan(m.roofRearZ, m.roofFrontZ, 5, false);
  pushSpan(m.roofFrontZ, m.windshieldBaseZ, 5, false);

  const canopyRings: Point3[][] = [];
  const bottomRings: Point3[][] = [];
  const capLoops: Point3[][] = [];

  const maxCabinBaseHalfW = Math.min(m.cabinW * 0.5, m.halfBodyW * 0.92);
  const sideV = [0, 0.34, 0.68, 0.92, 1.0] as const;
  const roofU = [-0.66, -0.33, 0, 0.33, 0.66] as const;

  const cabinMidZ = (m.cabinRearZ + m.windshieldBaseZ) * 0.5;
  const cabinHalfSpan = Math.max(0.3, (m.windshieldBaseZ - m.cabinRearZ) * 0.5);

  for (const z of rawZ) {
    // Evaluate longitudinal greenhouse height envelope hFrac in [0.06, 1.0]
    let hFrac: number;
    let roofArchBonus = 0;
    let windshieldBowZ = 0;

    if (z < m.roofRearZ) {
      const u = clamp((z - m.cabinRearZ) / Math.max(0.06, m.roofRearZ - m.cabinRearZ), 0, 1);
      if (archetype === 'coupe') {
        // Sweeping convex fastback roofline
        hFrac = 0.08 + 0.92 * Math.pow(Math.sin(u * Math.PI * 0.5), 0.78);
      } else if (archetype === 'pickup') {
        // Crisp upright crew-cab back glass with rounded upper header
        hFrac = 0.08 + 0.92 * Math.pow(u, 0.35);
      } else if (archetype === 'suv') {
        hFrac = 0.08 + 0.92 * Math.pow(u, 0.55);
      } else {
        hFrac = 0.08 + 0.92 * Math.pow(u, 0.74);
      }
    } else if (z <= m.roofFrontZ) {
      const u = clamp((z - m.roofRearZ) / Math.max(0.15, m.roofFrontZ - m.roofRearZ), 0, 1);
      hFrac = 1.0;
      roofArchBonus = crownLift * 0.42 * Math.sin(u * Math.PI);
    } else {
      const u = clamp(
        (m.windshieldBaseZ - z) / Math.max(0.08, m.windshieldBaseZ - m.roofFrontZ),
        0,
        1,
      );
      // Curved raked windshield rising smoothly into rounded front roof header
      hFrac = 0.08 + 0.92 * Math.pow(u, 0.82);
      windshieldBowZ = 0.022 * Math.sin(u * Math.PI);
    }

    // Plan-view greenhouse narrowing toward front windshield cowl & rear C/D pillar
    const zRel = clamp((z - cabinMidZ) / cabinHalfSpan, -1, 1);
    const planNarrow = 1 - 0.065 * zRel * zRel;
    const baseHalfW = Math.min(
      surface.shoulderHalfW(z) * 0.99,
      maxCabinBaseHalfW * planNarrow,
    );

    const localTopY = Math.min(
      maxAllowedRoofTop - crownLift * 0.58,
      baseY + greenhouseH * hFrac + roofArchBonus,
    );
    const localH = Math.max(0.016, localTopY - baseY);
    const localCrown = crownLift * 0.58 * clamp((hFrac - 0.08) / 0.92, 0, 1);

    // Build cross-section: left side glass -> rounded left rail -> crowned roof -> right rail -> right glass
    const leftPts: Point3[] = [];
    for (const v of sideV) {
      // Smooth tumblehome taper + gentle convex automotive side-glass curvature
      const tumble = m.tumblehomeFactor * Math.pow(v, 1.05) * hFrac;
      const railRound = v > 0.85 ? 0.045 * Math.pow((v - 0.85) / 0.15, 1.8) : 0;
      const glassConvex = 0.014 * Math.sin(v * Math.PI) * hFrac;
      const x = Math.max(0.12, baseHalfW * (1 - tumble - railRound) + glassConvex);
      const y = baseY + localH * v;
      leftPts.push([x, y, z]);
    }

    const railX = leftPts[leftPts.length - 1][0];
    const roofPts: Point3[] = [];
    for (const u of roofU) {
      const x = -u * railX; // traverses +X -> 0 -> -X
      const bow = Math.cos(u * Math.PI * 0.5);
      const y = Math.min(maxAllowedRoofTop, localTopY + localCrown * Math.pow(bow, 1.3));
      const zCurved = Math.min(m.noseFrontZ - 0.05, z + windshieldBowZ * bow);
      roofPts.push([x, y, zCurved]);
    }

    const rightPts: Point3[] = [];
    for (let k = sideV.length - 1; k >= 0; k--) {
      const lp = leftPts[k];
      rightPts.push([-lp[0], lp[1], lp[2]]);
    }

    const canopyStrip = [...leftPts, ...roofPts, ...rightPts];
    canopyRings.push(canopyStrip);

    const bRight = rightPts[rightPts.length - 1];
    const bLeft = leftPts[0];
    const bCenter: Point3 = [0, baseY, z];
    bottomRings.push([bRight, bCenter, bLeft]);
    capLoops.push([...canopyStrip, bCenter]);
  }

  const patches: PatchData[] = [
    buildLoftPatch(canopyRings, false, rawZ),
    buildLoftPatch(bottomRings, false, rawZ),
    buildCapPatch(capLoops[0], [0, baseY + greenhouseH * 0.04, m.cabinRearZ], true),
    buildCapPatch(
      capLoops[capLoops.length - 1],
      [0, baseY + greenhouseH * 0.04, m.windshieldBaseZ],
      false,
    ),
  ];

  return mergePatchesToGeometry(patches);
}

// ═══════════════════════════════════════════════════════════════════════════
// GEOMETRY 4: CURVED CROWNED CLICKABLE HOOD SKIN
// ═══════════════════════════════════════════════════════════════════════════

function buildHoodPanelGeometry(
  archetype: BodyArchetype,
  m: LoftedCarMetrics,
  surface: BodySurfaceEvaluator,
): THREE.BufferGeometry {
  const zRear = m.windshieldBaseZ + 0.022;
  const zFront = Math.max(zRear + 0.2, m.hoodFrontZ);
  const numZ = 9;
  const zList: number[] = [];
  for (let i = 0; i < numZ; i++) {
    zList.push(lerp(zRear, zFront, i / (numZ - 1)));
  }

  const uSamples = [-1, -0.78, -0.5, -0.24, 0, 0.24, 0.5, 0.78, 1] as const;
  const extraCreaseAmp =
    archetype === 'coupe' ? 0.005 : archetype === 'suv' || archetype === 'pickup' ? 0.004 : 0.003;

  const topRings: Point3[][] = [];
  const botRings: Point3[][] = [];
  const leftEdgeRings: Point3[][] = [];
  const rightEdgeRings: Point3[][] = [];
  const capLoops: Point3[][] = [];

  for (let zi = 0; zi < zList.length; zi++) {
    const z = zList[zi];
    const zFrac = zi / (zList.length - 1);
    const zEnv = Math.sin(zFrac * Math.PI);
    const hoodHalfW = Math.max(0.18, surface.shoulderHalfW(z) * 0.935);

    const topPts: Point3[] = [];
    const botPts: Point3[] = [];

    for (const u of uSamples) {
      const x = -u * hoodHalfW; // traverses +X -> 0 -> -X for outward +Y top normal
      const baseDeckY = surface.deckSurfaceY(x, z);
      const ridge = extraCreaseAmp * zEnv * Math.exp(-Math.pow((Math.abs(u) - 0.36) / 0.16, 2));
      const yTop = Math.min(m.H * m.profile.roofHeightRatio - 0.01, baseDeckY + HOOD_LIFT_TOP_M + ridge);
      const yBot = Math.max(surface.archBottomY(z) + 0.025, yTop - HOOD_THICKNESS_M);

      topPts.push([x, yTop, z]);
      botPts.push([x, yBot, z]);
    }

    const botReversed = [...botPts].reverse(); // traverses -X -> +X for outward -Y bottom normal
    topRings.push(topPts);
    botRings.push(botReversed);

    // Left (+X) shut-line edge: bottom-left -> top-left
    leftEdgeRings.push([botPts[0], topPts[0]]);
    // Right (-X) shut-line edge: top-right -> bottom-right
    rightEdgeRings.push([topPts[topPts.length - 1], botPts[botPts.length - 1]]);

    // Full CCW perimeter for rear & front caps
    capLoops.push([...topPts, ...botReversed]);
  }

  const rearCenterY = surface.deckSurfaceY(0, zRear) + HOOD_LIFT_TOP_M * 0.5;
  const frontCenterY = surface.deckSurfaceY(0, zFront) + HOOD_LIFT_TOP_M * 0.5;

  const patches: PatchData[] = [
    buildLoftPatch(topRings, false, zList),
    buildLoftPatch(botRings, false, zList),
    buildLoftPatch(leftEdgeRings, false, zList),
    buildLoftPatch(rightEdgeRings, false, zList),
    buildCapPatch(capLoops[0], [0, rearCenterY, zRear], true),
    buildCapPatch(capLoops[capLoops.length - 1], [0, frontCenterY, zFront], false),
  ];

  return mergePatchesToGeometry(patches);
}

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC BUILD & DISPOSAL API
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Pure Three.js (Node / Vitest safe) 3D multi-station automotive surface lofting builder.
 * Produces compound-curved, UV-mapped, outward-normal verified geometries for all 5
 * archetypes modulated by optional custom `BodyProfileParams`.
 */
export function buildLoftedCarGeometries(
  archetype: BodyArchetype,
  dimensions: VehicleDimensions,
  customProfile?: Partial<BodyProfileParams>,
): LoftedCarGeometries {
  const metrics = computeLoftedCarMetrics(archetype, dimensions, customProfile);
  const surface = createBodySurfaceEvaluator(archetype, metrics);

  const lowerBodyGeo = buildLowerBodyGeometry(archetype, metrics, surface);
  const fenderCladdingGeo = buildFenderCladdingGeometry(archetype, metrics, surface);
  const upperCabinGeo = buildUpperCabinGeometry(archetype, metrics, surface);
  const hoodPanelGeo = buildHoodPanelGeometry(archetype, metrics, surface);

  return {
    lowerBodyGeo,
    fenderCladdingGeo,
    upperCabinGeo,
    hoodPanelGeo,
  };
}

/**
 * Cleanly disposes all BufferGeometries in a lofted car geometry bundle.
 */
export function disposeLoftedCarGeometries(bundle: LoftedCarGeometries): void {
  bundle.lowerBodyGeo.dispose();
  bundle.fenderCladdingGeo.dispose();
  bundle.upperCabinGeo.dispose();
  bundle.hoodPanelGeo.dispose();
}
