import type { Page } from "playwright-core";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertNoLinks, insideDir } from "../project/names.js";
import { contactSheet } from "./capture.js";
import type { Issue } from "./check.js";
import { advance, settle } from "./clock.js";
import { diff } from "./diff.js";
import { connectGamepad, fingers, gamepadMs, gestureMs, setGamepad, touch } from "./input.js";
import { placeOf } from "./look.js";
import type { OpenedPage, PageOptions } from "./page.js";
import { openRunPage, runSteps } from "./play.js";
import { decodePng, encodePng, type Image } from "./png.js";
import { diffSnapshots, SNAPSHOT_EVAL, type SceneDiff, type Snapshot } from "./scene-state.js";
import { keyboardError, runStep, stepLabel, type PlayStep } from "./steps.js";
import { formatIssues, round } from "./util.js";
import { makeStateDir } from "../project/journal.js";

/**
 * How an input feels, in numbers: a jump, a shot, a pickup. The page runs twice on the deterministic clock with the
 * same seed, once with the input and once without it. Both runs are the same to the pixel until the input, so every
 * pixel that differs afterwards is caused by it, whatever else moves in the scene. From that: how long until something
 * is seen, how much of the frame it takes at its peak and where, how long until the picture is back to what it would
 * have been, whether the camera shook, whether a sound started, and which objects changed.
 */

const FPS = 60;
const DT = 1000 / FPS;
/** A key or button is down for this long when the step does not say: a game that reads keys once per frame must see it. */
const TAP_MS = 100;
/** Levels (0..255) a channel must move to count as seen. */
const THRESHOLD = 14;
/** Share of the frame that counts as a visible response. */
const SEEN = 0.0004;

export interface FeelOptions extends PageOptions {
  /** The one input to measure: click, press, hold, drag, wheel, tap, swipe, pinch, gamepad or eval. */
  input: PlayStep;
  /** Steps that bring the page to where the input is given; they run in both runs. */
  steps?: PlayStep[];
  /** ms before the steps (default 1000). */
  wait?: number;
  /** How long to watch after the input, in ms (default 1500, at most 5000). */
  watchMs?: number;
  /** "response <= 100ms", "peak >= 2%", "settles <= 600ms", "sound", "shake", "flash <= 40", each also with not. */
  expect?: string[];
}

export interface FeelFrame {
  /** Frames since the input. */
  frame: number;
  ms: number;
  /** Share of the picture that differs from the run without the input. */
  changed: number;
  /** Mean luma of the picture with the input minus without it. */
  luma: number;
}

export interface FeelReport {
  /** ms from the input to the first picture that differs, or null when none does. */
  responseMs: number | null;
  peak: { ms: number; changed: number; place: string } | null;
  /** ms until the picture is back to what it would have been; null when it never is in the time watched. */
  settleMs: number | null;
  /** Share of the picture that still differs at the end. */
  leftOver: number;
  /** Largest change of the mean luma (0..255). */
  flash: number;
  /** Largest distance (units) and turn (degrees) of the camera from where it would have been. */
  shake: { units: number; degrees: number; back: boolean } | null;
  /** Sounds the input started: ms after it, and how many. */
  sound: { ms: number; count: number } | null;
  /** Share of the picture that differs between the runs before the input: more than 0 is a page that does not repeat. */
  noise: number;
  frames: FeelFrame[];
  scene?: SceneDiff;
}

export interface FeelVerdict {
  severity: "error" | "warn" | "info";
  kind: string;
  message: string;
}

export interface FeelResult {
  ok: boolean;
  url: string;
  input: string;
  watchedMs: number;
  report?: FeelReport;
  verdicts: FeelVerdict[];
  claims: { text: string; ok: boolean; value: string }[];
  issues: Issue[];
  sheet?: Buffer;
  sheetFile?: string;
}

/** What one run recorded at one frame. */
export interface Shot {
  frame: number;
  image: Image;
  camera: number[] | null;
}

