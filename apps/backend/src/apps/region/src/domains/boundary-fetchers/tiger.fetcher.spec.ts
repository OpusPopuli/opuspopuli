import { Test, TestingModule } from '@nestjs/testing';
import { TigerFetcher, displaySourceKey } from './tiger.fetcher';
import type { TigerLayerConfig } from '@opuspopuli/region-provider';
import type { RegionContext } from './arcgis.utils';

// ---------------------------------------------------------------------------
// Global fetch mock. The fetcher constructs ArcGIS REST URLs and calls
// fetch() directly via the shared `fetchPaginatedGeoJSON` helper — we stub
// `globalThis.fetch` so every test can prescribe a deterministic
// FeatureCollection without going over the network.
// ---------------------------------------------------------------------------
const realFetch = globalThis.fetch;
const fetchMock = jest.fn() as jest.MockedFunction<typeof globalThis.fetch>;

beforeAll(() => {
  globalThis.fetch = fetchMock;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});
beforeEach(() => {
  fetchMock.mockReset();
});

/**
 * Build a Response-like object that mirrors the `f=geojson` shape returned
 * by ArcGIS MapServer endpoints. Keep `.ok = true` for the happy path —
 * the error tests override individually.
 */
function mockGeoJSONResponse(features: object[]): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ type: 'FeatureCollection', features }),
  } as unknown as Response;
}

const CA_CTX: RegionContext = { fipsCode: '06', stateCode: 'CA' };
const OCD_PREFIX = 'ocd-division/country:us/state:ca';

