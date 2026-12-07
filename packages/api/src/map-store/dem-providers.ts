/**
 * DEM providers (docs/map-terrain.md §7.1; SLICES answers 4, 5, 13, 16).
 *
 * Lantmäteriet's height STAC is the only anchor-grade provider: its
 * `dtm-cog` collection of 10 km cloud-optimised GeoTIFFs (SWEREF 99 TM,
 * RH 2000), read at the 2 m overview (answer 17), Basic auth with the
 * instance's one Geotorget account (answer 5). Copernicus GLO-30 is the
 * coarse fallback in its reduced role (answer 13): open COGs on AWS, one
 * per 1° cell, no account. Mapterhorn (§7.0d) sits between them: XYZ
 * Terrarium tiles at zoom 15, anchor grade where that zoom exists, no
 * account, on by default when nothing names the providers.
 *
 * The credential is sent only over https to Lantmäteriet's own hosts;
 * redirects are followed by hand, and one to any other host goes without
 * it. It appears in no log, error or row.
 */

import type { mapGeo } from "@oxygen/shared";
import type { HeightFieldProvider } from "@oxygen/shared/src/terrain/field/types.js";
import { DemFetchError, hostOf, overCapError, type RangeFetch } from "./dem-cog.js";
import { effectiveDemConfig, MAPTERHORN_TEMPLATE, NO_SAVED_DEM_SETTINGS, type DemConfig } from "./dem-settings.js";
import { boxInCrs, DEM_RULES, type DemExtent, type DemMosaic } from "./dem.js";
import { readXyzWindow } from "./dem-xyz.js";

export type DemProviderName = "lantmateriet" | "mapterhorn" | "glo30";

export interface DemTile {
  url: string;
}

export interface DemProvider {
  name: DemProviderName;
  /** `HeightFieldProvider` for the header's block and the descriptor: id = name + resolution (`lantmateriet-2m`). */
  info: HeightFieldProvider;
  /** The CRS pixel size to read at (metres or degrees), for `chooseLevel`. */
  targetCell: number;
  /** A fetch that adds the provider's auth where it may go. */
  fetch: RangeFetch;
  /** A missing tile is sea / outside the model, not a failure (GLO-30). */
  missingTileIsNoData: boolean;
  /** The tiles covering a WGS 84 box; `no-coverage` when there are none. */
  locate(box: mapGeo.Wgs84Bounds): Promise<DemTile[] | "no-coverage">;
  /** A provider that is not read as COGs builds its mosaic itself (`fetchDemMosaic` hands over; Mapterhorn's XYZ tiles, §7.2b). */
  readMosaic?(frame: mapGeo.PaperFrame, extent: DemExtent, opts: { maxCells?: number; coarser?: boolean }): Promise<DemMosaic | "no-coverage">;
}

export const LANTMATERIET = {
  stac: "https://api.lantmateriet.se/stac-hojd/v1",
  collection: "dtm-cog",
  licence: "CC BY 4.0",
  attribution: "© Lantmäteriet",
  verticalDatum: "RH 2000",
  /** Default resolution read: the COG's 2 m overview (answer 17). */
  resolutionM: 2,
  /** STAC pages followed at most. */
  maxPages: 10,
} as const;

export const GLO30 = {
  base: "https://copernicus-dem-30m.s3.amazonaws.com",
  licence: "Copernicus DEM licence (free, with attribution)",
  attribution: "© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA",
  verticalDatum: "EGM2008",
  resolutionM: 30,
} as const;

export const MAPTERHORN = {
  template: MAPTERHORN_TEMPLATE,
  /** The zoom read: ~1.2 m a pixel at 60° N; 6.25 cm height steps (§7.0d answer 14). */
  zoom: 15,
  /** The id's resolution: the paper grid's 2 m, as the spike measured. */
  resolutionM: 2,
  licence: "the licence of each source dataset (mapterhorn.com/attribution)",
  attribution: "© Mapterhorn and its data sources",
  verticalDatum: "per source dataset",
  /** Sweden's box, for the Lantmäteriet credit (answer 18). */
  sweden: { west: 10.9, south: 55.3, east: 24.2, north: 69.1 },
  swedenLicence: "CC BY 4.0 (Lantmäteriet); other sources their own",
  swedenAttribution: "© Lantmäteriet, © Mapterhorn and its data sources",
  swedenDatum: "RH 2000",
} as const;