/** Counts the sounds a page starts, on the deterministic clock: Web Audio sources and media elements. */
const SOUND_INIT = `(() => {
  const w = window;
  const list = (w.__tsSounds = []);
  const note = () => { if (list.length < 1000) list.push(performance.now()); };
  const wrap = (proto, name) => { const f = proto && proto[name]; if (typeof f !== 'function') return; proto[name] = function () { note(); return f.apply(this, arguments); }; };
  if (w.AudioScheduledSourceNode) wrap(w.AudioScheduledSourceNode.prototype, 'start');
  // the constructor of a buffer source has a start of its own
  if (w.AudioBufferSourceNode && Object.prototype.hasOwnProperty.call(w.AudioBufferSourceNode.prototype, 'start')) wrap(w.AudioBufferSourceNode.prototype, 'start');
  if (w.HTMLMediaElement) wrap(w.HTMLMediaElement.prototype, 'play');
})();`;

const CAMERA_EVAL = `(() => { const c = window.__threesmith && window.__threesmith.camera; if (!c) return null; c.updateWorldMatrix(true, false); return Array.from(c.matrixWorld.elements); })()`;

/** The frames to look at: every one for the first half second, then every third. */
export function framesToWatch(ms: number): number[] {
  const last = Math.max(1, Math.round(ms / DT));
  const out: number[] = [];
  for (let f = 1; f <= last; f += f < 30 ? 1 : 3) out.push(f);
  if (out.at(-1) !== last) out.push(last);
  return out;
}

const INPUTS = ["click", "press", "hold", "drag", "wheel", "tap", "swipe", "pinch", "gamepad", "eval"];

/** What must be there before the input, and is not the input (it happens in both runs): the pointer in its place, a gamepad that is plugged in. */
async function aim(page: Page, s: PlayStep): Promise<void> {
  if (s.type === "click") {
    if (s.selector) await page.hover(s.selector, { timeout: 5000 });
    else await page.mouse.move(s.x ?? 0, s.y ?? 0);
  } else if (s.type === "drag") await page.mouse.move(s.from[0], s.from[1]);
  else if (s.type === "tap" && s.selector) await page.tap(s.selector, { trial: true, timeout: 5000 });
  else if (s.type === "gamepad") await connectGamepad(page);
}

/** A part of the input that comes later, `after` this many frames: the key coming up, a finger moving. */
interface Later {
  after: number;
  run: () => Promise<unknown>;
}

/** Gives the input; returns the rest of it, in order. The last one ends it. */
async function begin(page: Page, s: PlayStep): Promise<Later[]> {
  const frames = (ms: number) => Math.max(1, Math.round(ms / DT));
  if (s.type === "press" || s.type === "hold") {
    try {
      await page.keyboard.down(s.key);
    } catch (e) {
      throw keyboardError(s.key, e);
    }
    return [{ after: frames(s.type === "hold" ? s.ms : TAP_MS), run: () => page.keyboard.up(s.key) }];
  }
  if (s.type === "click") {
    await page.mouse.down();
    return [{ after: frames(TAP_MS), run: () => page.mouse.up() }];
  }
  if (s.type === "tap") {
    const box = s.selector ? await page.locator(s.selector).first().boundingBox() : { x: s.x ?? 0, y: s.y ?? 0, width: 0, height: 0 };
    if (!box) throw new Error(`${s.selector} is not visible`);
    await touch(page, "touchStart", [[box.x + box.width / 2, box.y + box.height / 2]]);
    return [{ after: frames(TAP_MS), run: () => touch(page, "touchEnd") }];
  }
  if (s.type === "swipe" || s.type === "pinch") {
    await touch(page, "touchStart", fingers(s, 0));
    const n = frames(gestureMs(s));
    const moves = Array.from({ length: n }, (_, i) => ({ after: i + 1, run: () => touch(page, "touchMove", fingers(s, (i + 1) / n)) }));
    return [...moves, { after: n, run: () => touch(page, "touchEnd") }];
  }
  if (s.type === "gamepad") {
    await setGamepad(page, s);
    return [{ after: frames(gamepadMs(s)), run: () => setGamepad(page) }];
  }
  await runStep(page, s);
  return [];
}

