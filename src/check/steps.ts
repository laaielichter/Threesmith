import type { Page } from "playwright-core";
import { levenshtein } from "../api/lookup.js";
import type { Step } from "./check.js";
import { advance, framesFor, settle, virtualDt } from "./clock.js";
import { connectGamepad, gamepadMs, gamepadState, gestureMs, runGesture, setGamepad, type GamepadStep, type TouchStep } from "./input.js";
import { checkXrStep, runXrStep, xrLabel } from "./xr.js";

/**
 * Steps for play, perf, leaks and scenarios: check's steps plus
 * `frames` (wait n animation frames), `hold` (keep a key down for ms), `eval` (run code in the page, with
 * scene/renderer/camera/$/$$ in scope), `until` (wait until an expression is true), and the thumbs of input.ts:
 * `tap`, `swipe`, `pinch` and `gamepad`. `xr` (xr.ts) is one of check's steps.
 */
/** What RUN_INIT puts on window.__threesmith, as far as the steps use it. */
interface PageRuntime {
  call(js: string): unknown;
  value(v: unknown): unknown;
  read(js: string): { v?: unknown; e?: string };
}

export type PlayStep =
  | Step
  | TouchStep
  | GamepadStep
  | { type: "frames"; n: number }
  | { type: "hold"; key: string; ms: number }
  | { type: "eval"; js: string }
  | { type: "until"; js: string; timeout?: number };

const FIELDS: Record<string, [string, "number" | "string" | "point" | "number?"][]> = {
  wait: [["ms", "number"]],
  click: [],
  press: [["key", "string"]],
  drag: [["from", "point"], ["to", "point"]],
  wheel: [["deltaY", "number"]],
  "wait-for": [["selector", "string"]],
  frames: [["n", "number"]],
  hold: [["key", "string"], ["ms", "number"]],
  tap: [],
  swipe: [["from", "point"], ["to", "point"], ["ms", "number?"]],
  pinch: [["x", "number"], ["y", "number"], ["from", "number"], ["to", "number"], ["ms", "number?"]],
  gamepad: [["ms", "number?"]],
  xr: [["action", "string"]],
  eval: [["js", "string"]],
  until: [["js", "string"]],
};

export const STEP_TYPES = Object.keys(FIELDS);

/** Checks steps given as JSON text or as parsed data; throws with the step number and what is wrong. */
export function parsePlaySteps(input: string | unknown): PlayStep[] {
  const data = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  if (!Array.isArray(data)) throw new Error("steps must be a JSON array");
  data.forEach((s: unknown, i) => {
    const o = s as Record<string, unknown> | null;
    const fields = o && typeof o === "object" ? FIELDS[String(o["type"])] : undefined;
    if (!o || !fields) throw new Error(`step ${i + 1}: unknown step ${JSON.stringify(s)}; types: ${STEP_TYPES.join(", ")}`);
    for (const [name, kind] of fields) {
      const v = o[name];
      const ok = kind === "number?" ? v === undefined || typeof v === "number" : kind === "point" ? Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number") : typeof v === kind;
      if (!ok) throw new Error(`step ${i + 1} (${String(o["type"])}): "${name}" must be ${kind === "point" ? "[x, y]" : `a ${kind.replace("?", "")}`}`);
    }
    if ((o["type"] === "click" || o["type"] === "tap") && typeof o["selector"] !== "string" && !(typeof o["x"] === "number" && typeof o["y"] === "number")) {
      throw new Error(`step ${i + 1} (${o["type"]}): give a "selector" or "x" and "y"`);
    }
    if (o["type"] === "gamepad" || o["type"] === "xr") {
      try {
        if (o["type"] === "xr") checkXrStep(o);
        else gamepadState(o as GamepadStep);
      } catch (e) {
        throw new Error(`step ${i + 1} (${o["type"]}): ${(e as Error).message}`);
      }
    }
  });
  return data as PlayStep[];
}