/** Tiles per document at most (a 10 km LM tile: a map over 16 of them is a region, not a map). */
export const DEM_MAX_TILES = 16;

/** Hosts the Lantmäteriet credential may be sent to: https, `lantmateriet.se` and its subdomains. */
export function isLantmaterietHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "lantmateriet.se" || u.hostname.endsWith(".lantmateriet.se"));
  } catch {
    return false;
  }
}

/**
 * A fetch that sends `Authorization` only to hosts `trusted` accepts,
 * follows up to five redirects by hand (dropping the header on a hop to
 * any other host) and never follows one to plain http.
 */
export function guardedFetch(base: RangeFetch, authorization: string | null, trusted: (url: string) => boolean): RangeFetch {
  return async (url, init) => {
    let at = url;
    for (let hop = 0; hop <= 5; hop++) {
      if (!at.startsWith("https://")) throw new DemFetchError("http", `refused a non-https DEM URL on ${hostOf(at)}`);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(init.headers)) if (k.toLowerCase() !== "authorization") headers[k] = v;
      if (authorization && trusted(at)) headers.Authorization = authorization;
      const res = await base(at, { ...init, headers, redirect: "manual" });
      if (res.status < 300 || res.status >= 400 || res.status === 304) return res;
      const loc = res.headers.get("location");
      await res.body?.cancel();
      if (!loc) throw new DemFetchError("http", `${hostOf(at)} redirected without a location`, res.status);
      at = new URL(loc, at).toString();
    }
    throw new DemFetchError("http", `too many redirects from ${hostOf(url)}`);
  };
}

const basic = (credential: string): string => `Basic ${Buffer.from(credential, "utf8").toString("base64")}`;

interface StacItem {
  id?: unknown;
  assets?: Record<string, { href?: unknown; type?: unknown; roles?: unknown }>;
}

/** The COG asset of a STAC item: a cloud-optimised GeoTIFF by media type, else the `data` role's GeoTIFF. */
export function cogAsset(item: StacItem): string | null {
  const assets = Object.values(item.assets ?? {});
  const href = (a: { href?: unknown }) => (typeof a.href === "string" ? a.href : null);
  const type = (a: { type?: unknown }) => (typeof a.type === "string" ? a.type.toLowerCase() : "");
  const cog = assets.find((a) => type(a).includes("image/tiff") && type(a).includes("cloud-optimized"));
  if (cog && href(cog)) return href(cog);
  const data = assets.find((a) => Array.isArray(a.roles) && a.roles.includes("data") && (type(a).includes("tiff") || /\.tiff?$/i.test(href(a) ?? "")));
  return data ? href(data) : null;
}