interface Run {
  o: OpenedPage;
  before?: Shot;
  shots: Shot[];
  /** Page time of the input, and of each sound. */
  at: number;
  sounds: number[];
  scene: Snapshot;
}

async function record(opts: FeelOptions, frames: readonly number[], withInput: boolean): Promise<Run> {
  const o = await openRunPage({ ...opts, steps: [...(opts.steps ?? []), opts.input], seed: opts.seed ?? 1, fixedDt: DT, extraInit: [...(opts.extraInit ?? []), "window.__tsClock.reseed = true;", SOUND_INIT] });
  const run: Run = { o, shots: [], at: 0, sounds: [], scene: {} };
  try {
    if (!o.loaded) return run;
    await settle(o.page, opts.wait ?? 1000);
    const done = await runSteps(o, opts.steps ?? []);
    if (done.some((s) => !s.ok)) return run;
    const shot = async (frame: number): Promise<Shot> => ({
      frame,
      // CSS animations run in real time, not on the clock: they are taken at their end
      image: decodePng(await o.page.screenshot({ type: "png", animations: "disabled", caret: "hide" })),
      camera: (await o.page.evaluate(CAMERA_EVAL)) as number[] | null,
    });
    try {
      await aim(o.page, opts.input);
      await advance(o.page, 2);
      run.before = await shot(0);
      run.at = (await o.page.evaluate("performance.now()")) as number;
      const later = withInput ? await begin(o.page, opts.input) : [];
      let now = 0;
      for (const f of frames) {
        while (now < f) {
          const to = Math.min(f, later[0]?.after ?? f);
          if (to > now) await advance(o.page, to - now);
          now = to;
          while (later[0] && later[0].after <= now) await later.shift()!.run();
        }
        run.shots.push(await shot(f));
      }
      await later.at(-1)?.run();
    } catch (e) {
      if (o.stopped) throw o.stopped;
      o.issues.push({ kind: "step-failed", severity: "error", message: `the input (${stepLabel(opts.input)}) failed: ${(e as Error).message.split("\n")[0]}` });
      return run;
    }
    run.sounds = (await o.page.evaluate("window.__tsSounds || []")) as number[];
    run.scene = JSON.parse((await o.page.evaluate(SNAPSHOT_EVAL)) as string) as Snapshot;
  } finally {
    await o.close();
  }
  return run;
}

function meanLuma(img: Image): number {
  let sum = 0;
  for (let i = 0; i < img.data.length; i += 4) sum += 0.2126 * img.data[i]! + 0.7152 * img.data[i + 1]! + 0.0722 * img.data[i + 2]!;
  return sum / (img.data.length / 4);
}