describe('TigerFetcher', () => {
  let fetcher: TigerFetcher;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TigerFetcher],
    }).compile();
    fetcher = module.get(TigerFetcher);
  });

  describe('URL + WHERE construction', () => {
    it('uses the default WHERE clause and TIGER base URL when the layer omits where', async () => {
      fetchMock.mockResolvedValueOnce(mockGeoJSONResponse([]));
      const layer: TigerLayerConfig = {
        layer: 'State_County/MapServer/1',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = String(fetchMock.mock.calls[0][0]);
      expect(calledUrl).toContain(
        'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query',
      );
      // The default WHERE is `STATE='${fipsCode}'`, URL-encoded to STATE%3D%2706%27
      expect(calledUrl).toContain('where=STATE%3D%2706%27');
      expect(calledUrl).toContain('outFields=GEOID%2CNAME');
      expect(calledUrl).toContain('f=geojson');
    });

    it('substitutes ${stateCode} when used in a layer-specified WHERE', async () => {
      fetchMock.mockResolvedValueOnce(mockGeoJSONResponse([]));
      const layer: TigerLayerConfig = {
        layer: 'X/MapServer/0',
        where: "STATEABV='${stateCode}'",
        outFields: 'NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      const calledUrl = String(fetchMock.mock.calls[0][0]);
      expect(calledUrl).toContain('where=STATEABV%3D%27CA%27');
    });
  });

  describe('feature → BoundaryRow mapping', () => {
    it('builds a row with the default fipsField (GEOID) and the verbatim NAME for counties', async () => {
      fetchMock.mockResolvedValueOnce(
        mockGeoJSONResponse([
          {
            type: 'Feature',
            properties: { GEOID: '06001', NAME: 'Alameda County' },
            geometry: { type: 'Polygon', coordinates: [] },
          },
        ]),
      );
      const layer: TigerLayerConfig = {
        layer: 'State_County/MapServer/1',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
        ocdIdSegment: '/county:${name}',
      };

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({
        name: 'Alameda County', // verbatim — no nameTemplate
        type: 'COUNTY',
        vintage: '',
        level: 'COUNTY',
        stateCode: 'CA',
        fipsCode: '06001',
        ocdId: 'ocd-division/country:us/state:ca/county:alameda_county',
        geometryGeoJSON: { type: 'Polygon', coordinates: [] },
      });
    });

    it('applies the fipsPrefix when configured (state senate districts)', async () => {
      fetchMock.mockResolvedValueOnce(
        mockGeoJSONResponse([
          {
            type: 'Feature',
            properties: { GEOID: '06001', SLDUST: '011' },
            geometry: { type: 'Polygon', coordinates: [] },
          },
        ]),
      );
      const layer: TigerLayerConfig = {
        layer: 'Legislative/MapServer/1',
        outFields: 'GEOID,SLDUST',
        jurisdictionType: 'STATE_SENATE_DISTRICT',
        level: 'STATE',
        nameField: 'SLDUST',
        fipsPrefix: 'sldu-',
        districtField: 'SLDUST',
        ocdIdSegment: '/sldu:${district}',
        nameTemplate: 'California State Senate District ${district}',
      };

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(rows[0].fipsCode).toBe('sldu-06001');
      // The code before the prefix, for adopting a row written without it (#1526).
      expect(rows[0].unprefixedFipsCode).toBe('06001');
      // districtField stripped leading zeros: '011' → '11'
      expect(rows[0].name).toBe('California State Senate District 11');
      expect(rows[0].ocdId).toBe('ocd-division/country:us/state:ca/sldu:11');
    });

    it('keeps the OCD-ID name segment normalized (whitespace→underscore, lowercased)', async () => {
      fetchMock.mockResolvedValueOnce(
        mockGeoJSONResponse([
          {
            type: 'Feature',
            properties: { GEOID: '06037', NAME: 'San   Francisco' },
            geometry: { type: 'Polygon', coordinates: [] },
          },
        ]),
      );
      const layer: TigerLayerConfig = {
        layer: 'Places_CouSub_ConCity_SubMCD/MapServer/4',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'CITY',
        level: 'MUNICIPAL',
        nameField: 'NAME',
        ocdIdSegment: '/place:${name}',
      };

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      // Multiple whitespace collapses to a single underscore, lowercased.
      expect(rows[0].ocdId).toBe(
        'ocd-division/country:us/state:ca/place:san_francisco',
      );
      // nameTemplate omitted → name verbatim.
      expect(rows[0].name).toBe('San   Francisco');
    });

    it('skips features missing the nameField', async () => {
      fetchMock.mockResolvedValueOnce(
        mockGeoJSONResponse([
          {
            type: 'Feature',
            properties: { GEOID: '06001' /* no NAME */ },
            geometry: { type: 'Polygon', coordinates: [] },
          },
          {
            type: 'Feature',
            properties: { GEOID: '06013', NAME: 'Contra Costa County' },
            geometry: { type: 'Polygon', coordinates: [] },
          },
        ]),
      );
      const layer: TigerLayerConfig = {
        layer: 'State_County/MapServer/1',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe('Contra Costa County');
    });

    it('skips features with no geometry', async () => {
      fetchMock.mockResolvedValueOnce(
        mockGeoJSONResponse([
          {
            type: 'Feature',
            properties: { GEOID: '06001', NAME: 'Alameda County' },
            geometry: null,
          },
        ]),
      );
      const layer: TigerLayerConfig = {
        layer: 'State_County/MapServer/1',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(rows).toEqual([]);
    });
  });

  describe('error handling', () => {
    it('returns empty array (and does not throw) when TIGER returns HTTP 500', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      } as unknown as Response);

      const layer: TigerLayerConfig = {
        layer: 'X/MapServer/0',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      await expect(fetcher.fetch(layer, CA_CTX, OCD_PREFIX)).resolves.toEqual(
        [],
      );
    });

    it('returns empty array when fetch throws (network error / timeout)', async () => {
      fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));

      const layer: TigerLayerConfig = {
        layer: 'X/MapServer/0',
        outFields: 'GEOID,NAME',
        jurisdictionType: 'COUNTY',
        level: 'COUNTY',
        nameField: 'NAME',
      };

      await expect(fetcher.fetch(layer, CA_CTX, OCD_PREFIX)).resolves.toEqual(
        [],
      );
    });
  });

  describe('layerName resolution (vintage-safe addressing)', () => {
    // Mirrors the incident: the config said index 0, Census prepended the
    // 120th-Congress vintage, and production ingested next Congress's map
    // as the current one. With layerName, identity is pinned to the name.
    const directory = {
      layers: [
        { id: 0, name: '120th Congressional Districts' },
        { id: 4, name: '119th Congressional Districts' },
      ],
    };

    function mockDirectoryResponse(body: object): Response {
      return {
        ok: true,
        status: 200,
        json: async () => body,
      } as unknown as Response;
    }

    const layer: TigerLayerConfig = {
      layer: 'Legislative/MapServer',
      layerName: '119th Congressional Districts',
      outFields: 'GEOID,NAME,CD119',
      jurisdictionType: 'CONGRESSIONAL_DISTRICT',
      level: 'FEDERAL',
      nameField: 'NAME',
      districtField: 'CD119',
    };

    it('queries the index the NAME resolves to, not a hardcoded one', async () => {
      fetchMock.mockResolvedValueOnce(mockDirectoryResponse(directory));
      fetchMock.mockResolvedValueOnce(mockGeoJSONResponse([]));

      await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      const directoryUrl = fetchMock.mock.calls[0][0] as string;
      expect(directoryUrl).toContain('Legislative/MapServer?f=json');
      const queryUrl = fetchMock.mock.calls[1][0] as string;
      expect(queryUrl).toContain('Legislative/MapServer/4/query');
      expect(queryUrl).not.toContain('MapServer/0/query');
    });

    it('skips the layer loudly when the name no longer exists — no index fallback', async () => {
      // What a retired vintage looks like. The only safe answer is absence:
      // wrong-but-plausible district data poisoned resolution while every
      // health signal stayed green.
      fetchMock.mockResolvedValueOnce(
        mockDirectoryResponse({
          layers: [{ id: 0, name: '121st Congressional Districts' }],
        }),
      );

      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);

      expect(rows).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(1); // never issued a /query
    });

    it('skips the layer when the directory itself is unreachable', async () => {
      fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
      const rows = await fetcher.fetch(layer, CA_CTX, OCD_PREFIX);
      expect(rows).toEqual([]);
    });
  });
});

