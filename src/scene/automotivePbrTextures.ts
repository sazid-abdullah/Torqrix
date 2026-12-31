import * as THREE from 'three';

/**
 * Pure RGBA8 pixel buffer produced by deterministic procedural texture generators.
 * Zero DOM dependencies so generators run identically in Node/Vitest and WebGL browsers.
 */
export interface RgbaPixelBuffer {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * Complete GPU-ready Three.js DataTexture pack for procedural automotive PBR shading.
 */
export interface AutomotivePbrTexturePack {
  paintNormalMap: THREE.DataTexture;
  paintRoughnessMap: THREE.DataTexture;
  headlightMap: THREE.DataTexture;
  headlightEmissiveMap: THREE.DataTexture;
  taillightMap: THREE.DataTexture;
  taillightEmissiveMap: THREE.DataTexture;
  grilleMap: THREE.DataTexture;
  grilleNormalMap: THREE.DataTexture;
  tireTreadBumpMap: THREE.DataTexture;
  brakeRotorMap: THREE.DataTexture;
}

const SQRT3 = Math.sqrt(3);
const TWO_PI = Math.PI * 2;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrapMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function wrapUnit(v: number): number {
  const f = v - Math.floor(v);
  return f < 0 ? f + 1 : f;
}

function normalizeDim(dim: number): number {
  return Math.max(1, Math.floor(dim));
}

/**
 * Deterministic 32-bit integer hash (zero Math.random usage).
 */
function hash2i(x: number, y: number, seed: number): number {
  let h =
    Math.imul(x | 0, 374761393) ^
    Math.imul(y | 0, 668265263) ^
    Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

function hashFloat(x: number, y: number, seed: number): number {
  return hash2i(x, y, seed) / 4294967295;
}

/**
 * Seamless tileable 2D value noise over [0, 1)^2 with integer period (periodX, periodY).
 */
function periodicValueNoise(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number,
): number {
  const gx = wrapUnit(u) * periodX;
  const gy = wrapUnit(v) * periodY;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const ix0 = wrapMod(x0, periodX);
  const iy0 = wrapMod(y0, periodY);
  const ix1 = wrapMod(x0 + 1, periodX);
  const iy1 = wrapMod(y0 + 1, periodY);

  const n00 = hashFloat(ix0, iy0, seed);
  const n10 = hashFloat(ix1, iy0, seed);
  const n01 = hashFloat(ix0, iy1, seed);
  const n11 = hashFloat(ix1, iy1, seed);

  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

/**
 * Seamless toroidal Voronoi cell lookup for metallic paint micro-flakes.
 */
interface ToroidalCellHit {
  cellX: number;
  cellY: number;
  edgeMargin: number;
}

function sampleToroidalVoronoi(
  u: number,
  v: number,
  grid: number,
  seed: number,
): ToroidalCellHit {
  const gx = wrapUnit(u) * grid;
  const gy = wrapUnit(v) * grid;
  const baseX = Math.floor(gx);
  const baseY = Math.floor(gy);

  let minD1 = Infinity;
  let minD2 = Infinity;
  let bestX = 0;
  let bestY = 0;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = wrapMod(baseX + ox, grid);
      const cy = wrapMod(baseY + oy, grid);
      const jx = 0.14 + 0.72 * hashFloat(cx, cy, seed);
      const jy = 0.14 + 0.72 * hashFloat(cx, cy, seed + 17);
      const px = baseX + ox + jx;
      const py = baseY + oy + jy;
      const dx = gx - px;
      const dy = gy - py;
      const d2 = dx * dx + dy * dy;

      if (d2 < minD1) {
        minD2 = minD1;
        minD1 = d2;
        bestX = cx;
        bestY = cy;
      } else if (d2 < minD2) {
        minD2 = d2;
      }
    }
  }

  return {
    cellX: bestX,
    cellY: bestY,
    edgeMargin: Math.sqrt(minD2) - Math.sqrt(minD1),
  };
}

/**
 * Unsigned Euclidean distance from point (px, py) to line segment AB.
 */
function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function setPixel(
  data: Uint8Array,
  idx: number,
  r: number,
  g: number,
  b: number,
): void {
  data[idx] = clampByte(r);
  data[idx + 1] = clampByte(g);
  data[idx + 2] = clampByte(b);
  data[idx + 3] = 255;
}

function setNormalPixel(
  data: Uint8Array,
  idx: number,
  nx: number,
  ny: number,
  nz: number,
): void {
  const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
  const ux = nx * invLen;
  const uy = ny * invLen;
  const uz = nz * invLen;
  data[idx] = clampByte((ux * 0.5 + 0.5) * 255);
  data[idx + 1] = clampByte((uy * 0.5 + 0.5) * 255);
  data[idx + 2] = clampByte((uz * 0.5 + 0.5) * 255);
  data[idx + 3] = 255;
}

/**
 * 1. Seamless tileable high-frequency metallic micro-flake tangent-space normal map.
 * Encodes normalized unit vectors with R/G centered near 128 and B centered near 245
 * to produce authentic showroom metallic clearcoat sparkle.
 */
export function generatePaintFlakeNormalBuffer(size = 128): RgbaPixelBuffer {
  const dim = normalizeDim(size);
  const data = new Uint8Array(dim * dim * 4);
  const flakeGrid = Math.max(8, Math.round(dim / 2.6));
  const orangePeelPeriod = 4;

  for (let y = 0; y < dim; y++) {
    const v = (y + 0.5) / dim;
    for (let x = 0; x < dim; x++) {
      const u = (x + 0.5) / dim;
      const cell = sampleToroidalVoronoi(u, v, flakeGrid, 101);

      // Deterministic flake orientation angle & tilt magnitude
      const angle = hashFloat(cell.cellX, cell.cellY, 211) * TWO_PI;
      const tiltRand = hashFloat(cell.cellX, cell.cellY, 307);
      const glintGate = hashFloat(cell.cellX, cell.cellY, 401);

      // Realistic metallic flake tilt distribution tuned so mean Z ≈ 0.92 (B ≈ 245)
      let tilt = 0.24 + 0.23 * tiltRand;
      if (glintGate > 0.84) {
        tilt += 0.12 * ((glintGate - 0.84) / 0.16);
      }

      // Slightly soften flake tilt right on Voronoi cell boundaries (binder resin)
      const flakeWeight = smoothstep(0.02, 0.18, cell.edgeMargin);
      const effectiveTilt = lerp(0.14, tilt, flakeWeight);

      // Fine wrapped per-texel micro-crystal sparkle jitter
      const jitterAngle = hashFloat(x, y, 509) * TWO_PI;
      const jitterAmp = 0.055 * hashFloat(x, y, 613);

      // Very subtle clearcoat orange-peel micro-undulation (zero-mean periodic)
      const peelX =
        (periodicValueNoise(u, v, orangePeelPeriod, orangePeelPeriod, 701) - 0.5) * 0.05;
      const peelY =
        (periodicValueNoise(u, v, orangePeelPeriod, orangePeelPeriod, 809) - 0.5) * 0.05;

      let nx = Math.cos(angle) * effectiveTilt + Math.cos(jitterAngle) * jitterAmp + peelX;
      let ny = Math.sin(angle) * effectiveTilt + Math.sin(jitterAngle) * jitterAmp + peelY;

      const xyLenSq = nx * nx + ny * ny;
      const maxXy = 0.72;
      if (xyLenSq > maxXy * maxXy) {
        const scale = maxXy / Math.sqrt(xyLenSq);
        nx *= scale;
        ny *= scale;
      }

      const nz = Math.sqrt(Math.max(0.05, 1 - (nx * nx + ny * ny)));
      const idx = (y * dim + x) * 4;
      setNormalPixel(data, idx, nx, ny, nz);
    }
  }

  return { width: dim, height: dim, data };
}

/**
 * 2. Seamless tileable metallic micro-flake roughness variation map (grayscale R=G=B).
 * Spatially aligns with the Voronoi metallic flake structure in the paint normal map.
 */
export function generatePaintFlakeRoughnessBuffer(size = 128): RgbaPixelBuffer {
  const dim = normalizeDim(size);
  const data = new Uint8Array(dim * dim * 4);
  const flakeGrid = Math.max(8, Math.round(dim / 2.6));

  for (let y = 0; y < dim; y++) {
    const v = (y + 0.5) / dim;
    for (let x = 0; x < dim; x++) {
      const u = (x + 0.5) / dim;
      const cell = sampleToroidalVoronoi(u, v, flakeGrid, 101);

      const flakeSheen = hashFloat(cell.cellX, cell.cellY, 919);
      const glintGate = hashFloat(cell.cellX, cell.cellY, 401);
      const flakeWeight = smoothstep(0.02, 0.2, cell.edgeMargin);

      // Base automotive clearcoat smoothness modulated by micro-flake reflectivity
      const orangePeel = (periodicValueNoise(u, v, 4, 4, 1021) - 0.5) * 20;
      const microGrain = (hashFloat(x, y, 1103) - 0.5) * 18;

      // Specular metallic flakes dip smoother (lower roughness), resin borders stay slightly higher
      let flakeRoughness = 148 + flakeSheen * 78;
      if (glintGate > 0.84) {
        flakeRoughness -= 36 * ((glintGate - 0.84) / 0.16);
      }

      const binderBase = 204;
      const value = clamp(
        lerp(binderBase, flakeRoughness, flakeWeight) + orangePeel + microGrain,
        92,
        248,
      );

      const idx = (y * dim + x) * 4;
      setPixel(data, idx, value, value, value);
    }
  }

  return { width: dim, height: dim, data };
}

/**
 * 3. Dual dark-bezel projector headlight color + emissive buffers with circular chrome
 * rings, optical glass depth, and crisp angular cyan-white LED DRL signature.
 */
export function generateHeadlightTextureBuffers(
  width = 256,
  height = 128,
): { color: RgbaPixelBuffer; emissive: RgbaPixelBuffer } {
  const w = normalizeDim(width);
  const h = normalizeDim(height);
  const colorData = new Uint8Array(w * h * 4);
  const emissiveData = new Uint8Array(w * h * 4);
  const aspect = w / h;

  // Two projector lens pods scaled in aspect-preserving coordinates [0..aspect] x [0..1]
  const projectors = [
    { cx: aspect * 0.31, cy: 0.55, radius: 0.255 },
    { cx: aspect * 0.65, cy: 0.55, radius: 0.22 },
  ] as const;

  // Angular cyan-white LED DRL light-pipe polyline segments
  const mainDrlSegments: readonly [number, number, number, number][] = [
    [aspect * 0.05, 0.18, aspect * 0.72, 0.18],
    [aspect * 0.72, 0.18, aspect * 0.91, 0.44],
    [aspect * 0.91, 0.44, aspect * 0.94, 0.82],
  ];

  // Crisp upper brow DRL accent blade
  const browSegments: readonly [number, number, number, number][] = [
    [aspect * 0.08, 0.85, aspect * 0.56, 0.85],
    [aspect * 0.56, 0.85, aspect * 0.69, 0.79],
  ];

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const px = u * aspect;
      const py = v;

      // Dark smoked optical bezel housing with subtle micro-ribbed internal reflector
      const ribWave = Math.sin(v * Math.PI * 26) * 2.5;
      const outerVignette =
        smoothstep(0.0, 0.06, u) *
        smoothstep(1.0, 0.94, u) *
        smoothstep(0.0, 0.08, v) *
        smoothstep(1.0, 0.92, v);

      let cr = (15 + v * 10 + ribWave) * (0.45 + 0.55 * outerVignette);
      let cg = (20 + v * 13 + ribWave) * (0.45 + 0.55 * outerVignette);
      let cb = (30 + v * 18 + ribWave) * (0.45 + 0.55 * outerVignette);

      // Subtle inner satin-chrome bezel trim frame
      const frameEdge = Math.min(u, 1 - u, v * 0.65, (1 - v) * 0.65);
      const trimLine = Math.exp(-Math.pow((frameEdge - 0.028) / 0.008, 2));
      cr = lerp(cr, 95, trimLine * 0.55);
      cg = lerp(cg, 112, trimLine * 0.55);
      cb = lerp(cb, 134, trimLine * 0.55);

      let er = 0;
      let eg = 0;
      let eb = 0;

      // Dual circular projector lenses with chrome shrouds & optical glass rings
      for (const proj of projectors) {
        const dx = px - proj.cx;
        const dy = py - proj.cy;
        const dist = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);
        const R = proj.radius;

        if (dist < R * 1.18) {
          // Recessed dark metallic collar around shroud
          if (dist >= R * 0.98) {
            const collar = smoothstep(R * 1.18, R * 1.0, dist);
            cr = lerp(cr, 10, collar * 0.8);
            cg = lerp(cg, 13, collar * 0.8);
            cb = lerp(cb, 19, collar * 0.8);
          } else if (dist >= R * 0.77) {
            // Machined circular chrome shroud ring with directional metallic luster
            const ringT = (dist - R * 0.77) / (R * 0.21);
            const crown = Math.sin(ringT * Math.PI);
            const sheen = 0.68 + 0.32 * Math.cos(angle * 2 - 0.75);
            const chromeLum = (132 + 115 * crown) * sheen;
            cr = chromeLum * 0.92;
            cg = chromeLum * 0.97;
            cb = chromeLum * 1.05;
          } else {
            // Optical projector glass dome (Fresnel rings + blue chromatic rim + bright core)
            const normR = dist / (R * 0.77);
            const fresnel = 0.5 + 0.5 * Math.sin(normR * Math.PI * 10);
            const rimChroma = smoothstep(0.55, 0.95, normR) * (1 - smoothstep(0.92, 1.0, normR));
            const coreGlow = Math.exp(-Math.pow(normR / 0.48, 2.2));
            const hotCore = Math.exp(-Math.pow(normR / 0.24, 2.0));

            // Specular highlight reflection on upper-left quadrant of curved optic lens
            const glintDist = Math.hypot(dx + R * 0.22, dy - R * 0.22);
            const glint = Math.exp(-Math.pow(glintDist / (R * 0.16), 2));

            cr = 18 + coreGlow * 175 + hotCore * 60 + fresnel * 14 + glint * 85;
            cg = 34 + coreGlow * 200 + hotCore * 45 + rimChroma * 105 + fresnel * 18 + glint * 92;
            cb = 56 + coreGlow * 210 + hotCore * 35 + rimChroma * 185 + fresnel * 22 + glint * 96;

            // Focused LED projector emission (masked cleanly inside lens glass)
            const emitMask = smoothstep(0.92, 0.22, normR);
            er = Math.max(er, (coreGlow * 195 + hotCore * 60) * emitMask);
            eg = Math.max(eg, (coreGlow * 228 + hotCore * 30 + rimChroma * 36) * emitMask);
            eb = Math.max(eb, (coreGlow * 252 + hotCore * 10 + rimChroma * 75) * emitMask);
          }
        }
      }

