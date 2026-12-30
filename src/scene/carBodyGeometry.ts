import * as THREE from 'three';
import type { BodyArchetype, VehicleDimensions } from '../types/vehicle';
import { ARCHETYPE_PROPORTIONS } from './partColors';

export interface SculptedBodyGeometries {
  lowerBodyGeo: THREE.BufferGeometry;
  fenderArchTrimGeo: THREE.BufferGeometry;
  upperCabinGeo: THREE.BufferGeometry;
}

export interface SculptedCarMetrics {
  L: number;
  W: number;
  H: number;
  halfL: number;
  halfW: number;
  gc: number;
  wr: number;
  wheelWidth: number;
  wheelTrackX: number;
  innerWheelWellX: number;
  zFrontAxle: number;
  zRearAxle: number;
  archRadius: number;
  archInnerRadius: number;
  archHalfSpan: number;
  bodyW: number;
  halfBodyW: number;
  cabinW: number;
  roofW: number;
  tumblehomeFactor: number;
  beltY: number;
  hoodY: number;
  hoodFrontY: number;
  roofY: number;
  greenhouseH: number;
  lowerBodyH: number;
  lowerCenterY: number;
  windshieldBaseZ: number;
  roofFrontZ: number;
  roofRearZ: number;
  cabinRearZ: number;
  noseFrontZ: number;
  tailRearZ: number;
  hoodFrontZ: number;
  hoodLength: number;
  hoodCenterZ: number;
  hoodSlopeX: number;
  pickupBedFloorY: number;
  cabinFloorY: number;
}

const LOWER_BEVEL_THICKNESS = 0.055;
const LOWER_BEVEL_SIZE = 0.045;
const LOWER_BEVEL_SEGMENTS = 4;

const UPPER_BEVEL_THICKNESS = 0.042;
const UPPER_BEVEL_SIZE = 0.032;
const UPPER_BEVEL_SEGMENTS = 4;

const ARCH_CLEARANCE_M = 0.075;
const CURVE_SEGMENTS = 24;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getTumblehomeFactor(archetype: BodyArchetype): number {
  switch (archetype) {
    case 'coupe':
      return 0.14;
    case 'sedan':
      return 0.11;
    case 'hatchback':
      return 0.1;
    case 'suv':
      return 0.08;
    case 'pickup':
      return 0.07;
  }
}

/**
 * Computes consistent physical metrics shared between the sculpted extruded body
 * shells and all 38 interactive part assemblies in ProceduralCar.
 */