export function lantmaterietProvider(opts: { fetch: RangeFetch; credential: string; resolutionM?: number; stac?: string }): DemProvider {
  const resolutionM = opts.resolutionM ?? LANTMATERIET.resolutionM;
  const fetch = guardedFetch(opts.fetch, basic(opts.credential), isLantmaterietHost);
  const stac = opts.stac ?? LANTMATERIET.stac;
  return {
    name: "lantmateriet",
    info: { id: `lantmateriet-${resolutionM}m`, resolutionM, grade: "anchor", licence: LANTMATERIET.licence, attribution: LANTMATERIET.attribution, verticalDatum: LANTMATERIET.verticalDatum },
    targetCell: resolutionM,
    fetch,
    missingTileIsNoData: false,
    async locate(box) {
      const q = new URLSearchParams({ collections: LANTMATERIET.collection, bbox: [box.west, box.south, box.east, box.north].join(","), limit: "100" });
      let next: string | null = `${stac}/search?${q}`;
      const tiles: DemTile[] = [];
      for (let page = 0; next && page < LANTMATERIET.maxPages; page++) {
        let res: Response;
        try {
          res = await fetch(next, { headers: { Accept: "application/geo+json, application/json" }, signal: AbortSignal.timeout(30_000) });
        } catch (err: unknown) {
          if (err instanceof DemFetchError) throw err;
          const name = err instanceof Error ? err.name : "";
          throw new DemFetchError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "http", `STAC search on ${hostOf(next)} failed`);
        }
        if (res.status === 401 || res.status === 403) throw new DemFetchError("auth", `Lantmäteriet refused the STAC search (${res.status})`, res.status);
        if (res.status !== 200) throw new DemFetchError("http", `Lantmäteriet's STAC answered ${res.status}`, res.status);
        let body: { features?: StacItem[]; links?: { rel?: unknown; href?: unknown; method?: unknown }[] };
        try {
          body = (await res.json()) as typeof body;
        } catch {
          throw new DemFetchError("format", "Lantmäteriet's STAC answered something other than JSON");
        }
        if (!Array.isArray(body.features)) throw new DemFetchError("format", "Lantmäteriet's STAC answer has no features");
        for (const f of body.features) {
          const href = cogAsset(f);
          if (href) tiles.push({ url: new URL(href, next).toString() });
        }
        const link = body.links?.find((l) => l.rel === "next" && typeof l.href === "string" && (l.method === undefined || l.method === "GET"));
        next = link ? new URL(link.href as string, next).toString() : null;
      }
      if (next) throw overCapError("stac-pages", `the STAC search has more than ${LANTMATERIET.maxPages} pages of tiles`);
      const unique = dedupe(tiles);
      if (unique.length === 0) return "no-coverage";
      if (unique.length > DEM_MAX_TILES) throw overCapError("tiles", `the extent needs ${unique.length} tiles, over the cap of ${DEM_MAX_TILES}`);
      return unique;
    },
  };
}

const intersects = (a: mapGeo.Wgs84Bounds, b: mapGeo.Wgs84Bounds) => a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;

/**
 * Mapterhorn (§7.0d, §7.2b): Terrarium WebP tiles at zoom 15 into one
 * EPSG:3857 window. No account; redirects are followed by hand, never
 * to plain http. Anchor grade: a map with no zoom-15 tile is
 * `no-coverage`, and GLO-30 serves it.
 */
export function mapterhornProvider(opts: { fetch: RangeFetch; template?: string; zoom?: number }): DemProvider {
  const template = opts.template ?? MAPTERHORN.template;
  const zoom = opts.zoom ?? MAPTERHORN.zoom;
  const fetch = guardedFetch(opts.fetch, null, () => false);
  const info: HeightFieldProvider = { id: `mapterhorn-${MAPTERHORN.resolutionM}m`, resolutionM: MAPTERHORN.resolutionM, grade: "anchor", licence: MAPTERHORN.licence, attribution: MAPTERHORN.attribution, verticalDatum: MAPTERHORN.verticalDatum };
  return {
    name: "mapterhorn",
    info,
    targetCell: MAPTERHORN.resolutionM,
    fetch,
    missingTileIsNoData: true,
    async locate() {
      // read through `readMosaic`; there is no tile list to locate first
      return "no-coverage";
    },
    async readMosaic(frame, extent, o) {
      const box = boxInCrs(frame, extent.paper, 3857);
      if (!box) throw new DemFetchError("format", "the document does not project into Web Mercator");
      const r = await readXyzWindow({ fetch, template, zoom }, box, { maxCells: o.maxCells ?? DEM_RULES.maxMosaicCells, coarser: o.coarser });
      if (r === "no-coverage") return r;
      // the id's 2 m, doubled per zoom stepped: the paper grid follows it (the tiles' own cell is ~1.2 m at 60° N, 2.4 m at the equator)
      const resolutionM = info.resolutionM * 2 ** (zoom - r.zoom);
      const se = intersects(extent.wgs84, MAPTERHORN.sweden);
      return {
        windows: [r.window],
        tiles: r.tiles,
        tilesRead: r.tilesRead,
        resolutionM,
        stepped: r.stepped,
        provider: se ? { licence: MAPTERHORN.swedenLicence, attribution: MAPTERHORN.swedenAttribution, verticalDatum: MAPTERHORN.swedenDatum } : undefined,
      };
    },
  };
}

