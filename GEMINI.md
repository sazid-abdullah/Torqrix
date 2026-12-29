# Torqrix — Architectural Invariants & Engineering Guide

## 1. Tech Stack
- **Build & Dev**: Vite 8 (`base: './'` for static / GitHub Pages compatibility)
- **UI**: React 19 + TypeScript (`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`)
- **3D Rendering**: Three.js (`three`), `@react-three/fiber`, `@react-three/drei`
- **State**: Zustand 5 (`src/store/useGarageStore.ts`)
- **Icons**: `lucide-react`
- **Testing**: Vitest 5 (`environment: 'node'`)

## 2. Folder Boundaries
Keep modules strictly layered so domain logic remains pure, deterministic, and testable in Node without a DOM or WebGL context:
- `src/types/` — Shared domain TypeScript interfaces and literal unions (`vehicle.ts`). Zero runtime dependencies on React, Zustand, or Three.js.
- `src/data/` — Static catalogs and immutable seed templates (`defaultParts.ts`).
- `src/lib/` — Pure domain functions, resolvers, health math, and storage adapters (`carResolver.ts`, `storage.ts`). Unit tests live under `src/lib/__tests__/`.
- `src/store/` — Zustand state stores (`useGarageStore.ts`) orchestrating domain helpers and persistence. No React JSX or Three.js scene code.
- `src/scene/` *(Step 2+)* — Three.js / React Three Fiber 3D vehicle archetypes, camera rig, lighting, and interactive part hotspots. Reads from `useGarageStore` and `VehicleDimensions`; never mutates domain math inline.
- `src/components/` *(Step 2+)* — Reusable UI chrome, drawers, inspectors, and forms.
- `src/index.css` — Single source of truth for design tokens (dark default + `[data-theme="light"]`) and layout/component styling.

## 3. Styling & Visual Invariants
- **Brand Palette (Dark Default)**:
  - Canvas background: `#0B0F1A` (`--bg-canvas`)
  - Elevated card surface: `#111827` (`--bg-surface`)
  - Hairline border: `#1F2937` (`--border-subtle`)
  - Muted slate surface/control: `#334155` (`--surface-slate`)
  - Primary crisp text: `#F8FAFC` (`--text-primary`)
  - Electric blue-cyan accent: `#0EA5E9` (`--accent-primary`)
- **Light Theme**: All semantic tokens MUST have matching overrides under `[data-theme="light"]`.
- **Zero `backdrop-filter` Rule**: Never use `backdrop-filter` or `-webkit-backdrop-filter` anywhere in CSS. Keep overlays opaque or solid-tinted for consistent WebGL compositor performance and crisp readability.
- **No Inline Theme Hex Colors in TSX**: Never hardcode theme hex colors in `.tsx` files; always reference CSS custom properties (`var(--...)`) or CSS classes defined in `src/index.css`. (User-chosen vehicle paint swatches stored in vehicle data are data values, not UI theme tokens.)

## 4. Normalized 3D Car Coordinate Convention
All part anchors (`VehiclePart.anchor: [x, y, z]`) use a dimensionless, archetype-independent normalized car bounding-box coordinate system (right-handed Three.js axes):
- **`+Z` = Front** of the vehicle (`z = +1` is the foremost nose/bumper tip; `z = -1` is the rearmost bumper/exhaust tip).
- **`+Y` = Up** from the ground contact plane (`y = 0` is ground/road level; `y = 1` is the highest roof point).
- **`X` = Lateral Width** across the vehicle (`x in [-1, 1]`, where `x = 0` is the centerline; looking from behind toward `+Z`, `+X` is the vehicle's left side and `-X` is the vehicle's right side).
- **Bounds Invariant**: Every part anchor MUST satisfy:
  - `x in [-1, 1]`
  - `y in [0, 1]`
  - `z in [-1, 1]`
- Converting normalized coordinates to world meters for a vehicle with `VehicleDimensions`:
  - `worldX = anchor[0] * (dimensions.widthM / 2)`
  - `worldY = anchor[1] * dimensions.heightM`
  - `worldZ = anchor[2] * (dimensions.lengthM / 2)`

## 5. Dual Mesh + Hotspot Architecture
Every `VehiclePart` binds to the 3D scene through two complementary identifiers:
1. **`meshKey: string`** — Semantic mesh group key (e.g., `ext_hood`, `wheel_fl`, `mech_engine_block`) used by procedural Three.js archetype builders (and future external GLTF models) to highlight, color-code by health/status, or isolate geometry across `exterior`, `interior`, and `xray` view modes.
2. **`anchor: [number, number, number]`** — Normalized 3D coordinate used to place interactive pin hotspots, callout lines, and camera focus targets regardless of whether an underlying mesh is occluded, simplified, or swapped between archetypes.

This dual binding decouples maintenance records from specific 3D geometry so switching archetypes or upgrading meshes never breaks part selection or service history.

## 6. Persistence & Data Resilience
- Primary storage: IndexedDB (`torqrix_db`, object store `kv`).
- Automatic fallback chain: `IndexedDB` -> `localStorage` -> in-memory map (Node/test or restricted browser contexts).
- Every persisted payload is runtime-validated before hydration; corrupted JSON or malformed shapes fall back cleanly without throwing or crashing boot.

## 7. Verification Commands
All three commands MUST exit with code `0` before marking any milestone complete:
```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```