/** Distance and turn between two camera world matrices (scale left out). */
function cameraDelta(a: number[], b: number[]): { units: number; degrees: number } {
  const units = Math.hypot(a[12]! - b[12]!, a[13]! - b[13]!, a[14]! - b[14]!);
  let trace = 0;
  for (const c of [0, 4, 8]) {
    const la = Math.hypot(a[c]!, a[c + 1]!, a[c + 2]!) || 1;
    const lb = Math.hypot(b[c]!, b[c + 1]!, b[c + 2]!) || 1;
    trace += (a[c]! * b[c]! + a[c + 1]! * b[c + 1]! + a[c + 2]! * b[c + 2]!) / (la * lb);
  }
  return { units, degrees: (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI };
}

/** Compares the two runs, frame by frame. Pure. `with_[0]` and `without[0]` are the frame before the input. */
export function measureFeel(with_: readonly Shot[], without: readonly Shot[], sounds?: { with: number[]; without: number[]; at: number }): FeelReport {
  const n = Math.min(with_.length, without.length);
  const frames: FeelFrame[] = [];
  const boxes: ({ x: number; y: number; width: number; height: number } | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const d = diff(with_[i]!.image, without[i]!.image, { threshold: THRESHOLD });
    frames.push({ frame: with_[i]!.frame, ms: Math.round(with_[i]!.frame * DT), changed: round(d.ratio, 5), luma: round(meanLuma(with_[i]!.image) - meanLuma(without[i]!.image), 1) });
    boxes.push(d.box);
  }
  const noise = frames[0]?.changed ?? 0;
  const after = frames.slice(1);
  const seen = SEEN + noise * 1.5;
  const first = after.find((f) => f.changed > seen);
  let peakAt = -1;
  after.forEach((f, i) => {
    if (f.changed > seen && (peakAt < 0 || f.changed > after[peakAt]!.changed)) peakAt = i;
  });
  const peak = peakAt < 0 ? undefined : after[peakAt]!;
  let settle: FeelFrame | undefined;
  if (peak) {
    const low = Math.max(seen, peak.changed * 0.05);
    let last = after.length - 1;
    while (last >= 0 && after[last]!.changed <= low) last--;
    settle = after[last + 1];
  }
  const box = peak ? boxes[peakAt + 1] : undefined;
  const size = with_[0]?.image;
  let shake: FeelReport["shake"] = null;
  const cams = with_.slice(1, n).map((s, i) => (s.camera && without[i + 1]!.camera ? cameraDelta(s.camera, without[i + 1]!.camera!) : undefined));
  if (cams.some((c) => c)) {
    const units = Math.max(...cams.map((c) => c?.units ?? 0));
    const degrees = Math.max(...cams.map((c) => c?.degrees ?? 0));
    const end = cams.at(-1);
    if (units > 1e-3 || degrees > 0.05) shake = { units: round(units, 3), degrees: round(degrees, 2), back: !!end && end.units <= Math.max(1e-3, units * 0.05) && end.degrees <= Math.max(0.05, degrees * 0.05) };
  }
  // sounds that also play without the input (music, footsteps of others) are not its answer
  const extra = sounds ? sounds.with.filter((t) => t >= sounds.at && !sounds.without.some((u) => Math.abs(u - t) < 1)) : [];
  return {
    responseMs: first ? first.ms : null,
    peak: peak && box && size ? { ms: peak.ms, changed: peak.changed, place: box.width * box.height > size.width * size.height * 0.6 ? "the whole frame" : placeOf([(box.x + box.width / 2) / size.width, (box.y + box.height / 2) / size.height]) } : null,
    settleMs: settle ? settle.ms : null,
    leftOver: after.at(-1)?.changed ?? 0,
    flash: round(after.reduce((m, f) => (Math.abs(f.luma) > Math.abs(m) ? f.luma : m), 0), 1),
    shake,
    sound: extra.length ? { ms: Math.round(Math.min(...extra) - sounds!.at), count: extra.length } : null,
    noise,
    frames,
  };
}

const pct = (v: number): string => `${v >= 0.1 ? Math.round(v * 100) : Math.round(v * 1000) / 10}%`;

export function feelVerdicts(r: FeelReport): FeelVerdict[] {
  const out: FeelVerdict[] = [];
  if (r.noise > SEEN) out.push({ severity: "warn", kind: "not-repeatable", message: `The two runs already differ in ${pct(r.noise)} of the picture before the input: something does not follow the deterministic clock (setTimeout, a load that is still going, a worker). Wait longer, or for a state with an until step; the numbers below are only what rises above that.` });
  if (r.responseMs === null) {
    out.push({ severity: "error", kind: "no-response", message: `Nothing on the screen changes after the input${r.sound ? ", although a sound plays" : ""}. The key or button may not be bound, the canvas may not have the focus, or the game is in another state (menu, paused): bring it there with steps first.` });
    return out;
  }
  if (r.responseMs > 100) out.push({ severity: "warn", kind: "late", message: `The first visible change comes ${r.responseMs} ms after the input; over 100 ms it feels slow. Start the reaction in the frame of the input (a flash, a squash, a muzzle light) and let the slower animation follow.` });
  if (r.peak && r.peak.changed < 0.003) out.push({ severity: "warn", kind: "small", message: `At its strongest the reaction changes ${pct(r.peak.changed)} of the picture: easy to miss. Make it larger or brighter, or add a short scale punch or camera kick.` });
  if (Math.abs(r.flash) > 60) out.push({ severity: "warn", kind: "flash", message: `The whole picture gets ${r.flash > 0 ? "lighter" : "darker"} by ${Math.abs(r.flash)} of 255 at once: a hard full-screen flash is unpleasant, and repeated over 3 times a second it can trigger seizures (WCAG 2.3.1).` });
  if (r.shake && (r.shake.degrees > 6 || !r.shake.back) && r.settleMs !== null) out.push({ severity: "warn", kind: "shake", message: r.shake.back ? `The camera turns up to ${r.shake.degrees} degrees: more than about 6 is hard to look at. Keep a setting to turn it off.` : "The camera does not come back to where it would have been: a shake that adds to the camera's position instead of an offset drifts." });
  if (!r.sound) out.push({ severity: "info", kind: "silent", message: "No sound starts with it (Web Audio and media elements are watched)." });
  return out;
}

export function judgeFeel(r: FeelReport, claims: readonly string[]): { text: string; ok: boolean; value: string }[] {
  const cmp = (a: number, op: string, b: number) => (op === "<=" ? a <= b : op === "<" ? a < b : op === ">=" ? a >= b : a > b);
  return claims.map((raw) => {
    const text = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^(response|settles?)\s*(<=|<|>=|>)\s*([\d.]+)\s*ms$/i.exec(text))) {
      const v = m[1]!.toLowerCase() === "response" ? r.responseMs : r.settleMs;
      return { text, ok: v !== null && cmp(v, m[2]!, Number(m[3])), value: v === null ? (m[1]!.toLowerCase() === "response" ? "no visible response" : `still ${pct(r.leftOver)} different at the end`) : `${v} ms` };
    }
    if ((m = /^peak\s*(<=|<|>=|>)\s*([\d.]+)\s*%$/i.exec(text))) {
      const v = (r.peak?.changed ?? 0) * 100;
      return { text, ok: cmp(v, m[1]!, Number(m[2])), value: pct(v / 100) };
    }
    if ((m = /^flash\s*(<=|<|>=|>)\s*([\d.]+)$/i.exec(text))) return { text, ok: cmp(Math.abs(r.flash), m[1]!, Number(m[2])), value: String(Math.abs(r.flash)) };
    if ((m = /^(not\s+)?(sound|shake|response|settles)$/i.exec(text))) {
      const what = m[2]!.toLowerCase();
      const v = what === "sound" ? r.sound !== null : what === "shake" ? r.shake !== null : what === "response" ? r.responseMs !== null : r.settleMs !== null;
      return { text, ok: m[1] ? !v : v, value: v ? "yes" : "no" };
    }
    return { text, ok: false, value: 'unknown claim; use "response <= 100ms", "peak >= 2%", "settles <= 600ms", "flash <= 40", "sound", "shake", "not shake"' };
  });
}

