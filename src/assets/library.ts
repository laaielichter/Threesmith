import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentSignal, throwIfCancelled } from "../abort.js";
import { levenshtein } from "../api/lookup.js";
import { threesmithHome } from "../learn/feedback.js";
import { VERSION } from "../version.js";
import { unzip } from "./unzip.js";

/**
 * Free 3D assets for `three_asset_search`: textures, HDRs and models from Poly Haven and ambientCG, both CC0 with a
 * public API and no key. Only search words and asset ids are sent. Poly Haven has no search, only its whole list, so
 * that is kept for a day in `$THREESMITH_HOME/assets/` and searched here, also offline. The caller writes the files
 * through the journal.
 */

export const ASSET_SOURCES = ["polyhaven", "ambientcg"] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];
export const ASSET_KINDS = ["texture", "hdri", "model"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export interface RemoteFile {
  /** Path in the asset's own folder. */
  name: string;
  url: string;
  bytes: number;
  md5?: string;
  /** The material property a texture belongs in ("map", "normalMap", ...). */
  slot?: string;
}

export interface FreeAsset {
  /** What `get` takes: "polyhaven:wood_floor". */
  id: string;
  source: AssetSource;
  title: string;
  kind: AssetKind;
  licence: "CC0";
  page: string;
  /** The resolution of `files`, and all there are ("1k", smallest first). Empty when the source cannot be reached. */
  resolution: string;
  resolutions: string[];
  bytes: number;
  files: RemoteFile[];
}

export interface AssetSearch {
  query: string;
  resolution: string;
  results: FreeAsset[];
  /** Matches per source that answered. */
  totals: Partial<Record<AssetSource, number>>;
  notes: string[];
}

export interface AssetFile {
  name: string;
  data: Uint8Array;
  slot?: string;
}

export const SOURCE_NAME: Record<AssetSource, string> = { polyhaven: "Poly Haven", ambientcg: "ambientCG" };
const DAY = 24 * 60 * 60 * 1000;
/** Everything is held in memory once, and lands in a web page. */
const MAX_BYTES = 256 * 1024 * 1024;

/** The source did not answer: the other one can still help. */
class Unreachable extends Error {}

async function request<T>(source: AssetSource, url: string, seconds: number, read: (r: Response) => Promise<T>): Promise<T> {
  const cancelled = currentSignal();
  const limit = AbortSignal.timeout(seconds * 1000);
  let why: string;
  try {
    const r = await fetch(url, {
      headers: { "user-agent": `threesmith/${VERSION} (https://github.com/laaielichter/Threesmith)` },
      signal: cancelled ? AbortSignal.any([cancelled, limit]) : limit,
    });
    if (r.ok) return await read(r);
    why = `it answered ${r.status}`;
  } catch (e) {
    throwIfCancelled();
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    why = limit.aborted ? `no answer in ${seconds} s` : (cause ?? (e as Error).message);
  }
  throw new Unreachable(`${SOURCE_NAME[source]} cannot be reached (${new URL(url).host}: ${why}). Check the network; behind a proxy, set NODE_USE_ENV_PROXY=1.`);
}

const getJson = (source: AssetSource, url: string): Promise<unknown> => request(source, url, 30, (r) => r.json());

const sizeOf = (resolution: string): number => parseInt(resolution, 10);
const bySize = (a: string, b: string): number => sizeOf(a) - sizeOf(b);

/** The wanted resolution, else the largest below it, else the smallest there is. */
const nearest = (all: string[], wanted: string): string | undefined => all.filter((r) => sizeOf(r) <= sizeOf(wanted)).at(-1) ?? all[0];

/** "2k", from "2k", "2K" or "2". */
export function readResolution(value: string): string {
  const m = /^(\d{1,2})k?$/i.exec(value.trim());
  if (!m || Number(m[1]) < 1) throw new Error(`the resolution must look like 1k, 2k or 4k (got "${value}")`);
  return `${Number(m[1])}k`;
}

// ---- Poly Haven

interface Listed {
  name: string;
  /** 0 HDRI, 1 texture, 2 model. */
  type: number;
  tags?: string[];
  categories?: string[];
  category?: string;
  description?: string;
  download_count?: number;
}
type List = Record<string, Listed>;
interface HavenFile {
  url: string;
  size: number;
  md5: string;
  include?: Record<string, HavenFile>;
}
/** Per map (or "hdri", "gltf"), per resolution, per format. */
type HavenFiles = Record<string, Record<string, Record<string, HavenFile>>>;

const HAVEN_KINDS: AssetKind[] = ["hdri", "texture", "model"];
/** nor_gl: three.js reads normal maps the OpenGL way (green points up). */
const HAVEN_SLOTS: [string, string][] = [
  ["Diffuse", "map"],
  ["nor_gl", "normalMap"],
  ["Rough", "roughnessMap"],
  ["Metal", "metalnessMap"],
  ["AO", "aoMap"],
  ["Displacement", "displacementMap"],
];

const listFile = (): string => join(threesmithHome(), "assets", "polyhaven.json");

/** The list of all assets, a day old at most; an older one when Poly Haven cannot be reached. */
async function havenList(): Promise<{ list: List; offline?: string }> {
  let kept: { at: number; list: List } | undefined;
  try {
    kept = JSON.parse(readFileSync(listFile(), "utf8")) as { at: number; list: List };
  } catch {
    /* not kept yet */
  }
  if (kept && Date.now() - kept.at < DAY) return { list: kept.list };
  let all: List;
  try {
    all = (await getJson("polyhaven", "https://api.polyhaven.com/assets")) as List;
  } catch (e) {
    if (!kept || !(e instanceof Unreachable)) throw e;
    return { list: kept.list, offline: e.message };
  }
  const list = Object.fromEntries(Object.entries(all).map(([id, { name, type, tags, categories, category, description, download_count }]) => [id, { name, type, tags, categories, category, description, download_count }])) as List;
  try {
    mkdirSync(join(threesmithHome(), "assets"), { recursive: true });
    writeFileSync(listFile(), JSON.stringify({ at: Date.now(), list }));
  } catch {
    /* a read-only home: asked again next time */
  }
  return { list };
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every word must start a word of the asset; a hit in the name counts most, then tags, category, description. */
function rank(list: List, query: string, kind?: AssetKind): string[] {
  const words = wordsOf(query);
  const hits: { id: string; score: number; used: number }[] = [];
  for (const [id, a] of Object.entries(list)) {
    if (kind && HAVEN_KINDS[a.type] !== kind) continue;
    const texts: [string[], number][] = [
      [wordsOf(`${a.name} ${id.replaceAll("_", " ")}`), 8],
      [wordsOf((a.tags ?? []).join(" ")), 4],
      [wordsOf(`${a.category ?? ""} ${(a.categories ?? []).join(" ")}`), 2],
      [wordsOf(a.description ?? ""), 1],
    ];
    const scores = words.map((w) => texts.reduce((n, [text, weight]) => n + (text.some((t) => t.startsWith(w)) ? weight : 0), 0));
    if (scores.every((s) => s > 0)) hits.push({ id, score: scores.reduce((n, s) => n + s, 0), used: a.download_count ?? 0 });
  }
  return hits.sort((a, b) => b.score - a.score || b.used - a.used).map((h) => h.id);
}

function havenAsset(id: string, a: Listed, files?: HavenFiles, wanted = "1k"): FreeAsset {
  const kind = HAVEN_KINDS[a.type] ?? "texture";
  const base = { id: `polyhaven:${id}`, source: "polyhaven" as const, title: a.name, kind, licence: "CC0" as const, page: `https://polyhaven.com/a/${id}` };
  const main = files?.[kind === "hdri" ? "hdri" : kind === "model" ? "gltf" : "Diffuse"] ?? {};
  const resolutions = Object.keys(main).sort(bySize);
  const resolution = nearest(resolutions, wanted);
  if (!files || !resolution) return { ...base, resolution: "", resolutions: [], bytes: 0, files: [] };
  const out: RemoteFile[] = [];
  const add = (f: HavenFile | undefined, more: { name?: string; slot?: string } = {}): void => {
    if (f) out.push({ name: more.name ?? decodeURIComponent(new URL(f.url).pathname.split("/").at(-1)!), url: f.url, bytes: f.size, md5: f.md5, ...(more.slot ? { slot: more.slot } : {}) });
  };
  if (kind === "hdri") add(main[resolution]?.["hdr"]);
  else if (kind === "model") {
    const gltf = main[resolution]?.["gltf"];
    add(gltf);
    for (const [name, f] of Object.entries(gltf?.include ?? {})) add(f, { name });
  } else for (const [map, slot] of HAVEN_SLOTS) add(files[map]?.[resolution]?.["jpg"] ?? files[map]?.[resolution]?.["png"], { slot });
  return { ...base, resolution, resolutions, bytes: out.reduce((n, f) => n + f.bytes, 0), files: out };
}

const havenFiles = async (id: string): Promise<HavenFiles> => (await getJson("polyhaven", `https://api.polyhaven.com/files/${encodeURIComponent(id)}`)) as HavenFiles;

interface Part {
  results: FreeAsset[];
  total: number;
  note?: string;
}

async function searchHaven(query: string, resolution: string, limit: number, kind?: AssetKind): Promise<Part> {
  const { list, offline } = await havenList();
  const ids = rank(list, query, kind);
  const top = ids.slice(0, limit);
  let note = offline;
  let files: (HavenFiles | undefined)[] = [];
  if (!note) {
    try {
      files = await Promise.all(top.map(havenFiles));
    } catch (e) {
      if (!(e instanceof Unreachable)) throw e;
      note = e.message;
    }
  }
  return { results: top.map((id, i) => havenAsset(id, list[id]!, files[i], resolution)), total: ids.length, ...(note ? { note: `${note} Its results come from the list kept on this machine, without sizes and addresses.` } : {}) };
}

// ---- ambientCG

interface CgAsset {
  id: string;
  type: string;
  title: string;
  downloads: { attributes: string; extension: string; url: string; size: number }[];
}

const CG_TYPE: Record<AssetKind, string> = { texture: "material", hdri: "hdri", model: "3d-model" };
const CG_SLOTS: Record<string, string> = {
  Color: "map",
  NormalGL: "normalMap",
  Roughness: "roughnessMap",
  Metalness: "metalnessMap",
  AmbientOcclusion: "aoMap",
  Displacement: "displacementMap",
  Opacity: "alphaMap",
  Emission: "emissiveMap",
};

/** The JPG downloads per resolution ("1K-JPG", "1K" for an HDR, "LQ-1K-JPG" for the lightest mesh of a model). */
function cgAsset(a: CgAsset, wanted: string): FreeAsset | undefined {
  const kind = ASSET_KINDS.find((k) => CG_TYPE[k] === a.type);
  const zips = new Map<string, CgAsset["downloads"][number]>();
  for (const d of a.downloads) {
    const m = /^(?:LQ-)?(\d+K)(?:-JPG)?$/.exec(d.attributes);
    if (m && d.extension === "zip") zips.set(m[1]!.toLowerCase(), d);
  }
  const resolutions = [...zips.keys()].sort(bySize);
  const resolution = nearest(resolutions, wanted);
  if (!kind || !resolution) return undefined;
  const zip = zips.get(resolution)!;
  return {
    id: `ambientcg:${a.id}`,
    source: "ambientcg",
    title: a.title,
    kind,
    licence: "CC0",
    page: `https://ambientcg.com/a/${a.id}`,
    resolution,
    resolutions,
    bytes: zip.size,
    files: [{ name: `${a.id}_${zip.attributes}.zip`, url: zip.url, bytes: zip.size }],
  };
}

async function askCg(params: Record<string, string>): Promise<{ total: number; assets: CgAsset[] }> {
  const query = new URLSearchParams({ ...params, include: "downloads,type,title" });
  const r = (await getJson("ambientcg", `https://ambientcg.com/api/v3/assets?${query}`)) as { totalResults: number; assets: CgAsset[] };
  return { total: r.totalResults, assets: r.assets };
}

async function searchCg(query: string, resolution: string, limit: number, kind?: AssetKind): Promise<Part> {
  const types = kind ? CG_TYPE[kind] : Object.values(CG_TYPE).join(",");
  const { total, assets } = await askCg({ q: query, type: types, limit: String(limit) });
  return { results: assets.map((a) => cgAsset(a, resolution)).filter((a) => a !== undefined), total };
}

/** The files a page needs from an ambientCG zip: no .blend, .usdc, preview picture or DirectX normal map. */
function unpackCg(asset: FreeAsset, zip: Buffer): AssetFile[] {
  const slotOf = (name: string): string | undefined => CG_SLOTS[/_([A-Za-z]+)\.(?:jpg|png)$/.exec(name)?.[1] ?? ""];
  const wanted = (name: string): boolean => /^[\w.-]+$/.test(name) && (asset.kind === "hdri" ? name.endsWith(".exr") : slotOf(name) !== undefined || (asset.kind === "model" && /\.(?:obj|mtl)$/.test(name)));
  return unzip(zip, wanted).map(({ name, data }) => ({ name, data, ...(slotOf(name) ? { slot: slotOf(name)! } : {}) }));
}

// ---- both

/** Searches the sources side by side. `limit` is per source. Fails only when none of them answers. */
export async function searchFreeAssets(query: string, opts: { source?: AssetSource; kind?: AssetKind; resolution?: string; limit?: number } = {}): Promise<AssetSearch> {
  if (!/[\p{L}\p{N}]/u.test(query)) throw new Error("say what to search for, for example \"wood floor\"");
  const resolution = readResolution(opts.resolution ?? "1k");
  const limit = opts.limit ?? 5;
  const sources = opts.source ? [opts.source] : [...ASSET_SOURCES];
  const answers = await Promise.allSettled(sources.map((s) => (s === "polyhaven" ? searchHaven : searchCg)(query, resolution, limit, opts.kind)));
  const out: AssetSearch = { query, resolution, results: [], totals: {}, notes: [] };
  answers.forEach((a, i) => {
    if (a.status === "rejected") {
      if (!(a.reason instanceof Unreachable)) throw a.reason;
      out.notes.push(a.reason.message);
      return;
    }
    out.results.push(...a.value.results);
    out.totals[sources[i]!] = a.value.total;
    if (a.value.note) out.notes.push(a.value.note);
  });
  if (!Object.keys(out.totals).length) throw new Error(out.notes.join("\n"));
  return out;
}

/** One asset by its id. A resolution that was asked for must be there. */
export async function freeAsset(id: string, wanted?: string): Promise<FreeAsset> {
  const m = /^(polyhaven|ambientcg):([\w-]+)$/.exec(id.trim());
  if (!m) throw new Error(`an asset id looks like polyhaven:wood_floor or ambientcg:WoodFloor051 (got "${id}"); search first`);
  const [, source, name] = m as unknown as [string, AssetSource, string];
  const resolution = readResolution(wanted ?? "1k");
  let asset: FreeAsset | undefined;
  let close: string[] = [];
  if (source === "polyhaven") {
    const { list } = await havenList();
    if (Object.hasOwn(list, name)) asset = havenAsset(name, list[name]!, await havenFiles(name), resolution);
    else close = Object.keys(list).filter((n) => levenshtein(name.toLowerCase(), n.toLowerCase(), 2) <= 2).slice(0, 3);
  } else {
    const found = (await askCg({ id: name })).assets[0];
    if (found) asset = cgAsset(found, resolution);
  }
  if (!asset?.files.length) throw new Error(`${SOURCE_NAME[source]} has no texture, HDR or model "${name}"${close.length ? ` (did you mean ${close.join(", ")}?)` : ""}`);
  if (wanted && asset.resolution !== resolution) throw new Error(`${asset.id} is not there at ${resolution}; it has ${asset.resolutions.join(", ")}`);
  return asset;
}

/** Fetches the files of an asset, checked against the size or checksum its source gives, ready to write. */
export async function downloadAsset(asset: FreeAsset): Promise<AssetFile[]> {
  if (asset.bytes > MAX_BYTES) throw new Error(`${asset.id} at ${asset.resolution} is ${mb(asset.bytes)}, too much for a page; take a smaller resolution (${asset.resolutions.join(", ")})`);
  const got = await Promise.all(
    asset.files.map(async (f): Promise<AssetFile> => {
      if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(f.name)) throw new Error(`${asset.id} has a file with a strange name (${f.name}); nothing was written`);
      const data = Buffer.from(await request(asset.source, f.url, 600, (r) => r.arrayBuffer()));
      const right = f.md5 ? createHash("md5").update(data).digest("hex") === f.md5 : data.length === f.bytes;
      if (!right) throw new Error(`${f.name} did not arrive whole (${data.length} of ${f.bytes} bytes); nothing was written, try again`);
      return { name: f.name, data, ...(f.slot ? { slot: f.slot } : {}) };
    }),
  );
  const files = asset.source === "ambientcg" ? unpackCg(asset, Buffer.from(got[0]!.data)) : got;
  if (!files.length) throw new Error(`the zip file of ${asset.id} holds nothing a page can load; nothing was written`);
  return files;
}

const FOLDER: Record<AssetKind, string> = { texture: "textures", hdri: "hdri", model: "models" };

/** Where an asset goes when nobody says: `public/textures/wood_floor` (`served` is public/, or nothing). */
export function assetFolder(asset: FreeAsset, served: string | undefined): string {
  return [...(served ? [served] : []), FOLDER[asset.kind], ...(asset.kind === "hdri" ? [] : [asset.id.split(":")[1]!])].join("/");
}

// ---- text

const mb = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function facts(a: FreeAsset): string {
  if (!a.files.length) return `${a.kind}, ${a.licence}`;
  const others = a.resolutions.filter((r) => r !== a.resolution);
  return `${a.kind}, ${a.licence}, ${mb(a.bytes)} at ${a.resolution}${others.length ? ` (also ${others.join(", ")})` : ""}`;
}

export function formatAssetSearch(s: AssetSearch): string {
  const totals = Object.entries(s.totals).map(([k, n]) => `${n} at ${SOURCE_NAME[k as AssetSource]}`);
  const out = [s.results.length ? `Free assets for "${s.query}": ${s.results.length} shown, ${totals.join(", ")}.` : `No free asset for "${s.query}" (${totals.join(", ")}). Try fewer or other English words.`];
  for (const a of s.results) {
    out.push(`${a.id}  ${a.title}: ${facts(a)}`, `  page ${a.page}`);
    if (a.files[0]) out.push(`  file ${a.files[0].url}${a.files.length > 1 ? ` (+${a.files.length - 1} more)` : ""}`);
  }
  if (s.results.length) out.push("All CC0: free for any use, no credit needed. `threesmith assets get <id> --write` (three_asset_search with id and write: true) saves one in the project.");
  for (const n of s.notes) out.push(`note: ${n}`);
  return out.join("\n");
}

/** The files of one asset: the plan, or what was written. */
export function formatFreeAsset(a: FreeAsset, dir: string, saved?: { files: AssetFile[]; journal: number }): string {
  const list = saved ? saved.files.map((f) => ({ name: f.name, bytes: f.data.length, slot: f.slot })) : a.files;
  const out = [`${a.id}  ${a.title}: ${facts(a)}, from ${SOURCE_NAME[a.source]} (${a.page})`];
  out.push(saved ? `Written to ${dir}/ (journal ${saved.journal}; three_undo takes it back):` : `write: true (--write) saves in ${dir}/:`);
  for (const f of list) out.push(`  ${f.name}  ${mb(f.bytes)}${f.slot ? `  ${f.slot}` : ""}${!saved && "url" in f ? `  ${f.url as string}` : ""}`);
  if (!saved && a.source === "ambientcg") out.push("The zip is unpacked and only the files a page needs are kept.");
  const names = list.map((f) => f.name);
  const colours = ["map", "emissiveMap"].filter((slot) => list.some((f) => f.slot === slot)).join(" and the ");
  if (colours && a.kind === "texture") out.push(`Set colorSpace = THREE.SRGBColorSpace on the ${colours} only; the other maps stay as they are.`);
  if (names.some((n) => n.endsWith(".hdr"))) out.push("Load it with HDRLoader (RGBELoader before r180), mapping = THREE.EquirectangularReflectionMapping, as scene.environment.");
  if (names.some((n) => n.endsWith(".exr"))) out.push("Load it with EXRLoader, mapping = THREE.EquirectangularReflectionMapping, as scene.environment.");
  if (names.some((n) => n.endsWith(".obj"))) out.push(`Load it with OBJLoader and set the maps on its material${colours ? `; set colorSpace = THREE.SRGBColorSpace on the ${colours} only` : ""}.`);
  return out.join("\n");
}
