import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { colorComponents } from "./color-components.js";
import { maskStrings } from "./extra-util.js";
import { assignedName, buildExports, callArgs, closeOf, esc, legacy, loopBodies, numberLiteral, shaderMaterials, splitTop, usesOf, whole, type ShaderMaterialUse } from "./parse.js";
import type { SourceFile } from "./source.js";
import type { Ctx, Report, Rule } from "./types.js";

/**
 * Rules for loaders, modules, controls, animation, buffers, cameras, shadows, post-processing, React Three Fiber and
 * the deprecations of recent releases. Each comes from a mistake that renders nothing, the wrong thing or slowly, and
 * each version claim was checked against the three source of that release or the migration guide.
 */

const newRe = (cls: string): RegExp => new RegExp(String.raw`new\s+(?:[\w$]+\.)?(?:${cls})\s*\(`, "g");

/** First `new Cls(` in the project, with the variable it is assigned to. */
function created(ctx: Ctx, cls: string): { f: SourceFile; at: number; name?: string }[] {
  const out: { f: SourceFile; at: number; name?: string }[] = [];
  for (const f of ctx.three) {
    for (const m of f.text.matchAll(newRe(cls))) {
      const name = assignedName(f.text, m.index ?? 0);
      out.push({ f, at: m.index ?? 0, ...(name ? { name } : {}) });
    }
  }
  return out;
}

/** WebGPURenderer re-uploads DynamicDrawUsage buffers every frame without needsUpdate (renderers/common/Attributes.js). */
function webgpuDynamic(ctx: Ctx): boolean {
  return /\bWebGPURenderer\b/.test(ctx.all) && !/\bWebGLRenderer\b/.test(ctx.all) && /\bDynamicDrawUsage\b/.test(ctx.all);
}

/** Uses of `name` or `this.name` as a whole identifier. */
function refs(text: string, name: string): { at: number; after: string }[] {
  return [...text.matchAll(new RegExp(String.raw`(?<![\w$.])(?:this\.)?${esc(name)}(?![\w$])`, "g"))].map((m) => ({
    at: m.index ?? 0,
    after: text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 40),
  }));
}

/** `{...}` ranges of a file. */
function braceRanges(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    const end = closeOf(text, i);
    if (end > i) out.push({ start: i, end });
  }
  return out;
}

/** True when the block opening at `open` is an if/for/while/switch/try/else/catch body, not a function body. */
function controlBlock(text: string, open: number): boolean {
  const before = text.slice(Math.max(0, open - 160), open);
  return /(?:\b(?:if|for|while|switch|catch|with)\s*\([^;{}]*\)|\belse|\btry|\bfinally|\bdo)\s*$/.test(before);
}

/** Innermost function or callback body that contains `at` (control blocks like if/for are walked through); undefined at the top level. */
function codeBodyAt(text: string, at: number, blocks = braceRanges(text)): { start: number; end: number } | undefined {
  const inside = blocks.filter((b) => b.start < at && at < b.end).sort((a, b) => a.end - a.start - (b.end - b.start));
  for (const b of inside) if (!controlBlock(text, b.start)) return b;
  return undefined;
}

