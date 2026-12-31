import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unzip } from "../src/assets/unzip.js";
import { createServer } from "../src/mcp/server.js";
import { buildProgram } from "../src/program.js";
import { project } from "./helpers.js";

// Answers of api.polyhaven.com and ambientcg.com of December 2026, cut down to a few assets and with small files.
const bytes = (name: string): Buffer => Buffer.from(`the bytes of ${name}`);
const haven = (path: string): object => {
  const data = bytes(path.split("/").at(-1)!);
  return { url: `https://dl.polyhaven.org/file/ph-assets/${path}`, size: data.length, md5: createHash("md5").update(data).digest("hex") };
};
const LIST = {
  wood_floor: { name: "Wood Floor", type: 1, categories: ["floor", "wood"], tags: ["wooden", "grain"], category: "Wood/Boards & Planks", description: "Free 8K material: oak planks.", download_count: 301650 },
  wood_floor_worn: { name: "Wood Floor Worn", type: 1, categories: ["floor", "wood"], tags: ["old"], description: "", download_count: 900 },
  plywood: { name: "Plywood", type: 1, categories: ["wood"], tags: ["sheet"], description: "No planks.", download_count: 5000 },
  kloofendal: { name: "Kloofendal Sky", type: 0, categories: ["outdoor", "skies"], tags: ["clouds"], description: "", download_count: 10 },
  dirty_football: { name: "Dirty Football", type: 2, categories: ["props"], tags: ["ball"], description: "", download_count: 20 },
};
const map = (short: string, formats = ["jpg", "png"]): object =>
  Object.fromEntries(["8k", "1k", "2k"].map((r) => [r, Object.fromEntries(formats.map((f) => [f, haven(`Textures/${f}/${r}/wood_floor/wood_floor_${short}_${r}.${f}`)]))]));
const TEXTURE = { blend: {}, Diffuse: map("diff"), nor_dx: map("nor_dx"), nor_gl: map("nor_gl", ["exr", "png"]), Rough: map("rough"), arm: map("arm") };
const FILES: Record<string, object> = {
  wood_floor: TEXTURE,
  wood_floor_worn: TEXTURE,
  plywood: TEXTURE,
  kloofendal: { tonemapped: haven("HDRIs/extra/kloofendal.jpg"), hdri: { "4k": { hdr: haven("HDRIs/hdr/4k/kloofendal_4k.hdr"), exr: haven("HDRIs/exr/4k/kloofendal_4k.exr") }, "2k": { hdr: haven("HDRIs/hdr/2k/kloofendal_2k.hdr") } } },
  dirty_football: { gltf: { "1k": { gltf: { ...haven("Models/gltf/1k/dirty_football/dirty_football_1k.gltf"), include: { "textures/dirty_football_diff_1k.jpg": haven("Models/jpg/1k/dirty_football/dirty_football_diff_1k.jpg"), "dirty_football.bin": haven("Models/gltf/8k/dirty_football/dirty_football.bin") } } } } },
};

function zipOf(entries: [string, Buffer, ("stored" | "deflated")?][]): Buffer {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, data, how] of entries) {
    const body = how === "deflated" ? deflateRawSync(data) : data;
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(how === "deflated" ? 8 : 0, 4);
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(body.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(name.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    const file = Buffer.concat([Buffer.from("PK\x03\x04"), head, Buffer.from(name), body]);
    list.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), head, place, Buffer.from(name)]));
    files.push(file);
    at += file.length;
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(entries.length, 4);
  end.writeUInt16LE(entries.length, 6);
  end.writeUInt32LE(list.reduce((n, b) => n + b.length, 0), 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...files, ...list, Buffer.from("PK\x05\x06"), end]);
}