export async function feel(opts: FeelOptions): Promise<FeelResult> {
  if (!INPUTS.includes(opts.input.type)) throw new Error(`the input must be one of ${INPUTS.join(", ")}, not ${opts.input.type}; steps that come before it go in steps`);
  if (opts.fixedDt !== undefined) throw new Error("feel runs at 60 frames per second: leave fixed_dt out");
  const watchedMs = Math.max(100, Math.min(5000, opts.watchMs ?? 1500));
  const frames = framesToWatch(watchedMs);
  const b = await record(opts, frames, true);
  const result: FeelResult = { ok: false, url: b.o.url, input: stepLabel(opts.input), watchedMs, verdicts: [], claims: [], issues: b.o.issues };
  if (b.before && b.shots.length === frames.length) {
    const a = await record(opts, frames, false);
    if (a.before && a.shots.length === frames.length) {
      const report = measureFeel([b.before, ...b.shots], [a.before, ...a.shots], { with: b.sounds, without: a.sounds, at: b.at });
      report.scene = diffSnapshots(a.scene, b.scene);
      result.report = report;
      result.verdicts = feelVerdicts(report);
      // the pictures that tell it: before, the first change, the peak, on the way back, the end
      const ms = [0, report.responseMs, report.peak?.ms, report.peak && report.settleMs ? (report.peak.ms + report.settleMs) / 2 : undefined, report.settleMs, watchedMs];
      const all = [b.before, ...b.shots];
      const pick = [...new Set(ms.filter((x): x is number => typeof x === "number").map((x) => all.reduce((p, s) => (Math.abs(s.frame * DT - x) < Math.abs(p.frame * DT - x) ? s : p))))].sort((x, y) => x.frame - y.frame);
      result.sheet = encodePng(contactSheet(pick.map((s) => s.image), 260));
      const file = insideDir(b.o.stateDir, "the feel picture", "feel.png");
      assertNoLinks(b.o.stateDir, file, "the feel picture");
      makeStateDir(b.o.stateDir);
      writeFileSync(file, result.sheet);
      result.sheetFile = join(b.o.stateDir, "feel.png");
    } else for (const i of a.o.issues) if (!result.issues.some((x) => x.message === i.message)) result.issues.push(i);
  }
  result.claims = result.report ? judgeFeel(result.report, opts.expect ?? []) : (opts.expect ?? []).map((text) => ({ text, ok: false, value: "not measured" }));
  result.ok = !!result.report && !result.verdicts.some((v) => v.severity === "error") && result.claims.every((c) => c.ok) && !result.issues.some((i) => i.severity === "error");
  return result;
}