      // Main angular cyan-white LED DRL signature
      let minMainDrl = Infinity;
      for (const [ax, ay, bx, by] of mainDrlSegments) {
        const d = distToSegment(px, py, ax, ay, bx, by);
        if (d < minMainDrl) minMainDrl = d;
      }

      let minBrowDrl = Infinity;
      for (const [ax, ay, bx, by] of browSegments) {
        const d = distToSegment(px, py, ax, ay, bx, by);
        if (d < minBrowDrl) minBrowDrl = d;
      }

      const drlDist = Math.min(minMainDrl, minBrowDrl * 1.28);
      if (drlDist < 0.085) {
        const drlCore = smoothstep(0.032, 0.012, drlDist);
        const drlCyanEdge = smoothstep(0.056, 0.022, drlDist);
        const drlHalo = Math.exp(-Math.pow(drlDist / 0.044, 2));

        // Crisp acrylic light-pipe appearance on color map
        cr = lerp(cr, 78, drlCyanEdge * 0.8);
        cg = lerp(cg, 218, drlCyanEdge * 0.9);
        cb = lerp(cb, 255, drlCyanEdge * 0.96);

        cr = lerp(cr, 238, drlCore);
        cg = lerp(cg, 252, drlCore);
        cb = lerp(cb, 255, drlCore);

        // Luminous cyan-white DRL emissive signature
        const emitR = drlCore * 226 + drlHalo * 42;
        const emitG = drlCore * 248 + drlHalo * 168;
        const emitB = drlCore * 255 + drlHalo * 238;
        er = Math.max(er, emitR);
        eg = Math.max(eg, emitG);
        eb = Math.max(eb, emitB);
      }