/** A step in one short line: "press g", "eval app.load()", "until $('door').visible". */
export function stepLabel(s: PlayStep): string {
  const key = (k: string) => (k === " " ? "Space" : k);
  const short = (t: string) => (t.length > 60 ? `${t.slice(0, 57)}...` : t).replace(/\s+/g, " ");
  switch (s.type) {
    case "wait": return `wait ${s.ms}ms`;
    case "click":
    case "tap": return `${s.type} ${s.selector ?? `${s.x ?? 0},${s.y ?? 0}`}`;
    case "press": return `press ${key(s.key)}`;
    case "drag": return `drag ${s.from.join(",")} -> ${s.to.join(",")}`;
    case "wheel": return `wheel ${s.deltaY}`;
    case "wait-for": return `wait-for ${s.selector}`;
    case "frames": return `frames ${s.n}`;
    case "hold": return `hold ${key(s.key)} ${s.ms}ms`;
    case "swipe": return `swipe ${s.from.join(",")} -> ${s.to.join(",")} ${gestureMs(s)}ms`;
    case "pinch": return `pinch ${s.x},${s.y} ${s.from} -> ${s.to} ${gestureMs(s)}ms`;
    case "gamepad": return ["gamepad", s.buttons?.join("+"), s.left && `left ${s.left.join(",")}`, s.right && `right ${s.right.join(",")}`, `${gamepadMs(s)}ms`].filter(Boolean).join(" ");
    case "xr": return xrLabel(s);
    case "eval": return `eval ${short(s.js)}`;
    case "until": return `until ${short(s.js)}`;
  }
}

const MAX_MS = 60_000;

/** Common ways of typing a browser key name, and the name Playwright expects. */
const KEY_ALIASES: Record<string, string> = {
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  spacebar: "Space", space: "Space", esc: "Escape", ctrl: "Control", control: "Control",
  return: "Enter", enter: "Enter", shift: "Shift", alt: "Alt", option: "Alt", tab: "Tab",
  backspace: "Backspace", delete: "Delete", del: "Delete", cmd: "Meta", command: "Meta",
};

/** Browser key names shown as examples and used for close-match suggestions. */
const KEY_EXAMPLES = ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Escape", "Tab", "Backspace", "Delete", "Shift", "Control", "Alt", "Meta", "KeyW", "KeyA"];

/** Closest browser key name for a mistaken one ("up" -> "ArrowUp"), when one is close. */
export function suggestKey(key: string): string | undefined {
  const k = key.trim();
  if (!k) return undefined;
  const alias = KEY_ALIASES[k.toLowerCase()];
  if (alias) return alias;
  let best: string | undefined;
  let bestDistance = 3;
  for (const name of KEY_EXAMPLES) {
    const d = levenshtein(k.toLowerCase(), name.toLowerCase(), 2);
    if (d < bestDistance) {
      bestDistance = d;
      best = name;
    }
  }
  return best;
}

/** Error for a key Playwright does not know: names the closest browser key and gives examples. */
export function keyError(key: string): Error {
  const hint = suggestKey(key);
  return new Error(`Unknown key: "${key}".${hint ? ` Did you mean "${hint}"?` : ""} Browser key names look like Space, ArrowUp, ArrowDown, Enter, Escape, Shift, Control or KeyW.`);
}

/** Turns Playwright's bare `Unknown key` into an error with the closest name and examples. */
export function keyboardError(key: string, e: unknown): unknown {
  const msg = String((e as Error)?.message ?? e);
  return /Unknown key/i.test(msg) ? keyError(key) : e;
}

/** Waits n animation frames; resolves after `fallbackMs` per frame too, so a page without a loop does not hang. */
export async function waitFrames(page: Page, n: number): Promise<void> {
  const count = Math.max(1, Math.min(Math.round(n), 10_000));
  if (virtualDt(page) !== undefined) return advance(page, count);
  await page.evaluate(
    `new Promise((ok) => { let left = ${count}; const until = performance.now() + ${Math.min(count * 200, MAX_MS)};
      const next = () => { if (--left <= 0 || performance.now() > until) ok(); else go(); };
      const go = () => { let done = false; const once = () => { if (!done) { done = true; next(); } }; requestAnimationFrame(once); setTimeout(once, 200); };
      go(); })`,
  );
}