const ZIPS: Record<string, Buffer> = {
  "WoodFloor051_1K-JPG.zip": zipOf(["usdc", "blend", "mtlx"].map((e): [string, Buffer] => [`WoodFloor051_1K-JPG.${e}`, bytes(e)]).concat(["Color", "NormalDX", "NormalGL", "Roughness"].map((m) => [`WoodFloor051_1K-JPG_${m}.jpg`, bytes(m)]), [["WoodFloor051.png", bytes("preview")]])),
  "Lava004_1K-JPG.zip": zipOf(["Color", "Emission", "Roughness"].map((m) => [`Lava004_1K-JPG_${m}.jpg`, bytes(m)])),
  "EveningSkyHDRI049B_1K.zip": zipOf([["EveningSkyHDRI049B_1K_HDR.exr", bytes("exr"), "deflated"], ["EveningSkyHDRI049B_1K_TONEMAPPED.jpg", bytes("jpg")]]),
  "3DApple002_LQ-1K-JPG.zip": zipOf(["_Color.jpg", "_NormalDX.jpg", ".mtl", ".obj", ".blend"].map((e) => [`3DApple002_LQ-1K-JPG${e}`, bytes(e)])),
};
const cg = (id: string, type: string, title: string, sizes: string[]): object => ({
  id,
  type,
  title,
  downloads: sizes.map((s) => ({ attributes: s, extension: "zip", url: `https://ambientcg.com/get?file=${id}_${s}.zip`, size: ZIPS[`${id}_${s}.zip`]?.length ?? 16427258 })),
});
const CG = [
  cg("WoodFloor051", "material", "Wood Floor 051", ["1K-JPG", "2K-JPG", "1K-PNG"]),
  cg("Lava004", "material", "Lava 004", ["1K-JPG"]),
  cg("EveningSkyHDRI049B", "hdri", "Evening Sky HDRI 049 B", ["1K", "2K"]),
  cg("3DApple002", "3d-model", "Apple 002", ["LQ-1K-JPG", "SQ-2K-JPG"]),
] as { id: string; type: string; title: string }[];

/** What was asked, and which hosts do not answer. */
let asked: string[] = [];
let down: string[] = [];
let damaged = false;
let home = "";

async function answer(input: string): Promise<Response> {
  const url = new URL(input);
  asked.push(input);
  if (down.some((host) => url.host.endsWith(host))) throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
  if (url.href === "https://api.polyhaven.com/assets") return Response.json(LIST);
  if (url.host === "api.polyhaven.com") return Response.json(FILES[url.pathname.split("/").at(-1)!]);
  if (url.host === "dl.polyhaven.org") return new Response(damaged ? "half" : new Uint8Array(bytes(url.pathname.split("/").at(-1)!)));
  if (url.pathname === "/get") return new Response(new Uint8Array(ZIPS[url.searchParams.get("file")!]!));
  const [id, q, types] = ["id", "q", "type"].map((k) => url.searchParams.get(k));
  const assets = CG.filter((a) => (id ? a.id.toLowerCase() === id.toLowerCase() : types!.split(",").includes(a.type) && a.title.toLowerCase().includes(q!.toLowerCase())));
  return Response.json({ totalResults: assets.length, assets });
}

async function run(...args: string[]): Promise<string> {
  let said = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s) => ((said += String(s)), true));
  try {
    await buildProgram().parseAsync(["node", "threesmith", ...args]);
  } finally {
    vi.mocked(process.stdout.write).mockRestore();
  }
  return said;
}

beforeEach(() => {
  [asked, down, damaged] = [[], [], false];
  home = mkdtempSync(join(tmpdir(), "home-"));
  vi.stubEnv("THREESMITH_HOME", home);
  vi.stubGlobal("fetch", vi.fn(answer));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  process.exitCode = undefined;
});