      // Subtle diagonal clear polycarbonate cover sheen on color buffer only
      const coverSheen =
        Math.exp(-Math.pow((u * 0.7 + v * 0.9 - 1.05) / 0.22, 2)) * 16 * outerVignette;
      cr += coverSheen;
      cg += coverSheen * 1.06;
      cb += coverSheen * 1.14;

      const idx = (y * w + x) * 4;
      setPixel(colorData, idx, cr, cg, cb);
      setPixel(emissiveData, idx, er, eg, eb);
    }
  }

  return {
    color: { width: w, height: h, data: colorData },
    emissive: { width: w, height: h, data: emissiveData },
  };
}

/**
 * 4. Smoked dark taillight housing + sculpted crimson LED blade light-bar & twin
 * inner optical brake elements (color + emissive buffers).
 */
export function generateTaillightTextureBuffers(
  width = 256,
  height = 128,
): { color: RgbaPixelBuffer; emissive: RgbaPixelBuffer } {
  const w = normalizeDim(width);
  const h = normalizeDim(height);
  const colorData = new Uint8Array(w * h * 4);
  const emissiveData = new Uint8Array(w * h * 4);
  const aspect = w / h;

  // Continuous sculpted outer C-blade crimson LED light bar
  const bladeSegments: readonly [number, number, number, number][] = [
    [aspect * 0.055, 0.79, aspect * 0.84, 0.79],
    [aspect * 0.84, 0.79, aspect * 0.935, 0.62],
    [aspect * 0.935, 0.62, aspect * 0.935, 0.36],
    [aspect * 0.935, 0.36, aspect * 0.835, 0.21],
    [aspect * 0.835, 0.21, aspect * 0.065, 0.21],
  ];

  // Twin sculpted inner OLED brake elements (skewed sport optical pods)
  const innerPods = [
    { cx: aspect * 0.36, cy: 0.5, halfW: aspect * 0.115, halfH: 0.14 },
    { cx: aspect * 0.64, cy: 0.5, halfW: aspect * 0.115, halfH: 0.14 },
  ] as const;

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const px = u * aspect;
      const py = v;

      // Deep smoked dark burgundy-obsidian optical housing
      const outerMask =
        smoothstep(0.0, 0.05, u) *
        smoothstep(1.0, 0.95, u) *
        smoothstep(0.0, 0.08, v) *
        smoothstep(1.0, 0.92, v);
      const internalFlute = Math.sin(u * Math.PI * 36) * 2.5;

      let cr = (24 + v * 10 + internalFlute) * (0.4 + 0.6 * outerMask);
      let cg = (10 + v * 5) * (0.4 + 0.6 * outerMask);
      let cb = (13 + v * 6) * (0.4 + 0.6 * outerMask);

      let er = 0;
      let eg = 0;
      let eb = 0;

      // Subtle smoked clear reverse-light micro-strip on inner flank (non-emissive accent)
      const revDx = Math.abs(px - aspect * 0.135) - aspect * 0.05;
      const revDy = Math.abs(py - 0.5) - 0.045;
      const revDist = Math.hypot(Math.max(revDx, 0), Math.max(revDy, 0));
      if (revDist < 0.02) {
        const revMask = smoothstep(0.02, 0.0, revDist);
        const microCell = 0.85 + 0.15 * Math.sin(px * 95);
        cr = lerp(cr, 118 * microCell, revMask * 0.65);
        cg = lerp(cg, 124 * microCell, revMask * 0.65);
        cb = lerp(cb, 134 * microCell, revMask * 0.65);
      }

      // Twin inner sculpted crimson optical brake elements
      for (const pod of innerPods) {
        const shear = (py - pod.cy) * 0.28;
        const dx = Math.abs(px - pod.cx - shear) - pod.halfW;
        const dy = Math.abs(py - pod.cy) - pod.halfH;
        const outsideDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
        const insideDist = Math.min(Math.max(dx, dy), 0);
        const sdf = outsideDist + insideDist;

        if (sdf < 0.055) {
          // Dark chamfered housing pocket
          const pocketMask = smoothstep(0.055, 0.012, sdf);
          cr = lerp(cr, 14, pocketMask * 0.5);
          cg = lerp(cg, 6, pocketMask * 0.5);
          cb = lerp(cb, 8, pocketMask * 0.5);

          // Glowing ruby-crimson optical pod body with fine holographic vertical fins
          const podMask = smoothstep(0.014, -0.016, sdf);
          const podCore = smoothstep(-0.01, -0.06, sdf);
          const fins = 0.82 + 0.18 * Math.sin((px - pod.cx) * 120);

          if (podMask > 0) {
            cr = lerp(cr, (190 + 62 * podCore) * fins, podMask);
            cg = lerp(cg, (18 + 30 * podCore) * fins, podMask);
            cb = lerp(cb, (22 + 18 * podCore) * fins, podMask);

            er = Math.max(er, (175 + 75 * podCore) * podMask * fins);
            eg = Math.max(eg, (14 + 28 * podCore) * podMask * fins);
            eb = Math.max(eb, (18 + 16 * podCore) * podMask * fins);
          }
        }
      }

      // Sculpted crimson LED blade light-bar
      let minBladeDist = Infinity;
      for (const [ax, ay, bx, by] of bladeSegments) {
        const d = distToSegment(px, py, ax, ay, bx, by);
        if (d < minBladeDist) minBladeDist = d;
      }

      if (minBladeDist < 0.095) {
        const bladeCore = smoothstep(0.032, 0.011, minBladeDist);
        const bladeBody = smoothstep(0.056, 0.022, minBladeDist);
        const bladeHalo = Math.exp(-Math.pow(minBladeDist / 0.046, 2));

        cr = lerp(cr, 205, bladeBody * 0.92);
        cg = lerp(cg, 18, bladeBody * 0.85);
        cb = lerp(cb, 26, bladeBody * 0.85);

        cr = lerp(cr, 255, bladeCore);
        cg = lerp(cg, 58, bladeCore);
        cb = lerp(cb, 46, bladeCore);

        er = Math.max(er, bladeCore * 255 + bladeHalo * 195);
        eg = Math.max(eg, bladeCore * 46 + bladeHalo * 14);
        eb = Math.max(eb, bladeCore * 34 + bladeHalo * 18);
      }

      // Subtle dark-tinted acrylic lens specular sheen on color buffer
      const glossBand =
        Math.exp(-Math.pow((v - 0.68 - u * 0.08) / 0.14, 2)) * 18 * outerMask;
      cr += glossBand * 1.1;
      cg += glossBand * 0.7;
      cb += glossBand * 0.75;

      const idx = (y * w + x) * 4;
      setPixel(colorData, idx, cr, cg, cb);
      setPixel(emissiveData, idx, er, eg, eb);
    }
  }

  return {
    color: { width: w, height: h, data: colorData },
    emissive: { width: w, height: h, data: emissiveData },
  };
}

