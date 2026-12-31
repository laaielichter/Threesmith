import type { CDPSession, Page } from "playwright-core";
import { levenshtein } from "../api/lookup.js";
import { advance, framesFor, virtualDt } from "./clock.js";
import { xrInit } from "./xr.js";

/**
 * Fingers and a gamepad for the steps. Fingers go through the browser's own touch input (CDP), so the page gets real
 * touch and pointer events. A gamepad has no such input: `navigator.getGamepads` is replaced before the page loads.
 */

type Point = [number, number];

export type GestureStep =
  | { type: "swipe"; from: Point; to: Point; ms?: number }
  /** Two fingers side by side around x, y; `from` and `to` are the pixels between them. */
  | { type: "pinch"; x: number; y: number; from: number; to: number; ms?: number };

export type TouchStep = { type: "tap"; selector?: string; x?: number; y?: number } | GestureStep;

/** Buttons and sticks held for ms. A stick is [x, y] from -1 to 1; up is y -1. */
export type GamepadStep = { type: "gamepad"; buttons?: string[]; left?: Point; right?: Point; ms?: number };

export const GESTURE_MS = 200;
export const GAMEPAD_MS = 100;
const MAX_MS = 60_000;

export const gestureMs = (s: GestureStep): number => Math.max(0, Math.min(s.ms ?? GESTURE_MS, MAX_MS));
export const gamepadMs = (s: GamepadStep): number => Math.max(0, Math.min(s.ms ?? GAMEPAD_MS, MAX_MS));

/** Where the fingers are at t, from 0 (they land) to 1 (they lift). */
export function fingers(s: GestureStep, t: number): Point[] {
  const mix = (a: number, b: number): number => a + (b - a) * t;
  if (s.type === "swipe") return [[mix(s.from[0], s.to[0]), mix(s.from[1], s.to[1])]];
  const half = mix(s.from, s.to) / 2;
  return [[s.x - half, s.y], [s.x + half, s.y]];
}

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/** Puts fingers down, moves them, or lifts them all (no points). */
export async function touch(page: Page, type: "touchStart" | "touchMove" | "touchEnd", points: Point[] = []): Promise<void> {
  let session = sessions.get(page);
  if (!session) sessions.set(page, (session = page.context().newCDPSession(page)));
  await (await session).send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  // The browser hands a move over with its next real frame. The paused clock must not go on before that.
  if (virtualDt(page) !== undefined) await page.evaluate("new Promise((ok) => __tsReal.raf(() => __tsReal.setTimeout(ok, 0)))");
}

/** A swipe or a pinch: one move per frame of 60 a second, or per frame of a deterministic page. */
export async function runGesture(page: Page, s: GestureStep): Promise<void> {
  const ms = gestureMs(s);
  const dt = virtualDt(page);
  const moves = framesFor(ms, dt ?? 1000 / 60);
  const start = Date.now();
  await touch(page, "touchStart", fingers(s, 0));
  for (let i = 1; i <= moves; i++) {
    if (dt !== undefined) await advance(page, 1);
    else await page.waitForTimeout(Math.max(0, start + (ms * i) / moves - Date.now()));
    await touch(page, "touchMove", fingers(s, i / moves));
  }
  await touch(page, "touchEnd");
}

/** In the order of the standard mapping: the place is the index in `gamepad.buttons`. */
export const GAMEPAD_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "LS", "RS", "Up", "Down", "Left", "Right"];

/** Other names of the same buttons, most of them from PlayStation controllers. */
const BUTTON_ALIASES: Record<string, string> = {
  cross: "A", circle: "B", square: "X", triangle: "Y", l1: "LB", r1: "RB", l2: "LT", r2: "RT", l3: "LS", r3: "RS",
  select: "Back", share: "Back", view: "Back", options: "Start", menu: "Start",
};

function buttonError(name: unknown): Error {
  const key = String(name).toLowerCase().replace(/^d-?pad[ _-]?/, "");
  let hint = BUTTON_ALIASES[key];
  let best = 3;
  for (const b of hint ? [] : GAMEPAD_BUTTONS) {
    const d = levenshtein(key, b.toLowerCase(), 2);
    // a name of one letter is close to every other one: there only the same letter counts
    if (d < Math.min(best, b.length, key.length)) {
      best = d;
      hint = b;
    }
  }
  return new Error(`Unknown gamepad button: ${JSON.stringify(name)}.${hint ? ` Did you mean "${hint}"?` : ""} Buttons: ${GAMEPAD_BUTTONS.join(", ")}.`);
}

/** Pressed buttons as indices, and the four axes. Throws on a wrong button or stick. */
export function gamepadState(s: GamepadStep): { buttons: number[]; axes: number[] } {
  if (!s.buttons && !s.left && !s.right) throw new Error('give "buttons", "left" or "right"');
  if (s.buttons !== undefined && !Array.isArray(s.buttons)) throw new Error('"buttons" must be a list, e.g. ["A"]');
  const buttons = (s.buttons ?? []).map((name) => {
    const i = GAMEPAD_BUTTONS.indexOf(name);
    if (i < 0) throw buttonError(name);
    return i;
  });
  const stick = (name: "left" | "right"): Point => {
    const v = s[name] ?? [0, 0];
    if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && Math.abs(n) <= 1)) throw new Error(`"${name}" must be [x, y], each from -1 to 1`);
    return v;
  };
  return { buttons, axes: [...stick("left"), ...stick("right")] };
}

/** One pad with the standard mapping. As with a real one, the page sees it once it is used, and gets a copy each time. */
const GAMEPAD_INIT = `(() => {
  let connected = false, stamp = 0, down = [], axes = [0, 0, 0, 0];
  const vibrationActuator = { playEffect: async () => 'complete', reset: async () => 'complete' };
  const pad = () => ({
    id: 'Threesmith gamepad (STANDARD GAMEPAD)', index: 0, connected, mapping: 'standard', timestamp: stamp, axes: [...axes], vibrationActuator,
    buttons: Array.from({ length: 17 }, (_, i) => { const on = down.includes(i); return { pressed: on, touched: on, value: on ? 1 : 0 }; }),
  });
  Navigator.prototype.getGamepads = () => [connected ? pad() : null, null, null, null];
  window.__tsPad = {
    connect() {
      if (connected) return false;
      connected = true;
      stamp = performance.now();
      window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: pad() }));
      return true;
    },
    set(s) { down = s.buttons; axes = s.axes; stamp = performance.now(); },
  };
})();`;

interface PagePad {
  __tsPad: { connect(): boolean; set(s: { buttons: number[]; axes: number[] }): void };
}

/** Plugs the pad in; true when it was not there yet. */
export const connectGamepad = (page: Page): Promise<boolean> => page.evaluate(() => (globalThis as unknown as PagePad).__tsPad.connect());

/** Presses what the step says; without a step everything is let go. */
export const setGamepad = (page: Page, s?: GamepadStep): Promise<void> =>
  page.evaluate((state) => (globalThis as unknown as PagePad).__tsPad.set(state), s ? gamepadState(s) : { buttons: [], axes: [0, 0, 0, 0] });

/** What a page needs before it loads, so that these steps work: a touch screen, a gamepad, a headset, or none of them. */
export async function inputNeeds(steps: readonly { type: string }[]): Promise<{ touch: boolean; init: string[] }> {
  return {
    touch: steps.some((s) => s.type === "tap" || s.type === "swipe" || s.type === "pinch"),
    init: [...(steps.some((s) => s.type === "gamepad") ? [GAMEPAD_INIT] : []), ...(steps.some((s) => s.type === "xr") ? await xrInit() : [])],
  };
}