describe("assets search", () => {
  it("lists what both libraries have, with licence, size, page and a real address", async () => {
    const said = await run("assets", "search", "wood", "floor");
    expect(said).toContain('Free assets for "wood floor": 3 shown, 2 at Poly Haven, 1 at ambientCG.');
    expect(said).toMatch(/^polyhaven:wood_floor {2}Wood Floor: texture, CC0, 1 KB at 1k \(also 2k, 8k\)$/m);
    expect(said).toContain("page https://polyhaven.com/a/wood_floor\n");
    expect(said).toContain("file https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/wood_floor/wood_floor_diff_1k.jpg (+2 more)");
    expect(said).toMatch(/^ambientcg:WoodFloor051 .*CC0/m);
    expect(said).toContain("file https://ambientcg.com/get?file=WoodFloor051_1K-JPG.zip");
    expect(said.indexOf("polyhaven:wood_floor ")).toBeLessThan(said.indexOf("polyhaven:wood_floor_worn "));
    expect(said).not.toContain("plywood");
  });

  it("narrows by kind, source, resolution and number, and --json is its own", async () => {
    const found = JSON.parse(await run("assets", "search", "wood", "--source", "polyhaven", "--type", "texture", "--res", "4K", "--limit", "1", "--json"));
    expect(found).toMatchObject({ resolution: "4k", totals: { polyhaven: 3 }, results: [{ id: "polyhaven:wood_floor", resolution: "2k", licence: "CC0" }] });
    expect(found.results).toHaveLength(1);
    expect(asked.some((u) => u.includes("ambientcg"))).toBe(false);
    expect(JSON.parse(await run("assets", "search", "sky", "--type", "hdri", "--json")).results.map((a: { id: string }) => a.id)).toEqual(["polyhaven:kloofendal", "ambientcg:EveningSkyHDRI049B"]);
    await expect(run("assets", "search", "sky", "--type", "sound")).rejects.toThrow(/--type must be texture, hdri, model/);
    await expect(run("assets", "search", "sky", "--res", "huge")).rejects.toThrow(/must look like 1k/);
  });

  it("sends only the search words", async () => {
    await run("assets", "search", "wood floor");
    expect(asked.filter((u) => u.includes("polyhaven")).sort()).toEqual(["https://api.polyhaven.com/assets", "https://api.polyhaven.com/files/wood_floor", "https://api.polyhaven.com/files/wood_floor_worn"]);
    expect(asked.filter((u) => u.includes("ambientcg"))).toEqual([expect.stringContaining("?q=wood+floor&type=")]);
  });

  it("says so when nothing matches", async () => {
    expect(await run("assets", "search", "spaceship")).toContain('No free asset for "spaceship"');
    expect(process.exitCode).toBe(1);
  });

  it("names a library that cannot be reached, and the other one still answers", async () => {
    down = ["ambientcg.com"];
    const said = await run("assets", "search", "wood floor");
    expect(said).toContain("polyhaven:wood_floor ");
    expect(said).toContain("note: ambientCG cannot be reached (ambientcg.com: ENOTFOUND). Check the network");
    down = ["ambientcg.com", "polyhaven.com"];
    vi.stubEnv("THREESMITH_HOME", mkdtempSync(join(tmpdir(), "home-")));
    await expect(run("assets", "search", "wood floor")).rejects.toThrow(/Poly Haven cannot be reached[^]*ambientCG cannot be reached/);
  });

  it("keeps the list of Poly Haven for a day, and searches an old one without a network", async () => {
    const lists = (): number => asked.filter((u) => u.endsWith("/assets")).length;
    await run("assets", "search", "wood");
    await run("assets", "search", "sky");
    expect(lists()).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 60 * 60 * 1000 });
    await run("assets", "search", "wood");
    expect(lists()).toBe(2);
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    down = ["ambientcg.com", "polyhaven.com"];
    const said = await run("assets", "search", "wood floor");
    expect(said).toMatch(/^polyhaven:wood_floor {2}Wood Floor: texture, CC0$/m);
    expect(said).toContain("the list kept on this machine, without sizes and addresses");
    writeFileSync(join(home, "assets", "polyhaven.json"), "{ half");
    down = [];
    expect(await run("assets", "search", "wood floor")).toContain("polyhaven:wood_floor ");
  });
});