/**
 * 5. Seamless tileable hexagonal honeycomb automotive grille mesh (color + normal).
 * Uses an integer-periodic pointy-top hexagonal lattice (7 cols x 4 row-pairs -> 7/4 = 1.75 ≈ √3)
 * for mathematically exact seamless wrap in both U and V.
 */
export function generateGrilleTextureBuffers(
  size = 128,
): { color: RgbaPixelBuffer; normal: RgbaPixelBuffer } {
  const dim = normalizeDim(size);
  const colorData = new Uint8Array(dim * dim * 4);
  const normalData = new Uint8Array(dim * dim * 4);
  const heightField = new Float32Array(dim * dim);

  const cols = Math.max(4, Math.round(dim / 18));
  const rowPairs = Math.max(2, Math.round(cols / SQRT3));
  const scaleY = rowPairs * SQRT3;

  // Pass 1: exact seamless hexagonal honeycomb height field & satin metallic color
  for (let y = 0; y < dim; y++) {
    const v = (y + 0.5) / dim;
    const my = v * scaleY;
    for (let x = 0; x < dim; x++) {
      const u = (x + 0.5) / dim;
      const mx = u * cols;

      // Nearest center on lattice A: (i, j * sqrt(3))
      const ax = Math.round(mx);
      const ay = Math.round(my / SQRT3) * SQRT3;
      const dA = (mx - ax) * (mx - ax) + (my - ay) * (my - ay);

      // Nearest center on staggered lattice B: (i + 0.5, (j + 0.5) * sqrt(3))
      const bx = Math.round(mx - 0.5) + 0.5;
      const by = (Math.round(my / SQRT3 - 0.5) + 0.5) * SQRT3;
      const dB = (mx - bx) * (mx - bx) + (my - by) * (my - by);

      const cx = dA <= dB ? ax : bx;
      const cy = dA <= dB ? ay : by;

      const dx = Math.abs(mx - cx);
      const dy = Math.abs(my - cy);

      // Exact apothem distance in [0, 0.5] for a regular pointy-top hexagon
      const hexDist = Math.max(dx, dx * 0.5 + dy * (SQRT3 * 0.5));
      const edgeDist = Math.max(0, 0.5 - hexDist);

      // Beveled rib profile: flat-crowned metallic hex web dropping sharply into dark cell cavity
      const ribBevel = 1 - smoothstep(0.042, 0.145, edgeDist);
      const ribCrown = 1 - smoothstep(0.0, 0.046, edgeDist);
      const recessDepth = smoothstep(0.145, 0.44, edgeDist);

      const hVal = clamp(ribBevel * 0.88 + ribCrown * 0.12 - recessDepth * 0.05, 0, 1);
      heightField[y * dim + x] = hVal;

      // Satin brushed graphite/gunmetal ribs + deep occluded intake recesses
      const microBrush = (hashFloat(x, y, 1301) - 0.5) * 9;
      const cavityAo = 1 - recessDepth * 0.35;

      const baseR = lerp(11 * cavityAo, 114, ribBevel) + ribCrown * 24 + microBrush * ribBevel;
      const baseG = lerp(15 * cavityAo, 126, ribBevel) + ribCrown * 26 + microBrush * ribBevel;
      const baseB = lerp(22 * cavityAo, 144, ribBevel) + ribCrown * 30 + microBrush * ribBevel;

      const idx = (y * dim + x) * 4;
      setPixel(colorData, idx, baseR, baseG, baseB);
    }
  }

  // Pass 2: wrapped central-difference tangent-space normal map from seamless height field
  const normalStrength = 2.4;
  for (let y = 0; y < dim; y++) {
    const yPrev = wrapMod(y - 1, dim);
    const yNext = wrapMod(y + 1, dim);
    for (let x = 0; x < dim; x++) {
      const xPrev = wrapMod(x - 1, dim);
      const xNext = wrapMod(x + 1, dim);

      const hL = heightField[y * dim + xPrev];
      const hR = heightField[y * dim + xNext];
      const hD = heightField[yPrev * dim + x];
      const hU = heightField[yNext * dim + x];

      const dHdx = (hR - hL) * 0.5;
      const dHdy = (hU - hD) * 0.5;

      const idx = (y * dim + x) * 4;
      setNormalPixel(normalData, idx, -dHdx * normalStrength, -dHdy * normalStrength, 1.0);
    }
  }

  return {
    color: { width: dim, height: dim, data: colorData },
    normal: { width: dim, height: dim, data: normalData },
  };
}

