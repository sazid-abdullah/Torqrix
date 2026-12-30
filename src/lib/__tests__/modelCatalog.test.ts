import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearCatalogCache,
  fetchCatalogGlbBuffer,
  findCatalogModelForVehicle,
  loadLocalModelCatalog,
  parseLocalModelCatalog,
  sanitizeCatalogModelPath,
  type CatalogCarModel,
  type LocalModelCatalog,
} from '../modelCatalog';
import { validateGlbBuffer } from '../modelStore';

interface NodeFsPromises {
  mkdtemp: (prefix: string) => Promise<string>;
  readFile: {
    (filePath: string): Promise<Uint8Array>;
    (filePath: string, encoding: 'utf8'): Promise<string>;
  };
  rm: (target: string, options?: { recursive?: boolean; force?: boolean }) => Promise<void>;
  stat: (target: string) => Promise<unknown>;
  writeFile: (filePath: string, data: Uint8Array | string) => Promise<void>;
}

interface NodeOs {
  tmpdir: () => string;
}

interface NodePath {
  join: (...segments: string[]) => string;
}

async function loadNodeBuiltins(): Promise<{
  fs: NodeFsPromises;
  os: NodeOs;
  path: NodePath;
}> {
  const fsId = 'node:fs/promises';
  const osId = 'node:os';
  const pathId = 'node:path';
  const [fsMod, osMod, pathMod] = await Promise.all([
    import(/* @vite-ignore */ fsId),
    import(/* @vite-ignore */ osId),
    import(/* @vite-ignore */ pathId),
  ]);
  return {
    fs: fsMod as NodeFsPromises,
    os: (osMod as { default: NodeOs }).default,
    path: (pathMod as { default: NodePath }).default,
  };
}

interface OptimizeCarGlbOptions {
  in?: string;
  inputPath?: string;
  slug: string;
  name?: string;
  archetype: 'suv' | 'sedan' | 'hatchback' | 'pickup' | 'coupe';
  make?: string;
  model?: string;
  year?: number | string;
  rotationYDeg?: number | string;
  credit?: string;
  license?: string;
  outDir?: string;
  catalogPath?: string;
  dryRun?: boolean;
  silent?: boolean;
}

interface OptimizeCarGlbResult {
  entry: CatalogCarModel;
  inputBytes: number;
  outputBytes: number;
  savedBytes: number;
  savedPercent: number;
  meshCount: number;
  outputPath: string;
  catalogPath: string;
  dryRun: boolean;
  warnings: string[];
}

async function loadImportCarCli(): Promise<{
  optimizeCarGlbFile: (options: OptimizeCarGlbOptions) => Promise<OptimizeCarGlbResult>;
}> {
  const scriptUrl = new URL('../../../scripts/import-car-glb.mjs', import.meta.url).href;
  return (await import(/* @vite-ignore */ scriptUrl)) as {
    optimizeCarGlbFile: (options: OptimizeCarGlbOptions) => Promise<OptimizeCarGlbResult>;
  };
}

function makeMinimalGlbBuffer(byteLength = 64): ArrayBuffer {
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, byteLength, true);
  return buf;
}

async function buildTinyValidGltfGlbBytes(): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer('main');

  // Simple double-triangle quad with duplicate vertices so dedup/weld/quantize exercise real geometry
  const positions = new Float32Array([
    -1, 0, -2,
    1, 0, -2,
    1, 1, 2,
    -1, 0, -2,
    1, 1, 2,
    -1, 1, 2,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);

  const posAccessor = doc
    .createAccessor('POSITION')
    .setType('VEC3')
    .setArray(positions)
    .setBuffer(buffer);
  const normAccessor = doc
    .createAccessor('NORMAL')
    .setType('VEC3')
    .setArray(normals)
    .setBuffer(buffer);

  const material = doc
    .createMaterial('BodyPaint')
    .setBaseColorFactor([0.12, 0.18, 0.25, 1])
    .setMetallicFactor(0.4)
    .setRoughnessFactor(0.3);

  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', posAccessor)
    .setAttribute('NORMAL', normAccessor)
    .setMaterial(material);

  const mesh = doc.createMesh('ext_hood').addPrimitive(primitive);
  const node = doc.createNode('CarBody').setMesh(mesh);
  doc.createScene('Scene').addChild(node);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  return io.writeBinary(doc);
}

afterEach(() => {
  clearCatalogCache();
});

