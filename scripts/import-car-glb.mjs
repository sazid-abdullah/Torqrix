#!/usr/bin/env node
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, quantize, weld } from '@gltf-transform/functions';

const GLB_MAGIC_LE = 0x46546c67; // "glTF"
const GLB_VERSION_2 = 2;
const MAX_RAW_INPUT_BYTES = 50 * 1024 * 1024; // 50 MB raw input ceiling
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024; // 25 MB Torqrix runtime ceiling
const WARN_TEXTURE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB advisory warning threshold

const VALID_ARCHETYPES = new Set(['suv', 'sedan', 'hatchback', 'pickup', 'coupe']);
const VALID_ROTATIONS = new Set([0, 90, 180, 270]);
const SLUG_RE = /^[a-z0-9-]+$/;

function formatSlugAsDisplayName(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function validateRawGlbBytes(buffer, label) {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error(`Input file "${label}" is empty.`);
  }
  if (buffer.byteLength > MAX_RAW_INPUT_BYTES) {
    const mb = (buffer.byteLength / (1024 * 1024)).toFixed(2);
    throw new Error(
      `Input file "${label}" (${mb} MB) exceeds the 50 MB raw .GLB ingestion ceiling.`,
    );
  }
  if (buffer.byteLength < 12) {
    throw new Error(
      `Input file "${label}" is too short to contain a valid binary glTF 2.0 header.`,
    );
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC_LE) {
    throw new Error(
      `Invalid .GLB input "${label}": missing glTF 2.0 binary magic header.`,
    );
  }
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION_2) {
    throw new Error(
      `Unsupported glTF version (${version}) in "${label}". Only glTF 2.0 .GLB is supported.`,
    );
  }
}

function sanitizeSlug(raw) {
  if (typeof raw !== 'string') {
    throw new Error('Missing required option --slug <url-safe-slug>.');
  }
  const slug = raw.trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug) || !/^[a-z0-9]/.test(slug)) {
    throw new Error(
      `Invalid --slug "${raw}". Use lowercase URL-safe characters matching /^[a-z0-9-]+$/ starting with a letter or digit.`,
    );
  }
  return slug;
}

function sanitizeArchetype(raw) {
  if (typeof raw !== 'string') {
    throw new Error(
      'Missing required option --archetype <suv|sedan|hatchback|pickup|coupe>.',
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (!VALID_ARCHETYPES.has(normalized)) {
    throw new Error(
      `Invalid --archetype "${raw}". Must be one of: suv, sedan, hatchback, pickup, coupe.`,
    );
  }
  return normalized;
}

function sanitizeRotation(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return 0;
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || !VALID_ROTATIONS.has(num)) {
    throw new Error(
      `Invalid --rotation "${raw}". Must be one of: 0, 90, 180, 270.`,
    );
  }
  return num;
}

function sanitizeYear(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 1950 || num > 2100) {
    throw new Error(
      `Invalid --year "${raw}". Must be an integer between 1950 and 2100.`,
    );
  }
  return num;
}

function cleanOptionalText(raw) {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

async function writeFileAtomically(targetPath, data) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, targetPath);
  } catch (error) {
    try {
      await unlink(tempPath);
    } catch {
      // Ignore cleanup failure if temp file was never created or already moved
    }
    throw error;
  }
}