/** Body `{...}` of a function or arrow expression starting at `from` in `text`. */
function functionBodyAt(text: string, from: number): { start: number; end: number } | undefined {
  const head = /^\s*(?:async\s+)?(?:function\b[^(]{0,80})?(?:\(|([\w$]+)\s*=>)/.exec(text.slice(from, from + 300));
  if (!head) return undefined;
  let i = from + head[0].length;
  if (!head[1]) {
    const close = closeOf(text, i - 1);
    if (close < 0) return undefined;
    i = close + 1;
  }
  const open = /^\s*(?::[^={]{0,160})?(?:=>\s*)?\{/.exec(text.slice(i, i + 240));
  if (!open) return undefined;
  const start = i + open[0].length - 1;
  const end = closeOf(text, start);
  return end < 0 ? undefined : { start, end };
}

/** Bodies of `function NAME(...) {...}` and `const NAME = (...) => {...}`. */
function namedBodies(text: string, name: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const n = esc(name);
  for (const m of text.matchAll(new RegExp(String.raw`function\s+${n}\s*\(`, "g"))) {
    const b = functionBodyAt(text, m.index ?? 0);
    if (b) out.push(b);
  }
  for (const m of text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+${n}\s*=\s*(?:async\s+)?`, "g"))) {
    const b = functionBodyAt(text, (m.index ?? 0) + m[0].length);
    if (b) out.push(b);
  }
  return out;
}

/** Bodies of callbacks passed to addEventListener(...) or assigned to on* properties. */
function eventHandlerBodies(f: SourceFile): { start: number; end: number }[] {
  const text = f.text;
  const out: { start: number; end: number }[] = [];
  for (const m of text.matchAll(/\baddEventListener\s*\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const args = callArgs(text, open);
    if (!args) continue;
    const cb = splitTop(text.slice(args.start, args.end))[1];
    if (!cb) continue;
    const b = functionBodyAt(cb.text, 0);
    if (b) out.push({ start: args.start + cb.at + b.start, end: args.start + cb.at + b.end });
    else {
      const name = /^\s*([\w$]+)\s*$/.exec(cb.text)?.[1];
      if (name) for (const nb of namedBodies(text, name)) out.push(nb);
    }
  }
  for (const m of text.matchAll(/(?:^|[^\w$.])(?:[\w$]+\.)?on(?:click|pointerdown|pointerup|mousedown|mouseup|wheel|keydown|keyup|resize|input|change|load)\s*=\s*/g)) {
    const after = (m.index ?? 0) + m[0].length;
    const rest = text.slice(after, after + 800);
    const b = functionBodyAt(rest, 0);
    if (b) out.push({ start: after + b.start, end: after + b.end });
    else {
      const name = /^\s*([\w$]+)\s*(?:[;,\n]|$)/.exec(rest)?.[1];
      if (name) for (const nb of namedBodies(text, name)) out.push(nb);
    }
  }
  return out;
}

const CONTROLS = "OrbitControls|MapControls|TrackballControls|ArcballControls|FlyControls|FirstPersonControls|TransformControls|PointerLockControls";
const BUNDLERS = /^(?:vite|webpack|parcel|rollup|esbuild|snowpack|wmr|astro|next|nuxt|@sveltejs\/kit|@vitejs\/[\w-]+|@web\/dev-server|react-scripts|@angular\/cli|gatsby|vue-cli-service|@vue\/cli-service|turbopack|rspack|@rspack\/cli|bun)$/;

/** Deprecations of recent releases, from the `@deprecated` warnings in the installed source. */
const DEPRECATED: { re: RegExp; since: number; what: (m: RegExpExecArray) => string; use: (m: RegExpExecArray) => string }[] = [
  {
    re: /\.(render|compute|clear|clearColor|clearDepth|clearStencil|hasFeature|initTexture)Async\s*\(/,
    since: 181,
    what: (m) => `\`${m[1]}Async()\``,
    use: (m) => `await renderer.init() once, then call ${m[1]}() (setAnimationLoop waits for init by itself).`,
  },
  { re: /\.detectSupportAsync\s*\(/, since: 181, what: () => "`KTX2Loader.detectSupportAsync()`", use: () => "await renderer.init(), then ktx2Loader.detectSupport(renderer)." },
  { re: /\.(fromScene|fromEquirectangular|fromCubemap)Async\s*\(/, since: 181, what: (m) => `\`PMREMGenerator.${m[1]}Async()\``, use: (m) => `await renderer.init(), then ${m[1]}().` },
  { re: /\.getColorBufferType\s*\(/, since: 182, what: () => "`getColorBufferType()`", use: () => "getOutputBufferType()." },
  { re: /\.setDecoderConfig\s*\(/, since: 185, what: () => "`DRACOLoader.setDecoderConfig()` (removed in r194)", use: () => "Drop it: DRACOLoader will always use the WASM decoder." },
  { re: /\bSVGLoader\.createShapes\s*\(/, since: 185, what: () => "`SVGLoader.createShapes()`", use: () => "shapePath.toShapes() for each path of the SVG data." },
  { re: /\blineColorNode\b/, since: 185, what: () => "`Line2NodeMaterial.lineColorNode`", use: () => "colorNode." },
  { re: /\biridescenceThicknessRange\b/, since: 187, what: () => "`iridescenceThicknessRange`", use: () => "iridescenceThicknessMinimum and iridescenceThicknessMaximum." },
  { re: /\.library\.addLight\s*\(/, since: 187, what: () => "`renderer.library.addLight()`", use: () => "CustomLight.registerNode( CustomLightNode )." },
];

const TSL_RENAMED: Record<string, { to: string; since: number }> = {
  directionToColor: { to: "packNormalToRGB", since: 185 },
  colorToDirection: { to: "unpackRGBToNormal", since: 185 },
  directionToFaceDirection: { to: "negateOnBackSide", since: 185 },
  PI2: { to: "TWO_PI", since: 181 },
};

/** Names a file imports from 'three/tsl' (local -> imported). */
export function tslImports(f: SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of f.text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]three\/tsl['"]/g)) {
    for (const part of (m[1] ?? "").split(",")) {
      const [imported, local] = part.trim().split(/\s+as\s+/);
      if (imported) out.set((local ?? imported).trim(), imported.trim());
    }
  }
  return out;
}

/** Function components (capitalized, returning JSX): their body ranges. */
function componentBodies(f: SourceFile): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const res = [
    /function\s+[A-Z][\w$]*\s*\([^)]{0,400}\)\s*(?::[^{;]{0,120})?\{/g,
    /(?:const|let)\s+[A-Z][\w$]*\s*(?::[^=]{0,120})?=\s*(?:(?:React\.)?(?:memo|forwardRef)\s*\(\s*)?(?:function\s*[\w$]*\s*\([^)]{0,400}\)|\([^)]{0,400}\)\s*(?::[^=]{0,120})?=>|[\w$]+\s*=>)\s*\{/g,
  ];
  for (const re of res) {
    for (const m of f.text.matchAll(re)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      const close = closeOf(f.text, open);
      if (close < 0) continue;
      if (/\breturn\s*\(?\s*<[\w>]/.test(f.text.slice(open, close))) out.push({ start: open, end: close });
    }
  }
  return out;
}

/** Blank everything in a component body that does not run on every render: hook arguments and nested functions. */
function renderOnly(body: string): string {
  const mask = body.split("");
  const blank = (a: number, b: number) => {
    for (let i = a; i < b && i < mask.length; i++) if (mask[i] !== "\n") mask[i] = " ";
  };
  for (const m of body.matchAll(/\buse[A-Z][\w$]*\s*\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = closeOf(body, open);
    if (close > 0) blank(open, close);
  }
  for (const m of body.matchAll(/=>\s*|\bfunction\b[^{(]*\([^)]*\)\s*/g)) {
    const i = (m.index ?? 0) + m[0].length;
    if (body[i] === "{") {
      const close = closeOf(body, i);
      if (close > 0) blank(i, close);
    } else if (m[0].startsWith("=>")) {
      // expression body: up to the next , ) } ; at this depth
      let depth = 0;
      let j = i;
      for (; j < body.length; j++) {
        const c = body[j];
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") {
          if (depth === 0) break;
          depth--;
        } else if ((c === "," || c === ";") && depth === 0) break;
      }
      blank(i, j);
    }
  }
  return mask.join("");
}

function deprecationRule(ctx: Ctx, report: Report): void {
  for (const f of ctx.three) {
    for (const d of DEPRECATED) {
      if (ctx.release < d.since) continue;
      for (const m of f.text.matchAll(new RegExp(d.re.source, "g"))) {
        const mm = m as RegExpExecArray;
        report(f, m.index ?? 0, { message: `${d.what(mm)} is deprecated since r${d.since}.`, fix: `Use ${d.use(mm)}` });
      }
    }
    // THREE.Source / an imported Source only, not any class called Source
    if (ctx.release >= 186) {
      const nsNames = [...f.namespaces].map(esc).join("|") || "THREE";
      const re = f.named.get("Source") === "Source" ? /new\s+Source\s*\(/g : new RegExp(String.raw`new\s+(?:${nsNames})\.Source\s*\(`, "g");
      for (const m of f.text.matchAll(re)) report(f, m.index ?? 0, { message: "`Source` was renamed `TextureSource` in r186.", fix: "Use new THREE.TextureSource( data )." });
    }
  }
}

export const SCENE_RULES: Rule[] = [
  // ---- modules and imports ----
  {
    id: "tsl-import-path",
    category: "correctness",
    severity: "error",
    title: "TSL imported from the wrong module",
    message: "This name is not exported by the module it is imported from.",
    fix: "Import TSL functions from 'three/tsl' and WebGPU classes from 'three/webgpu'.",
    check(ctx, report) {
      const b = ctx.install && buildExports(ctx.install.root);
      if (!b || !ctx.install) return;
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](three|three\/webgpu|three\/tsl)['"]/g)) {
          const mod = m[2] as "three" | "three/webgpu" | "three/tsl";
          const own = mod === "three" ? b.three : mod === "three/webgpu" ? b.webgpu : b.tsl;
          const listStart = (m.index ?? 0) + m[0].indexOf("{");
          for (const part of splitTop(m[1] ?? "")) {
            const name = part.text.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "";
            if (!name || own.has(name) || /^type\s/.test(part.text.trim())) continue;
            let where: string | undefined;
            if (mod !== "three/tsl") {
              if (!b.tsl.has(name)) continue; // unknown-symbol explains the rest
              where = "three/tsl";
            } else where = b.webgpu.has(name) ? "three/webgpu" : b.three.has(name) ? "three" : undefined;
            report(f, listStart + 1 + part.at + part.text.search(/\S/), {
              message: `\`${name}\` is not exported by '${mod}' in three r${ctx.install.release}${where ? `; it lives in '${where}'` : ""}, so the import fails ("does not provide an export named").`,
              fix: where ? `import { ${name} } from '${where}';` : "Look the name up with `threesmith api`.",
            });
          }
        }
      }
    },
  },
  {
    id: "three-src-import",
    category: "correctness",
    severity: "error",
    title: "Importing from three/src next to three",
    message: "'three/src/...' is a second copy of three next to 'three' (build/three.module.js), so instanceof / isX checks between the two fail and three warns about multiple instances.",
    fix: "Import everything from 'three' (or 'three/webgpu', 'three/tsl', 'three/addons/...').",
    check(ctx, report) {
      if (!/from\s+['"]three(?:\/webgpu|\/tsl|\/addons\/[^'"]*|\/examples\/jsm\/[^'"]*)?['"]/.test(ctx.all)) return;
      for (const f of ctx.three) for (const m of f.text.matchAll(/from\s+['"]three\/src\//g)) report(f, m.index ?? 0);
    },
  },
  {
    id: "importmap-missing",
    category: "correctness",
    severity: "error",
    title: "Bare 'three' import in a page without an import map",
    message: "The page imports 'three' by its bare name but has no import map and the project has no bundler, so the browser fails with \"Failed to resolve module specifier\".",
    fix: 'Add <script type="importmap">{ "imports": { "three": "<url>/build/three.module.js", "three/addons/": "<url>/examples/jsm/" } }</script> before the module script, or use a bundler such as Vite.',
    check(ctx, report) {
      const deps = { ...ctx.packageJson?.dependencies, ...ctx.packageJson?.devDependencies };
      if (Object.keys(deps).some((d) => BUNDLERS.test(d))) return;
      if (ctx.files.some((f) => /(?:^|\/)(?:vite|webpack|rollup|esbuild|parcel|astro|next|nuxt|svelte)\.config\.\w+$/.test(f.path))) return;
      const bare = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]three(?:\/[^'"]*)?['"]/;
      for (const f of ctx.files) {
        if (!/\.html?$/.test(f.path) || /type\s*=\s*["']importmap["']/.test(f.raw)) continue;
        for (const m of f.raw.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
          const attrs = m[1] ?? "";
          if (!/type\s*=\s*["']module["']/.test(attrs)) continue;
          let hit = bare.test(m[2] ?? "");
          const src = /\bsrc\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1];
          if (!hit && src && !/^(?:https?:)?\/\//.test(src)) {
            const want = join(dirname(f.path), src.replace(/^\//, "")).split("\\").join("/");
            const target = ctx.files.find((x) => x.path === want);
            hit = !!target && bare.test(target.text);
          }
          if (hit) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "addon-path-extension",
    category: "correctness",
    severity: "warn",
    title: "Addon import without .js",
    message: "The addon path has no `.js`; browsers with an import map and Node ESM do not add extensions, so the import fails there (some bundlers hide it).",
    fix: "Write the full file name, e.g. 'three/addons/controls/OrbitControls.js'.",
    check(ctx, report) {
      if (!ctx.install) return;
      const root = ctx.install.root;
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/(?:from\s*|import\s*\(\s*)['"]three\/(?:addons|examples\/jsm)\/([^'"]+)['"]/g)) {
          const rel = m[1] ?? "";
          if (!/\.\w+$/.test(rel) && existsSync(join(root, "examples", "jsm", rel + ".js"))) report(f, m.index ?? 0, { fix: `Use '${m[0].includes("examples/jsm") ? "three/examples/jsm" : "three/addons"}/${rel}.js'.` });
        }
      }
    },
  },
  {
    id: "rgbe-loader-deprecated",
    category: "api",
    severity: "info",
    title: "RGBELoader is now HDRLoader",
    message: "`RGBELoader` was renamed `HDRLoader` in r180; the old name is a deprecated subclass that only warns.",
    fix: "import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'; and use new HDRLoader() (same API).",
    deprecatedIn: 180,
    introducedIn: 180,
    check(ctx, report) {
      for (const f of ctx.three) {
        const m = /\bimport\b[^;]*\bRGBELoader\b|new\s+(?:[\w$]+\.)?RGBELoader\b/.exec(f.text);
        if (m) report(f, m.index);
      }
    },
  },
  {
    id: "deprecated-loader",
    category: "api",
    severity: "warn",
    title: "Loader that three is phasing out",
    message: "This loader is deprecated.",
    fix: "Convert the files to glTF.",
    introducedIn: 179,
    check(ctx, report) {
      const table: Record<string, { since: number; message: string; fix: string }> = {
        USDZLoader: { since: 179, message: "`USDZLoader` is deprecated since r179.", fix: "Use USDLoader from 'three/addons/loaders/USDLoader.js'." },
        VTKLoader: { since: 184, message: "`VTKLoader` is deprecated since r184 and will be removed in r194.", fix: "Export the VTK files to glTF and load them with GLTFLoader." },
        LWOLoader: { since: 185, message: "`LWOLoader` is deprecated since r185 and will be removed in r195.", fix: "Export the LWO files to glTF and load them with GLTFLoader." },
      };
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/from\s+['"]three\/(?:addons|examples\/jsm)\/loaders\/(USDZLoader|VTKLoader|LWOLoader)\.js['"]/g)) {
          const t = table[m[1] ?? ""];
          if (t && ctx.release >= t.since) report(f, m.index ?? 0, { message: t.message, fix: t.fix });
        }
      }
    },
  },

  // ---- loaders ----
  {
    id: "ktx2-no-detect-support",
    category: "correctness",
    severity: "error",
    title: "KTX2Loader without detectSupport(renderer)",
    message: "KTX2Loader throws \"Missing initialization with `.detectSupport( renderer )`\" on the first .ktx2 texture.",
    fix: "ktx2Loader.detectSupport( renderer ) once the renderer exists (after await renderer.init() for WebGPURenderer).",
    check(ctx, report) {
      if (/\.detectSupport(?:Async)?\s*\(/.test(whole(ctx))) return;
      const c = created(ctx, "KTX2Loader")[0];
      if (c) report(c.f, c.at);
    },
  },
  {
    id: "decoder-not-attached",
    category: "correctness",
    severity: "error",
    title: "Draco / KTX2 / Meshopt decoder never handed to GLTFLoader",
    message: "The decoder is created but never given to the GLTFLoader, so compressed models fail.",
    fix: "gltfLoader.setDRACOLoader( dracoLoader ) / setKTX2Loader( ktx2Loader ) / setMeshoptDecoder( MeshoptDecoder ).",
    check(ctx, report) {
      if (!/\bGLTFLoader\b/.test(ctx.all)) return;
      const cases: [string, RegExp, string, string][] = [
        ["DRACOLoader", /setDRACOLoader\s*\(/, "No DRACOLoader instance provided", "gltfLoader.setDRACOLoader( dracoLoader );"],
        ["KTX2Loader", /setKTX2Loader\s*\(/, "setKTX2Loader must be called before loading KTX2 textures", "gltfLoader.setKTX2Loader( ktx2Loader );"],
      ];
      for (const [cls, attached, error, fix] of cases) {
        if (attached.test(ctx.all)) continue;
        for (const c of created(ctx, cls)) {
          // used on its own (dracoLoader.load / ktx2Loader.load) is fine
          if (!c.name || refs(ctx.all, c.name).some((r) => /^\s*\.\s*(?:load|loadAsync|parse|decodeDracoFile|decodeGeometry)\s*\(/.test(r.after))) continue;
          report(c.f, c.at, { message: `The ${cls} is never passed to the GLTFLoader, so a compressed model throws "${error}".`, fix });
        }
      }
      if (/setMeshoptDecoder\s*\(/.test(whole(ctx))) return;
      for (const f of ctx.three) {
        const m = /import\s*\{[^}]*\bMeshoptDecoder\b[^}]*\}\s*from/.exec(f.text);
        if (m) report(f, m.index, { message: "MeshoptDecoder is imported but never set, so meshopt models throw \"setMeshoptDecoder must be called before loading compressed files\".", fix: "gltfLoader.setMeshoptDecoder( MeshoptDecoder );" });
      }
    },
  },
  {
    id: "decoder-setter-assigned",
    category: "correctness",
    severity: "error",
    title: "setDRACOLoader / setKTX2Loader / setMeshoptDecoder assigned instead of called",
    message: "`loader.setKTX2Loader = ktx2` replaces the method on that loader instead of calling it, so the GLTFLoader never gets the decoder and compressed models still fail.",
    fix: "Call it: gltfLoader.setKTX2Loader( ktx2Loader ) (three_decoders write: true rewrites it).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\.(setDRACOLoader|setKTX2Loader|setMeshoptDecoder)\s*=(?![=>])/g)) {
          report(f, m.index ?? 0, { message: `\`.${m[1]} = ...\` replaces the method instead of calling it, so the GLTFLoader never gets the decoder and compressed models still fail.`, fix: `Call it: .${m[1]}( ... ) (three_decoders write: true rewrites it).` });
        }
      }
    },
  },
  {
    id: "ktx2-transcoder-version",
    category: "correctness",
    severity: "warn",
    title: "KTX2 transcoder from a CDN of another three release",
    message: "KTX2Loader's worker code calls into basis_transcoder.js, which changes between three releases: a transcoder from another release can fail to load or transcode.",
    fix: "Use the transcoder of the installed three: copy node_modules/three/examples/jsm/libs/basis/ (three_decoders write: true does it), or pin the CDN path to the same version.",
    check(ctx, report) {
      const installed = ctx.install?.version;
      if (!installed) return;
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\.setTranscoderPath\s*\(\s*(['"`])(?:https?:)?\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.sh)\/three(?:@([^/'"`]+))?\//g)) {
          const found = m[2];
          if (found === installed) continue;
          report(f, m.index ?? 0, {
            message: found && /^\d+\.\d+\.\d+$/.test(found)
              ? `The KTX2 transcoder comes from three@${found}, but three ${installed} is installed: KTX2Loader's worker and basis_transcoder.js must be from the same release.`
              : `The KTX2 transcoder comes from an unpinned three (${found ? `@${found}` : "no version"}) on a CDN: it moves to new releases on its own while the installed three ${installed} stays, so they stop matching.`,
          });
        }
      }
    },
  },
  {
    id: "no-context-loss-handler",
    category: "lifecycle",
    severity: "info",
    title: "Renders on demand and never draws again after a lost WebGL context",
    message: "The page draws only when something changes (no animation loop) and never listens for webglcontextrestored. Phones lose the WebGL context of a page in the background; three restores its own state, but nothing draws again, so the canvas stays blank until the next input.",
    fix: "renderer.domElement.addEventListener( 'webglcontextrestored', () => render() ); (three_device lose_context: true tests it)",
    check(ctx, report) {
      if (ctx.three.some((f) => f.r3f)) return;
      const re = /new\s+(?:[\w$]+\.)?WebGLRenderer\s*\(/;
      const f = ctx.three.find((x) => re.test(x.text));
      if (!f || !/\.render\s*\(/.test(ctx.all)) return;
      if (/\bsetAnimationLoop\s*\(|\brequestAnimationFrame\s*\(|webglcontext(?:restored|lost)/.test(whole(ctx))) return;
      report(f, f.text.search(re));
    },
  },
  {
    id: "file-loader-no-return",
    category: "api",
    severity: "error",
    title: "FileLoader.load() returns nothing",
    message: "Since r184 FileLoader.load() and ImageBitmapLoader.load() return undefined; the result only arrives in onLoad.",
    fix: "Use the onLoad callback, or const data = await loader.loadAsync( url ).",
    introducedIn: 184,
    removedIn: 184,
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/=\s*new\s+(?:[\w$]+\.)?(?:FileLoader|ImageBitmapLoader)\s*\([^)]*\)\s*\.\s*load\s*\(/g)) report(f, m.index ?? 0);
        // a name that only ever holds a FileLoader in this file
        const names = created({ ...ctx, three: [f] }, "FileLoader|ImageBitmapLoader").flatMap((c) => (c.name ? [c.name] : []));
        for (const n of new Set(names)) {
          if (new RegExp(String.raw`\b${esc(n)}\s*=\s*(?!new\s+(?:[\w$]+\.)?(?:FileLoader|ImageBitmapLoader)\b)\S`).test(f.text)) continue;
          for (const m of f.text.matchAll(new RegExp(String.raw`=\s*(?:this\.)?${esc(n)}\s*\.\s*load\s*\(`, "g"))) report(f, m.index ?? 0);
        }
      }
    },
  },

  // ---- controls ----
  {
    id: "transform-controls-add",
    category: "correctness",
    severity: "error",
    title: "TransformControls added to the scene",
    message: "Since r169 TransformControls is not an Object3D: scene.add(controls) logs \"object not an instance of THREE.Object3D\" and no gizmo shows.",
    fix: "scene.add( controls.getHelper() );",
    introducedIn: 169,
    check(ctx, report) {
      for (const c of created(ctx, "TransformControls")) {
        if (!c.name) continue;
        const f = c.f;
        for (const m of f.text.matchAll(new RegExp(String.raw`\.add\s*\((?:[^()]*,)?\s*(?:this\.)?${esc(c.name)}\s*[,)]`, "g"))) report(f, m.index ?? 0, { fix: `scene.add( ${c.name}.getHelper() );` });
      }
    },
  },
  {
    id: "controls-document",
    category: "correctness",
    severity: "error",
    title: "Controls given `document` as their element",
    message: "Controls need an element: with `document` they set document.style.touchAction and throw \"Cannot set properties of undefined (setting 'touchAction')\".",
    fix: "Pass the canvas: new OrbitControls( camera, renderer.domElement ).",
    check(ctx, report) {
      for (const f of ctx.three) for (const m of f.text.matchAll(new RegExp(String.raw`new\s+(?:[\w$]+\.)?(?:${CONTROLS})\s*\(\s*[\w$.]+\s*,\s*document\s*\)`, "g"))) report(f, m.index ?? 0);
    },
  },
  {
    id: "controls-no-element",
    category: "correctness",
    severity: "warn",
    title: "Controls without a DOM element",
    message: "Controls created without a DOM element listen to nothing (since r175 they need one), so mouse and touch do nothing.",
    fix: "new OrbitControls( camera, renderer.domElement ), or call controls.connect( element ) later.",
    check(ctx, report) {
      if (/\.connect\s*\(\s*[\w$.]+\s*\)/.test(ctx.all)) return;
      for (const f of ctx.three) for (const m of f.text.matchAll(new RegExp(String.raw`new\s+(?:[\w$]+\.)?(?:${CONTROLS})\s*\(\s*[\w$.]+\s*\)`, "g"))) report(f, m.index ?? 0);
    },
  },

  // ---- animation ----
  {
    id: "mixer-never-updated",
    category: "correctness",
    severity: "error",
    title: "AnimationMixer is never updated",
    message: "An AnimationMixer only animates when mixer.update(delta) runs every frame; this one is never updated, so the model stays in its bind pose.",
    fix: "In the animation loop: mixer.update( timer.getDelta() ); (or clock.getDelta()).",
    check(ctx, report) {
      for (const c of created(ctx, "AnimationMixer")) {
        if (!c.name) continue;
        const uses = refs(ctx.all, c.name).filter((r) => !/^\s*(?::[^=]+)?=(?!=)/.test(r.after));
        if (uses.some((r) => /^\s*\??\.\s*update\s*\(/.test(r.after))) continue;
        // handed on (pushed to an array, returned, passed to a function): someone else may update it
        if (uses.some((r) => !/^\s*\??\.\s*(?:clipAction|existingAction|addEventListener|stopAllAction|timeScale|setTime|time\b|uncacheRoot|uncacheClip|uncacheAction)/.test(r.after))) continue;
        if (/export\s/.test(c.f.text.slice(Math.max(0, c.at - 60), c.at))) continue;
        report(c.f, c.at);
      }
    },
  },
  {
    id: "clip-action-unused",
    category: "correctness",
    severity: "warn",
    title: "clipAction() without play()",
    message: "clipAction() only creates the action; nothing plays until .play() is called on it.",
    fix: "mixer.clipAction( clip ).play();",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\.clipAction\s*\(/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0 || /^\s*\??\./.test(f.text.slice(close + 1, close + 20))) continue;
          const before = f.text.slice(Math.max(0, (m.index ?? 0) - 200), m.index ?? 0).replace(/[\w$.[\]]*$/, "");
          const assign = /(?:(?:const|let|var)\s+)?([\w$]+)\s*=\s*$/.exec(before);
          if (assign?.[1] && !/[=!<>]=\s*$|=>\s*$/.test(before)) {
            if (refs(f.text, assign[1]).length <= 1) report(f, m.index ?? 0);
          } else if (/(?:^|[;{}])\s*$/.test(before) && !/\b(?:return|await|yield)\s*$/.test(before)) report(f, m.index ?? 0);
        }
      }
    },
  },

  // ---- buffers ----
  {
    id: "instanced-no-needs-update",
    category: "correctness",
    severity: "error",
    title: "Instances changed every frame without needsUpdate",
    message: "setMatrixAt()/setColorAt() only change the CPU copy; after the first frame the GPU sees nothing until instanceMatrix.needsUpdate (instanceColor.needsUpdate) is set.",
    fix: "After the loop over instances: mesh.instanceMatrix.needsUpdate = true; (and mesh.instanceColor.needsUpdate = true).",
    check(ctx, report) {
      if (!/InstancedMesh|<instancedMesh\b/.test(ctx.all) || /BatchedMesh/.test(ctx.all) || webgpuDynamic(ctx)) return;
      const matrixOk = /instanceMatrix\s*\.\s*needsUpdate\s*=\s*true/.test(ctx.all);
      const colorOk = /instanceColor\s*\.\s*needsUpdate\s*=\s*true/.test(ctx.all);
      for (const f of ctx.three) {
        for (const b of loopBodies(f)) {
          const body = f.text.slice(b.start, b.end);
          const m = !matrixOk ? /\.setMatrixAt\s*\(/.exec(body) : null;
          if (m) report(f, b.start + m.index);
          const c = !colorOk ? /\.setColorAt\s*\(/.exec(body) : null;
          if (c) report(f, b.start + c.index, { message: "setColorAt() only changes the CPU copy; after the first frame the GPU sees nothing until instanceColor.needsUpdate is set.", fix: "mesh.instanceColor.needsUpdate = true; after the loop." });
        }
      }
    },
  },
  {
    id: "attribute-no-needs-update",
    category: "correctness",
    severity: "error",
    title: "Vertex data changed every frame without needsUpdate",
    message: "The attribute is written in the frame loop but never flagged, so the GPU keeps the old vertices.",
    fix: "After writing: geometry.attributes.position.needsUpdate = true; (and computeVertexNormals() / computeBoundingSphere() if they depend on it).",
    check(ctx, report) {
      if (webgpuDynamic(ctx)) return;
      const write = /\.set(?:XY|XYZ|XYZW)\s*\(|\.(?:attributes\s*\.\s*[\w$]+|getAttribute\s*\([^)]*\))\s*\.\s*(?:array\s*\[[^\]]+\]\s*=(?!=)|set[XYZW]\s*\(|set\s*\()/;
      for (const f of ctx.three) {
        if (/needsUpdate\s*=\s*true|\.version\s*\+\+|\+\+\s*[\w$.]+\.version\b/.test(f.text)) continue;
        for (const b of loopBodies(f)) {
          const m = write.exec(f.text.slice(b.start, b.end));
          if (m) report(f, b.start + m.index);
        }
      }
    },
  },
  {
    id: "buffer-attribute-plain-array",
    category: "correctness",
    severity: "error",
    title: "BufferAttribute given a plain array throws at load",
    message: "`THREE.BufferAttribute` needs a typed array and throws on a plain array, so the page dies at load.",
    fix: "Use new THREE.Float32BufferAttribute( [ ... ], 3 ) (it accepts a plain array) or new THREE.BufferAttribute( new Float32Array( [ ... ] ), 3 ).",
    check(ctx, report) {
      // Literal arrays only for now: a plain variable declared as `const name = [...]`
      // is the second step (see #39) and stays quiet here rather than guessed at.
      for (const cls of ["BufferAttribute", "InstancedBufferAttribute"]) {
        for (const c of created(ctx, cls)) {
          const args = callArgs(c.f.text, c.at + c.f.text.slice(c.at).indexOf("("));
          if (!args) continue;
          const first = splitTop(c.f.text.slice(args.start, args.end))[0]?.text.trim() ?? "";
          if (first.startsWith("[")) report(c.f, c.at);
        }
      }
    },
  },
  legacy("update-range-removed", "updateRange was replaced by addUpdateRange()", /\.updateRange\b/, "`BufferAttribute.updateRange` was deprecated in r159 and removed in r169.", "attribute.clearUpdateRanges(); attribute.addUpdateRange( start, count ); attribute.needsUpdate = true;", { deprecatedIn: 159, removedIn: 169, introducedIn: 159 }),

  // ---- camera and depth ----
  {
    id: "lookat-array",
    category: "correctness",
    severity: "error",
    title: "lookAt() called with an array",
    message: "Passing an array to lookAt() makes the object's quaternion NaN. A camera can then render a blank scene without throwing an error.",
    fix: "Pass three numbers or a Vector3, e.g. lookAt( 0, 0, 0 ) or lookAt( new THREE.Vector3() ).",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!f.text.includes("lookAt")) continue;
        const code = maskStrings(f.text);
        for (const m of code.matchAll(/\.\s*lookAt\s*\(\s*\[/g)) {
          const end = closeOf(code, m.index + m[0].length - 1);
          // The array must be the whole argument. [a, b][i] can be a Vector3.
          if (end < 0 || !/^\s*(?:,\s*)?\)/.test(code.slice(end + 1))) continue;
          report(f, m.index + m[0].indexOf("lookAt"));
        }
      }
    },
  },
  {
    id: "camera-fov-radians",
    category: "correctness",
    severity: "warn",
    inCode: true,
    title: "PerspectiveCamera field of view in radians",
    message: "PerspectiveCamera takes its field of view in degrees. Math.PI / 3 gives a view of about 1°, so the scene can look empty or enormous.",
    fix: "Pass 60 for a 60° field of view, or convert radians with THREE.MathUtils.radToDeg( fov ).",
    check(ctx, report) {
      for (const c of created(ctx, "PerspectiveCamera")) {
        const args = callArgs(c.f.text, c.f.text.indexOf("(", c.at));
        if (!args) continue;
        const fov = splitTop(c.f.text.slice(args.start, args.end))[0]?.text.trim();
        if (!fov) continue;
        const radians = /\bMath\s*\.\s*PI\b/.test(fov) && !/\b(?:180\s*\/|radToDeg\s*\()/.test(fov);
        const value = Number(fov);
        if (radians || (Number.isFinite(value) && value < 4)) report(c.f, c.at);
      }
    },
  },
  {
    id: "camera-aspect-fixed",
    category: "correctness",
    severity: "warn",
    title: "Camera aspect never matches the canvas",
    message: "The camera keeps a fixed aspect (1 when left out) and it is never set from the canvas size, so the picture is stretched.",
    fix: "new THREE.PerspectiveCamera( 60, width / height, 0.1, 100 ), and on resize: camera.aspect = width / height; camera.updateProjectionMatrix();",
    check(ctx, report) {
      if (ctx.three.some((f) => f.r3f)) return;
      for (const c of created(ctx, "PerspectiveCamera")) {
        if (!c.name) continue;
        const a = callArgs(c.f.text, c.at + c.f.text.slice(c.at).indexOf("("));
        const args = a ? splitTop(c.f.text.slice(a.start, a.end)).map((p) => p.text.trim()) : [];
        const aspect = args[1];
        if (aspect !== undefined && !/^\d*\.?\d+$/.test(aspect)) continue;
        const n = esc(c.name);
        if (new RegExp(String.raw`\b${n}\s*\.\s*aspect\s*=(?!=)`).test(ctx.all)) continue;
        if (!new RegExp(String.raw`\.render\s*\(\s*[\w$.]+\s*,\s*(?:this\.)?${n}\s*\)|RenderPass\s*\(\s*[\w$.]+\s*,\s*(?:this\.)?${n}\s*\)`).test(c.f.text)) continue;
        // views, scissor rects, render targets and XR cameras have their own aspect
        if (/setRenderTarget\s*\(|setScissor\s*\(|setViewport\s*\(|\.xr\b/.test(c.f.text)) continue;
        const size = /setSize\s*\(\s*(\d+)\s*,\s*(\d+)/.exec(ctx.all);
        if (size && Math.abs(Number(size[1]) / Number(size[2]) - Number(aspect ?? 1)) < 0.01) continue;
        report(c.f, c.at);
      }
    },
  },
  {
    id: "raycast-mouse-window",
    category: "correctness",
    severity: "warn",
    title: "Pointer coordinates from the window, canvas sized from a container",
    message: "The pointer is normalized by the window size while the canvas is sized from its container, so raycasts pick the wrong objects.",
    fix: "const r = renderer.domElement.getBoundingClientRect(); pointer.x = ( ( e.clientX - r.left ) / r.width ) * 2 - 1; pointer.y = - ( ( e.clientY - r.top ) / r.height ) * 2 + 1;",
    check(ctx, report) {
      if (!/setSize\s*\([^)]*\b(?:clientWidth|offsetWidth|getBoundingClientRect|contentRect)\b/.test(ctx.all) || /setSize\s*\(\s*(?:window\.)?innerWidth\b/.test(ctx.all)) return;
      for (const f of ctx.three) for (const m of f.text.matchAll(/\bclient[XY]\s*\/\s*(?:window\.)?inner(?:Width|Height)\b/g)) report(f, m.index ?? 0);
    },
  },

  {
    id: "raycast-pixel-coords",
    category: "correctness",
    severity: "warn",
    title: "Raycaster gets raw pixel coordinates instead of normalized device coordinates",
    message: "setFromCamera() expects coordinates between -1 and 1 with y pointing up; raw event.clientX/Y pixel coordinates make every ray miss the view.",
    fix: "const r = renderer.domElement.getBoundingClientRect(); pointer.set( ( ( event.clientX - r.left ) / r.width ) * 2 - 1, - ( ( event.clientY - r.top ) / r.height ) * 2 + 1 );",
    check(ctx, report) {
      if (!/setFromCamera\s*\(/.test(ctx.all)) return;
      // A raw pixel coordinate with no arithmetic or helper call around it.
      const rawPixel = /^(?:[\w$.]+\s*\.\s*)?(?:client|page|offset)(?:X|Y)$/;
      const isRaw = (s: string) => rawPixel.test(s.trim());
      const vectorArgs = (expr: string): [string, string] | null => {
        const m = /^\s*new\s+(?:[\w$]+\s*\.\s*)?Vector2\s*\(/.exec(expr);
        if (!m) return null;
        const a = callArgs(expr, m.index + m[0].length - 1);
        if (!a) return null;
        const parts = splitTop(expr.slice(a.start, a.end));
        return parts.length >= 2 ? [parts[0]!.text, parts[1]!.text] : null;
      };
      for (const f of ctx.three) {
        if (f.r3f) continue;
        const text = f.text;
        const names = new Set<string>();
        for (const m of text.matchAll(/\bsetFromCamera\s*\(/g)) {
          const a = callArgs(text, m.index + "setFromCamera".length);
          if (!a) continue;
          const arg = splitTop(text.slice(a.start, a.end))[0];
          if (!arg) continue;
          const expr = arg.text.trim();
          const inline = vectorArgs(expr);
          if (inline && isRaw(inline[0]) && isRaw(inline[1])) report(f, a.start + arg.at);
          if (/^[\w$]+$/.test(expr)) names.add(expr);
        }
        for (const name of names) {
          const n = esc(name);
          // const mouse = new THREE.Vector2( e.clientX, e.clientY );
          for (const m of text.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+${n}\s*=\s*new\s+(?:[\w$]+\s*\.\s*)?Vector2\s*\(`, "g"))) {
            const a = callArgs(text, m.index + m[0].length - 1);
            if (!a) continue;
            const parts = splitTop(text.slice(a.start, a.end));
            if (parts.length >= 2 && isRaw(parts[0]!.text) && isRaw(parts[1]!.text)) report(f, m.index!);
          }
          // mouse.set( e.clientX, e.clientY );
          for (const m of text.matchAll(new RegExp(String.raw`\b${n}\s*\.\s*set\s*\(`, "g"))) {
            const a = callArgs(text, m.index + m[0].length - 1);
            if (!a) continue;
            const parts = splitTop(text.slice(a.start, a.end));
            if (parts.length >= 2 && isRaw(parts[0]!.text) && isRaw(parts[1]!.text)) report(f, m.index!);
          }
          // mouse.x = e.clientX; mouse.y = e.clientY; (one finding at the first line)
          const xs = [...text.matchAll(new RegExp(String.raw`\b${n}\s*\.\s*x\s*=\s*([^;,\n]+)`, "g"))]
            .filter((m) => isRaw(m[1] ?? ""));
          const ys = [...text.matchAll(new RegExp(String.raw`\b${n}\s*\.\s*y\s*=\s*([^;,\n]+)`, "g"))]
            .filter((m) => isRaw(m[1] ?? ""));
          if (xs.length && ys.length) report(f, Math.min(xs[0]!.index!, ys[0]!.index!));
        }
      }
    },
  },

  // ---- shadows, textures, loops ----
  {
    id: "cast-shadow-no-receiver",
    category: "correctness",
    severity: "warn",
    title: "Shadows are cast but nothing receives them",
    message: "Objects cast shadows but no object has receiveShadow, so the shadow map is rendered and never shown.",
    fix: "Set receiveShadow = true on the ground and other meshes that should show shadows.",
    check(ctx, report) {
      if (/receiveShadow/.test(whole(ctx))) return;
      if (!/shadowMap\s*\.\s*enabled\s*=\s*true|shadowMap\s*:\s*\{[^}]*enabled\s*:\s*true|<Canvas\b[^>]*\bshadows\b/.test(ctx.all)) return;
      // a mesh the project itself makes cast (a light casting onto objects an addon builds says nothing)
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/([\w$]+)\s*\.castShadow\s*=\s*true/g)) {
          if (/light|sun|lamp|spot/i.test(m[1] ?? "")) continue;
          report(f, m.index ?? 0);
          return;
        }
      }
    },
  },
  {
    id: "light-target-not-in-scene",
    category: "correctness",
    severity: "warn",
    title: "Light target is moved but never added to the scene",
    message: "three.js only updates a light target's world matrix when the target is in the scene graph, so moving light.target.position leaves the light pointing at the origin.",
    fix: "scene.add( light.target ); (or add both at once: scene.add( light, light.target ))",
    check(ctx, report) {
      for (const light of created(ctx, "DirectionalLight|SpotLight")) {
        if (!light.name) continue;
        const n = esc(light.name);
        const text = light.f.text;
        // the target is aimed somewhere: light.target.position.set(...), .x = ..., .copy(...)
        const aimed = new RegExp(String.raw`\b${n}\s*\.\s*target\s*\.\s*position\s*(?:\.\s*(?:set|copy|add|sub|setFromMatrixPosition)\s*\(|\s*\.\s*[xyz]\s*[-+*/]?=(?!=))`, "g");
        const at = aimed.exec(text);
        if (!at) continue;
        // handed a target the file already has (player, an object in the scene): that is the author's call
        if (new RegExp(String.raw`\b${n}\s*\.\s*target\s*=(?!=)\s*(?!new\b)`).test(text)) continue;
        // the target is added to the scene, alone or next to the light
        if (new RegExp(String.raw`\.\s*add\s*\([^)]{0,200}\b${n}\s*\.\s*target\b`).test(text)) continue;
        report(light.f, at.index ?? 0);
      }
    },
  },
  {
    id: "gltf-texture-flipy",
    category: "correctness",
    severity: "warn",
    title: "Texture put on a glTF material without flipY = false",
    message: "glTF UVs expect textures with flipY = false, but TextureLoader flips them, so this texture shows upside down on the model.",
    fix: "texture.flipY = false; (and texture.colorSpace = THREE.SRGBColorSpace for color maps) before assigning it.",
    check(ctx, report) {
      if (!/\bGLTFLoader\b/.test(ctx.all) || !/\bTextureLoader\b/.test(ctx.all) || /\bflipY\b/.test(ctx.all)) return;
      for (const f of ctx.three) {
        // textures this file loads with TextureLoader
        const loaders = created({ ...ctx, three: [f] }, "TextureLoader").flatMap((c) => (c.name ? [esc(c.name)] : []));
        const recv = [...loaders, String.raw`new\s+(?:[\w$]+\.)?TextureLoader\s*\([^)]*\)`].join("|");
        const textures = new Set([...f.text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?(?:${recv})\s*\.\s*load(?:Async)?\s*\(`, "g"))].map((m) => m[1] as string));
        if (!textures.size) continue;
        for (const m of f.text.matchAll(/\.traverse\s*\(/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const body = f.text.slice(open, close);
          for (const a of body.matchAll(/\.material\s*\.\s*(?:map|emissiveMap|normalMap|roughnessMap|metalnessMap|aoMap|alphaMap)\s*=(?!=)\s*([\w$]+)\s*[;\n)}]/g)) {
            if (textures.has(a[1] ?? "")) report(f, open + (a.index ?? 0));
          }
        }
      }
    },
  },
  {
    id: "double-animation-loop",
    category: "correctness",
    severity: "error",
    title: "The same loop runs on setAnimationLoop and requestAnimationFrame",
    message: "This function is driven by setAnimationLoop and also schedules itself with requestAnimationFrame, so it runs twice per frame (double speed, double cost).",
    fix: "Remove the requestAnimationFrame call; setAnimationLoop already calls the function every frame.",
    check(ctx, report) {
      for (const f of ctx.three) {
        const names = [...f.text.matchAll(/setAnimationLoop\s*\(\s*(?:this\.)?([\w$]+)\s*\)/g)].map((m) => m[1] as string).filter((n) => n !== "null");
        for (const n of new Set(names)) for (const m of f.text.matchAll(new RegExp(String.raw`requestAnimationFrame\s*\(\s*(?:this\.)?${esc(n)}\s*\)`, "g"))) report(f, m.index ?? 0);
      }
    },
  },
  {
    id: "stencil-not-enabled",
    category: "correctness",
    severity: "error",
    title: "Stencil used but the renderer has no stencil buffer",
    message: "The renderer's `stencil` option is false by default since r163, so stencilWrite / stencilFunc do nothing.",
    fix: "new THREE.WebGLRenderer( { stencil: true } ) (R3F: <Canvas gl={{ stencil: true }}>), or stencilBuffer: true on the render target.",
    introducedIn: 163,
    check(ctx, report) {
      if (/\bstencil\s*:\s*true|stencilBuffer\s*:\s*true/.test(whole(ctx))) return;
      for (const f of ctx.three) {
        const m = /\bstencilWrite\s*[:=]\s*\{?\s*true/.exec(f.text);
        if (m) {
          report(f, m.index);
          return;
        }
      }
    },
  },

  // ---- color ----
  {
    id: "composer-no-output-pass",
    category: "color",
    severity: "warn",
    title: "EffectComposer without OutputPass",
    message: "Since r155 tone mapping and the sRGB conversion only happen when rendering to the screen, so an EffectComposer without OutputPass shows dark, linear colors.",
    fix: "composer.addPass( new OutputPass() ); as the last pass (import { OutputPass } from 'three/addons/postprocessing/OutputPass.js').",
    introducedIn: 155,
    check(ctx, report) {
      if (/\bOutputPass\b|GammaCorrectionShader/.test(whole(ctx))) return;
      // three's own EffectComposer only (pmndrs' postprocessing handles color space itself)
      for (const c of created(ctx, "EffectComposer")) if (/from\s+['"]three\/(?:addons|examples\/jsm)\/postprocessing\/EffectComposer\.js['"]/.test(c.f.text)) report(c.f, c.at);
    },
  },
  {
    id: "composer-double-gamma",
    category: "color",
    severity: "warn",
    title: "OutputPass and GammaCorrectionShader together",
    message: "OutputPass already converts to sRGB, so a GammaCorrectionShader pass as well applies the gamma twice and washes the image out.",
    fix: "Remove the ShaderPass( GammaCorrectionShader ); keep OutputPass as the last pass.",
    check(ctx, report) {
      for (const f of ctx.three) if (/new\s+(?:[\w$]+\.)?OutputPass\s*\(/.test(f.text)) for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?ShaderPass\s*\(\s*(?:[\w$]+\.)?GammaCorrectionShader\b/g)) report(f, m.index ?? 0);
    },
  },
  {
    id: "env-map-intensity-ignored",
    category: "color",
    severity: "warn",
    title: "envMapIntensity does not scale scene.environment",
    message: "Since r163 `envMapIntensity` only scales a material's own envMap; with scene.environment it is replaced by scene.environmentIntensity.",
    fix: "Set scene.environmentIntensity (or give the material its own envMap).",
    introducedIn: 163,
    check(ctx, report) {
      if (!/\.environment\s*=(?!=)/.test(ctx.all) || /environmentIntensity|\benvMap\s*[:=](?!=)/.test(ctx.all)) return;
      for (const f of ctx.three) {
        const m = /\benvMapIntensity\s*[:=](?!=)(?!\s*1(?:\.0*)?\b)/.exec(f.text);
        if (m) {
          report(f, m.index);
          return;
        }
      }
    },
  },

  // ---- everyday mistakes ----
  {
    id: "add-gltf-result",
    category: "correctness",
    severity: "error",
    title: "The glTF result added instead of gltf.scene",
    message: "GLTFLoader hands over an object holding scene, animations and cameras, not an Object3D: scene.add(gltf) logs \"object not an instance of THREE.Object3D\" and the model never shows.",
    fix: "scene.add( gltf.scene );",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!/\bGLTFLoader\b/.test(f.text)) continue;
        const loaders = new Set(created({ ...ctx, three: [f] }, "GLTFLoader").flatMap((c) => (c.name ? [c.name] : [])));
        const recv = [...loaders].map(esc).concat(String.raw`new\s+(?:[\w$]+\.)?GLTFLoader\s*\([^)]*\)`).join("|");
        const results = new Set<string>();
        for (const m of f.text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*=\s*await\s+(?:this\.)?(?:${recv})\s*\.\s*(?:loadAsync|parseAsync)\s*\(`, "g"))) results.add(m[1] as string);
        for (const m of f.text.matchAll(new RegExp(String.raw`(?:${recv})\s*\.\s*(?:load|parse)\s*\(`, "g"))) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const cb = splitTop(f.text.slice(open + 1, close))[1]?.text ?? "";
          const p = /^\s*(?:async\s*)?(?:\(\s*([\w$]+)\s*\)|([\w$]+))\s*=>|^\s*function\s*[\w$]*\s*\(\s*([\w$]+)/.exec(cb);
          const name = p?.[1] ?? p?.[2] ?? p?.[3];
          if (name) results.add(name);
        }
        for (const n of results) for (const m of f.text.matchAll(new RegExp(String.raw`\.add\s*\(\s*${esc(n)}\s*\)`, "g"))) report(f, m.index ?? 0, { fix: `scene.add( ${n}.scene );` });
      }
    },
  },
  {
    id: "render-args-swapped",
    category: "correctness",
    severity: "error",
    title: "render(camera, scene)",
    message: "render() takes the scene first and the camera second; swapped, nothing is drawn.",
    fix: "renderer.render( scene, camera );",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\.render\s*\(\s*((?:this\.)?\w*[cC]amera\w*)\s*,\s*((?:this\.)?\w*[sS]cene\w*)\s*\)/g)) {
          if (/[sS]cene/.test(m[1] ?? "")) continue;
          report(f, m.index ?? 0, { fix: `renderer.render( ${m[2]}, ${m[1]} );` });
        }
      }
    },
  },
  colorComponents,
  {
    id: "missing-target-arg",
    category: "correctness",
    severity: "error",
    title: "getWorldPosition() and friends called without a target",
    message: "This method writes into the vector you pass and returns it; called without one it throws a TypeError.",
    fix: "Create the vector once and pass it: const _p = new THREE.Vector3(); mesh.getWorldPosition( _p ); (not every frame, see alloc-in-loop).",
    check(ctx, report) {
      const noArgs = String.raw`\s*\(\s*\)`;
      const fixFor = (method: string, recv: string, cls: string, v: string): string =>
        `Create the ${cls} once and pass it: const ${v} = new THREE.${cls}(); ${recv}.${method}( ${v} ); (not every frame, see alloc-in-loop).`;
      const created3 = created(ctx, "Box3");
      // a template literal keeps its ${ ... } expressions: they run
      const blankTemplate = (t: string): string => {
        let out = "`";
        let depth = 0;
        for (let i = 1; i < t.length - 1; i++) {
          const c = t[i] as string;
          if (depth === 0 && c === "$" && t[i + 1] === "{") {
            depth = 1;
            out += "${";
            i++;
          } else if (depth > 0) {
            if (c === "{") depth++;
            else if (c === "}") depth--;
            out += c;
          } else out += c === "\n" ? c : " ";
        }
        return out + "`";
      };
      for (const f of ctx.three) {
        // same offsets as f.text, string contents blanked so a call written inside a string is not reported
        const code = f.text.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\[\s\S]|[^\\`])*`/g, (s) => (s[0] === "`" ? blankTemplate(s) : s[0] + s.slice(1, -1).replace(/[^\n]/g, " ") + s.slice(-1)));
        // a Box3 variable counts only in the file that creates it
        const boxNames = new Set(created3.flatMap((c) => (c.f === f && c.name ? [c.name] : [])));
        // Object3D methods: these names are specific to three
        for (const m of code.matchAll(new RegExp(String.raw`\.\s*(getWorldPosition|getWorldQuaternion|getWorldScale|getWorldDirection)${noArgs}`, "g"))) {
          const method = m[1] as string;
          const recv = /([\w$]+)\s*$/.exec(code.slice(Math.max(0, (m.index ?? 0) - 60), m.index ?? 0))?.[1] ?? "mesh";
          const quat = method === "getWorldQuaternion";
          report(f, m.index ?? 0, { fix: fixFor(method, recv, quat ? "Quaternion" : "Vector3", quat ? "_q" : "_v") });
        }
        // Box3 getSize / getCenter are common names, so only on a receiver known to be a Box3
        const box = (method: string, recv: string, at: number): void => report(f, at, { fix: fixFor(method, recv, "Vector3", method === "getSize" ? "_size" : "_center") });
        for (const n of boxNames) {
          for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:this\.)?${esc(n)}\s*\.\s*(getSize|getCenter)${noArgs}`, "g"))) box(m[1] as string, n, m.index ?? 0);
        }
        // new Box3( ... ).setFromObject( x ).getSize()
        for (const m of code.matchAll(newRe("Box3"))) {
          let at = closeOf(code, (m.index ?? 0) + m[0].length - 1);
          while (at >= 0) {
            const next = /^\s*\.\s*([\w$]+)\s*\(/.exec(code.slice(at + 1));
            if (!next) break;
            const open = at + 1 + next[0].length - 1;
            const close = closeOf(code, open);
            if (close < 0) break;
            const method = next[1] as string;
            if ((method === "getSize" || method === "getCenter") && !code.slice(open + 1, close).trim()) {
              // at the method name, not the `)` of the call before it: the line, and the inline disable comments
              // that run.ts checks against it, belong to the call that has no argument
              box(method, "box", at + 1 + next[0].indexOf(method));
              break;
            }
            at = close;
          }
        }
      }
    },
  },
  {
    id: "color-assign-number",
    category: "correctness",
    severity: "error",
    title: "Color property replaced by a number or string",
    message: "`material.color` is a THREE.Color; assigning a number or string replaces it, so the shader gets no valid color.",
    fix: "material.color.set( 0xff0000 ); (set() takes hex numbers, CSS strings and other Colors).",
    check(ctx, report) {
      const re = /\b(?:[\w$]*[mM]aterial[\w$]*|mat|[\w$]*[lL]ight[\w$]*)(?:\s*\[[^\]]+\])?\s*\.\s*(color|emissive|specular|sheenColor|specularColor|attenuationColor|groundColor)\s*=(?!=)\s*(0x[\da-fA-F]+\b|'[^'\n]*'|"[^"\n]*")/g;
      for (const f of ctx.three) for (const m of f.text.matchAll(re)) report(f, m.index ?? 0, { fix: `.${m[1]}.set( ${m[2]} );` });
    },
  },
  {
    id: "readonly-transform-assign",
    category: "correctness",
    severity: "error",
    title: "Read-only transform property replaced",
    message: "`position`, `rotation`, `quaternion` and `scale` are read-only properties on every THREE.Object3D; assigning a new object throws in a module and is ignored in a classic script, so the transform stays at its default.",
    fix: "Write into the existing object: mesh.position.set( x, y, z ) or .copy( v ); mesh.rotation.set( x, y, z ); mesh.scale.setScalar( 2 ) or .set( x, y, z ); mesh.quaternion.copy( q ).",
    check(ctx, report) {
      const OBJECT3D = "Object3D|Mesh|Group|Scene|Points|Line|LineSegments|LineLoop|Sprite|InstancedMesh|SkinnedMesh|Bone|LOD|PerspectiveCamera|OrthographicCamera|ArrayCamera|CubeCamera|DirectionalLight|SpotLight|PointLight|AmbientLight|HemisphereLight|RectAreaLight|LightProbe";
      const made = created(ctx, OBJECT3D);
      const fixes: Record<string, string> = {
        position: "position.set( x, y, z ); or .position.copy( v );",
        rotation: "rotation.set( x, y, z );",
        quaternion: "quaternion.copy( q );",
        scale: "scale.setScalar( 2 ); or .scale.set( x, y, z );",
      };
      for (const f of ctx.three) {
        const names = new Set<string>();
        for (const c of made) if (c.f === f && c.name) names.add(c.name);
        for (const name of names) {
          const re = new RegExp(String.raw`(?<![\w$.])${esc(name)}\s*\.\s*(position|rotation|quaternion|scale)\s*=(?!=)`, "g");
          for (const m of f.text.matchAll(re)) report(f, m.index ?? 0, { fix: `${name}.${fixes[m[1] ?? "position"]}` });
        }
      }
    },
  },
  {
    id: "scale-set-one-number",
    category: "correctness",
    severity: "error",
    title: "Vector3.set() called with one number",
    message: "Vector3.set() with one number leaves y undefined. The transform matrix then contains NaN and the object can disappear.",
    fix: "Use scale.setScalar( 2 ) for uniform scale or pass all three coordinates to set( x, y, z ).",
    check(ctx, report) {
      const re = new RegExp(String.raw`(?<![\w$])(scale|position)\s*\.\s*set\s*\(\s*${numberLiteral}\s*(?:,\s*)?\)`, "g");
      for (const f of ctx.three) {
        if (f.r3f) continue;
        for (const m of maskStrings(f.text).matchAll(re)) {
          const value = m[2]!.replace(/\s/g, "");
          const fix = m[1] === "scale"
            ? `Use scale.setScalar( ${value} ) for uniform scale or scale.set( x, y, z ) for separate axes.`
            : `Pass all three coordinates, e.g. position.set( ${value}, 0, 0 ) for a point on the x-axis.`;
          report(f, m.index + m[0].indexOf("set"), { fix });
        }
      }
    },
  },
  {
    id: "position-set-vector",
    category: "correctness",
    severity: "error",
    title: "Vector passed to position.set()",
    message: "position.set(x, y, z) stores a lone vector in x and leaves y undefined, so the object disappears.",
    fix: "Use mesh.position.copy(target) to copy all three coordinates.",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!/\.\s*position\s*\.\s*set\s*\(/.test(f.text)) continue;
        const code = maskStrings(f.text);
        const vectors = new Set<string>();
        // Read assignments and calls in order so a reassigned name stops counting as a vector.
        for (const m of code.matchAll(/=(?![=>])|\.\s*position\s*\.\s*set\s*\(/g)) {
          const at = m.index + m[0].length;
          if (m[0] === "=") {
            const name = assignedName(code, at);
            if (!name) continue;
            const rhs = code.slice(at);
            const ctor = /^\s*new\s+(?:([\w$]+)\s*\.\s*)?([\w$]+)\s*\(/.exec(rhs);
            vectors.delete(name);
            if (ctor) {
              const isVector = ctor[1] ? f.namespaces.has(ctor[1]) && ctor[2] === "Vector3" : f.named.get(ctor[2]!) === "Vector3";
              if (!isVector) continue;
            }
            const init = ctor ?? /^\s*[\w$]+(?:\s*\.\s*[\w$]+)*\s*\.\s*clone\s*\((?=\s*\))/.exec(rhs);
            if (!init) continue;
            // A chained access such as v.clone().x may already be a number.
            const end = closeOf(code, at + init[0].length - 1);
            if (end >= 0 && !/^\s*\./.test(code.slice(end + 1))) vectors.add(name);
            continue;
          }
          const end = closeOf(code, at - 1);
          if (end < 0) continue;
          const args = splitTop(f.text.slice(at, end));
          if (args.length !== 1) continue;
          const arg = args[0]!.text.trim();
          if (arg.startsWith("...")) continue;
          if (!vectors.has(arg) && !/\.\s*(?:position|scale)$/.test(arg)) continue;
          report(f, m.index + m[0].indexOf("set"), { fix: `.position.copy(${arg});` });
        }
      }
    },
  },
  {
    id: "rotation-degrees",
    category: "correctness",
    severity: "warn",
    title: "Rotation in degrees",
    message: "Rotations are in radians; 90 here is about 14 turns, not a quarter turn.",
    fix: "Use radians: Math.PI / 2 for 90°, or THREE.MathUtils.degToRad( 90 ).",
    check(ctx, report) {
      const deg = String.raw`-?(?:45|90|180|270|360)(?![\d.])`;
      const degExact = new RegExp(`^\\s*(${deg})\\s*$`);
      const rad: Record<number, string> = { 45: "Math.PI / 4", 90: "Math.PI / 2", 180: "Math.PI", 270: "Math.PI * 1.5", 360: "Math.PI * 2" };
      const emit = (f: SourceFile, at: number, d: number) =>
        report(f, at, { message: `Rotations are in radians; ${d} here is about ${(d / (2 * Math.PI)).toFixed(0)} turns, not ${d} degrees.`, fix: `Use radians: THREE.MathUtils.degToRad( ${d} ) (${rad[d]}).` });
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(new RegExp(String.raw`\.rotation\s*\.\s*[xyz]\s*[-+]?=(?!=)\s*(${deg})|\.rotation\s*\.\s*set\s*\(\s*(?:[^,()]+,\s*){0,2}(${deg})\s*[,)]|\.rotate[XYZ]\s*\(\s*(${deg})\s*\)`, "g"))) {
          // 90 * Math.PI / 180, 180 * (Math.PI / 180), 45 * DEG2RAD: degrees turned into radians right there
          const rest = f.text.slice((m.index ?? 0) + m[0].length - (m[2] !== undefined || m[3] !== undefined ? 1 : 0), (m.index ?? 0) + m[0].length + 4);
          if (/^\s*[*/]/.test(rest)) continue;
          emit(f, m.index ?? 0, Math.abs(Number(m[1] ?? m[2] ?? m[3])));
        }
        for (const m of f.text.matchAll(/\.(?:setFromAxisAngle|rotateOnAxis|rotateOnWorldAxis)\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const second = splitTop(f.text.slice(a.start, a.end))[1];
          const hit = second && degExact.exec(second.text);
          if (hit) emit(f, m.index ?? 0, Math.abs(Number(hit[1])));
        }
      }
    },
  },
  {
    id: "clock-elapsed-and-delta",
    category: "correctness",
    severity: "error",
    title: "getElapsedTime() and getDelta() on the same Clock",
    message: "Clock.getElapsedTime() calls getDelta() itself, so a getDelta() after it returns almost 0 and motion driven by it stops.",
    fix: "Call getDelta() once per frame and add it up for the elapsed time, or use THREE.Timer (timer.update(); timer.getDelta(); timer.getElapsed()).",
    check(ctx, report) {
      for (const c of created(ctx, "Clock")) {
        if (!c.name) continue;
        const n = esc(c.name);
        const f = c.f;
        if (!new RegExp(String.raw`(?<![\w$.])(?:this\.)?${n}\s*\.\s*getDelta\s*\(`).test(f.text)) continue;
        for (const m of f.text.matchAll(new RegExp(String.raw`(?<![\w$.])(?:this\.)?${n}\s*\.\s*getElapsedTime\s*\(`, "g"))) report(f, m.index ?? 0);
      }
    },
  },
  {
    id: "linewidth-ignored",
    category: "correctness",
    severity: "warn",
    title: "linewidth above 1 on a basic line material",
    message: "WebGL and WebGPU always draw line primitives one pixel wide, so this linewidth is ignored.",
    fix: "For thick lines use Line2 with LineMaterial ({ linewidth }) from 'three/addons/lines/', or a mesh such as TubeGeometry.",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (/\bSVGRenderer\b/.test(f.text)) continue; // SVGRenderer draws linewidth
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?(?:LineBasicMaterial|LineDashedMaterial)\s*\(\s*\{/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          const w = close > 0 ? /\blinewidth\s*:\s*(\d*\.?\d+)/.exec(f.text.slice(open, close)) : null;
          if (w && Number(w[1]) > 1) report(f, open + w.index);
        }
      }
    },
  },
  {
    id: "basic-material-lit-option",
    category: "correctness",
    severity: "warn",
    title: "Lit material option on MeshBasicMaterial",
    message: "MeshBasicMaterial ignores lights, so `roughness`, `metalness` and `emissive` are not valid options and have no effect.",
    fix: "Use THREE.MeshStandardMaterial if the surface should react to light, or drop the option from MeshBasicMaterial.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?MeshBasicMaterial\s*\(\s*\{/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const body = f.text.slice(open + 1, close);
          for (const part of splitTop(body)) {
            const hit = /^\s*(roughness|metalness|emissive)\s*:/.exec(part.text);
            if (!hit) continue;
            const opt = hit[1] as string;
            report(f, open + 1 + part.at + hit[0].indexOf(opt), {
              message: `MeshBasicMaterial ignores lights and has no \`${opt}\` property; three logs a warning and ignores it.`,
              fix: `Use THREE.MeshStandardMaterial if you want \`${opt}\` to react to light, or remove \`${opt}\` from MeshBasicMaterial.`,
            });
          }
        }
      }
    },
  },
  {
    id: "renderer-canvas-selector",
    category: "correctness",
    severity: "error",
    title: "String passed as renderer canvas option",
    message: "The renderer `canvas` option takes an HTMLCanvasElement, not a selector string; passing a string throws at runtime.",
    fix: "Pass the DOM element instead: new THREE.WebGLRenderer({ canvas: document.querySelector('#scene') }).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?(WebGLRenderer|WebGPURenderer)\s*\(\s*\{/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const body = f.text.slice(open + 1, close);
          for (const part of splitTop(body)) {
            const hit = /^\s*canvas\s*:\s*(['"`])/.exec(part.text);
            if (!hit) continue;
            const kind = m[1] ?? "WebGLRenderer";
            report(f, open + 1 + part.at + hit[0].indexOf("canvas"), {
              fix: `Pass the DOM element instead: new THREE.${kind}({ canvas: document.querySelector('#scene') }).`,
            });
          }
        }
      }
    },
  },
  {
    id: "loop-called-not-passed",
    category: "correctness",
    severity: "error",
    title: "Animation loop function called instead of passed",
    message: "Calling the animation function with `()` runs it immediately and passes its return value (`undefined`) to the loop instead of the function itself.",
    fix: "Pass the function reference without parentheses: renderer.setAnimationLoop(animate) or requestAnimationFrame(animate).",
    check(ctx, report) {
      const returnsNothing = (text: string, name: string): boolean => {
        const n = esc(name);
        const decl = new RegExp(
          String.raw`(?:^|[^\w$.])(?:async\s+)?function\s+${n}\s*\([^)]*\)\s*\{|(?:const|let|var)\s+${n}\s*=\s*(?:async\s+)?(?:function(?:\s+[\w$]+)?\s*\([^)]*\)|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)\s*\{`,
        ).exec(text);
        if (!decl) return false;
        const open = decl.index + decl[0].length - 1;
        const close = closeOf(text, open);
        if (close < 0) return false;
        const body = text.slice(open + 1, close);
        return !/\breturn[ \t]+(?![;}\r\n])/.test(body);
      };
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/(?:\.\s*setAnimationLoop|\brequestAnimationFrame)\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const first = splitTop(f.text.slice(a.start, a.end))[0];
          const call = first && /^\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*$/.exec(first.text);
          if (!call?.[1] || !returnsNothing(f.text, call[1])) continue;
          const fn = call[1];
          const isRaf = m[0].includes("requestAnimationFrame");
          report(f, m.index ?? 0, {
            message: isRaf
              ? `\`requestAnimationFrame(${fn}())\` calls \`${fn}\` immediately instead of scheduling it, which causes a stack overflow.`
              : `\`setAnimationLoop(${fn}())\` calls \`${fn}\` once immediately and passes \`undefined\` to the loop, so animation never runs.`,
            fix: isRaf ? `requestAnimationFrame(${fn});` : `renderer.setAnimationLoop(${fn});`,
          });
        }
      }
    },
  },

  // ---- renamed options and deprecations ----
  {
    id: "text-geometry-height",
    category: "api",
    severity: "warn",
    title: "TextGeometry `height` is now `depth`",
    message: "TextGeometry's `height` was renamed `depth` in r163 and is ignored since r173, so the text gets the default depth of 50.",
    fix: "Rename the option to depth.",
    deprecatedIn: 163,
    removedIn: 173,
    introducedIn: 163,
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(newRe("TextGeometry"))) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const opts = splitTop(f.text.slice(a.start, a.end))[1];
          if (!opts || !/^\s*\{/.test(opts.text) || /\bdepth\s*:/.test(opts.text)) continue;
          const h = /\bheight\s*:/.exec(opts.text);
          if (h) report(f, a.start + opts.at + h.index);
        }
      }
    },
  },
  legacy("reverse-depth-buffer-option", "reverseDepthBuffer was renamed reversedDepthBuffer", /\breverseDepthBuffer\s*:/, "The renderer option `reverseDepthBuffer` was renamed `reversedDepthBuffer` in r179; the old name is ignored.", "new THREE.WebGLRenderer( { reversedDepthBuffer: true } )", { removedIn: 179, introducedIn: 179 }),
  legacy("color-buffer-type-option", "colorBufferType was renamed outputBufferType", /\bcolorBufferType\s*:/, "The WebGPURenderer option `colorBufferType` was renamed `outputBufferType` in r182; the old name is ignored.", "new WebGPURenderer( { outputBufferType: THREE.HalfFloatType } )", { removedIn: 182, introducedIn: 182 }),
  legacy("pcf-soft-shadow", "PCFSoftShadowMap is deprecated", /\bPCFSoftShadowMap\b/, "`PCFSoftShadowMap` is deprecated since r182: WebGLRenderer uses PCFShadowMap instead (now soft too), and WebGPURenderer removed it in r186.", "renderer.shadowMap.type = THREE.PCFShadowMap;", { severity: "info", deprecatedIn: 182, introducedIn: 182 }),
  {
    id: "post-processing-renamed",
    category: "api",
    severity: "info",
    title: "PostProcessing is now RenderPipeline",
    message: "`PostProcessing` was renamed `RenderPipeline` in r183; the old name is a deprecated subclass that only warns.",
    fix: "Use new RenderPipeline( renderer ) (same API), imported from 'three/webgpu'.",
    deprecatedIn: 183,
    introducedIn: 183,
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!/['"]three\/webgpu['"]/.test(f.text)) continue;
        for (const m of f.text.matchAll(newRe("PostProcessing"))) report(f, m.index ?? 0);
      }
    },
  },
  {
    id: "deprecated-api",
    category: "api",
    severity: "info",
    title: "API deprecated in a recent release",
    message: "This API is deprecated.",
    fix: "Use its replacement.",
    introducedIn: 181,
    check: deprecationRule,
  },
  {
    id: "tsl-renamed",
    category: "api",
    severity: "info",
    title: "Renamed TSL function",
    message: "This TSL function was renamed.",
    fix: "Use the new name.",
    introducedIn: 181,
    check(ctx, report) {
      for (const f of ctx.three) {
        const imported = tslImports(f);
        for (const [local, name] of imported) {
          const r = TSL_RENAMED[name];
          if (!r || local !== name || ctx.release < r.since) continue;
          for (const at of usesOf(f.text, name)) report(f, at, { message: `TSL \`${name}\` was renamed \`${r.to}\` in r${r.since}; the old name is a deprecated alias.`, fix: `Use ${r.to} (imported from 'three/tsl').` });
        }
      }
    },
  },

  // ---- lifecycle ----
  {
    id: "dispose-without-super",
    category: "lifecycle",
    severity: "warn",
    title: "dispose() override that skips the parent's cleanup",
    message: "This class overrides dispose() without super.dispose(), so the parent's own cleanup never runs and its GPU resources leak.",
    fix: "Call super.dispose(); inside your dispose().",
    check(ctx, report) {
      // the three classes whose dispose() frees something of their own (checked in the installed source)
      const frees: Record<string, string> = {
        InstancedMesh: "instanceMatrix, instanceColor and the morph texture",
        BatchedMesh: "its geometry and data textures",
        DirectionalLight: "the shadow map",
        PointLight: "the shadow map",
        SpotLight: "the shadow map",
      };
      for (const f of ctx.three) {
        const nsNames = [...f.namespaces].map(esc).join("|") || "THREE";
        const re = new RegExp(String.raw`class\s+[\w$]+\s+extends\s+(?:(?:${nsNames})\.)?(${Object.keys(frees).join("|")})\b[^{]*\{`, "g");
        for (const m of f.text.matchAll(re)) {
          const base = m[1] ?? "";
          if (!m[0].includes(".") && f.named.get(base) !== base) continue; // a class of that name that is not three's
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const body = f.text.slice(open, close);
          const d = /(?:^|[;}\s])dispose\s*\(\s*\)\s*\{/.exec(body);
          if (!d) continue;
          const dOpen = open + d.index + d[0].length - 1;
          const dClose = closeOf(f.text, dOpen);
          if (dClose > 0 && !/super\s*\.\s*dispose\s*\(/.test(f.text.slice(dOpen, dClose))) {
            report(f, open + d.index + d[0].search(/dispose/), { message: `This ${base} subclass overrides dispose() without super.dispose(), so ${frees[base]} of ${base} are never freed.` });
          }
        }
      }
    },
  },

  // ---- React Three Fiber ----
  {
    id: "r3f-set-state-in-frame",
    category: "performance",
    severity: "warn",
    title: "React state set inside useFrame",
    message: "Calling a useState setter in useFrame re-renders the component up to 60 times a second; R3F's docs say never setState there.",
    fix: "Mutate the object through a ref (ref.current.position.x += delta) and keep React state for discrete changes.",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!f.r3f) continue;
        const setters = [...f.text.matchAll(/\[\s*[\w$]+\s*,\s*(set[\w$]+)\s*\]\s*=\s*(?:React\.)?useState\b/g)].map((m) => m[1] as string);
        if (!setters.length) continue;
        const re = new RegExp(String.raw`(?<![\w$.])(?:${setters.map(esc).join("|")})\s*\(`, "g");
        for (const b of loopBodies(f)) {
          if (!/\buseFrame\s*\(/.test(f.text.slice(Math.max(0, b.start - 120), b.start))) continue;
          for (const m of f.text.slice(b.start, b.end).matchAll(re)) report(f, b.start + (m.index ?? 0));
        }
      }
    },
  },
  {
    id: "r3f-render-without-priority",
    category: "performance",
    severity: "error",
    title: "Rendering inside useFrame without a render priority",
    message: "R3F keeps rendering by itself unless useFrame gets a render priority, so this render() draws every frame twice.",
    fix: "Pass a priority to take over the loop: useFrame(({ gl, scene, camera }) => { gl.render(scene, camera) }, 1).",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (!f.r3f) continue;
        for (const m of f.text.matchAll(/\buseFrame\s*\(/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const parts = splitTop(f.text.slice(open + 1, close));
          if (parts.length !== 1) continue;
          const r = /\b(?:gl|renderer|composer)\s*\.\s*render\s*\(/.exec(parts[0]?.text ?? "");
          if (r) report(f, open + 1 + (parts[0]?.at ?? 0) + r.index);
        }
      }
    },
  },
  {
    id: "r3f-new-in-render",
    category: "performance",
    severity: "warn",
    title: "Geometry or material created on every render",
    message: "A geometry, material or texture is created in the component body, so every re-render makes a new one and the old one leaks until R3F disposes it.",
    fix: "Wrap it: const geometry = useMemo(() => new THREE.BoxGeometry(), []); (or use the JSX element <boxGeometry />).",
    check(ctx, report) {
      const heavy = new RegExp(String.raw`new\s+(?:[\w$]+\.)?(?:\w+Geometry|\w+Material|TextureLoader|CanvasTexture|DataTexture|WebGLRenderTarget|RenderTarget)\s*\(`, "g");
      for (const f of ctx.three) {
        if (!f.r3f) continue;
        for (const b of componentBodies(f)) {
          const body = renderOnly(f.text.slice(b.start + 1, b.end));
          for (const m of body.matchAll(heavy)) report(f, b.start + 1 + (m.index ?? 0));
        }
      }
    },
  },
  {
    id: "frame-rate-lerp",
    category: "performance",
    severity: "info",
    title: "Frame-rate dependent lerp in the render loop",
    message: "A fixed lerp factor in the animation loop catches up twice as fast on a 120 Hz screen as on a 60 Hz one.",
    fix: "Use a time-based step: camera.position.lerp( target, 1 - Math.exp( -6 * delta ) ). threesmith play --sweep measures frame-rate dependence.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const b of loopBodies(f)) {
          const body = f.text.slice(b.start, b.end);
          const re = /\.(?:lerp|slerp)\s*\(\s*[^,()]+,\s*(\d*\.?\d+)\s*\)|\.lerpVectors\s*\(\s*[^,()]+,\s*[^,()]+,\s*(\d*\.?\d+)\s*\)/g;
          for (const m of body.matchAll(re)) report(f, b.start + (m.index ?? 0));
        }
      }
    },
  },
  {
    id: "exposure-without-tone-mapping",
    category: "correctness",
    severity: "warn",
    title: "toneMappingExposure without toneMapping",
    message: "The renderer starts with NoToneMapping, so toneMappingExposure changes nothing until a tone mapping is set.",
    fix: "renderer.toneMapping = THREE.ACESFilmicToneMapping; before setting toneMappingExposure.",
    check(ctx, report) {
      if (/\btoneMapping\s*(?:[:=](?!=)|,)/.test(whole(ctx))) return;
      if (ctx.three.some((f) => f.r3f)) return; // R3F turns on ACES filmic tone mapping by default
      for (const f of ctx.three) for (const m of f.text.matchAll(/\.toneMappingExposure\s*=\s*(?!=)/g)) report(f, m.index ?? 0);
    },
  },
  {
    id: "instances-never-placed",
    category: "correctness",
    severity: "warn",
    title: "InstancedMesh without setMatrixAt",
    message: "An InstancedMesh starts with every instance matrix identical, so all copies sit on top of each other and look like one.",
    fix: "Place each instance: for ( let i = 0; i < count; i++ ) mesh.setMatrixAt( i, matrix ); then mesh.instanceMatrix.needsUpdate = true;",
    check(ctx, report) {
      if (/\.setMatrixAt\s*\(|\.instanceMatrix\b/.test(whole(ctx))) return;
      if (/\b(?:ShaderMaterial|NodeMaterial|MeshBasicNodeMaterial|MeshStandardNodeMaterial|MeshPhysicalNodeMaterial)\b|['\"]three\/tsl['\"]/.test(whole(ctx))) return;
      for (const c of created(ctx, "InstancedMesh")) {
        if (c.name) {
          const passed = new RegExp(String.raw`(?<!\.)\b(?!add\b|setMatrixAt\b|setColorAt\b)[A-Za-z_$][\w$]*\s*\([^;]{0,160}(?<![\w$.])${esc(c.name)}(?![\w$])`);
          if (passed.test(c.f.text) || new RegExp(String.raw`\breturn\s+(?:this\.)?${esc(c.name)}(?![\w$])`).test(c.f.text)) continue;
        }
        report(c.f, c.at);
      }
    },
  },
  {
    id: "second-animation-loop",
    category: "performance",
    severity: "warn",
    title: "Animation loop started again in an event handler",
    message: "This function requests its own next frame, so every call starts another loop; after a few clicks the game runs several times as fast and uses several times the power.",
    fix: "Start the loop once, and in the handler cancel the old frame first: cancelAnimationFrame( frame ); animate(); (or only restart if it is not already running).",
    check(ctx, report) {
      for (const f of ctx.three) {
        const selfLoops = new Set<string>();
        for (const m of f.text.matchAll(/function\s+([\w$]+)\s*\([^)]{0,200}\)\s*\{/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(f.text, open);
          const name = m[1] as string;
          if (close > 0 && new RegExp(String.raw`requestAnimationFrame\s*\(\s*${esc(name)}\s*\)`).test(f.text.slice(open, close))) selfLoops.add(name);
        }
        for (const name of selfLoops) {
          for (const h of f.text.matchAll(/addEventListener\s*\(/g)) {
            const open = (h.index ?? 0) + h[0].length - 1;
            const close = closeOf(f.text, open);
            if (close < 0) continue;
            const handler = f.text.slice(open + 1, close);
            if (/\bcancelAnimationFrame\s*\(/.test(handler)) continue;
            const call = new RegExp(String.raw`(?<![\w$.])${esc(name)}\s*\(`).exec(handler);
            if (call) report(f, open + 1 + call.index);
          }
        }
      }
    },
  },
  {
    id: "keydown-movement",
    category: "correctness",
    severity: "info",
    title: "Movement inside a keydown handler",
    message: "The keyboard repeats at its own pace, so moving in a keydown handler gives jerky steps and only one key at a time.",
    fix: "Track pressed keys (keys.add( e.code ) on keydown, delete on keyup) and move every frame with delta in setAnimationLoop (see docs/games.md).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/addEventListener\s*\(\s*['"]keydown['"]\s*,/g)) {
          const open = (m.index ?? 0) + m[0].indexOf("(");
          const close = closeOf(f.text, open);
          if (close < 0) continue;
          const body = f.text.slice(open + 1, close);
          if (/\brepeat\b/.test(body)) continue;
          const re = /(?:\.(?:position|rotation)\s*\.\s*[xyz]\s*[-+]?=\s*|\.translate[XYZ]?\s*\(\s*)(-?\d*\.\d+)\b/g;
          for (const mm of body.matchAll(re)) report(f, open + 1 + (mm.index ?? 0));
        }
      }
    },
  },
  {
    id: "composer-no-render-pass",
    category: "correctness",
    severity: "error",
    title: "EffectComposer without a RenderPass",
    message: "The composer only runs its passes; without one that draws the scene, the effects work on an empty picture and the page is black.",
    fix: "composer.addPass( new RenderPass( scene, camera ) ); as the first pass (import { RenderPass } from 'three/addons/postprocessing/RenderPass.js').",
    check(ctx, report) {
      if (/\b(?:RenderPass|SSAARenderPass|TAARenderPass|RenderPixelatedPass|TexturePass)\b/.test(whole(ctx))) return;
      for (const c of created(ctx, "EffectComposer")) if (/from\s+['"]three\/(?:addons|examples\/jsm)\/postprocessing\/EffectComposer\.js['"]/.test(c.f.text)) report(c.f, c.at);
    },
  },
  {
    id: "screenshot-empty",
    category: "correctness",
    severity: "warn",
    title: "Canvas read back without a fresh render",
    message: "After a frame is shown the browser may clear the drawing buffer, so toDataURL() / toBlob() can capture an empty picture.",
    fix: "Render in the same handler first ( renderer.render( scene, camera ) ) before reading the canvas, or create the renderer with preserveDrawingBuffer: true.",
    check(ctx, report) {
      if (/preserveDrawingBuffer\s*:\s*true/.test(whole(ctx))) return;
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\.domElement\s*\.\s*(?:toDataURL|toBlob)\s*\(/g)) {
          const at = m.index ?? 0;
          let depth = 0;
          let open = -1;
          for (let i = at - 1; i >= 0; i--) {
            const c = f.text[i];
            if (c === "}") depth++;
            else if (c === "{") {
              if (depth === 0) { open = i; break; }
              depth--;
            }
          }
          const before = open >= 0 ? f.text.slice(open + 1, at) : f.text.slice(0, at);
          if (/\.render\s*\(|\.renderAsync\s*\(/.test(before)) continue;
          report(f, at);
        }
      }
    },
  },
  {
    id: "remove-while-iterating",
    category: "correctness",
    severity: "warn",
    title: "Children removed while iterating over them",
    message: "Removing from the live children array while walking it skips every second object (and inside traverse it throws).",
    fix: "Use scene.clear(), copy first ( [...level.children].forEach(...) ), or go backwards from children.length - 1.",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/\b([\w$]+)\s*\.\s*children\s*\.\s*forEach\s*\(/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(text, open);
          if (close < 0) continue;
          if (new RegExp(String.raw`\b${esc(m[1] as string)}\s*\.\s*remove\s*\(`).test(text.slice(open + 1, close))) report(f, m.index ?? 0);
        }
        for (const m of text.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+([\w$]+)\s+of\s+([\w$]+)\s*\.\s*children\s*\)/g)) {
          const after = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 240);
          if (new RegExp(String.raw`\b${esc(m[2] as string)}\s*\.\s*remove\s*\(\s*${esc(m[1] as string)}\s*\)`).test(after)) report(f, m.index ?? 0);
        }
        for (const m of text.matchAll(/\.\s*traverse\s*\(/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(text, open);
          if (close > 0 && /\.\s*remove\s*\(/.test(text.slice(open + 1, close))) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "physical-only-option",
    category: "correctness",
    severity: "warn",
    title: "MeshStandardMaterial with an option only MeshPhysicalMaterial has",
    message: "transmission, clearcoat, ior, thickness, sheen, iridescence, attenuationColor, specularIntensity, dispersion and anisotropy belong to MeshPhysicalMaterial; three warns that the property is not on MeshStandardMaterial.",
    fix: "Use new THREE.MeshPhysicalMaterial({ ... }) instead of MeshStandardMaterial (one word).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?MeshStandardMaterial\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const arg = f.text.slice(a.start, a.end);
          if (/\b(?:transmission|clearcoat|ior|thickness|sheen|iridescence|attenuationColor|specularIntensity|dispersion|anisotropy)\s*:/.test(arg)) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "position-alias",
    category: "correctness",
    severity: "warn",
    title: "Saved a live vector reference instead of a copy",
    message: "const start = mesh.position stores the same object, not a copy: when the mesh moves, start moves too, so copying it back does nothing.",
    fix: "const start = mesh.position.clone(); (the same for rotation, scale and quaternion).",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*([\w$]+)\s*\.\s*(position|rotation|scale|quaternion)\s*(?=[;\n])/g)) {
          const name = m[1] as string, obj = m[2] as string, prop = m[3] as string;
          const back = new RegExp(String.raw`\b${esc(obj)}\s*\.\s*${prop}\s*\.\s*copy\s*\(\s*${esc(name)}\s*\)`);
          if (back.test(text)) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "alphamap-without-transparent",
    category: "correctness",
    severity: "warn",
    title: "alphaMap without transparent, alphaTest or alphaHash",
    message: "An opaque material writes alpha 1, so the holes of the alphaMap are drawn solid.",
    fix: "Add transparent: true (or alphaTest: 0.5, or alphaHash: true) to the material options.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?Mesh\w*Material\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const arg = f.text.slice(a.start, a.end);
          if (!/\balphaMap\s*:/.test(arg)) continue;
          if (/\btransparent\s*:\s*true|\balphaTest\s*:|\balphaHash\s*:\s*true/.test(arg)) continue;
          const name = assignedName(f.text, m.index ?? 0);
          if (name && new RegExp(String.raw`\b${esc(name)}\s*\.\s*(?:transparent\s*=\s*true|alphaTest\s*=|alphaHash\s*=\s*true)`).test(f.text)) continue;
          report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "opacity-without-transparent",
    category: "correctness",
    severity: "warn",
    title: "opacity below 1 without transparent: true",
    message: "Without transparent: true the material is drawn in the opaque pass with blending off, so opacity does nothing.",
    fix: "Add transparent: true to the material options (or use alphaTest for a cutout, alphaHash: true for a stochastic look).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?Mesh\w*Material\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const arg = f.text.slice(a.start, a.end);
          const op = /\bopacity\s*:\s*([0-9]*\.?[0-9]+)\b/.exec(arg);
          if (!op) continue;
          if (!(Number(op[1]) < 1)) continue;
          if (/\btransparent\s*:\s*true|\balphaHash\s*:\s*true/.test(arg)) continue;
          const name = assignedName(f.text, m.index ?? 0);
          if (name && new RegExp(String.raw`\b${esc(name)}\s*\.\s*transparent\s*=\s*true`).test(f.text)) continue;
          report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "extrude-amount-option",
    category: "correctness",
    severity: "warn",
    title: "ExtrudeGeometry option amount does not exist",
    message: "ExtrudeGeometry has no amount option (that is the ExtrudeGeometry of other libraries); it reads depth, so the shape gets the default depth of 1.",
    fix: "Use depth: 5 instead of amount: 5.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?ExtrudeGeometry\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const parts = splitTop(f.text.slice(a.start, a.end));
          if (parts.length < 2) continue;
          const opt = (parts[1]?.text ?? "").trim();
          if (/\bamount\s*:/.test(opt)) { report(f, m.index ?? 0); continue; }
          const idm = /^([\w$]+)$/.exec(opt);
          if (!idm) continue;
          const decl = new RegExp(String.raw`\b(?:const|let|var)\s+${esc(idm[1] as string)}\s*(?::[^=]{0,60})?=\s*\{([\s\S]*?)\}`).exec(f.text);
          if (decl && /\bamount\s*:/.test(decl[1] ?? "")) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "color-string-no-hash",
    category: "correctness",
    severity: "warn",
    title: "Color string without #",
    message: "THREE.Color reads a string without # or 0x as a CSS colour name, warns Unknown color and leaves the colour white.",
    fix: "Add #: '#ff0000' (or pass the number 0xff0000).",
    check(ctx, report) {
      const v = String.raw`(['"])((?:0[xX][0-9a-fA-F]+)|(?:[0-9a-fA-F]{6}))\1`;
      const res = [
        new RegExp(String.raw`\b(?:color|emissive|background)\s*:\s*${v}`, "g"),
        new RegExp(String.raw`new\s+(?:[\w$]+\.)?Color\s*\(\s*${v}`, "g"),
        new RegExp(String.raw`\.color\s*\.\s*set\s*\(\s*${v}`, "g"),
      ];
      for (const f of ctx.three) for (const re of res) for (const m of f.text.matchAll(re)) report(f, m.index ?? 0);
    },
  },
  {
    id: "raycast-hit-unchecked",
    category: "correctness",
    severity: "warn",
    title: "Raycast hit used without checking for an empty list",
    message: "intersectObjects returns an empty array when nothing is hit, so hits[0].object throws Cannot read properties of undefined on a click into empty space.",
    fix: "Check first: if (hits.length > 0) hits[0].object... or use hits[0]?.point.",
    check(ctx, report) {
      for (const f of ctx.three) {
        const vars = new Set<string>();
        for (const m of f.text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*[\w$.]+\.intersect\w*\s*\(/g)) vars.add(m[1] as string);
        for (const v of vars) {
          const e = esc(v);
          if (new RegExp(String.raw`\b${e}\s*\.\s*length\b|\b${e}\s*\[\s*0\s*\]\s*\?\.|if\s*\(\s*${e}\s*\[\s*0\s*\]\s*\)|\bconst\s*\[\s*[\w$]+\s*\]\s*=\s*${e}\b`).test(f.text)) continue;
          for (const m of f.text.matchAll(new RegExp(String.raw`\b${e}\s*\[\s*0\s*\]\s*\.`, "g"))) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "shader-fog-uniforms",
    category: "correctness",
    severity: "warn",
    title: "ShaderMaterial with fog: true but no fog uniforms",
    message: "With scene.fog set, three writes uniforms.fogColor.value; a fog ShaderMaterial without UniformsLib.fog (or fogColor, fogDensity, fogNear and fogFar) throws on the first frame.",
    fix: "uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { ...your uniforms }]) (or add fogColor, fogDensity, fogNear and fogFar yourself).",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/new\s+(?:[\w$]+\.)?ShaderMaterial\s*\(/g)) {
          const a = callArgs(f.text, (m.index ?? 0) + m[0].length - 1);
          if (!a) continue;
          const arg = f.text.slice(a.start, a.end);
          if (!/\bfog\s*:\s*true/.test(arg)) continue;
          const um = /\buniforms\s*:\s*([\w$]+)/.exec(arg);
          let utext = arg;
          if (um) {
            const decl = new RegExp(String.raw`\b(?:const|let|var)\s+${esc(um[1] as string)}\s*(?::[^=]{0,60})?=\s*([\s\S]*?;)`).exec(f.text);
            if (!decl) continue;
            utext = decl[1] ?? "";
          }
          if (/UniformsLib\s*\.\s*fog|\bfogColor\b/.test(utext)) continue;
          report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "normal-map-srgb",
    category: "color",
    severity: "warn",
    title: "A data map with SRGBColorSpace",
    message: "Normal, roughness, metalness, AO, displacement and bump maps hold numbers, not colours; SRGBColorSpace makes three convert them, so lighting looks wrong.",
    fix: "Leave data maps at THREE.NoColorSpace; only colour maps (map, emissiveMap) get SRGBColorSpace.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\b(?:normalMap|roughnessMap|metalnessMap|aoMap|displacementMap|bumpMap)\s*:\s*([\w$]+)/g)) {
          const e = esc(m[1] as string);
          const re = new RegExp(String.raw`\b${e}\s*\.\s*colorSpace\s*=\s*(?:THREE\s*\.\s*)?SRGBColorSpace`, "g");
          for (const c of f.text.matchAll(re)) report(f, c.index ?? 0);
        }
      }
    },
  },
  {
    id: "texture-repeat-no-wrap",
    category: "correctness",
    severity: "warn",
    title: "texture.repeat > 1 without RepeatWrapping",
    message: "Textures default to ClampToEdgeWrapping, so the edge row of pixels is stretched over the rest instead of the image repeating.",
    fix: "Set texture.wrapS = texture.wrapT = THREE.RepeatWrapping (or MirroredRepeatWrapping) next to the repeat.",
    check(ctx, report) {
      for (const f of ctx.three) {
        for (const m of f.text.matchAll(/\b([\w$]+)\s*\.\s*repeat\s*\.\s*set\s*\(([^)]*)\)/g)) {
          const v = m[1] as string;
          const nums = (m[2] ?? "").split(",").map((x) => Number(x.trim())).filter((n) => !Number.isNaN(n));
          if (!nums.some((n) => n > 1)) continue;
          const e = esc(v);
          const reS = new RegExp(String.raw`\b${e}\s*\.\s*wrapS[^\n;]*?(?:Mirrored)?RepeatWrapping|wrapS\s*:\s*(?:THREE\s*\.\s*)?(?:Mirrored)?RepeatWrapping`);
          const reT = new RegExp(String.raw`\b${e}\s*\.\s*wrapT[^\n;]*?(?:Mirrored)?RepeatWrapping|wrapT\s*:\s*(?:THREE\s*\.\s*)?(?:Mirrored)?RepeatWrapping`);
          if (reS.test(f.text) && reT.test(f.text)) continue;
          report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "canvas-texture-color-space",
    category: "color",
    severity: "warn",
    title: "Canvas or video texture used as a color map without colorSpace",
    message: "What you draw on a canvas and what plays in a video is sRGB; without colorSpace = THREE.SRGBColorSpace on the texture, colors and text look washed out.",
    fix: "texture.colorSpace = THREE.SRGBColorSpace; (only for color maps; roughness, alpha and other data maps stay as they are).",
    introducedIn: 152,
    check(ctx, report) {
      if (ctx.three.some((f) => f.r3f)) return;
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*new\s+(?:[\w$]+\.)?(?:CanvasTexture|VideoTexture)\s*\(/g)) {
          const name = m[1] as string;
          if (new RegExp(String.raw`\b${esc(name)}\s*\.\s*colorSpace\s*=`).test(text)) continue;
          const used = new RegExp(String.raw`\b(?:map|emissiveMap)\s*:\s*${esc(name)}\b|\.\s*(?:map|emissiveMap)\s*=(?!=)\s*${esc(name)}\b`).test(text);
          if (used) report(f, m.index ?? 0);
        }
      }
    },
  },
  {
    id: "video-texture-autoplay",
    category: "correctness",
    severity: "warn",
    title: "VideoTexture auto-plays a video without muted and playsInline",
    message: "Browsers block a video with sound that starts by itself, and iPhones open it full screen, so the texture stays black.",
    fix: "Before video.play(): video.muted = true; video.playsInline = true; (or call play() inside a click handler).",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*document\s*\.\s*createElement\s*\(\s*['"]video['"]\s*\)/g)) {
          const name = m[1] as string;
          const tex = new RegExp(String.raw`new\s+(?:[\w$]+\.)?VideoTexture\s*\(\s*${esc(name)}\b`).exec(text);
          if (!tex) continue;
          const plays = [...text.matchAll(new RegExp(String.raw`\b${esc(name)}\s*\.\s*play\s*\(\s*\)`, "g"))];
          if (!plays.length) continue;
          const handlers: { start: number; end: number }[] = [];
          for (const h of text.matchAll(/addEventListener\s*\(/g)) {
            const open = (h.index ?? 0) + h[0].length - 1;
            const close = closeOf(text, open);
            if (close > 0) handlers.push({ start: open, end: close });
          }
          const inHandler = (at: number) => handlers.some((h) => at > h.start && at < h.end);
          if (!plays.some((p) => !inHandler(p.index ?? 0))) continue;
          const muted = new RegExp(String.raw`\b${esc(name)}\s*\.\s*muted\s*=\s*true`).test(text) || /setAttribute\s*\(\s*['"]muted['"]/.test(text);
          const inline = new RegExp(String.raw`\b${esc(name)}\s*\.\s*playsInline\s*=\s*true`).test(text) || /setAttribute\s*\(\s*['"]playsinline['"]/.test(text);
          if (!muted || !inline) report(f, tex.index ?? 0);
        }
      }
    },
  },
  {
    id: "cast-shadow-on-group",
    category: "correctness",
    severity: "warn",
    title: "castShadow set on a Group or loaded model",
    message: "castShadow and receiveShadow are not passed on to children: a Group draws nothing itself, so the loaded model casts no shadow.",
    fix: "gltf.scene.traverse( ( o ) => { if ( o.isMesh ) o.castShadow = true; } );",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/\bgltf\s*\.\s*scene\s*\.\s*(?:castShadow|receiveShadow)\s*=\s*true/g)) report(f, m.index ?? 0);
        for (const g of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*new\s+(?:[\w$]+\.)?Group\s*\(/g)) {
          const name = g[1] as string;
          const set = new RegExp(String.raw`\b${esc(name)}\s*\.\s*(?:castShadow|receiveShadow)\s*=\s*true`).exec(text);
          if (set) report(f, set.index ?? 0);
        }
      }
    },
  },

  // ---- mixer time ----
  {
    id: "mixer-milliseconds",
    category: "correctness",
    severity: "warn",
    title: "mixer.update() given milliseconds instead of seconds",
    message: "AnimationMixer.update(delta) takes seconds; the animation-loop callback parameter is a timestamp in milliseconds, so passing it makes the animation jump to its end.",
    fix: "Pass a delta in seconds: mixer.update( timer.getDelta() ) or mixer.update( clock.getDelta() ).",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        const mixers = new Set(created({ ...ctx, three: [f] }, "AnimationMixer").flatMap((c) => (c.name ? [c.name] : [])));
        const check = (body: string, param: string, offset: number): void => {
          for (const m of body.matchAll(/\.\s*update\s*\(\s*([\w$]+)\s*\)/g)) {
            if (m[1] !== param) continue;
            const before = body.slice(Math.max(0, (m.index ?? 0) - 80), m.index ?? 0);
            const recv = /([\w$]+)\s*$/.exec(before)?.[1];
            if (!recv || !mixers.has(recv)) continue;
            report(f, offset + (m.index ?? 0));
          }
        };
        for (const m of text.matchAll(/setAnimationLoop\s*\(\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(\s*([\w$]+)[^)]*\)\s*(?:=>\s*)?\{|setAnimationLoop\s*\(\s*([\w$]+)\s*=>\s*\{/g)) {
          const open = (m.index ?? 0) + m[0].length - 1;
          const close = closeOf(text, open);
          if (close < 0) continue;
          check(text.slice(open, close), (m[1] ?? m[2]) as string, open);
        }
        for (const m of text.matchAll(/setAnimationLoop\s*\(\s*([\w$]+)\s*\)/g)) {
          const name = m[1] as string;
          for (const d of text.matchAll(new RegExp(String.raw`function\s+${esc(name)}\s*\(\s*([\w$]+)[^)]*\)\s*\{`, "g"))) {
            const open = (d.index ?? 0) + d[0].length - 1;
            const close = closeOf(text, open);
            if (close > 0) check(text.slice(open, close), d[1] as string, open);
          }
        }
      }
    },
  },

  // ---- loader return values ----
  {
    id: "loader-return-value",
    category: "correctness",
    severity: "error",
    title: "Loader.load() return value used as the model",
    message: "GLTFLoader, FBXLoader, OBJLoader, STLLoader, PLYLoader and FontLoader load() return nothing; the model arrives in the callback (or use loadAsync).",
    fix: "Use the callback: loader.load( '/robot.glb', ( gltf ) => { scene.add( gltf.scene ); } ); or await loader.loadAsync( '/robot.glb' ).",
    check(ctx, report) {
      const VOID_LOADERS = "GLTFLoader|FBXLoader|OBJLoader|STLLoader|PLYLoader|FontLoader";
      for (const f of ctx.three) {
        const text = f.text;
        const loaderNames = new Set(created({ ...ctx, three: [f] }, VOID_LOADERS).flatMap((c) => (c.name ? [c.name] : [])));
        const recv = [...loaderNames].map(esc).concat(String.raw`new\s+(?:[\w$]+\.)?(?:${VOID_LOADERS})\s*\([^)]*\)`).join("|");
        const re = new RegExp(String.raw`(?:=|\breturn)\s*(?:await\s+)?(?:${recv})\s*\.\s*load\s*\(`, "g");
        for (const m of text.matchAll(re)) report(f, m.index ?? 0);
      }
    },
  },

  // ---- matrixAutoUpdate ----
  {
    id: "matrix-auto-update-off",
    category: "correctness",
    severity: "warn",
    title: "Object moved with matrixAutoUpdate = false",
    message: "With matrixAutoUpdate off, changes to position, rotation or scale do not show until updateMatrix() is called.",
    fix: "Call rock.updateMatrix(); after moving it (or leave matrixAutoUpdate on when the object moves).",
    check(ctx, report) {
      for (const f of ctx.three) {
        const text = f.text;
        for (const m of text.matchAll(/([\w$]+)\s*\.\s*matrixAutoUpdate\s*=\s*false/g)) {
          const name = m[1] as string;
          const n = esc(name);
          const base = (m.index ?? 0) + m[0].length;
          const rest = text.slice(base);
          const mv = new RegExp(String.raw`\b${n}\s*\.\s*(?:position|rotation|scale|quaternion)\s*(?:\.\s*(?:set|copy|add|sub|setScalar|multiplyScalar|setFromEuler|setFromQuaternion|setFromAxisAngle)\s*\(|\s*\.\s*[xyz]\s*[-+*/]?=(?!=)|\s*=(?!=))|\b${n}\s*\.\s*(?:translate[XYZ]?|rotate[XYZ]?|lookAt)\s*\(`, "g");
          const move = mv.exec(rest);
          if (!move) continue;
          const after = rest.slice((move.index ?? 0) + move[0].length);
          if (new RegExp(String.raw`\b${n}\s*\.\s*updateMatrix\s*\(`).test(after)) continue;
          report(f, base + (move.index ?? 0));
        }
      }
    },
  },

  // ---- raycasting a model ----
  {
    id: "raycast-not-recursive",
    category: "correctness",
    severity: "warn",
    title: "intersectObject() on a model with recursive = false",
    message: "A loaded model (or a Group) holds its meshes as children; intersectObject( object, false ) checks only the group itself, so the ray never hits the model.",
    fix: "Leave the recursive argument out: raycaster.intersectObject( robot ).",
    check(ctx, report) {
      const GROUP = "Group|FBXLoader|ColladaLoader";
      for (const f of ctx.three) {
        const text = f.text;
        const groups = new Set<string>();
        for (const m of text.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*[^;\n]{0,200}?\.\s*scene\b/g)) if (m[1] && m[1] !== "scene") groups.add(m[1]);
        for (const c of created({ ...ctx, three: [f] }, GROUP)) if (c.name) groups.add(c.name);
        for (const m of text.matchAll(/new\s+(?:[\w$]+\.)?(?:FBXLoader|ColladaLoader)\s*\([^)]{0,200}\)\s*\.\s*load\s*\([^;]{0,400}?\(\s*([\w$]+)\s*\)\s*=>/g)) if (m[1]) groups.add(m[1]);
        for (const m of text.matchAll(/\.\s*intersectObject\s*\(\s*([\w$]+)\s*,\s*false\s*\)/g)) {
          if (m[1] && groups.has(m[1])) report(f, m.index ?? 0);
        }
      }
    },
  },

  // ---- cameras ----
  {
    id: "projection-not-updated",
    category: "correctness",
    severity: "warn",
    title: "Camera projection changed without updateProjectionMatrix()",
    message: "Changing `fov`, `zoom`, `near` or `far` after the camera is made only takes effect after `camera.updateProjectionMatrix()`.",
    fix: "After the change, in the same handler or function: camera.updateProjectionMatrix();",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (f.r3f) continue;
        const ranges = braceRanges(f.text);
        const cams = new Set<string>();
        for (const m of f.text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*(?::[^=]{0,60})?=\s*new\s+(?:[\w$]+\.)*\w*Camera\s*\(`, "g"))) cams.add(m[1] as string);
        for (const m of f.text.matchAll(new RegExp(String.raw`(?:this\.)?([\w$]+)\s*=\s*new\s+(?:[\w$]+\.)*\w*Camera\s*\(`, "g"))) cams.add(m[1] as string);
        const re = /((?:this\.)?[\w$]+(?:\.[\w$]+)*)\s*\.\s*(fov|zoom|near|far)\s*(?:\+=|-=|\*=|=)(?!=)/g;
        for (const m of f.text.matchAll(re)) {
          const recv = m[1] as string;
          const prop = m[2] as string;
          if (/(?:^|\.)shadow\s*\.\s*camera$/.test(recv)) continue; // shadow-camera-not-updated reports those
          const bare = recv.replace(/^this\./, "");
          if (!/[\w$]*(?:camera|cam\d*)$/i.test(bare) && !cams.has(recv) && !cams.has(bare)) continue;
          const at = (m.index ?? 0) + m[0].indexOf(prop);
          const body = codeBodyAt(f.text, at, ranges);
          if (!body) continue; // set once at the top level while building the camera
          if (/\.\s*updateProjectionMatrix\s*\(/.test(f.text.slice(at, body.end + 1))) continue;
          report(f, at, {
            message: `\`${recv}.${prop}\` changes the camera, but \`${recv}.updateProjectionMatrix()\` is not called in this function, so the picture does not change.`,
            fix: `${recv}.updateProjectionMatrix(); after changing ${prop}.`,
          });
        }
      }
    },
  },
  // ---- cameras ----
  {
    id: "shadow-camera-not-updated",
    category: "correctness",
    severity: "warn",
    title: "Shadow camera changed after the first frame without updateProjectionMatrix()",
    message: "A shadow camera's `left`/`right`/`top`/`bottom`/`near`/`far` changed in an event handler or the render loop only takes effect after `light.shadow.camera.updateProjectionMatrix()`.",
    fix: "After the shadow camera change: light.shadow.camera.updateProjectionMatrix();",
    check(ctx, report) {
      for (const f of ctx.three) {
        if (f.r3f) continue;
        const bodies = [...eventHandlerBodies(f), ...loopBodies(f)];
        for (const b of bodies) {
          const seg = f.text.slice(b.start, b.end + 1);
          const re = /((?:[\w$]+\.)*shadow\s*\.\s*camera)\s*\.\s*(left|right|top|bottom|near|far)\s*(?:\+=|-=|\*=|=)(?!=)/g;
          for (const m of seg.matchAll(re)) {
            const after = seg.slice((m.index ?? 0) + m[0].length);
            if (/\.\s*updateProjectionMatrix\s*\(/.test(after)) continue;
            const at = b.start + (m.index ?? 0) + m[0].indexOf(m[2] as string);
            report(f, at, {
              message: `\`${m[1]}.${m[2]}\` changes the shadow camera after the first frame, but \`${m[1]}.updateProjectionMatrix()\` is not called, so the shadow map does not change.`,
              fix: `${m[1]}.updateProjectionMatrix(); after the change.`,
            });
            break;
          }
        }
      }
    },
  },
  {
    id: "position-item-size",
    category: "correctness",
    severity: "error",
    title: "Wrong itemSize for standard BufferGeometry attribute",
    message: "A standard BufferGeometry attribute uses a fixed number of components per vertex; the wrong itemSize scrambles vertex data.",
    fix: "Use the standard itemSize: position 3, normal 3, uv 2, tangent 4, color 3 or 4.",
    check(ctx, report) {
      const expected: Record<string, readonly number[]> = {
        position: [3],
        normal: [3],
        uv: [2],
        tangent: [4],
        color: [3, 4],
      };
      const builtinMatRe = /\bnew\s+(?:[\w$]+\.)?(?:Mesh\w*Material|PointsMaterial|Line(?:Basic|Dashed)Material|SpriteMaterial|ShadowMaterial)\s*\(/g;
      const renderableRe = /\bnew\s+(?:[\w$]+\.)?(?:Mesh|Points|Line|LineSegments|LineLoop|InstancedMesh|SkinnedMesh)\s*\(/g;

      for (const f of ctx.three) {
        const fileShaders = shaderMaterials(ctx.files, [f]);
        const shaderByVar = new Map<string, ShaderMaterialUse>();
        for (const use of fileShaders) {
          const varName = assignedName(f.text, use.at);
          if (varName) shaderByVar.set(varName, use);
        }
        const builtinMatVars = new Set<string>();
        for (const bm of f.text.matchAll(builtinMatRe)) {
          const varName = assignedName(f.text, bm.index ?? 0);
          if (varName) builtinMatVars.add(varName);
        }

        // Collect explicit geometry -> material pairings in this file so a valid custom
        // shader on one geometry does not silence a wrong itemSize on a standard mesh.
        const pairings = new Map<string, { matText: string; start: number; end: number }[]>();
        for (const rm of f.text.matchAll(renderableRe)) {
          const ra = callArgs(f.text, (rm.index ?? 0) + rm[0].length - 1);
          if (!ra) continue;
          const rparts = splitTop(f.text.slice(ra.start, ra.end));
          const geomArg = rparts[0]?.text.trim();
          const matPart = rparts[1];
          if (!geomArg || !matPart) continue;
          const list = pairings.get(geomArg) ?? [];
          list.push({ matText: matPart.text.trim(), start: ra.start + matPart.at, end: ra.start + matPart.at + matPart.text.length });
          pairings.set(geomArg, list);
        }

        for (const m of f.text.matchAll(/\.setAttribute\s*\(/g)) {
          const at = m.index ?? 0;
          const a = callArgs(f.text, at + m[0].length - 1);
          if (!a) continue;
          const parts = splitTop(f.text.slice(a.start, a.end));
          const nameMatch = parts[0] && /^\s*['"](position|normal|uv|tangent|color)['"]\s*$/.exec(parts[0].text);
          const attrPart = parts[1];
          if (!nameMatch || !attrPart) continue;
          const attrName = nameMatch[1] as string;
          const allowed = expected[attrName];
          if (!allowed) continue;
          const ctor = /new\s+(?:[\w$]+\.)?(?:[A-Z]\w*)?BufferAttribute\s*\(/.exec(attrPart.text);
          if (!ctor) continue;
          const inner = callArgs(attrPart.text, ctor.index + ctor[0].length - 1);
          if (!inner) continue;
          const sizePart = splitTop(attrPart.text.slice(inner.start, inner.end))[1];
          const sizeMatch = sizePart && /^\s*(\d+)\s*$/.exec(sizePart.text);
          if (!sizeMatch) continue;
          const size = Number(sizeMatch[1]);
          if (allowed.includes(size)) continue;

          const glslType = size === 1 ? "(?:float|int|uint)" : `[iub]?vec${size}`;
          const shaderDecl = new RegExp(
            String.raw`\b(?:attribute|in)\s+(?:(?:lowp|mediump|highp)\s+)?${glslType}\s+${attrName}\b`,
          );
          const declaresAttr = (use: ShaderMaterialUse): boolean => Boolean(use.vertex?.code && shaderDecl.test(use.vertex.code));

          // Check whether this geometry is explicitly paired with a material in the same file.
          const receiverMatch = /([\w$]+(?:\.[\w$]+)*)\s*$/.exec(f.text.slice(0, at));
          const receiver = receiverMatch?.[1];
          const pairs = receiver ? pairings.get(receiver) : undefined;

          let suppressed = false;
          if (pairs && pairs.length > 0) {
            let knownShaderMatch = false;
            let knownNonMatching = false;
            let unresolved = false;
            for (const p of pairs) {
              const inlineShader = fileShaders.find((u) => u.at >= p.start && u.at <= p.end);
              if (inlineShader) {
                if (declaresAttr(inlineShader)) knownShaderMatch = true;
                else knownNonMatching = true;
              } else if (/^[\w$]+$/.test(p.matText)) {
                const varShader = shaderByVar.get(p.matText);
                if (varShader) {
                  if (declaresAttr(varShader)) knownShaderMatch = true;
                  else knownNonMatching = true;
                } else if (builtinMatVars.has(p.matText)) {
                  knownNonMatching = true;
                } else {
                  unresolved = true;
                }
              } else if (new RegExp(builtinMatRe.source).test(p.matText)) {
                knownNonMatching = true;
              } else {
                unresolved = true;
              }
            }
            // Suppress only when every known material pairing matches the custom attribute
            // (or, if a pairing is unresolved, fall back conservatively to this file's own shaders).
            if (knownShaderMatch && !knownNonMatching) suppressed = true;
            else if (!knownNonMatching && unresolved && fileShaders.some(declaresAttr)) suppressed = true;
          } else {
            // Conservative fallback when no geometry-to-material pairing is statically visible:
            // stay quiet only if this same file constructs a ShaderMaterial/RawShaderMaterial
            // whose resolved vertex shader (inline or imported) declares the attribute with this size.
            // Unrelated files in the project never suppress this file.
            if (fileShaders.some(declaresAttr)) suppressed = true;
          }
          if (suppressed) continue;

          const want = allowed.join(" or ");
          report(f, at, {
            message: `Attribute '${attrName}' expects itemSize ${want}, not ${size}; vertices will be read from the wrong offsets.`,
            fix: `Pass ${allowed[0]} as the itemSize for '${attrName}': new THREE.BufferAttribute(array, ${allowed[0]}).`,
          });
        }
      }
    },
  },
];
