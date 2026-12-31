import type { Issue } from "./check.js";
import { settle } from "./clock.js";
import type { PageOptions } from "./page.js";
import { PERF_SECONDS } from "./perf.js";
import { openRunPage, runSteps } from "./play.js";
import type { PlayStep } from "./steps.js";
import { formatIssues, round } from "./util.js";

/**
 * Finds a page that draws while nothing changes: it leaves the page alone and compares the canvas after every frame
 * that drew with the one before. The comparison runs in the page and sees every frame; screenshots now and then would
 * miss a short movement, or a loop that is back at its start. One pixel that changed is movement.
 * Then it hides the page for the same time, as another tab in front does, and counts what still runs. Headless Chromium
 * never hides a page, so this is done in the page: the visibility API says hidden, and animation frames stop.
 */

export interface IdleOptions extends PageOptions {
  /** Milliseconds to let the scene start before the steps. Default 1000. */
  wait?: number;
  /** Steps to run first (open a level, close a dialog); not measured. */
  steps?: PlayStep[];
  /** Seconds to leave the page alone, and again to keep it hidden. Default 5. */
  seconds?: number;
  /** Milliseconds run after the steps before measuring. Default 500. */
  warmupMs?: number;
}

/** What the page did while it was left alone. */
export interface IdleRaw {
  /** The rendering contexts the page made ("webgl2", "webgpu"). */
  contexts: string[];
  /** Animation frames of the browser. */
  ticks: number;
  /** Those in which the page drew with WebGL. */
  frames: number;
  /** Drawn frames that show the same picture as the one before. */
  repeated: number;
  draws: number;
  /** Pixels that changed at least once, over all canvases that were drawn on. */
  changedPixels: number;
  totalPixels: number;
  /** What ran while the page was hidden (simulated, timers at full speed): callbacks of setTimeout and setInterval, and tasks that drew with WebGL. */
  hidden: { timers: number; frames: number };
}

export interface IdleResult extends IdleRaw {
  ok: boolean;
  url: string;
  seconds: number;
  /** False when the page did not load or a step failed. */
  measured: boolean;
  issues: Issue[];
}

/** Before the page's scripts, so that timers and frames asked for before the page is hidden are seen too. */
const IDLE_INIT = `(() => {
  const w = window;
  const hidden = () => w.__tsIdle && w.__tsIdle.hidden;
  const raf = w.requestAnimationFrame.bind(w);
  w.requestAnimationFrame = (cb) => raf((t) => { if (!hidden()) cb(t); });
  for (const name of ['setTimeout', 'setInterval']) {
    const f = w[name];
    w[name] = function (cb, ...rest) {
      if (typeof cb !== 'function') return f.call(w, cb, ...rest);
      return f.call(w, function (...args) { const h = hidden(); if (h) h.timers++; return cb.apply(this, args); }, ...rest);
    };
  }
})();`;

const IDLE_START = `(() => {
  const w = window;
  const I = (w.__tsIdle = { on: true, ticks: 0, frames: 0, repeated: 0, draws: 0, seen: new Map(), restore: [], hidden: null });
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  // after the code that drew has returned, while the drawing buffer still holds the frame
  const read = (canvas, s) => {
    s.pending = false;
    const W = canvas.width, H = canvas.height;
    if (!I.on || !W || !H) return;
    g.canvas.width = W; g.canvas.height = H; // also clears it
    g.drawImage(canvas, 0, 0);
    s.now = { W, H, px: new Uint32Array(g.getImageData(0, 0, W, H).data.buffer) };
  };
  let counted = false;
  const drew = (canvas) => {
    if (I.hidden) {
      if (!counted) { counted = true; I.hidden.frames++; queueMicrotask(() => { counted = false; }); }
      return;
    }
    I.draws++;
    let s = I.seen.get(canvas);
    if (!s) I.seen.set(canvas, (s = { pending: false, now: null, last: null, changed: null, count: 0 }));
    if (s.pending) return;
    s.pending = true;
    queueMicrotask(() => read(canvas, s));
  };
  // once per animation frame, so two render() callbacks in one frame are one picture
  const tick = () => {
    let drawn = false, moved = false;
    for (const s of I.seen.values()) {
      if (!s.now) continue;
      drawn = true;
      const { W, H, px } = s.now, last = s.last;
      if (!last) s.changed = new Uint8Array(px.length);
      else if (last.W !== W || last.H !== H) { s.changed = new Uint8Array(px.length).fill(1); s.count = px.length; moved = true; }
      else for (let i = 0; i < px.length; i++) if (px[i] !== last.px[i]) { moved = true; if (!s.changed[i]) { s.changed[i] = 1; s.count++; } }
      if (!last && I.frames) moved = true; // another canvas started
      s.last = s.now; s.now = null;
    }
    if (drawn) { if (I.frames && !moved) I.repeated++; I.frames++; }
  };
  for (const C of [w.WebGLRenderingContext, w.WebGL2RenderingContext]) {
    if (!C) continue;
    const P = C.prototype;
    // clear: a frame of an empty scene is drawn too
    for (const name of ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) {
      const f = P[name];
      if (!f) continue;
      const own = Object.getOwnPropertyDescriptor(P, name);
      P[name] = function () { const r = f.apply(this, arguments); drew(this.canvas); return r; };
      I.restore.push(() => { if (own) Object.defineProperty(P, name, own); else delete P[name]; });
    }
  }
  const beat = () => { if (!I.on) return; I.ticks++; tick(); w.requestAnimationFrame(beat); };
  w.requestAnimationFrame(beat);
  I.hide = () => {
    tick();
    I.on = false;
    I.hidden = { timers: 0, frames: 0 };
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    w.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  };
  I.stop = () => { for (const f of I.restore) f(); };
})()`;