export function computeSculptedCarMetrics(
  archetype: BodyArchetype,
  dimensions: VehicleDimensions,
): SculptedCarMetrics {
  const props = ARCHETYPE_PROPORTIONS[archetype];
  const L = dimensions.lengthM;
  const W = dimensions.widthM;
  const H = dimensions.heightM;
  const halfL = L / 2;
  const halfW = W / 2;
  const gc = Math.max(0.06, dimensions.groundClearanceM);
  const wr = dimensions.wheelRadiusM;

  const bodyW = W * 0.92;
  const halfBodyW = bodyW / 2;

  const wheelWidth = Math.min(0.27, W * 0.145);
  // Align outer tire sidewall flush under the sculpted fender arch flare while staying <= halfW
  const wheelTrackX = Math.min(
    halfW - wheelWidth * 0.5 - 0.004,
    halfBodyW + 0.014 - wheelWidth * 0.5,
  );
  const innerWheelWellX = Math.max(0.25, wheelTrackX - wheelWidth * 0.5 - 0.025);

  const halfWB = Math.min(dimensions.wheelbaseM / 2, halfL * 0.68);
  const zFrontAxle = halfWB;
  const zRearAxle = -halfWB;

  const maxSafeArchR = Math.min(
    halfL - Math.abs(zFrontAxle) - LOWER_BEVEL_SIZE - 0.07,
    halfWB - 0.22,
  );
  const archRadius = Math.min(wr + ARCH_CLEARANCE_M, Math.max(wr + 0.03, maxSafeArchR));
  const archInnerRadius = Math.max(wr + 0.018, archRadius - LOWER_BEVEL_SIZE);

  const sillY2D = Math.max(LOWER_BEVEL_SIZE + 0.008, gc + LOWER_BEVEL_SIZE);
  const sillDeltaY = clamp((wr - sillY2D) / archRadius, -0.4, 0.85);
  const archHalfSpan = archRadius * Math.cos(Math.asin(sillDeltaY));

  // Ensure lower body beltline & hood safely clear the semicircular wheel-arch cutouts
  const archTopY = wr + archRadius;
  const minSafeBeltY = archTopY + LOWER_BEVEL_SIZE + 0.045;
  const rawBeltY = gc + (H - gc) * props.beltRatio;
  const roofY = Math.max(minSafeBeltY + 0.26, H - 0.036);
  const beltY = Math.min(roofY - 0.24, Math.max(rawBeltY, minSafeBeltY));

  const minSafeHoodY = archTopY + LOWER_BEVEL_SIZE + 0.022;
  const hoodY = Math.max(minSafeHoodY, beltY - props.hoodDropM);
  const hoodFrontDrop =
    archetype === 'coupe'
      ? 0.085
      : archetype === 'sedan' || archetype === 'hatchback'
        ? 0.068
        : 0.042;
  const hoodFrontY = Math.max(archTopY + 0.005, hoodY - hoodFrontDrop);

  const greenhouseH = Math.max(0.24, roofY - beltY);
  const lowerBodyH = Math.max(0.28, beltY - gc);
  const lowerCenterY = gc + lowerBodyH / 2;

  const windshieldBaseZ = halfL * props.windshieldBaseZRatio;
  const roofFrontZ = halfL * props.roofFrontZRatio;
  const roofRearZ = halfL * props.roofRearZRatio;
  const cabinRearZ = halfL * props.cabinRearZRatio;

  const cabinW = W * props.cabinWidthRatio;
  const tumblehomeFactor = getTumblehomeFactor(archetype);
  const roofW = cabinW * (1 - tumblehomeFactor);

  // Outer world Z bounds of the beveled lower body (strictly inside +/- halfL)
  const noseFrontZ = halfL - 0.032;
  const tailRearZ = -halfL + 0.032;
  const hoodFrontZ = noseFrontZ - (archetype === 'pickup' || archetype === 'suv' ? 0.14 : 0.18);
  const hoodLength = Math.max(0.45, hoodFrontZ - windshieldBaseZ);
  const hoodCenterZ = (hoodFrontZ + windshieldBaseZ) / 2;
  const hoodSlopeX = Math.atan2(hoodY - hoodFrontY, hoodLength);

  const cabinFloorY = gc + 0.08;
  const pickupBedFloorY = Math.min(
    beltY - 0.12,
    Math.max(archInnerRadius + wr + 0.025, gc + 0.24),
  );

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
  };
}

/**
 * Pure BufferGeometry merger (non-indexed positions + recomputed outward vertex normals).
 * Disposes all source geometries after merging.
 */