/** GLO-30's tile name for the 1° cell whose south-west corner is (lat, lng), e.g. `Copernicus_DSM_COG_10_N59_00_E018_00_DEM`. */
export function glo30TileName(lat: number, lng: number): string {
  const ns = lat < 0 ? "S" : "N", ew = lng < 0 ? "W" : "E";
  return `Copernicus_DSM_COG_10_${ns}${String(Math.abs(lat)).padStart(2, "0")}_00_${ew}${String(Math.abs(lng)).padStart(3, "0")}_00_DEM`;
}

export function glo30Provider(opts: { fetch: RangeFetch; base?: string }): DemProvider {
  const base = opts.base ?? GLO30.base;
  return {
    name: "glo30",
    info: { id: "glo30-30m", resolutionM: GLO30.resolutionM, grade: "coarse", licence: GLO30.licence, attribution: GLO30.attribution, verticalDatum: GLO30.verticalDatum },
    // the full resolution: 1″ of latitude (its overviews are coarser than 30 m)
    targetCell: 1 / 3600,
    fetch: guardedFetch(opts.fetch, null, () => false),
    missingTileIsNoData: true,
    async locate(box) {
      if (box.south < -90 || box.north > 90 || !(box.north >= box.south) || !(box.east >= box.west)) return "no-coverage";
      const tiles: DemTile[] = [];
      for (let lat = Math.floor(box.south); lat <= Math.floor(box.north) && lat < 90; lat++)
        for (let lng = Math.floor(box.west); lng <= Math.floor(box.east); lng++) {
          const name = glo30TileName(lat, ((lng + 180) % 360 + 360) % 360 - 180);
          tiles.push({ url: `${base}/${name}/${name}.tif` });
        }
      if (tiles.length > DEM_MAX_TILES) throw overCapError("tiles", `the extent needs ${tiles.length} tiles, over the cap of ${DEM_MAX_TILES}`);
      return tiles;
    },
  };
}

function dedupe(tiles: DemTile[]): DemTile[] {
  const seen = new Set<string>();
  return tiles.filter((t) => (seen.has(t.url) ? false : (seen.add(t.url), true)));
}

/**
 * The enabled providers of a configuration (§7.8), in order: Lantmäteriet
 * first, Mapterhorn, GLO-30 last (§7.0 answer 4, §7.0d answer 13).
 */
export function demProvidersFromConfig(config: DemConfig, fetch: RangeFetch): DemProvider[] {
  const out: DemProvider[] = [];
  if (config.lantmateriet && config.account) out.push(lantmaterietProvider({ fetch, credential: config.account.credential, resolutionM: config.resolutionM }));
  if (config.mapterhorn) out.push(mapterhornProvider({ fetch, template: config.mapterhornTemplate }));
  if (config.glo30) out.push(glo30Provider({ fetch }));
  return out;
}

/**
 * The enabled providers from the environment alone (§7.0 answer 4; the
 * deploy's defaults under §7.8's saved settings): `MAP_DEM_PROVIDERS`
 * names them (comma list; `none` = none; empty = Mapterhorn, or none with
 * `MAP_DEM_OFFLINE=1`, §7.0d answer 13); Lantmäteriet needs
 * `MAP_DEM_LANTMATERIET_AUTH` as `user:password` and reads
 * `MAP_DEM_LANTMATERIET_RESOLUTION_M` (2, or 1 for the full model).
 * Misconfiguration is warned, never thrown, and never prints the credential.
 */
export function demProvidersFromEnv(env: NodeJS.ProcessEnv, fetch: RangeFetch, warn: (msg: string) => void = (m) => console.warn(`[map-dem] ${m}`)): DemProvider[] {
  const config = effectiveDemConfig(env, NO_SAVED_DEM_SETTINGS);
  for (const w of config.warnings) warn(w.message);
  return demProvidersFromConfig(config, fetch);
}

/**
 * The base fetch every DEM request goes through. `MAP_DEM_OFFLINE=1` (the
 * E2E stack, §7.8 "Offline stacks") refuses every request before a socket
 * opens.
 */
export function demBaseFetch(env: NodeJS.ProcessEnv, base: RangeFetch = (url, init) => fetch(url, init)): RangeFetch {
  return async (url, init) => {
    if (env.MAP_DEM_OFFLINE === "1") throw new DemFetchError("http", `DEM fetch is off on this stack (MAP_DEM_OFFLINE); refused ${hostOf(url)}`);
    return base(url, init);
  };
}
