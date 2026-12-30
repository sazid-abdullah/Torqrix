import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CC0_CATALOG_JSON_URL,
  clearCatalogCache,
  clearCc0CatalogCache,
  fetchCatalogGlbBuffer,
  fetchRemoteGlbBuffer,
  findCatalogModelForVehicle,
  loadLocalModelCatalog,
  parseCc0CarCatalog,
  parseLocalModelCatalog,
  sanitizeCatalogModelPath,
  searchCc0CarModels,
  type CatalogCarModel,
  type LocalModelCatalog,
} from '../modelCatalog';
import { MAX_GLB_BYTES, validateGlbBuffer } from '../modelStore';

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
  clearCc0CatalogCache();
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

  it('does NOT cache transient network, HTTP, or JSON errors and recovers once online', async () => {
    const recoveringFetch = vi
      .fn()
      // 1st call: transient network error
      .mockRejectedValueOnce(new Error('Offline'))
      // 2nd call: transient HTTP 503
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({}),
      })
      // 3rd call: transient corrupt JSON
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Truncated JSON');
        },
      })
      // 4th call: recovered online response
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          models: [
            {
              slug: 'recovered-suv',
              name: 'Recovered SUV',
              path: './models/recovered-suv.glb',
              archetype: 'suv',
              rotationYDeg: 0,
              sizeBytes: 320_000,
              updatedAt: '2026-06-01T00:00:00.000Z',
            },
          ],
        }),
      }) as unknown as typeof fetch;

    expect(await loadLocalModelCatalog(recoveringFetch)).toEqual({
      version: 1,
      models: [],
    });
    expect(await loadLocalModelCatalog(recoveringFetch)).toEqual({
      version: 1,
      models: [],
    });
    expect(await loadLocalModelCatalog(recoveringFetch)).toEqual({
      version: 1,
      models: [],
    });

    const recovered = await loadLocalModelCatalog(recoveringFetch);
    expect(recovered.models).toHaveLength(1);
    expect(recovered.models[0].slug).toBe('recovered-suv');
    expect(recoveringFetch).toHaveBeenCalledTimes(4);

    // Subsequent call uses cached successful result without another network request
    const cached = await loadLocalModelCatalog(recoveringFetch);
    expect(cached).toBe(recovered);
    expect(recoveringFetch).toHaveBeenCalledTimes(4);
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

describe('parseCc0CarCatalog', () => {
  it('parses array and envelope schemas, resolves relative mint.gg thumbnails, rejects non-https glbUrls, and filters strictly to vehicles', () => {
    const sampleItems = [
      {
        id: 'suv-1',
        name: 'Urban Explorer SUV',
        category: 'Vehicles',
        glbUrl: 'https://cdn.mint.gg/models/urban-suv.glb',
        url: 'https://mint.gg/models/urban-suv',
        frontImageUrl: '/images/urban-suv.webp',
        triangles: 18420,
        glbBytes: 1_450_000,
      },
      {
        id: 'coupe-2',
        name: 'Track Sports Car',
        category: 'Props',
        glb_url: 'https://cdn.mint.gg/models/track-car.glb',
        pageUrl: 'http://insecure.example/page',
        image: 'https://cdn.mint.gg/thumbs/track-car.png',
        triangleCount: 24_100,
        fileSize: 2_100_000,
        license: 'CC0 Public Domain',
      },
      // Non-vehicle item must be filtered out (even with Cartoon category)
      {
        id: 'chair-3',
        name: 'Wooden Dining Chair',
        category: 'Furniture',
        glbUrl: 'https://cdn.mint.gg/models/chair.glb',
        imageUrl: '/images/chair.png',
      },
      {
        id: 'cartoon-tree',
        name: 'Stylized Oak Tree',
        category: 'Cartoon Nature',
        glbUrl: 'https://cdn.mint.gg/models/tree.glb',
      },
      // Non-https glbUrl must be rejected
      {
        id: 'http-sedan',
        name: 'Insecure Sedan',
        category: 'Cars',
        glbUrl: 'http://cdn.mint.gg/models/sedan.glb',
      },
      {
        id: 'js-truck',
        name: 'Bad Pickup Truck',
        category: 'Vehicles',
        glbUrl: 'javascript:alert(1)',
      },
      // Invalid thumbnail protocols become null while preserving the car entry
      {
        id: 'pickup-4',
        name: 'Utility Pickup',
        category: 'Transport',
        glbUrl: 'https://cdn.mint.gg/models/pickup.glb',
        imageUrl: 'http://insecure.example/pickup.png',
        frontImage: '//evil.example/hijack.png',
        triangles: -10,
        sizeBytes: Number.NaN,
      },
    ];

    const fromArray = parseCc0CarCatalog(sampleItems);
    expect(fromArray).toHaveLength(3);
    expect(fromArray[0]).toEqual({
      id: 'suv-1',
      name: 'Urban Explorer SUV',
      category: 'Vehicles',
      glbUrl: 'https://cdn.mint.gg/models/urban-suv.glb',
      pageUrl: 'https://mint.gg/models/urban-suv',
      thumbnailUrl: 'https://mint.gg/images/urban-suv.webp',
      triangles: 18420,
      sizeBytes: 1_450_000,
      license: 'CC0 1.0',
    });
    // Non-https pageUrl falls back to glbUrl; automotive keyword in name passes even under Props category
    expect(fromArray[1]).toEqual({
      id: 'coupe-2',
      name: 'Track Sports Car',
      category: 'Props',
      glbUrl: 'https://cdn.mint.gg/models/track-car.glb',
      pageUrl: 'https://cdn.mint.gg/models/track-car.glb',
      thumbnailUrl: 'https://cdn.mint.gg/thumbs/track-car.png',
      triangles: 24100,
      sizeBytes: 2_100_000,
      license: 'CC0 Public Domain',
    });
    expect(fromArray[2]).toEqual({
      id: 'pickup-4',
      name: 'Utility Pickup',
      category: 'Transport',
      glbUrl: 'https://cdn.mint.gg/models/pickup.glb',
      pageUrl: 'https://cdn.mint.gg/models/pickup.glb',
      thumbnailUrl: null,
      triangles: null,
      sizeBytes: null,
      license: 'CC0 1.0',
    });

    // Supports { models }, { items }, and { results } envelopes identically
    expect(parseCc0CarCatalog({ models: sampleItems })).toEqual(fromArray);
    expect(parseCc0CarCatalog({ items: sampleItems })).toEqual(fromArray);
    expect(parseCc0CarCatalog({ results: sampleItems })).toEqual(fromArray);
    expect(parseCc0CarCatalog(null)).toEqual([]);
    expect(parseCc0CarCatalog({ unknown: sampleItems })).toEqual([]);
  });
});

