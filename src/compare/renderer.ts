import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Release } from "./releases.js";

/**
 * `three_compare` with `renderer`: the same page and the same release, drawn by WebGLRenderer and by WebGPURenderer.
 * The page keeps its code. Its request for build/three.module.js is answered with a small module that exports the
 * same names, where `WebGLRenderer` is a WebGPURenderer, so `new THREE.WebGLRenderer()` makes the other one.
 */

export type RendererSwap = "webgpu";

/** The query that asks for the real build file behind the module below. */
const ORIGINAL = "?threesmith-original";

/** Is this request the WebGL build that `rendererModule` stands in for? */
export const isRendererModule = (rel: string, url: string): boolean => /^build\/three\.module(?:\.min)?\.js$/.test(rel) && !url.includes(ORIGINAL);

/**
 * The module served for build/three.module.js. Both runs get one, so that three takes the random numbers for its own
 * uuids from another generator: the two builds take a different count, and a page that places things with
 * Math.random() would look different for that reason alone.
 *
 * With `webgpu`, init() starts in the constructor and `__tsRendererReady` waits for it before the first frame: that is
 * the `await renderer.init()` the page needs after the move. A render() before it is made up for once it is done.
 */
export function rendererModule(rel: string, swap: "webgl" | RendererSwap): string {
  const min = rel.endsWith(".min.js") ? ".min" : "";
  const original = `./three.module${min}.js${ORIGINAL}`;
  const webgpu = swap === "webgpu";
  return `${webgpu ? `import { WebGPURenderer as Base } from './three.webgpu${min}.js';
import * as webgl from '${original}';
export * from './three.webgpu${min}.js';
// what only the WebGL build exports: the page has to load before three can say what does not work
export const { ShaderChunk, ShaderLib, UniformsLib, UniformsUtils, WebGLCubeRenderTarget, WebGLUtils } = webgl;` : `import { WebGLRenderer as Base } from '${original}';
export * from '${original}';`}
let state = 1;
const own = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
const ready = (window.__tsRendererReady ??= []);
/** Counts what the renderer draws in a frame, shadows included: the two keep renderer.info per render() and per frame. */
const count = (r) => {
  const drew = (r.__tsDrew = { calls: 0, triangles: 0 });
  const seen = () => { const i = r.info.render; return [i.drawCalls ?? i.calls, i.triangles]; };
  let frame = -1, output = false;
  const update = r.info.update;
  r.info.update = function (...a) {
    const [calls, triangles] = seen();
    update.apply(this, a);
    if (output) return;
    const now = window.__tsClock ? window.__tsClock.frames : 0;
    if (now !== frame) { frame = now; drew.calls = drew.triangles = 0; }
    drew.calls += seen()[0] - calls;
    drew.triangles += seen()[1] - triangles;
  };
  const convert = r._renderOutput;
  if (convert) r._renderOutput = function (...a) { output = true; try { return convert.apply(this, a); } finally { output = false; } };
};
export class WebGLRenderer extends Base {
  constructor(options = {}) {
    const page = Math.random;
    Math.random = own;
    try { super(${webgpu ? "{ alpha: false, ...options }" : "options"}); } finally { Math.random = page; }
    count(this);
    const render = this.render;
    const draw = (a) => { const page = Math.random; Math.random = own; try { return render.apply(this, a); } finally { Math.random = page; } };
    ${webgpu ? `let up = false, early = null;
    this.render = (...a) => { if (up) return draw(a); early = a; };
    ready.push(this.init().then(() => { up = true; if (early) draw(early); }));` : "this.render = (...a) => draw(a);"}
  }
}
if (window.__tsClock) window.__tsClock.restart();
`;
}

/** What drew the page: the canvas context of the renderer it used, not what was asked for. */
export const BACKEND_EVAL = `(() => {
  const r = window.__threesmith && window.__threesmith.renderer;
  if (!r) return null;
  if (r.isWebGLRenderer) return 'WebGL';
  return r.backend && r.backend.isWebGPUBackend ? 'WebGPU' : 'WebGPURenderer on WebGL 2';
})()`;

/** Throws when this release cannot run a page with WebGPURenderer by a swap of its build file. */
export function assertWebgpuBuild(r: Release): void {
  if (existsSync(join(r.dir, "build", "three.webgpu.js")) && existsSync(join(r.dir, "build", "three.core.js"))) return;
  throw new Error(`three r${r.release} has no WebGPU build that shares its core with the WebGL build (that is r172 and later): pass a newer release as base`);
}