async function readOrInitCatalog(catalogPath) {
  let rawText;
  try {
    rawText = await readFile(catalogPath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, models: [] };
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `Existing catalog at "${catalogPath}" is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.models)
  ) {
    throw new Error(
      `Existing catalog at "${catalogPath}" does not match { version: 1, models: [...] }.`,
    );
  }

  return {
    version: 1,
    models: parsed.models.filter((item) => item && typeof item === 'object'),
  };
}

/**
 * Pure Node.js .GLB optimization & catalog upsert helper.
 * Uses pure JS @gltf-transform (KHR_mesh_quantization + dedup + weld + prune)
 * with zero native binaries and zero Draco WASM runtime dependency.
 */
export async function optimizeCarGlbFile(options) {
  if (!options || typeof options !== 'object') {
    throw new Error('optimizeCarGlbFile requires an options object.');
  }

  const rawInPath = options.in ?? options.inputPath;
  if (typeof rawInPath !== 'string' || rawInPath.trim().length === 0) {
    throw new Error('Missing required option --in <path-to-raw.glb>.');
  }

  const inputPath = path.resolve(rawInPath.trim());
  const slug = sanitizeSlug(options.slug);
  const archetype = sanitizeArchetype(options.archetype);
  const rotationYDeg = sanitizeRotation(options.rotationYDeg ?? options.rotation);
  const year = sanitizeYear(options.year);
  const name = cleanOptionalText(options.name) ?? formatSlugAsDisplayName(slug);
  const make = cleanOptionalText(options.make);
  const model = cleanOptionalText(options.model);
  const credit = cleanOptionalText(options.credit);
  const license = cleanOptionalText(options.license);
  const dryRun = Boolean(options.dryRun);
  const silent = Boolean(options.silent);

  const outDir = path.resolve(
    cleanOptionalText(options.outDir) ?? path.join(process.cwd(), 'public', 'models'),
  );
  const catalogPath = path.resolve(
    cleanOptionalText(options.catalogPath ?? options.catalog) ??
      path.join(process.cwd(), 'public', 'models', 'catalog.json'),
  );
  const outputPath = path.join(outDir, `${slug}.glb`);

  const rawFileBytes = await readFile(inputPath);
  validateRawGlbBytes(rawFileBytes, inputPath);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const inputUint8 = new Uint8Array(
    rawFileBytes.buffer,
    rawFileBytes.byteOffset,
    rawFileBytes.byteLength,
  );

  const document = await io.readBinary(inputUint8);
  document.setLogger(
    new Logger(silent ? Logger.Verbosity.SILENT : Logger.Verbosity.WARN),
  );
  await document.transform(dedup(), weld(), prune(), quantize());

  const outputUint8 = await io.writeBinary(document);
  const inputBytes = rawFileBytes.byteLength;
  const outputBytes = outputUint8.byteLength;

  if (outputBytes > MAX_OUTPUT_BYTES) {
    const mb = (outputBytes / (1024 * 1024)).toFixed(2);
    throw new Error(
      `Optimized .GLB "${slug}.glb" (${mb} MB) exceeds the 25 MB Torqrix size limit.`,
    );
  }

  const warnings = [];
  if (outputBytes > WARN_TEXTURE_SIZE_BYTES) {
    const mb = (outputBytes / (1024 * 1024)).toFixed(2);
    warnings.push(
      `Warning: Optimized "${slug}.glb" is ${mb} MB (> 4 MB). Embedded high-resolution textures may be dominating file size; consider downscaling source textures for faster web loading.`,
    );
  }

  const meshCount = document.getRoot().listMeshes().length;
  const savedBytes = inputBytes - outputBytes;
  const savedPercent = inputBytes > 0 ? (savedBytes / inputBytes) * 100 : 0;

  const entry = {
    slug,
    name,
    path: `./models/${slug}.glb`,
    archetype,
    ...(make ? { make } : {}),
    ...(model ? { model } : {}),
    ...(year !== undefined ? { year } : {}),
    rotationYDeg,
    sizeBytes: outputBytes,
    ...(credit ? { credit } : {}),
    ...(license ? { license } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (!dryRun) {
    await writeFileAtomically(outputPath, outputUint8);
    const catalog = await readOrInitCatalog(catalogPath);
    const nextModels = catalog.models.filter((item) => item.slug !== slug);
    nextModels.push(entry);
    nextModels.sort((a, b) => String(a.slug).localeCompare(String(b.slug)));
    const nextCatalog = {
      version: 1,
      models: nextModels,
    };
    await writeFileAtomically(
      catalogPath,
      `${JSON.stringify(nextCatalog, null, 2)}\n`,
    );
  }

  if (!silent) {
    const inKb = (inputBytes / 1024).toFixed(1);
    const outKb = (outputBytes / 1024).toFixed(1);
    const pct = savedPercent.toFixed(1);
    const modeTag = dryRun ? ' [DRY RUN — no files written]' : '';
    console.log(
      `[torqrix import:car] ${slug}${modeTag}: ${inKb} KB -> ${outKb} KB (${pct}% saved) | ${meshCount} mesh(es) | catalog: ${catalogPath}`,
    );
    for (const warning of warnings) {
      console.warn(`[torqrix import:car] ${warning}`);
    }
  }

  return {
    entry,
    inputBytes,
    outputBytes,
    savedBytes,
    savedPercent,
    meshCount,
    outputPath,
    catalogPath,
    dryRun,
    warnings,
  };
}

export function parseCliArgs(argv) {
  const args = {};
  const valueFlags = new Set([
    'in',
    'slug',
    'name',
    'archetype',
    'make',
    'model',
    'year',
    'rotation',
    'credit',
    'license',
    'catalog',
    'out-dir',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument "${token}".`);
    }

    const eqIndex = token.indexOf('=');
    let flagName;
    let flagValue;
    if (eqIndex !== -1) {
      flagName = token.slice(2, eqIndex);
      flagValue = token.slice(eqIndex + 1);
    } else {
      flagName = token.slice(2);
      if (!valueFlags.has(flagName)) {
        throw new Error(`Unknown flag "--${flagName}".`);
      }
      if (i + 1 >= argv.length) {
        throw new Error(`Flag "--${flagName}" requires a value.`);
      }
      flagValue = argv[++i];
    }

    if (!valueFlags.has(flagName)) {
      throw new Error(`Unknown flag "--${flagName}".`);
    }

    if (flagName === 'out-dir') {
      args.outDir = flagValue;
    } else if (flagName === 'catalog') {
      args.catalogPath = flagValue;
    } else if (flagName === 'rotation') {
      args.rotationYDeg = flagValue;
    } else {
      args[flagName] = flagValue;
    }
  }

  return args;
}