/** Runs one step. Throws with a short reason when it fails. Returns the value an eval step gave, as JSON. */
export async function runStep(page: Page, step: PlayStep): Promise<unknown> {
  switch (step.type) {
    case "wait":
      await settle(page, Math.min(step.ms, MAX_MS));
      return undefined;
    case "click":
      if (step.selector) await page.click(step.selector, { timeout: 5000 });
      else await page.mouse.click(step.x ?? 0, step.y ?? 0);
      return undefined;
    case "press":
      try {
        await page.keyboard.press(step.key);
      } catch (e) {
        throw keyboardError(step.key, e);
      }
      return undefined;
    case "drag":
      await page.mouse.move(step.from[0], step.from[1]);
      await page.mouse.down();
      await page.mouse.move(step.to[0], step.to[1], { steps: 12 });
      await page.mouse.up();
      return undefined;
    case "wheel":
      await page.mouse.wheel(0, step.deltaY);
      return undefined;
    case "wait-for":
      await page.waitForSelector(step.selector, { timeout: step.timeout ?? 5000 });
      return undefined;
    case "frames":
      await waitFrames(page, step.n);
      return undefined;
    case "hold":
      try {
        await page.keyboard.down(step.key);
      } catch (e) {
        throw keyboardError(step.key, e);
      }
      try {
        await settle(page, Math.min(step.ms, MAX_MS));
      } finally {
        await page.keyboard.up(step.key);
      }
      return undefined;
    case "tap":
      if (step.selector) await page.tap(step.selector, { timeout: 5000 });
      else await page.touchscreen.tap(step.x ?? 0, step.y ?? 0);
      return undefined;
    case "swipe":
    case "pinch":
      await runGesture(page, step);
      return undefined;
    case "gamepad":
      if (await connectGamepad(page)) await waitFrames(page, 1);
      await setGamepad(page, step);
      try {
        // a pad is only read once per frame: a page slower than the step must still see it
        if (virtualDt(page) === undefined) await waitFrames(page, 1);
        await settle(page, gamepadMs(step));
      } finally {
        await setGamepad(page);
      }
      return undefined;
    case "xr":
      await runXrStep(page, step);
      return undefined;
    case "eval": {
      // The code goes to the page as an argument, never pasted into a script: __threesmith.call compiles it there.
      const r = (await page.evaluate(async (js: string) => {
        const t = (globalThis as unknown as { __threesmith: PageRuntime }).__threesmith;
        try {
          return { v: t.value(await t.call(js)) };
        } catch (e) {
          return { e: String((e as Error)?.stack ?? e).split("\n").slice(0, 3).join(" | ") };
        }
      }, step.js)) as { v?: unknown; e?: string };
      if (r.e !== undefined) throw new Error(`threw ${r.e}`);
      return r.v;
    }
    case "until": {
      const timeout = Math.min(step.timeout ?? 5000, MAX_MS);
      const dt = virtualDt(page);
      if (dt !== undefined) return untilVirtual(page, step.js, timeout, dt);
      const r = (await page.evaluate(
        ([js, ms]: [string, number]) =>
          new Promise<{ ok: boolean; last?: { v?: unknown; e?: string } }>((ok) => {
            const g = globalThis as unknown as { __threesmith: PageRuntime; performance: { now(): number }; requestAnimationFrame(f: () => void): void; setTimeout(f: () => void, ms: number): void };
            const t = g.__threesmith;
            const end = g.performance.now() + ms;
            const test = (): void => {
              const x = t.read(js);
              if (x.v !== undefined && x.v !== false && x.v !== null && x.v !== 0 && x.v !== "" && x.v !== "undefined") return ok({ ok: true });
              if (g.performance.now() > end) return ok({ ok: false, last: x });
              let done = false;
              const once = (): void => {
                if (!done) {
                  done = true;
                  test();
                }
              };
              g.requestAnimationFrame(once);
              g.setTimeout(once, 50);
            };
            test();
          }),
        [step.js, timeout] as [string, number],
      )) as { ok: boolean; last?: { v?: unknown; e?: string } };
      if (!r.ok) {
        const last = r.last?.e !== undefined ? `threw ${r.last.e}` : `last value ${JSON.stringify(r.last?.v)}`;
        throw new Error(`still not true after ${timeout} ms (${last})`);
      }
      return undefined;
    }
  }
}

/** `until` on a deterministic page: one frame at a time, the timeout in virtual time, so it ends on the same frame every run. */
async function untilVirtual(page: Page, js: string, timeout: number, dt: number): Promise<undefined> {
  const r = (await page.evaluate(
    async ([code, frames]: [string, number]) => {
      const g = globalThis as unknown as { __threesmith: PageRuntime; __tsClock: { advance(n: number): Promise<number> } };
      const truthy = (x: { v?: unknown; e?: string }) => x.v !== undefined && x.v !== false && x.v !== null && x.v !== 0 && x.v !== "" && x.v !== "undefined";
      let x = g.__threesmith.read(code);
      for (let i = 0; i < frames && !truthy(x); i++) {
        await g.__tsClock.advance(1);
        x = g.__threesmith.read(code);
      }
      return truthy(x) ? { ok: true } : { ok: false, last: x };
    },
    [js, framesFor(timeout, dt)] as [string, number],
  )) as { ok: boolean; last?: { v?: unknown; e?: string } };
  if (!r.ok) {
    const last = r.last?.e !== undefined ? `threw ${r.last.e}` : `last value ${JSON.stringify(r.last?.v)}`;
    throw new Error(`still not true after ${timeout} ms of virtual time (${last})`);
  }
  return undefined;
}