/**
 * 6. Seamless tileable radial tire tread height/bump map (grayscale R=G=B).
 * Features directional V-grooves, circumferential water-evacuation channels,
 * fine traction sipes, and rugged shoulder tread blocks.
 */
export function generateTireTreadBumpBuffer(size = 128): RgbaPixelBuffer {
  const dim = normalizeDim(size);
  const data = new Uint8Array(dim * dim * 4);
  const vPitches = 4;

  for (let y = 0; y < dim; y++) {
    // v runs axially across tread width (symmetric around 0.5 -> seamless at v=0 and v=1)
    const v = (y + 0.5) / dim;
    const distFromCenter = Math.abs(v - 0.5);

    // Circumferential water-evacuation grooves (smooth-walled channels)
    const centerSipe = 1 - smoothstep(0.008, 0.022, distFromCenter);
    const innerRainGroove = 1 - smoothstep(0.024, 0.044, Math.abs(distFromCenter - 0.145));
    const outerRainGroove = 1 - smoothstep(0.022, 0.04, Math.abs(distFromCenter - 0.315));
    const circumGroove = Math.max(centerSipe * 0.48, innerRainGroove * 0.88, outerRainGroove * 0.86);

    // Region masks for center/intermediate V-ribs vs aggressive shoulder tread blocks
    const inMidRib =
      smoothstep(0.022, 0.045, distFromCenter) * (1 - smoothstep(0.295, 0.325, distFromCenter));
    const inShoulder = smoothstep(0.32, 0.355, distFromCenter);

    for (let x = 0; x < dim; x++) {
      // u runs circumferentially around tire rolling direction (integer vPitches -> seamless)
      const u = (x + 0.5) / dim;

      // Angled directional V-groove phase (sweeps symmetrically outward from center)
      const vPhase = wrapUnit(u * vPitches - distFromCenter * 1.65);
      const vEdgeDist = Math.min(vPhase, 1 - vPhase);
      const vGroove = (1 - smoothstep(0.065, 0.145, vEdgeDist)) * 0.78 * inMidRib;

      // Secondary narrow traction micro-sipe mid-block
      const sipeDist = Math.abs(vPhase - 0.5);
      const microSipe = (1 - smoothstep(0.015, 0.042, sipeDist)) * 0.34 * inMidRib;

      // Aggressive shoulder tread blocks with lateral water-clearing slots
      const shoulderPhase = wrapUnit(u * vPitches + 0.25 - (distFromCenter - 0.33) * 0.55);
      const shoulderEdgeDist = Math.min(shoulderPhase, 1 - shoulderPhase);
      const shoulderSlot = (1 - smoothstep(0.085, 0.175, shoulderEdgeDist)) * 0.82 * inShoulder;

      // Subtle rubber tread crown molding & vulcanized micro-grain
      const rubberGrain = (hashFloat(x, y, 1607) - 0.5) * 0.055;
      const shoulderCrown = inShoulder * 0.04;

      const carvedDepth = Math.max(circumGroove, vGroove, microSipe, shoulderSlot);
      const height = clamp(0.88 + shoulderCrown - carvedDepth * 0.82 + rubberGrain, 0.06, 0.96);

      const gray = height * 255;
      const idx = (y * dim + x) * 4;
      setPixel(data, idx, gray, gray, gray);
    }
  }

  return { width: dim, height: dim, data };
}