describe('sanitizeCatalogModelPath', () => {
  it('accepts safe relative ./models/*.glb paths and rejects traversal, URLs, queries, and non-GLB extensions', () => {
    expect(sanitizeCatalogModelPath('./models/nissan-xtrail-2014.glb')).toBe(
      './models/nissan-xtrail-2014.glb',
    );
    expect(sanitizeCatalogModelPath('  ./models/fleet_suv.v1.GLB  ')).toBe(
      './models/fleet_suv.v1.GLB',
    );

    expect(sanitizeCatalogModelPath('../secret.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/../secret.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/a..b.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('https://evil.com/car.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('http://localhost/models/car.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('/models/car.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/sub/car.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/a.png')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/a.glb?x=1')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/a.glb#frag')).toBeNull();
    expect(sanitizeCatalogModelPath('./models/.hidden.glb')).toBeNull();
    expect(sanitizeCatalogModelPath('')).toBeNull();
  });
});

describe('parseLocalModelCatalog', () => {
  it('preserves valid sanitized entries and drops malformed entries without throwing', () => {
    const parsed = parseLocalModelCatalog({
      version: 1,
      models: [
        {
          slug: 'nissan-xtrail-2014',
          name: '2014 Nissan X-Trail',
          path: './models/nissan-xtrail-2014.glb',
          archetype: 'suv',
          make: 'Nissan',
          model: 'X-Trail',
          year: 2014,
          rotationYDeg: 90,
          sizeBytes: 1_250_000,
          credit: 'Studio Author',
          license: 'CC-BY 4.0',
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        // Duplicate slug should be dropped
        {
          slug: 'nissan-xtrail-2014',
          name: 'Duplicate',
          path: './models/dup.glb',
          archetype: 'suv',
          rotationYDeg: 0,
          sizeBytes: 1000,
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        // Unsafe URL path
        {
          slug: 'evil-car',
          name: 'Evil',
          path: 'https://evil.com/car.glb',
          archetype: 'sedan',
          rotationYDeg: 0,
          sizeBytes: 1000,
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        // Invalid archetype
        {
          slug: 'spaceship',
          name: 'Spaceship',
          path: './models/spaceship.glb',
          archetype: 'spaceship',
          rotationYDeg: 0,
          sizeBytes: 1000,
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        // Negative sizeBytes
        {
          slug: 'bad-size',
          name: 'Bad Size',
          path: './models/bad-size.glb',
          archetype: 'coupe',
          rotationYDeg: 0,
          sizeBytes: -50,
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        null,
        'corrupt',
      ],
    });

    expect(parsed.version).toBe(1);
    expect(parsed.models).toHaveLength(1);
    expect(parsed.models[0]).toEqual({
      slug: 'nissan-xtrail-2014',
      name: '2014 Nissan X-Trail',
      path: './models/nissan-xtrail-2014.glb',
      archetype: 'suv',
      make: 'Nissan',
      model: 'X-Trail',
      year: 2014,
      rotationYDeg: 90,
      sizeBytes: 1_250_000,
      credit: 'Studio Author',
      license: 'CC-BY 4.0',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });

    // Wrong version / non-object safely produces empty catalog
    expect(parseLocalModelCatalog(null)).toEqual({ version: 1, models: [] });
    expect(parseLocalModelCatalog({ version: 2, models: [] })).toEqual({
      version: 1,
      models: [],
    });
  });
});

describe('findCatalogModelForVehicle', () => {
  const catalog: LocalModelCatalog = {
    version: 1,
    models: [
      {
        slug: 'toyota-corolla-2020',
        name: '2020 Toyota Corolla',
        path: './models/toyota-corolla-2020.glb',
        archetype: 'sedan',
        make: 'Toyota',
        model: 'Corolla',
        year: 2020,
        rotationYDeg: 0,
        sizeBytes: 900_000,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
      {
        slug: 'nissan-xtrail-2014',
        name: '2014 Nissan X-Trail',
        path: './models/nissan-xtrail-2014.glb',
        archetype: 'suv',
        make: 'Nissan',
        model: 'X-Trail',
        year: 2014,
        rotationYDeg: 90,
        sizeBytes: 1_200_000,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
      {
        slug: 'nissan-xtrail-2019',
        name: '2019 Nissan X-Trail',
        path: './models/nissan-xtrail-2019.glb',
        archetype: 'suv',
        make: 'Nissan',
        model: 'X-Trail',
        year: 2019,
        rotationYDeg: 0,
        sizeBytes: 1_300_000,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
      {
        slug: 'fleet-suv',
        name: 'Generic Studio SUV',
        path: './models/fleet-suv.glb',
        archetype: 'suv',
        rotationYDeg: 0,
        sizeBytes: 800_000,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
    ],
  };

  it('matches exact make + model + year with highest priority', () => {
    const match = findCatalogModelForVehicle(catalog, {
      make: 'nissan',
      model: 'X Trail',
      year: 2014,
      archetype: 'suv',
    });
    expect(match?.slug).toBe('nissan-xtrail-2014');
  });

  it('falls back to exact make + model with closest year when exact year is absent', () => {
    const match2018 = findCatalogModelForVehicle(catalog, {
      make: 'Nissan',
      model: 'X-Trail',
      year: 2018,
      archetype: 'suv',
    });
    expect(match2018?.slug).toBe('nissan-xtrail-2019');

    const match2015 = findCatalogModelForVehicle(catalog, {
      make: 'Nissan',
      model: 'X-Trail',
      year: 2015,
      archetype: 'suv',
    });
    expect(match2015?.slug).toBe('nissan-xtrail-2014');
  });

  it('falls back to generic archetype fleet model (!make && !model) when make/model has no match', () => {
    const match = findCatalogModelForVehicle(catalog, {
      make: 'Honda',
      model: 'CR-V',
      year: 2022,
      archetype: 'suv',
    });
    expect(match?.slug).toBe('fleet-suv');
  });

  it('returns null when no match exists and never falsely matches a specific model to an unrelated car of the same archetype', () => {
    // Catalog has a specific Toyota Corolla sedan, but NO generic sedan fallback
    const civicMatch = findCatalogModelForVehicle(catalog, {
      make: 'Honda',
      model: 'Civic',
      year: 2020,
      archetype: 'sedan',
    });
    expect(civicMatch).toBeNull();

    const coupeMatch = findCatalogModelForVehicle(catalog, {
      make: 'Porsche',
      model: '911',
      year: 2021,
      archetype: 'coupe',
    });
    expect(coupeMatch).toBeNull();
  });
});

describe('loadLocalModelCatalog & fetchCatalogGlbBuffer', () => {
  it('fetches, parses, and caches catalog.json and handles 404/offline/invalid JSON gracefully', async () => {
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        version: 1,
        models: [
          {
            slug: 'fleet-sedan',
            name: 'Fleet Sedan',
            path: './models/fleet-sedan.glb',
            archetype: 'sedan',
            rotationYDeg: 0,
            sizeBytes: 512_000,
            updatedAt: '2026-06-01T00:00:00.000Z',
          },
        ],
      }),
    }) as unknown as typeof fetch;

    const first = await loadLocalModelCatalog(okFetch);
    expect(first.models).toHaveLength(1);
    expect(first.models[0].slug).toBe('fleet-sedan');

    // Cached second call does not trigger fetch again
    const second = await loadLocalModelCatalog(okFetch);
    expect(second).toBe(first);
    expect(okFetch).toHaveBeenCalledTimes(1);

    // 404 gracefully returns empty catalog
    const notFoundFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    }) as unknown as typeof fetch;
    const empty404 = await loadLocalModelCatalog(notFoundFetch, true);
    expect(empty404).toEqual({ version: 1, models: [] });

    // Offline network rejection gracefully returns empty catalog
    const offlineFetch = vi
      .fn()
      .mockRejectedValue(new Error('Network offline')) as unknown as typeof fetch;
    const emptyOffline = await loadLocalModelCatalog(offlineFetch, true);
    expect(emptyOffline).toEqual({ version: 1, models: [] });

    // Invalid JSON gracefully returns empty catalog
    const badJsonFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    }) as unknown as typeof fetch;
    const emptyBadJson = await loadLocalModelCatalog(badJsonFetch, true);
    expect(emptyBadJson).toEqual({ version: 1, models: [] });
  });

  it('fetches and validates valid catalog .GLB buffers and rejects unsafe paths or corrupted payloads', async () => {
    const validEntry: CatalogCarModel = {
      slug: 'nissan-xtrail-2014',
      name: '2014 Nissan X-Trail',
      path: './models/nissan-xtrail-2014.glb',
      archetype: 'suv',
      rotationYDeg: 0,
      sizeBytes: 64,
      updatedAt: '2026-06-01T00:00:00.000Z',
    };

    const validGlb = makeMinimalGlbBuffer(64);
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => validGlb,
    }) as unknown as typeof fetch;

    const loaded = await fetchCatalogGlbBuffer(validEntry, okFetch);
    expect(loaded.byteLength).toBe(64);
    expect(validateGlbBuffer(loaded, validEntry.path).valid).toBe(true);
    expect(okFetch).toHaveBeenCalledWith('./models/nissan-xtrail-2014.glb');

    // Rejects unsafe path before calling fetch
    const unsafeEntry: CatalogCarModel = {
      ...validEntry,
      path: 'https://evil.com/car.glb',
    };
    const neverFetch = vi.fn() as unknown as typeof fetch;
    await expect(fetchCatalogGlbBuffer(unsafeEntry, neverFetch)).rejects.toThrow(
      /unsafe/i,
    );
    expect(neverFetch).not.toHaveBeenCalled();

    // Rejects corrupted non-GLB payload
    const badMagic = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]).buffer;
    const corruptFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => badMagic,
    }) as unknown as typeof fetch;
    await expect(fetchCatalogGlbBuffer(validEntry, corruptFetch)).rejects.toThrow(
      /magic header/i,
    );

    // Rejects HTTP 404
    const err404Fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0),
    }) as unknown as typeof fetch;
    await expect(fetchCatalogGlbBuffer(validEntry, err404Fetch)).rejects.toThrow(/404/);
  });
});