function printUsage() {
  console.log(`Usage:
  npm run import:car -- --in <raw.glb> --slug <slug> --archetype <suv|sedan|hatchback|pickup|coupe> [options]

Options:
  --in <path>          Required. Raw glTF 2.0 .GLB file (<= 50 MB)
  --slug <slug>        Required. URL-safe slug matching /^[a-z0-9-]+$/
  --archetype <type>   Required. One of: suv, sedan, hatchback, pickup, coupe
  --name "<Name>"      Optional display name (defaults to formatted slug)
  --make "<Make>"      Optional vehicle make (e.g. Nissan)
  --model "<Model>"    Optional vehicle model (e.g. X-Trail)
  --year <number>      Optional model year (1950-2100)
  --rotation <deg>     Optional Y rotation: 0, 90, 180, 270 (default: 0)
  --credit "<Author>"  Optional model author attribution
  --license "<Text>"   Optional license label (e.g. CC0, CC-BY 4.0)
  --out-dir <dir>      Optional output directory (default: public/models)
  --catalog <path>     Optional catalog manifest path (default: public/models/catalog.json)
  --dry-run            Optimize in memory and report stats without writing files
  --help, -h           Show this help message`);
}

function isDirectCliInvocation() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(process.argv[1]);
  if (process.platform === 'win32') {
    return selfPath.toLowerCase() === invokedPath.toLowerCase();
  }
  return selfPath === invokedPath;
}

if (isDirectCliInvocation()) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exit(0);
    }
    await optimizeCarGlbFile(parsed);
  } catch (error) {
    console.error(
      `[torqrix import:car] Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