describe("assets get", () => {
  const vite = (): string => project({ "package.json": '{"devDependencies":{"vite":"8.0.0"}}', "main.js": "export {};\n" });

  it("shows the maps with their slots, and saves them as one step that undo takes back", async () => {
    const dir = vite();
    const plan = await run("assets", "get", "polyhaven:wood_floor", "-p", dir);
    expect(plan).toContain("write: true (--write) saves in public/textures/wood_floor/:");
    expect(plan).toMatch(/wood_floor_diff_1k\.jpg {2}1 KB {2}map {2}https:/);
    expect(plan).toMatch(/wood_floor_nor_gl_1k\.png {2}1 KB {2}normalMap /);
    expect(plan).not.toContain("nor_dx");
    expect(existsSync(join(dir, "public"))).toBe(false);
    const said = await run("assets", "get", "polyhaven:wood_floor", "-p", dir, "--write");
    expect(said).toContain("Written to public/textures/wood_floor/ (journal 1;");
    const folder = join(dir, "public/textures/wood_floor");
    expect(readdirSync(folder).sort()).toEqual(["wood_floor_diff_1k.jpg", "wood_floor_nor_gl_1k.png", "wood_floor_rough_1k.jpg"]);
    expect(readFileSync(join(folder, "wood_floor_diff_1k.jpg"))).toEqual(bytes("wood_floor_diff_1k.jpg"));
    await run("undo", dir);
    expect(existsSync(join(folder, "wood_floor_diff_1k.jpg"))).toBe(false);
  });

  it("saves a model with the files it loads, and an HDR", async () => {
    const dir = project({ "index.html": "<script type=module src=main.js></script>", "main.js": "" });
    const model = JSON.parse(await run("assets", "get", "polyhaven:dirty_football", "-p", dir, "--write", "--json"));
    expect(model.written.sort()).toEqual(["models/dirty_football/dirty_football.bin", "models/dirty_football/dirty_football_1k.gltf", "models/dirty_football/textures/dirty_football_diff_1k.jpg"]);
    for (const f of model.written) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(await run("assets", "get", "polyhaven:kloofendal", "-p", dir, "--res", "2", "-o", join(dir, "sky"), "--write")).toContain("Load it with HDRLoader");
    expect(readdirSync(join(dir, "sky"))).toEqual(["kloofendal_2k.hdr"]);
  });

  it("unpacks a zip of ambientCG and keeps what a page needs", async () => {
    const dir = vite();
    for (const [id, folder, files] of [
      ["WoodFloor051", "textures/WoodFloor051", ["WoodFloor051_1K-JPG_Color.jpg", "WoodFloor051_1K-JPG_NormalGL.jpg", "WoodFloor051_1K-JPG_Roughness.jpg"]],
      ["EveningSkyHDRI049B", "hdri", ["EveningSkyHDRI049B_1K_HDR.exr"]],
      ["3DApple002", "models/3DApple002", ["3DApple002_LQ-1K-JPG.mtl", "3DApple002_LQ-1K-JPG.obj", "3DApple002_LQ-1K-JPG_Color.jpg"]],
    ] as const) {
      await run("assets", "get", `ambientcg:${id}`, "-p", dir, "--write");
      expect(readdirSync(join(dir, "public", folder)).sort()).toEqual(files);
    }
    expect(readFileSync(join(dir, "public/hdri/EveningSkyHDRI049B_1K_HDR.exr"))).toEqual(bytes("exr"));
  });

  it("names every map that holds colours", async () => {
    const said = await run("assets", "get", "ambientcg:Lava004", "-p", vite(), "--write");
    expect(said).toContain("Set colorSpace = THREE.SRGBColorSpace on the map and the emissiveMap only");
    expect(await run("assets", "get", "polyhaven:wood_floor", "-p", vite())).toContain("SRGBColorSpace on the map only");
  });

  it("writes nothing when a file arrives damaged", async () => {
    const dir = vite();
    damaged = true;
    await expect(run("assets", "get", "polyhaven:wood_floor", "-p", dir, "--write")).rejects.toThrow(/did not arrive whole .*nothing was written/);
    expect(existsSync(join(dir, "public"))).toBe(false);
    expect(existsSync(join(dir, ".threesmith"))).toBe(false);
  });

  it.each([
    [["wood_floor"], /an asset id looks like polyhaven:wood_floor/],
    [["polyhaven:wod_floor"], /no texture, HDR or model "wod_floor" \(did you mean wood_floor\?\)/],
    [["ambientcg:Nope1"], /ambientCG has no texture, HDR or model "Nope1"/],
    [["polyhaven:wood_floor", "--res", "4k"], /not there at 4k; it has 1k, 2k, 8k/],
  ])("refuses %j", async (args, why) => {
    await expect(run("assets", "get", ...args, "-p", vite())).rejects.toThrow(why);
  });

  it("leaves assets [path] as it was", async () => {
    const dir = project({ "main.js": 'import { TextureLoader } from "three";\nnew TextureLoader().load("/gone.png");\n' });
    expect(JSON.parse(await run("assets", dir, "--json"))).toBeTypeOf("object");
    expect(await run("assets", dir)).toContain("gone.png");
    expect(asked).toEqual([]);
  });
});