/**
 * 7. Radially brushed metallic steel brake rotor color map with dark anodized center
 * hub hat, outer rim chamfer, and concentric cross-drilled ventilation holes.
 */
export function generateBrakeRotorColorBuffer(size = 128): RgbaPixelBuffer {
  const dim = normalizeDim(size);
  const data = new Uint8Array(dim * dim * 4);

  // Precompute 30 cross-drilled ventilation holes arranged in 10 swept curved spokes x 3 rings
  const spokeCount = 10;
  const ringSpecs = [
    { radius: 0.54, angleOffset: 0.0 },
    { radius: 0.68, angleOffset: 0.11 },
    { radius: 0.82, angleOffset: 0.23 },
  ] as const;

  const drillHoles: { x: number; y: number; ringR: number }[] = [];
  for (let s = 0; s < spokeCount; s++) {
    const baseAngle = (s / spokeCount) * TWO_PI;
    for (const ring of ringSpecs) {
      const a = baseAngle + ring.angleOffset;
      drillHoles.push({
        x: Math.cos(a) * ring.radius,
        y: Math.sin(a) * ring.radius,
        ringR: ring.radius,
      });
    }
  }

  // 5 hub lug bolt recesses on anodized center hat
  const lugBolts: { x: number; y: number }[] = [];
  for (let l = 0; l < 5; l++) {
    const a = (l / 5) * TWO_PI + 0.3;
    lugBolts.push({ x: Math.cos(a) * 0.255, y: Math.sin(a) * 0.255 });
  }

  const drillRadius = 0.031;

  for (let y = 0; y < dim; y++) {
    const ny = ((y + 0.5) / dim) * 2 - 1;
    for (let x = 0; x < dim; x++) {
      const nx = ((x + 0.5) / dim) * 2 - 1;
      const r = Math.hypot(nx, ny);
      const theta = Math.atan2(ny, nx);

      let cr: number;
      let cg: number;
      let cb: number;

      if (r < 0.135) {
        // Dark recessed center hub bore with thin machined inner lip
        const boreLip = smoothstep(0.11, 0.135, r);
        cr = lerp(22, 68, boreLip);
        cg = lerp(26, 74, boreLip);
        cb = lerp(34, 86, boreLip);
      } else if (r < 0.415) {
        // Dark anodized billet aluminum center hub hat
        const hatStep = smoothstep(0.365, 0.39, r) * (1 - smoothstep(0.39, 0.415, r));
        const hatSheen = 0.88 + 0.12 * Math.cos(theta * 2 - 0.6);
        const microGrain = (hashFloat(x, y, 1811) - 0.5) * 6;

        cr = (46 + hatStep * 28) * hatSheen + microGrain;
        cg = (52 + hatStep * 30) * hatSheen + microGrain;
        cb = (64 + hatStep * 34) * hatSheen + microGrain;

        // 5 metallic lug bolt sockets
        for (const lug of lugBolts) {
          const ld = Math.hypot(nx - lug.x, ny - lug.y);
          if (ld < 0.052) {
            if (ld < 0.026) {
              cr = 26;
              cg = 30;
              cb = 38;
            } else {
              const collar = 1 - smoothstep(0.026, 0.052, ld);
              cr = lerp(cr, 152, collar * 0.85);
              cg = lerp(cg, 160, collar * 0.85);
              cb = lerp(cb, 174, collar * 0.85);
            }
          }
        }
      } else if (r < 0.445) {
        // Deep undercut shadow groove separating hat and steel friction ring
        const grooveShade = smoothstep(0.415, 0.445, r);
        cr = lerp(26, 95, grooveShade);
        cg = lerp(30, 102, grooveShade);
        cb = lerp(38, 114, grooveShade);
      } else if (r <= 0.945) {
        // Radially brushed metallic steel swept braking surface
        const radialBand = Math.floor(r * 96);
        const bandNoise = (hashFloat(radialBand, 7, 1907) - 0.5) * 18;
        const turnGrooves = Math.sin(r * 195) * 9 + Math.sin(r * 410 + 1.2) * 5;
        const anisoSheen = Math.cos(theta * 2 - 0.7) * 15 + Math.cos(theta * 4 + 0.3) * 6;
        const heatTint = Math.exp(-Math.pow((r - 0.69) / 0.14, 2));

        cr = 186 + bandNoise + turnGrooves + anisoSheen + heatTint * 5;
        cg = 192 + bandNoise + turnGrooves + anisoSheen + heatTint * 1;
        cb = 202 + bandNoise + turnGrooves + anisoSheen - heatTint * 4;

        // Concentric cross-drilled ventilation holes with bright chamfered lips
        for (const hole of drillHoles) {
          if (Math.abs(r - hole.ringR) > drillRadius + 0.025) continue;
          const hd = Math.hypot(nx - hole.x, ny - hole.y);
          if (hd < drillRadius + 0.018) {
            if (hd < drillRadius * 0.78) {
              cr = 16;
              cg = 20;
              cb = 28;
            } else if (hd < drillRadius) {
              const innerWall = smoothstep(drillRadius * 0.78, drillRadius, hd);
              cr = lerp(16, 78, innerWall);
              cg = lerp(20, 84, innerWall);
              cb = lerp(28, 96, innerWall);
            } else {
              const chamfer = 1 - smoothstep(drillRadius, drillRadius + 0.018, hd);
              cr += chamfer * 28;
              cg += chamfer * 28;
              cb += chamfer * 30;
            }
            break;
          }
        }
      } else if (r <= 1.0) {
        // Outer rim machined chamfer & ventilated cast-iron perimeter bevel
        const bevelHighlight = 1 - smoothstep(0.945, 0.968, r);
        const outerDrop = smoothstep(0.962, 1.0, r);
        cr = lerp(196 + bevelHighlight * 22, 64, outerDrop);
        cg = lerp(204 + bevelHighlight * 22, 70, outerDrop);
        cb = lerp(214 + bevelHighlight * 22, 82, outerDrop);
      } else {
        // Outer corner padding outside cylinder cap disk
        cr = 52;
        cg = 58;
        cb = 68;
      }

      const idx = (y * dim + x) * 4;
      setPixel(data, idx, cr, cg, cb);
    }
  }

  return { width: dim, height: dim, data };
}