describe('optimizeCarGlbFile CLI pipeline', () => {
  it('optimizes a valid glTF 2.0 .GLB in a temp directory, verifies output GLB, and upserts catalog.json', async () => {
    const { fs, os, path } = await loadNodeBuiltins();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'torqrix-glb-cli-'));

    try {
      const { optimizeCarGlbFile } = await loadImportCarCli();
      const rawGlbPath = path.join(tempDir, 'raw-xtrail.glb');
      const outDir = path.join(tempDir, 'out-models');
      const catalogPath = path.join(tempDir, 'catalog.json');

      const rawBytes = await buildTinyValidGltfGlbBytes();
      await fs.writeFile(rawGlbPath, rawBytes);

      // 1. Dry run reports stats without writing output files
      const dryResult = await optimizeCarGlbFile({
        in: rawGlbPath,
        slug: 'nissan-xtrail-2014',
        name: '2014 Nissan X-Trail',
        archetype: 'suv',
        make: 'Nissan',
        model: 'X-Trail',
        year: 2014,
        rotationYDeg: 90,
        outDir,
        catalogPath,
        dryRun: true,
        silent: true,
      });
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.outputBytes).toBeGreaterThan(0);
      expect(dryResult.meshCount).toBe(1);
      await expect(fs.stat(dryResult.outputPath)).rejects.toThrow();
      await expect(fs.stat(catalogPath)).rejects.toThrow();

      // 2. Real run writes optimized .GLB + creates catalog.json
      const result = await optimizeCarGlbFile({
        in: rawGlbPath,
        slug: 'nissan-xtrail-2014',
        name: '2014 Nissan X-Trail',
        archetype: 'suv',
        make: 'Nissan',
        model: 'X-Trail',
        year: 2014,
        rotationYDeg: 90,
        credit: 'Torqrix Test',
        license: 'CC0',
        outDir,
        catalogPath,
        silent: true,
      });

      const outFileBytes = await fs.readFile(result.outputPath);
      const outArrayBuffer = outFileBytes.buffer.slice(
        outFileBytes.byteOffset,
        outFileBytes.byteOffset + outFileBytes.byteLength,
      ) as ArrayBuffer;
      expect(validateGlbBuffer(outArrayBuffer, 'nissan-xtrail-2014.glb')).toEqual({
        valid: true,
      });

      // Verify optimized .GLB parses cleanly back with @gltf-transform (including KHR_mesh_quantization)
      const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
      const roundTripped = await io.readBinary(new Uint8Array(outArrayBuffer));
      expect(roundTripped.getRoot().listMeshes()).toHaveLength(1);

      // Verify catalog.json parses cleanly through parseLocalModelCatalog
      const catalogJson = JSON.parse(await fs.readFile(catalogPath, 'utf8')) as unknown;
      const parsedCatalog = parseLocalModelCatalog(catalogJson);
      expect(parsedCatalog.version).toBe(1);
      expect(parsedCatalog.models).toHaveLength(1);
      expect(parsedCatalog.models[0]).toMatchObject({
        slug: 'nissan-xtrail-2014',
        name: '2014 Nissan X-Trail',
        path: './models/nissan-xtrail-2014.glb',
        archetype: 'suv',
        make: 'Nissan',
        model: 'X-Trail',
        year: 2014,
        rotationYDeg: 90,
        sizeBytes: outArrayBuffer.byteLength,
        credit: 'Torqrix Test',
        license: 'CC0',
      });

      // 3. Upsert another model with an alphabetically earlier slug and verify deterministic sorting
      await optimizeCarGlbFile({
        in: rawGlbPath,
        slug: 'fleet-suv',
        archetype: 'suv',
        outDir,
        catalogPath,
        silent: true,
      });
      const updatedCatalog = parseLocalModelCatalog(
        JSON.parse(await fs.readFile(catalogPath, 'utf8')) as unknown,
      );
      expect(updatedCatalog.models.map((m) => m.slug)).toEqual([
        'fleet-suv',
        'nissan-xtrail-2014',
      ]);

      // 4. Rejects non-GLB raw input cleanly
      const badFile = path.join(tempDir, 'not-a-glb.glb');
      await fs.writeFile(badFile, new TextEncoder().encode('NOT_A_GLB_FILE_HEADER'));
      await expect(
        optimizeCarGlbFile({
          in: badFile,
          slug: 'bad-car',
          archetype: 'sedan',
          outDir,
          catalogPath,
          silent: true,
        }),
      ).rejects.toThrow(/magic header/i);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