function mergeGeometries(sources: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed: THREE.BufferGeometry[] = [];
  let totalVertices = 0;

  for (const src of sources) {
    const geom = src.index ? src.toNonIndexed() : src;
    const pos = geom.getAttribute('position');
    if (pos && pos.count > 0) {
      nonIndexed.push(geom);
      totalVertices += pos.count;
    } else if (geom !== src) {
      geom.dispose();
    }
  }

  const positions = new Float32Array(totalVertices * 3);
  let offset = 0;

  for (const geom of nonIndexed) {
    const pos = geom.getAttribute('position');
    const arr = pos.array as Float32Array;
    positions.set(arr, offset);
    offset += pos.count * 3;
  }

  for (const geom of nonIndexed) {
    if (!sources.includes(geom)) {
      geom.dispose();
    }
  }
  for (const src of sources) {
    src.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Extrudes a 2D side-profile Shape (u = +Z front, v = +Y up) along X,
 * centered at `centerX`, and computes world-oriented outward normals.
 */
function extrudeSideProfile(
  shape: THREE.Shape,
  options: THREE.ExtrudeGeometryOptions,
  centerX: number,
): THREE.BufferGeometry {
  const depth = options.depth ?? 0.1;
  const geo = new THREE.ExtrudeGeometry(shape, options);
  // Center extrusion symmetrically on z_local = 0, then rotate (+x_local -> +Z, +y_local -> +Y, -z_local -> +X)
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  if (centerX !== 0) {
    geo.translate(centerX, 0, 0);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the 2D side-profile contour (CCW in Z-Y plane, +Z front, +Y up)
 * with smooth aerodynamic nose, archetype-specific beltline/rear deck, and
 * real semicircular front & rear wheel-arch cutouts via `absarc`.
 */
function createOuterLowerBodyShape(
  archetype: BodyArchetype,
  m: SculptedCarMetrics,
): THREE.Shape {
  const b = LOWER_BEVEL_SIZE;
  const sillY = Math.max(b + 0.008, m.gc + b);
  const sinBeta = clamp((m.wr - sillY) / m.archRadius, -0.4, 0.85);
  const beta = Math.asin(sinBeta);
  const archSpan = m.archRadius * Math.cos(beta);

  const zFront = m.noseFrontZ - b;
  const zRear = m.tailRearZ + b;
  const zFrontChin = Math.max(m.zFrontAxle + archSpan + 0.05, zFront - 0.06);
  const zRearBottom = Math.min(m.zRearAxle - archSpan - 0.05, zRear + 0.06);

  const beltFrontY = m.beltY - b;
  const beltRearY = beltFrontY + (archetype === 'coupe' || archetype === 'hatchback' ? 0.02 : 0.01);
  const hoodRearY = m.hoodY - b;
  const hoodFrontY = Math.max(
    m.wr + m.archRadius + 0.018,
    m.hoodFrontY - b,
  );
  const hoodShoulderZ = Math.max(
    m.zFrontAxle + m.archRadius * 0.72,
    Math.min(zFront - 0.1, m.hoodFrontZ),
  );
  const noseMidY = sillY + (hoodFrontY - sillY) * (archetype === 'coupe' ? 0.56 : 0.64);
  const approachLift = archetype === 'suv' || archetype === 'pickup' ? 0.045 : 0.024;
  const departureLift = archetype === 'suv' || archetype === 'pickup' ? 0.05 : 0.026;

  const shape = new THREE.Shape();

  // 1. Rear lower departure corner -> rear wheel arch (clockwise sweep up & over rear wheel)
  shape.moveTo(zRearBottom, sillY + departureLift);
  shape.lineTo(Math.min(zRearBottom + 0.04, m.zRearAxle - archSpan - 0.02), sillY);
  shape.absarc(m.zRearAxle, m.wr, m.archRadius, Math.PI + beta, -beta, true);

  // 2. Continuous center rocker sill -> front wheel arch (absarc joins cleanly along sillY)
  shape.absarc(m.zFrontAxle, m.wr, m.archRadius, Math.PI + beta, -beta, true);

  // 3. Front overhang chin -> sloped front bumper & nose fascia up to hood leading edge
  shape.lineTo(zFrontChin, sillY + approachLift);
  if (archetype === 'suv' || archetype === 'pickup') {
    // Upright bold grille fascia curving cleanly into a commanding flat hood
    shape.quadraticCurveTo(zFront, sillY + approachLift + 0.04, zFront, noseMidY);
    shape.quadraticCurveTo(zFront, hoodFrontY, hoodShoulderZ, hoodFrontY);
  } else if (archetype === 'coupe') {
    // Low aggressive aerodynamic nose tapering into a long raked hood
    shape.quadraticCurveTo(zFront + 0.004, sillY + 0.08, zFront - 0.01, noseMidY);
    shape.quadraticCurveTo(zFront - 0.03, hoodFrontY - 0.02, hoodShoulderZ, hoodFrontY);
  } else {
    // Smooth sculpted sedan / hatchback front nose contour
    shape.quadraticCurveTo(zFront, sillY + 0.07, zFront - 0.006, noseMidY);
    shape.quadraticCurveTo(zFront - 0.015, hoodFrontY - 0.01, hoodShoulderZ, hoodFrontY);
  }

  // 4. Hood contour rising smoothly to windshield cowl
  const hoodMidZ = (hoodShoulderZ + m.windshieldBaseZ) / 2;
  const hoodMidY = Math.max(
    m.wr + m.archRadius + 0.028,
    (hoodFrontY + hoodRearY) / 2 + 0.014,
  );
  shape.quadraticCurveTo(hoodMidZ, hoodMidY, m.windshieldBaseZ, beltFrontY);

  // 5. Continuous sculpted beltline & archetype-distinct rear deck / hatch / pickup bed profile
  if (archetype === 'sedan') {
    // Classic 3-box sedan: clean beltline -> subtle trunk step -> crisp rear decklid lip
    shape.lineTo(m.cabinRearZ, beltRearY);
    const trunkLipZ = Math.min(m.cabinRearZ - 0.14, zRear + 0.11);
    const trunkLipY = Math.max(m.wr + m.archRadius + 0.024, beltRearY - 0.035);
    shape.quadraticCurveTo(
      (m.cabinRearZ + trunkLipZ) / 2,
      beltRearY - 0.01,
      trunkLipZ,
      trunkLipY,
    );
    shape.quadraticCurveTo(zRear, trunkLipY - 0.02, zRear, sillY + (trunkLipY - sillY) * 0.48);
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
  } else if (archetype === 'coupe') {
    // Muscular rising rear haunch over rear wheel arch into short fastback ducktail deck
    const haunchZ = (m.windshieldBaseZ + m.cabinRearZ) * 0.55;
    shape.quadraticCurveTo(haunchZ, beltFrontY + 0.018, m.cabinRearZ, beltRearY + 0.012);
    const tailDeckZ = Math.min(m.cabinRearZ - 0.12, zRear + 0.1);
    const tailDeckY = Math.max(m.wr + m.archRadius + 0.026, beltRearY - 0.012);
    shape.quadraticCurveTo(
      (m.cabinRearZ + tailDeckZ) / 2,
      beltRearY + 0.008,
      tailDeckZ,
      tailDeckY,
    );
    shape.quadraticCurveTo(zRear, tailDeckY - 0.04, zRear + 0.01, sillY + (tailDeckY - sillY) * 0.44);
    shape.quadraticCurveTo(zRear + 0.015, sillY + departureLift, zRearBottom, sillY + departureLift);
  } else if (archetype === 'hatchback') {
    // Sporty dynamic wedge beltline ending in a compact vertical-sloped hatch tail
    const rearShoulderZ = Math.max(zRear + 0.09, m.cabinRearZ);
    shape.lineTo(rearShoulderZ, beltRearY);
    shape.quadraticCurveTo(
      zRear,
      beltRearY - 0.03,
      zRear,
      sillY + (beltRearY - sillY) * 0.42,
    );
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
  } else if (archetype === 'pickup') {
    // Continuous high beltline across crew cab and sculpted rear pickup bed sides to upright tailgate
    const tailgateTopZ = zRear + 0.06;
    shape.lineTo(m.cabinRearZ, beltRearY);
    shape.lineTo(tailgateTopZ, beltRearY - 0.008);
    shape.quadraticCurveTo(zRear, beltRearY - 0.025, zRear, sillY + (beltRearY - sillY) * 0.45);
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
  } else {
    // SUV: commanding horizontal shoulder line all the way to crisp rear tailgate corner
    const rearCornerZ = Math.max(zRear + 0.08, m.cabinRearZ + 0.04);
    shape.lineTo(rearCornerZ, beltRearY);
    shape.quadraticCurveTo(zRear, beltRearY - 0.025, zRear, sillY + (beltRearY - sillY) * 0.42);
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
  }

  shape.closePath();
  return shape;
}

/**
 * Builds the center sculpted front nose / engine-bay core connecting left & right
 * flanks seamlessly ahead of the cockpit firewall, while matching the inner rolled
 * wheel-arch radius so tires never intersect.
 */
function createFrontCenterCoreShape(
  archetype: BodyArchetype,
  m: SculptedCarMetrics,
): THREE.Shape {
  const sillY = m.gc + 0.004;
  const r = m.archInnerRadius;
  const sinBeta = clamp((m.wr - sillY) / r, -0.4, 0.85);
  const beta = Math.asin(sinBeta);
  const archSpan = r * Math.cos(beta);

  const zFront = m.noseFrontZ - 0.002;
  const zFrontChin = Math.max(m.zFrontAxle + archSpan + 0.04, zFront - 0.08);
  const firewallZ = Math.min(m.windshieldBaseZ - 0.02, m.zFrontAxle - archSpan - 0.02);

  const hoodRearY = m.hoodY - 0.008;
  const hoodFrontY = Math.max(m.wr + r + 0.024, m.hoodFrontY - 0.008);
  const hoodShoulderZ = Math.max(
    m.zFrontAxle + r * 0.72,
    Math.min(zFront - 0.1, m.hoodFrontZ),
  );
  const noseMidY = sillY + (hoodFrontY - sillY) * (archetype === 'coupe' ? 0.56 : 0.64);
  const approachLift = archetype === 'suv' || archetype === 'pickup' ? 0.045 : 0.024;

  const shape = new THREE.Shape();
  shape.moveTo(firewallZ, sillY);
  shape.lineTo(Math.min(firewallZ + 0.02, m.zFrontAxle - archSpan - 0.015), sillY);
  shape.absarc(m.zFrontAxle, m.wr, r, Math.PI + beta, -beta, true);
  shape.lineTo(zFrontChin, sillY + approachLift);

  if (archetype === 'suv' || archetype === 'pickup') {
    shape.quadraticCurveTo(zFront, sillY + approachLift + 0.04, zFront, noseMidY);
    shape.quadraticCurveTo(zFront, hoodFrontY, hoodShoulderZ, hoodFrontY);
  } else if (archetype === 'coupe') {
    shape.quadraticCurveTo(zFront + 0.004, sillY + 0.08, zFront - 0.01, noseMidY);
    shape.quadraticCurveTo(zFront - 0.03, hoodFrontY - 0.02, hoodShoulderZ, hoodFrontY);
  } else {
    shape.quadraticCurveTo(zFront, sillY + 0.07, zFront - 0.006, noseMidY);
    shape.quadraticCurveTo(zFront - 0.015, hoodFrontY - 0.01, hoodShoulderZ, hoodFrontY);
  }

  const hoodMidZ = (hoodShoulderZ + firewallZ) / 2;
  const hoodMidY = Math.max(
    m.wr + r + 0.028,
    (hoodFrontY + hoodRearY) / 2 + 0.012,
  );
  shape.quadraticCurveTo(hoodMidZ, hoodMidY, firewallZ, hoodRearY);
  shape.closePath();
  return shape;
}

/**
 * Builds the center sculpted rear deck / trunk / pickup bed core behind the open
 * cockpit tub, cleanly matching the inner rolled rear wheel-arch clearance.
 */
function createRearCenterCoreShape(
  archetype: BodyArchetype,
  m: SculptedCarMetrics,
): THREE.Shape {
  const sillY = m.gc + 0.004;
  const r = m.archInnerRadius;
  const sinBeta = clamp((m.wr - sillY) / r, -0.4, 0.85);
  const beta = Math.asin(sinBeta);
  const archSpan = r * Math.cos(beta);

  const zRear = m.tailRearZ + 0.002;
  const zRearBottom = Math.min(m.zRearAxle - archSpan - 0.04, zRear + 0.08);
  const departureLift = archetype === 'suv' || archetype === 'pickup' ? 0.05 : 0.026;

  const deckFrontZ = m.cabinRearZ;
  const rearArchBackZ = m.zRearAxle - archSpan;
  const rearArchFrontZ = m.zRearAxle + archSpan;

  const beltRearY = m.beltY - 0.006;
  const shape = new THREE.Shape();

  if (archetype === 'pickup') {
    // Open recessed pickup cargo bed floor + upright rear tailgate wall
    const bedFloorY = Math.max(m.wr + r + 0.018, m.pickupBedFloorY);
    const tailgateInnerZ = zRear + 0.095;

    shape.moveTo(zRearBottom, sillY + departureLift);
    shape.lineTo(Math.min(zRearBottom + 0.04, rearArchBackZ - 0.02), sillY);
    shape.absarc(m.zRearAxle, m.wr, r, Math.PI + beta, -beta, true);
    shape.lineTo(Math.max(deckFrontZ, rearArchFrontZ + 0.04), sillY);
    shape.lineTo(Math.max(deckFrontZ, rearArchFrontZ + 0.04), bedFloorY);
    shape.lineTo(tailgateInnerZ, bedFloorY);
    shape.lineTo(tailgateInnerZ, beltRearY - 0.008);
    shape.lineTo(zRear + 0.04, beltRearY - 0.008);
    shape.quadraticCurveTo(zRear, beltRearY - 0.02, zRear, sillY + (beltRearY - sillY) * 0.45);
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
    shape.closePath();
    return shape;
  }

  if (deckFrontZ <= rearArchBackZ + 0.02) {
    // SUV / Hatchback: cabinRearZ sits cleanly behind the rear wheel arch
    const frontCapZ = Math.min(rearArchBackZ - 0.01, Math.max(deckFrontZ, zRear + 0.16));
    const topY = beltRearY - 0.006;
    shape.moveTo(zRearBottom, sillY + departureLift);
    shape.lineTo(frontCapZ, sillY);
    shape.lineTo(frontCapZ, topY);
    shape.quadraticCurveTo(zRear, topY - 0.02, zRear, sillY + (topY - sillY) * 0.42);
    shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
    shape.closePath();
    return shape;
  }

  // Sedan / Coupe: cabinRearZ sits above the rear wheel arch; sweep cleanly along
  // the rear half of the arch up to deckFrontZ so the rear tire clears completely.
  const clampedFrontZ = clamp(deckFrontZ, rearArchBackZ + 0.04, rearArchFrontZ - 0.04);
  const cosStop = clamp((clampedFrontZ - m.zRearAxle) / r, -0.98, 0.98);
  const stopAngle = Math.acos(cosStop); // in (0, PI), upper half of circle
  const trunkLipZ = Math.min(clampedFrontZ - 0.12, zRear + 0.1);
  const trunkLipY = Math.max(
    m.wr + r + 0.024,
    archetype === 'coupe' ? beltRearY - 0.008 : beltRearY - 0.032,
  );

  shape.moveTo(zRearBottom, sillY + departureLift);
  shape.lineTo(Math.min(zRearBottom + 0.04, rearArchBackZ - 0.02), sillY);
  shape.absarc(m.zRearAxle, m.wr, r, Math.PI + beta, stopAngle, true);
  shape.lineTo(clampedFrontZ, beltRearY);
  shape.quadraticCurveTo((clampedFrontZ + trunkLipZ) / 2, beltRearY - 0.006, trunkLipZ, trunkLipY);
  shape.quadraticCurveTo(zRear, trunkLipY - 0.025, zRear, sillY + (trunkLipY - sillY) * 0.46);
  shape.quadraticCurveTo(zRear, sillY + departureLift, zRearBottom, sillY + departureLift);
  shape.closePath();
  return shape;
}

/**
 * Builds a single continuous contoured underbody floor pan that seals the full
 * cabin width from left rocker flank to right rocker flank between the wheel wells,
 * while stepping cleanly inboard around all 4 wheel-well pockets so tires clear
 * completely and zero grid gaps show underneath.
 */
function createContouredFloorPanGeometry(m: SculptedCarMetrics): THREE.BufferGeometry {
  const floorStartZ = m.tailRearZ + 0.14;
  const floorEndZ = m.noseFrontZ - 0.14;
  const floorThick = Math.max(0.055, m.cabinFloorY - m.gc);

  const narrowHalfW = Math.max(0.25, m.innerWheelWellX);
  const fullCabinHalfW = Math.max(
    narrowHalfW,
    m.halfBodyW - LOWER_BEVEL_THICKNESS - 0.012,
  );

  // Compute wheel-well Z clearance around front & rear tires along the floor plane
  const wellClearHalfZ = m.archInnerRadius + 0.018;
  const cabinRearZ = Math.max(floorStartZ + 0.06, m.zRearAxle + wellClearHalfZ);
  const cabinFrontZ = Math.min(floorEndZ - 0.06, m.zFrontAxle - wellClearHalfZ);

  // Build native CCW 2D top-down contour in (x_local = +X, y_local = -Z), extruded along +Y.
  // ExtrudeGeometry extrudes along +Z_local; rotating X by -PI/2 maps:
  // (x_local, y_local, z_local) -> (x_local, +z_local, -y_local).
  const shape = new THREE.Shape();
  if (cabinFrontZ > cabinRearZ + 0.12 && fullCabinHalfW > narrowHalfW + 0.01) {
    shape.moveTo(-narrowHalfW, -floorEndZ);
    shape.lineTo(narrowHalfW, -floorEndZ);
    shape.lineTo(narrowHalfW, -cabinFrontZ);
    shape.lineTo(fullCabinHalfW, -cabinFrontZ);
    shape.lineTo(fullCabinHalfW, -cabinRearZ);
    shape.lineTo(narrowHalfW, -cabinRearZ);
    shape.lineTo(narrowHalfW, -floorStartZ);
    shape.lineTo(-narrowHalfW, -floorStartZ);
    shape.lineTo(-narrowHalfW, -cabinRearZ);
    shape.lineTo(-fullCabinHalfW, -cabinRearZ);
    shape.lineTo(-fullCabinHalfW, -cabinFrontZ);
    shape.lineTo(-narrowHalfW, -cabinFrontZ);
  } else {
    shape.moveTo(-narrowHalfW, -floorEndZ);
    shape.lineTo(narrowHalfW, -floorEndZ);
    shape.lineTo(narrowHalfW, -floorStartZ);
    shape.lineTo(-narrowHalfW, -floorStartZ);
  }
  shape.closePath();

  const floorGeo = new THREE.ExtrudeGeometry(shape, {
    depth: floorThick,
    bevelEnabled: false,
  });
  floorGeo.rotateX(-Math.PI / 2);
  floorGeo.translate(0, m.gc + 0.008, 0);
  floorGeo.computeVertexNormals();
  return floorGeo;
}

/**
 * Builds wheel-arch flare rings and continuous lower rocker cladding framing both
 * front & rear wheel arches and side sills on left & right sides.
 */
function buildFenderArchTrimGeometry(
  archetype: BodyArchetype,
  m: SculptedCarMetrics,
): THREE.BufferGeometry {
  const isRugged = archetype === 'suv' || archetype === 'pickup';
  const bandWidth = isRugged ? 0.048 : 0.032;
  const trimBevelThickness = 0.01;
  const trimBevelSize = 0.007;
  const trimDepth = 0.026;
  const totalTrimWidth = trimDepth + trimBevelThickness * 2;

  // Position flare trim proud of the sculpted body flank while staying strictly <= halfW
  const maxOuterX = m.halfW - 0.003;
  const desiredOuterX = Math.min(maxOuterX, m.halfBodyW + 0.022);
  const trimCenterX = desiredOuterX - totalTrimWidth / 2;

  const sillBottomY = m.gc + trimBevelSize + 0.006;
  const innerR = m.archInnerRadius + 0.003;
  const outerR = innerR + bandWidth;
  const sinInner = clamp((m.wr - sillBottomY) / innerR, -0.4, 0.85);
  const betaInner = Math.asin(sinInner);
  const sinOuter = clamp((m.wr - sillBottomY) / outerR, -0.4, 0.85);
  const betaOuter = Math.asin(sinOuter);

  const trimExtrudeOpts: THREE.ExtrudeGeometryOptions = {
    depth: trimDepth,
    bevelEnabled: true,
    bevelThickness: trimBevelThickness,
    bevelSize: trimBevelSize,
    bevelSegments: 2,
    curveSegments: CURVE_SEGMENTS,
  };

  function makeArchRingShape(axleZ: number): THREE.Shape {
    const ring = new THREE.Shape();
    // Native CCW annular arch band: outer arc (front -> rear) joined cleanly to inner arc (rear -> front)
    ring.absarc(axleZ, m.wr, outerR, -betaOuter, Math.PI + betaOuter, false);
    ring.absarc(axleZ, m.wr, innerR, Math.PI + betaInner, -betaInner, true);
    ring.closePath();
    return ring;
  }

  // Lower rocker sill bar connecting front & rear wheel arches (slightly recessed by 3mm
  // behind the wheel-arch flare faces to avoid any coplanar z-fighting at the arch junctions)
  const sillStartZ = m.zRearAxle + outerR * Math.cos(betaOuter) - 0.006;
  const sillEndZ = m.zFrontAxle - outerR * Math.cos(betaOuter) + 0.006;
  const sillCladdingH = isRugged ? 0.072 : 0.052;
  const sillShape = new THREE.Shape();
  sillShape.moveTo(sillStartZ, sillBottomY);
  sillShape.lineTo(sillEndZ, sillBottomY);
  sillShape.lineTo(sillEndZ, sillBottomY + sillCladdingH);
  sillShape.lineTo(sillStartZ, sillBottomY + sillCladdingH);
  sillShape.closePath();

  const frontArchShape = makeArchRingShape(m.zFrontAxle);
  const rearArchShape = makeArchRingShape(m.zRearAxle);

  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1] as const) {
    const cx = side * trimCenterX;
    parts.push(extrudeSideProfile(frontArchShape, trimExtrudeOpts, cx));
    parts.push(extrudeSideProfile(rearArchShape, trimExtrudeOpts, cx));
    if (sillEndZ > sillStartZ + 0.08) {
      parts.push(extrudeSideProfile(sillShape, trimExtrudeOpts, cx - side * 0.003));
    }
  }

  return mergeGeometries(parts);
}

/**
 * Builds the continuous sculpted beveled greenhouse roof/pillar canopy profile
 * tapered narrower via `cabinWidthRatio` and automotive tumblehome.
 */
function buildUpperCabinGeometry(
  archetype: BodyArchetype,
  m: SculptedCarMetrics,
): THREE.BufferGeometry {
  const b = UPPER_BEVEL_SIZE;
  const baseY = m.beltY - 0.012 + b;
  const topY = Math.min(m.H - 0.028 - b, m.roofY - b);
  const crownLift = archetype === 'coupe' ? 0.026 : 0.016;
  const crownY = Math.min(m.H - 0.022 - b, topY + crownLift);

  const frontBaseZ = m.windshieldBaseZ - b * 0.5;
  const frontRoofZ = m.roofFrontZ;
  const rearRoofZ = m.roofRearZ;
  const rearBaseZ = m.cabinRearZ + b * 0.5;
  const roofMidZ = (frontRoofZ + rearRoofZ) / 2;

  const shape = new THREE.Shape();
  shape.moveTo(rearBaseZ, baseY);
  shape.lineTo(frontBaseZ, baseY);

  // Smooth raked windshield / A-pillar transition up to front roof header
  const wsCtrlZ = frontRoofZ + (frontBaseZ - frontRoofZ) * 0.16;
  shape.quadraticCurveTo(wsCtrlZ, topY - 0.015, frontRoofZ, topY);

  // Subtle sculpted roofline arch
  shape.quadraticCurveTo(roofMidZ, crownY, rearRoofZ, topY);

  // Archetype-distinct rear window / C-D pillar sweep down to cabin rear beltline
  if (archetype === 'coupe') {
    const fastbackCtrlZ = (rearRoofZ + rearBaseZ) * 0.5;
    const fastbackCtrlY = baseY + (topY - baseY) * 0.68;
    shape.quadraticCurveTo(fastbackCtrlZ, fastbackCtrlY, rearBaseZ, baseY);
  } else if (archetype === 'pickup') {
    // Upright crew-cab rear pillar
    shape.quadraticCurveTo(rearBaseZ, topY - 0.01, rearBaseZ, baseY);
  } else {
    const rearCtrlZ = rearRoofZ - (rearRoofZ - rearBaseZ) * 0.18;
    shape.quadraticCurveTo(rearCtrlZ, topY - 0.018, rearBaseZ, baseY);
  }

  shape.closePath();

  const cabinDepth = Math.max(0.3, m.cabinW - UPPER_BEVEL_THICKNESS * 2);
  const geo = extrudeSideProfile(
    shape,
    {
      depth: cabinDepth,
      bevelEnabled: true,
      bevelThickness: UPPER_BEVEL_THICKNESS,
      bevelSize: UPPER_BEVEL_SIZE,
      bevelSegments: UPPER_BEVEL_SEGMENTS,
      curveSegments: CURVE_SEGMENTS,
    },
    0,
  );

  // Apply realistic automotive tumblehome taper (greenhouse narrows gracefully toward roof)
  const pos = geo.getAttribute('position');
  const ySpan = Math.max(0.08, m.roofY - m.beltY);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const t = clamp((y - m.beltY) / ySpan, 0, 1);
    const scaleX = 1 - t * m.tumblehomeFactor;
    pos.setX(i, x * scaleX);
  }
  pos.needsUpdate = true;

  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Pure Three.js geometry builder (Node / Vitest safe) producing a continuous,
 * sculpted beveled vehicle body with semicircular front & rear wheel-arch cutouts,
 * wheel-arch flare/sill cladding, and tapered greenhouse canopy for all 5 archetypes.
 */
export function buildSculptedBodyGeometries(
  archetype: BodyArchetype,
  dimensions: VehicleDimensions,
): SculptedBodyGeometries {
  const m = computeSculptedCarMetrics(archetype, dimensions);

  // Outer sculpted body flanks: full nose-to-tail profile with front & rear wheel-arch
  // cutouts and 4-segment bevels, leaving a genuinely open cockpit tub between them.
  const flankCoreDepth = 0.04;
  const flankTotalWidth = flankCoreDepth + LOWER_BEVEL_THICKNESS * 2;
  const flankCenterX = Math.max(flankTotalWidth / 2, m.halfBodyW - flankTotalWidth / 2);

  const outerShape = createOuterLowerBodyShape(archetype, m);
  const outerExtrudeOpts: THREE.ExtrudeGeometryOptions = {
    depth: flankCoreDepth,
    bevelEnabled: true,
    bevelThickness: LOWER_BEVEL_THICKNESS,
    bevelSize: LOWER_BEVEL_SIZE,
    bevelSegments: LOWER_BEVEL_SEGMENTS,
    curveSegments: CURVE_SEGMENTS,
  };

  const leftFlankGeo = extrudeSideProfile(outerShape, outerExtrudeOpts, flankCenterX);
  const rightFlankGeo = extrudeSideProfile(outerShape, outerExtrudeOpts, -flankCenterX);

  // Center front nose & rear deck cores bridge seamlessly between the left & right
  // flat flank crowns while keeping the cabin cockpit open for Interior cutaway mode.
  const centerCoreWidth = Math.max(0.24, (m.halfBodyW - LOWER_BEVEL_THICKNESS - 0.012) * 2);
  const coreExtrudeOpts: THREE.ExtrudeGeometryOptions = {
    depth: centerCoreWidth,
    bevelEnabled: false,
    curveSegments: CURVE_SEGMENTS,
  };

  const frontCoreGeo = extrudeSideProfile(
    createFrontCenterCoreShape(archetype, m),
    coreExtrudeOpts,
    0,
  );
  const rearCoreGeo = extrudeSideProfile(
    createRearCenterCoreShape(archetype, m),
    coreExtrudeOpts,
    0,
  );
  const floorPanGeo = createContouredFloorPanGeometry(m);

  const lowerBodyGeo = mergeGeometries([
    leftFlankGeo,
    rightFlankGeo,
    frontCoreGeo,
    rearCoreGeo,
    floorPanGeo,
  ]);

  const fenderArchTrimGeo = buildFenderArchTrimGeometry(archetype, m);
  const upperCabinGeo = buildUpperCabinGeometry(archetype, m);

  return {
    lowerBodyGeo,
    fenderArchTrimGeo,
    upperCabinGeo,
  };
}

/**
 * Cleanly disposes all BufferGeometries in a sculpted body geometry bundle.
 */
export function disposeSculptedBodyGeometries(bundle: SculptedBodyGeometries): void {
  bundle.lowerBodyGeo.dispose();
  bundle.fenderArchTrimGeo.dispose();
  bundle.upperCabinGeo.dispose();
}