interface DataTextureConfig {
  wrap: THREE.Wrapping;
  repeat?: readonly [number, number];
  colorSpace: THREE.ColorSpace;
}

function createConfiguredDataTexture(
  buffer: RgbaPixelBuffer,
  config: DataTextureConfig,
): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    buffer.data,
    buffer.width,
    buffer.height,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.wrapS = config.wrap;
  texture.wrapT = config.wrap;
  if (config.repeat) {
    texture.repeat.set(config.repeat[0], config.repeat[1]);
  }
  texture.colorSpace = config.colorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates and configures all 10 procedural automotive PBR DataTextures cleanly
 * without DOM dependencies (safe in both WebGL browsers and Node/Vitest).
 */
export function createAutomotiveTexturePack(): AutomotivePbrTexturePack {
  const paintNormalBuffer = generatePaintFlakeNormalBuffer(128);
  const paintRoughnessBuffer = generatePaintFlakeRoughnessBuffer(128);
  const headlightBuffers = generateHeadlightTextureBuffers(256, 128);
  const taillightBuffers = generateTaillightTextureBuffers(256, 128);
  const grilleBuffers = generateGrilleTextureBuffers(128);
  const tireTreadBuffer = generateTireTreadBumpBuffer(128);
  const brakeRotorBuffer = generateBrakeRotorColorBuffer(128);

  return {
    paintNormalMap: createConfiguredDataTexture(paintNormalBuffer, {
      wrap: THREE.RepeatWrapping,
      repeat: [6, 6],
      colorSpace: THREE.NoColorSpace,
    }),
    paintRoughnessMap: createConfiguredDataTexture(paintRoughnessBuffer, {
      wrap: THREE.RepeatWrapping,
      repeat: [6, 6],
      colorSpace: THREE.NoColorSpace,
    }),
    headlightMap: createConfiguredDataTexture(headlightBuffers.color, {
      wrap: THREE.ClampToEdgeWrapping,
      colorSpace: THREE.SRGBColorSpace,
    }),
    headlightEmissiveMap: createConfiguredDataTexture(headlightBuffers.emissive, {
      wrap: THREE.ClampToEdgeWrapping,
      colorSpace: THREE.SRGBColorSpace,
    }),
    taillightMap: createConfiguredDataTexture(taillightBuffers.color, {
      wrap: THREE.ClampToEdgeWrapping,
      colorSpace: THREE.SRGBColorSpace,
    }),
    taillightEmissiveMap: createConfiguredDataTexture(taillightBuffers.emissive, {
      wrap: THREE.ClampToEdgeWrapping,
      colorSpace: THREE.SRGBColorSpace,
    }),
    grilleMap: createConfiguredDataTexture(grilleBuffers.color, {
      wrap: THREE.RepeatWrapping,
      repeat: [4, 2],
      colorSpace: THREE.SRGBColorSpace,
    }),
    grilleNormalMap: createConfiguredDataTexture(grilleBuffers.normal, {
      wrap: THREE.RepeatWrapping,
      repeat: [4, 2],
      colorSpace: THREE.NoColorSpace,
    }),
    tireTreadBumpMap: createConfiguredDataTexture(tireTreadBuffer, {
      wrap: THREE.RepeatWrapping,
      repeat: [6, 2],
      colorSpace: THREE.NoColorSpace,
    }),
    brakeRotorMap: createConfiguredDataTexture(brakeRotorBuffer, {
      wrap: THREE.ClampToEdgeWrapping,
      colorSpace: THREE.SRGBColorSpace,
    }),
  };
}

/**
 * Releases GPU memory for all 10 textures in an AutomotivePbrTexturePack.
 */
export function disposeAutomotiveTexturePack(pack: AutomotivePbrTexturePack): void {
  pack.paintNormalMap.dispose();
  pack.paintRoughnessMap.dispose();
  pack.headlightMap.dispose();
  pack.headlightEmissiveMap.dispose();
  pack.taillightMap.dispose();
  pack.taillightEmissiveMap.dispose();
  pack.grilleMap.dispose();
  pack.grilleNormalMap.dispose();
  pack.tireTreadBumpMap.dispose();
  pack.brakeRotorMap.dispose();
}