describe('TigerFetcher.fetchDisplay (#1475)', () => {
  // A made-up region, so nothing here depends on a real one.
  const CTX: RegionContext = { fipsCode: '99', stateCode: 'ZZ' };
  const DISPLAY_SERVICE =
    'https://maps.example.gov/arcgis/rest/services/Generalized/Legislative/MapServer';
  const directory = (layers: Array<{ id: number; name: string }>) =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ layers }),
    }) as unknown as Response;
  const square = {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  };
  const districtLayer: TigerLayerConfig = {
    layer: 'Legislative/MapServer',
    layerName: 'Upper Districts',
    outFields: 'GEOID,NAME',
    jurisdictionType: 'STATE_SENATE_DISTRICT',
    level: 'STATE',
    nameField: 'NAME',
    fipsPrefix: 'sldu-',
    display: { url: DISPLAY_SERVICE, layerName: 'Upper Districts 500K' },
  };

  let fetcher: TigerFetcher;
  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TigerFetcher],
    }).compile();
    fetcher = module.get(TigerFetcher);
  });

  it('returns null for a layer with no display source, without fetching', async () => {
    const plain: TigerLayerConfig = { ...districtLayer, display: undefined };
    await expect(fetcher.fetchDisplay(plain, CTX)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves the display layer by name and keys features like the layer itself', async () => {
    fetchMock
      .mockResolvedValueOnce(
        directory([
          { id: 3, name: 'Upper Districts 500K' },
          { id: 8, name: 'Upper Districts 500K' },
        ]),
      )
      .mockResolvedValueOnce(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '99001' }, geometry: square },
          { type: 'Feature', properties: { GEOID: '99002' }, geometry: square },
        ]),
      );

    const batch = await fetcher.fetchDisplay(districtLayer, CTX);

    expect(batch?.rows.map((r) => r.fipsCode)).toEqual([
      'sldu-99001',
      'sldu-99002',
    ]);
    const queryUrl = String(fetchMock.mock.calls[1][0]);
    expect(queryUrl).toContain(`${DISPLAY_SERVICE}/3/query`);
    // Same filter as the layer's own fetch, and only the key field.
    expect(queryUrl).toContain('where=STATE%3D%2799%27');
    expect(queryUrl).toContain('outFields=GEOID&');
  });

  it('skips a same-named rendition with no polygons, like a Labels group', async () => {
    // TIGERweb's generalised services list a "Labels" group first; its
    // layers share the real ones' names but return geometry: null.
    fetchMock
      .mockResolvedValueOnce(
        directory([
          { id: 8, name: 'Upper Districts 500K' },
          { id: 2, name: 'Upper Districts 500K' },
        ]),
      )
      .mockResolvedValueOnce(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '99001' }, geometry: null },
        ]),
      )
      .mockResolvedValueOnce(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '99001' }, geometry: square },
        ]),
      );

    const batch = await fetcher.fetchDisplay(districtLayer, CTX);

    expect(String(fetchMock.mock.calls[1][0])).toContain(
      `${DISPLAY_SERVICE}/2/query`,
    );
    expect(String(fetchMock.mock.calls[2][0])).toContain(
      `${DISPLAY_SERVICE}/8/query`,
    );
    expect(batch?.rows.map((r) => r.fipsCode)).toEqual(['sldu-99001']);
  });

  it('returns nothing when every same-named layer lacks polygons', async () => {
    fetchMock
      .mockResolvedValueOnce(
        directory([
          { id: 1, name: 'Upper Districts 500K' },
          { id: 2, name: 'Upper Districts 500K' },
        ]),
      )
      .mockResolvedValue(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '99001' }, geometry: null },
        ]),
      );

    await expect(fetcher.fetchDisplay(districtLayer, CTX)).resolves.toEqual({
      rows: [],
      complete: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('tries at most three same-named layers', async () => {
    fetchMock
      .mockResolvedValueOnce(
        directory(
          [1, 2, 3, 4, 5].map((id) => ({ id, name: 'Upper Districts 500K' })),
        ),
      )
      .mockResolvedValue(mockGeoJSONResponse([]));

    await fetcher.fetchDisplay(districtLayer, CTX);

    // One directory read, then three candidates.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('says the fetch was complete only when every page came back', async () => {
    fetchMock
      .mockResolvedValueOnce(
        directory([{ id: 0, name: 'Upper Districts 500K' }]),
      )
      .mockResolvedValueOnce(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '99001' }, geometry: square },
        ]),
      );
    await expect(
      fetcher.fetchDisplay(districtLayer, CTX),
    ).resolves.toMatchObject({ complete: true });

    // A full first page, then a failing second: rows, but not complete.
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({
      type: 'Feature',
      properties: { GEOID: String(99000 + i) },
      geometry: square,
    }));
    fetchMock
      .mockResolvedValueOnce(
        directory([{ id: 0, name: 'Upper Districts 500K' }]),
      )
      .mockResolvedValueOnce(mockGeoJSONResponse(fullPage))
      .mockResolvedValueOnce({ ok: false, status: 502 } as Response);
    const partial = await fetcher.fetchDisplay(districtLayer, CTX);
    expect(partial?.rows).toHaveLength(1000);
    expect(partial?.complete).toBe(false);
  });

  it('keys the display source by service and layer name', () => {
    expect(displaySourceKey({ url: DISPLAY_SERVICE, layerName: 'X' })).toBe(
      `${DISPLAY_SERVICE}#X`,
    );
  });

  it('drops features with no key or no geometry rather than guessing', async () => {
    fetchMock
      .mockResolvedValueOnce(
        directory([{ id: 0, name: 'Upper Districts 500K' }]),
      )
      .mockResolvedValueOnce(
        mockGeoJSONResponse([
          { type: 'Feature', properties: { GEOID: '' }, geometry: square },
          { type: 'Feature', properties: {}, geometry: square },
          { type: 'Feature', properties: { GEOID: '99003' }, geometry: null },
          { type: 'Feature', properties: { GEOID: '99004' }, geometry: square },
        ]),
      );

    const batch = await fetcher.fetchDisplay(districtLayer, CTX);

    expect(batch?.rows.map((r) => r.fipsCode)).toEqual(['sldu-99004']);
  });

  it('fails closed when the display layer name is not in the service', async () => {
    fetchMock.mockResolvedValueOnce(
      directory([{ id: 0, name: 'Upper Districts 5M' }]),
    );

    const batch = await fetcher.fetchDisplay(districtLayer, CTX);

    expect(batch).toEqual({ rows: [], complete: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the service directory cannot be read', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 } as Response);

    const batch = await fetcher.fetchDisplay(districtLayer, CTX);

    expect(batch).toEqual({ rows: [], complete: false });
  });
});