export function formatFeel(r: FeelResult): string {
  const out = [`Threesmith feel: ${r.ok ? "PASS" : "FAIL"} – ${r.input} – ${r.url}`];
  const f = r.report;
  if (f && f.responseMs !== null) {
    out.push(`first visible change: ${f.responseMs} ms after the input`);
    if (f.peak) out.push(`peak: ${pct(f.peak.changed)} of the picture at ${f.peak.ms} ms, ${f.peak.place}`);
    out.push(f.settleMs !== null ? `settled: at ${f.settleMs} ms the picture is what it would have been without the input` : `lasting: ${pct(f.leftOver)} of the picture is still different after ${r.watchedMs} ms`);
    if (Math.abs(f.flash) >= 1) out.push(`light: the picture's mean luma changes by up to ${f.flash > 0 ? "+" : ""}${f.flash}`);
    out.push(f.shake ? `camera: moved up to ${f.shake.units} units and ${f.shake.degrees} degrees${f.shake.back ? ", and came back" : ""}` : "camera: did not move");
  }
  if (f) out.push(f.sound ? `sound: ${f.sound.count === 1 ? "one" : f.sound.count} started, the first ${f.sound.ms} ms after the input` : "sound: none");
  const s = f?.scene;
  if (s && (s.added.length || s.removed.length || s.changed.length)) {
    out.push("in the scene at the end, against the run without the input:");
    const rows = [...s.added.map((p) => `+ ${p}`), ...s.removed.map((p) => `- ${p}`), ...s.changed.map((c) => `~ ${c.path}: ${c.what.join("; ")}`)];
    for (const row of rows.slice(0, 10)) out.push(`  ${row}`);
    if (rows.length > 10) out.push(`  +${rows.length - 10} more`);
  }
  for (const v of r.verdicts) out.push(`${v.severity === "error" ? "✖" : v.severity === "warn" ? "▲" : "·"} [${v.kind}] ${v.message}`);
  for (const c of r.claims) out.push(`  ${c.ok ? "ok  " : "FAIL"} ${c.text}  -> ${c.value}`);
  out.push(...formatIssues(r.issues));
  if (r.sheetFile) out.push(`pictures (before, first change, peak, back, end): ${r.sheetFile}`);
  return out.join("\n");
}