describe('searchCc0CarModels', () => {
  it('ranks exact phrase > all tokens > partial token overlap, caps at 12, and caches successful loads', async () => {
    const models = [
      {
        id: 'partial-only',
        name: 'Family Car',
        category: 'Vehicles',
        glbUrl: 'https://cdn.mint.gg/family-car.glb',
      },
      {
        id: 'all-tokens-split',
        name: 'GT Car Sports Edition',
        category: 'Vehicles',
        glbUrl: 'https://cdn.mint.gg/gt-car-sports.glb',
      },
      {
        id: 'exact-phrase',
        name: 'Red Sports Car',
        category: 'Vehicles',
        glbUrl: 'https://cdn.mint.gg/red-sports-car.glb',
      },
      {
        id: 'exact-name',
        name: 'Sports Car',
        category: 'Vehicles',
        glbUrl: 'https://cdn.mint.gg/sports-car.glb',
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `extra-suv-${idx}`,
        name: `Compact SUV ${idx + 1}`,
        category: 'Vehicles',
        glbUrl: `https://cdn.mint.gg/suv-${idx + 1}.glb`,
      })),
    ];

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ models }),
    }) as unknown as typeof fetch;

    const ranked = await searchCc0CarModels('sports car', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      CC0_CATALOG_JSON_URL,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(ranked.map((m) => m.id)).toEqual([
      'exact-name',
      'exact-phrase',
      'all-tokens-split',
      'partial-only',
    ]);

    // Cached call does not refetch; empty query returns first 12 vehicles
    const allFirst12 = await searchCc0CarModels('', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(allFirst12).toHaveLength(12);
    expect(allFirst12[0].id).toBe('partial-only');

    // forceRefresh triggers a fresh network request
    await searchCc0CarModels('suv', fetchMock, true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('fetchRemoteGlbBuffer', () => {
  it('accepts valid glTF 2.0 .GLB over https:', async () => {
    const validGlb = makeMinimalGlbBuffer(96);
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '96' }),
      arrayBuffer: async () => validGlb,
    }) as unknown as typeof fetch;

    const loaded = await fetchRemoteGlbBuffer(
      'https://cdn.mint.gg/models/sedan.glb',
      okFetch,
    );
    expect(loaded.byteLength).toBe(96);
    expect(validateGlbBuffer(loaded).valid).toBe(true);
    expect(okFetch).toHaveBeenCalledWith(
      'https://cdn.mint.gg/models/sedan.glb',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('rejects non-https URLs before calling fetch', async () => {
    const neverFetch = vi.fn() as unknown as typeof fetch;

    await expect(
      fetchRemoteGlbBuffer('http://cdn.mint.gg/models/sedan.glb', neverFetch),
    ).rejects.toThrow(/https/i);
    await expect(
      fetchRemoteGlbBuffer('javascript:alert(1)', neverFetch),
    ).rejects.toThrow(/https/i);
    await expect(fetchRemoteGlbBuffer('not a url', neverFetch)).rejects.toThrow(
      /invalid url/i,
    );
    expect(neverFetch).not.toHaveBeenCalled();
  });

  it('rejects oversize Content-Length before reading arrayBuffer()', async () => {
    const arrayBufferSpy = vi.fn().mockResolvedValue(makeMinimalGlbBuffer(64));
    const hugeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-length': String(MAX_GLB_BYTES + 1024),
      }),
      arrayBuffer: arrayBufferSpy,
    }) as unknown as typeof fetch;

    await expect(
      fetchRemoteGlbBuffer('https://cdn.mint.gg/huge-car.glb', hugeFetch),
    ).rejects.toThrow(/25 MB/i);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });

  it('rejects corrupt magic headers and returns a helpful CORS/network fallback error on fetch failure', async () => {
    const badMagic = new Uint8Array([
      0xde, 0xad, 0xbe, 0xef, 0, 0, 0, 0, 0, 0, 0, 0,
    ]).buffer;
    const corruptFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '12' }),
      arrayBuffer: async () => badMagic,
    }) as unknown as typeof fetch;

    await expect(
      fetchRemoteGlbBuffer('https://cdn.mint.gg/corrupt.glb', corruptFetch),
    ).rejects.toThrow(/magic header/i);

    const corsBlockedFetch = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;

    await expect(
      fetchRemoteGlbBuffer('https://cdn.mint.gg/cors-blocked.glb', corsBlockedFetch),
    ).rejects.toThrow(/CORS.*Download \.GLB.*drag & drop/i);

    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    const timeoutFetch = vi
      .fn()
      .mockRejectedValue(abortErr) as unknown as typeof fetch;

    await expect(
      fetchRemoteGlbBuffer('https://cdn.mint.gg/slow.glb', timeoutFetch),
    ).rejects.toThrow(/timed out/i);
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