describe("three_asset_search", () => {
  async function call(args: Record<string, unknown>, readonly = false): Promise<{ text: string; isError: boolean }> {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ readOnly: readonly }).connect(b);
    const c = new Client({ name: "test", version: "0" });
    await c.connect(a);
    const r = (await c.callTool({ name: "three_asset_search", arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, isError: r.isError === true };
  }

  it("searches, plans and writes, and a read-only server only plans", async () => {
    const dir = project({ "package.json": "{}", "main.js": "" });
    expect((await call({ query: "wood floor" })).text).toContain("ambientcg:WoodFloor051");
    const get = { id: "polyhaven:wood_floor", path: dir };
    expect((await call(get, true)).text).toContain("textures/wood_floor/");
    expect(await call({ ...get, write: true }, true)).toMatchObject({ isError: true });
    expect(existsSync(join(dir, "textures"))).toBe(false);
    expect((await call({ ...get, write: true })).text).toContain("three_undo takes it back");
    expect(readdirSync(join(dir, "textures/wood_floor"))).toHaveLength(3);
  });

  it("wants a query or an id, and says when there is no network", async () => {
    for (const args of [{}, { query: "wood", id: "polyhaven:wood_floor" }, { query: "wood", write: true }]) expect((await call(args)).isError).toBe(true);
    down = ["ambientcg.com", "polyhaven.com"];
    const r = await call({ query: "wood" });
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("cannot be reached") });
  });
});

describe("unzip", () => {
  const zip = zipOf([["a.txt", bytes("a"), "deflated"], ["b.txt", bytes("b")]]);

  it("reads stored and deflated files, also before a comment", () => {
    const withComment = Buffer.concat([zip, Buffer.from("PK a comment")]);
    for (const z of [zip, withComment]) expect(unzip(z, () => true)).toEqual([{ name: "a.txt", data: bytes("a") }, { name: "b.txt", data: bytes("b") }]);
    expect(unzip(zip, (n) => n === "b.txt")).toHaveLength(1);
  });

  it("refuses what is not whole", () => {
    expect(() => unzip(Buffer.from("no zip"), () => true)).toThrow(/not a zip file/);
    expect(() => unzip(zip.subarray(0, zip.length - 30), () => true)).toThrow(/not a zip file/);
    const changed = Buffer.from(zip);
    changed.write("X", zip.indexOf("the bytes of b"));
    expect(() => unzip(changed, () => true)).toThrow(/b\.txt does not match its checksum/);
  });
});