const IDLE_STOP = `(() => {
  const I = window.__tsIdle;
  I.stop();
  let changedPixels = 0, totalPixels = 0;
  for (const s of I.seen.values()) if (s.last) { changedPixels += s.count; totalPixels += s.last.px.length; }
  delete window.__tsIdle;
  return { contexts: [...new Set(window.__ts ? window.__ts.contexts : [])], ticks: I.ticks, frames: I.frames, repeated: I.repeated, draws: I.draws, changedPixels, totalPixels, hidden: I.hidden };
})()`;

/** The finding, if the page draws on and on while nothing changes. Pure: tested without a browser. */
export function idleIssue(raw: IdleRaw, seconds: number): Issue | undefined {
  if (raw.changedPixels > 0 || raw.repeated === 0) return undefined;
  // A page that draws on demand may draw once or twice by itself (a resize observer, a late font). On and on means
  // twice a second, or every other animation frame where software rendering is slower than that.
  if (raw.frames < Math.min(2 * seconds, raw.ticks / 2)) return undefined;
  return {
    kind: "idle-drawing",
    severity: "warn",
    message:
      `${raw.frames} frames drawn in ${seconds} s, 0 pixels changed: the page draws the same picture again and again, which keeps the GPU awake and drains a phone's battery. ` +
      `Draw on demand: call render() once when the scene is ready, and again only when something changes (the 'change' event of the controls, a resize, a model or texture that finished loading, each frame of an animation while it runs). In React Three Fiber: <Canvas frameloop="demand">.`,
  };
}

/** The finding, if the page works on while it is hidden. Pure: tested without a browser. */
export function hiddenIssue({ hidden }: IdleRaw, seconds: number): Issue | undefined {
  // A timer that was already waiting, or a last picture for the hidden page, is no work that goes on.
  if (hidden.timers < Math.max(3, 2 * seconds) && hidden.frames < Math.max(2, seconds)) return undefined;
  return {
    kind: "hidden-work",
    severity: "warn",
    message:
      `${hidden.timers} timer callbacks ran and ${hidden.frames} frames were drawn in ${seconds} s while the page was hidden: it works on in a tab nobody sees. ` +
      `The hidden tab is simulated: its timers ran at full speed. In a real one a browser stops requestAnimationFrame, but only slows setTimeout and setInterval down, to about once a second. ` +
      `Draw from renderer.setAnimationLoop(), and stop the other timers on 'visibilitychange' while document.hidden is true.`,
  };
}

export async function idle(opts: IdleOptions): Promise<IdleResult> {
  const seconds = Math.min(Math.max(opts.seconds ?? 5, PERF_SECONDS.min), PERF_SECONDS.max);
  const o = await openRunPage({ ...opts, extraInit: [...(opts.extraInit ?? []), IDLE_INIT] });
  let raw: IdleRaw | undefined;
  try {
    if (o.loaded) {
      await settle(o.page, opts.wait ?? 1000);
      const steps = await runSteps(o, opts.steps ?? []);
      if (steps.every((s) => s.ok)) {
        await settle(o.page, opts.warmupMs ?? 500);
        await o.page.evaluate(IDLE_START);
        await settle(o.page, seconds * 1000);
        await o.page.evaluate("window.__tsIdle.hide()");
        await o.page.waitForTimeout(seconds * 1000); // timers run in real time, also with a paused clock
        raw = (await o.page.evaluate(IDLE_STOP)) as IdleRaw;
      }
    }
  } finally {
    await o.close();
  }
  for (const issue of raw ? [idleIssue(raw, seconds), hiddenIssue(raw, seconds)] : []) if (issue) o.issues.push(issue);
  return {
    ok: !!raw && !o.issues.some((i) => i.severity === "error"),
    url: o.url,
    seconds,
    measured: !!raw,
    ...(raw ?? { contexts: [], ticks: 0, frames: 0, repeated: 0, draws: 0, changedPixels: 0, totalPixels: 0, hidden: { timers: 0, frames: 0 } }),
    issues: o.issues,
  };
}

export function formatIdle(r: IdleResult): string {
  const found = (kind: Issue["kind"]) => r.issues.some((i) => i.kind === kind);
  const verdict = !r.ok ? "FAIL" : found("idle-drawing") ? "DRAWS WHILE NOTHING CHANGES" : found("hidden-work") ? "WORKS WHILE HIDDEN" : "OK";
  const out = [`Threesmith idle: ${verdict} – ${r.url} (left alone for ${r.seconds} s)`];
  if (r.measured) {
    if (r.frames) {
      const share = r.changedPixels ? ` (${round((r.changedPixels / r.totalPixels) * 100, 1)}% of the canvas)` : "";
      out.push(`${r.frames} frame(s) drawn in ${r.seconds} s with ${r.draws} draw and clear call(s), ${r.changedPixels} pixel(s) changed${share}, ${r.repeated} frame(s) the same as the one before`);
    } else if (r.contexts.includes("webgpu")) out.push("Not measured: the page draws with WebGPU, and only WebGL drawing is seen here.");
    else if (!r.contexts.some((c) => c.includes("webgl"))) out.push("Nothing was drawn: the page has no WebGL canvas.");
    else out.push(r.ok ? "Nothing was drawn: the page draws on demand." : "Nothing was drawn.");
    out.push(`Hidden for ${r.seconds} s (simulated, timers at full speed): ${r.hidden.timers} timer callback(s) ran, ${r.hidden.frames} frame(s) drawn`);
  }
  out.push(...formatIssues(r.issues));
  if (r.frames) out.push("note: WebGL is rasterized on the CPU here and each frame is read back, so fewer frames are drawn than on a real screen, which asks for 60 a second or more.");
  return out.join("\n");
}
