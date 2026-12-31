import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright-core";
import { loadOptional } from "../gltf/gltf.js";
import { settle, virtualDt } from "./clock.js";
import { waitFrames } from "./steps.js";

/**
 * The `xr` step: an emulated headset with two controllers. IWER (an optional package) replaces `navigator.xr` before
 * the page loads; its session draws into the page's own canvas and takes its frames from `requestAnimationFrame`, so
 * the paused clock drives it too.
 */

type Vec3 = [number, number, number];

/** Places are in metres: x to the right, y up from the floor, -z ahead of where the session starts. */
export type XrStep =
  /** Clicks the page's own button and waits until its session draws. */
  | { type: "xr"; action: "enter"; selector?: string }
  | { type: "xr"; action: "exit" }
  /** Puts a part at `position`, turned to the point `look`; what is left out stays as it is. */
  | { type: "xr"; action: "move"; part: "head" | "left" | "right"; position?: Vec3; look?: Vec3 }
  | { type: "xr"; action: "press"; hand?: "left" | "right"; button?: "trigger" | "squeeze"; ms?: number };

/** The buttons of three's VRButton, ARButton and XRButton. */
const ENTER_BUTTONS = "#VRButton, #ARButton, #XRButton";
const ENTER_MS = 5000;
const PRESS_MS = 100;
const MAX_MS = 60_000;

const pressMs = (s: { ms?: number }): number => Math.max(0, Math.min(s.ms ?? PRESS_MS, MAX_MS));

/** Throws with what is wrong in an xr step. */
export function checkXrStep(step: unknown): void {
  const s = step as Record<string, unknown>;
  const oneOf = (name: string, names: string[], optional = false): void => {
    if (!(optional && s[name] === undefined) && !names.includes(s[name] as string)) throw new Error(`"${name}" must be ${names.map((n) => `"${n}"`).join(", ").replace(/, ([^,]*)$/, " or $1")}`);
  };
  oneOf("action", ["enter", "exit", "move", "press"]);
  if (s["action"] === "enter" && s["selector"] !== undefined && typeof s["selector"] !== "string") throw new Error('"selector" must be a string');
  if (s["action"] === "move") {
    oneOf("part", ["head", "left", "right"]);
    if (s["position"] === undefined && s["look"] === undefined) throw new Error('give "position", "look" or both');
    for (const name of ["position", "look"]) {
      const v = s[name];
      if (v !== undefined && !(Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)))) throw new Error(`"${name}" must be [x, y, z] in metres`);
    }
  }
  if (s["action"] === "press") {
    oneOf("hand", ["left", "right"], true);
    oneOf("button", ["trigger", "squeeze"], true);
    if (s["ms"] !== undefined && typeof s["ms"] !== "number") throw new Error('"ms" must be a number');
  }
}

/** The step in words: "xr move head 0,1.6,-1 looking at 0,1,-3". */
export function xrLabel(s: XrStep): string {
  if (s.action === "enter") return ["xr enter", s.selector].filter(Boolean).join(" ");
  if (s.action === "move") return [`xr move ${s.part}`, s.position?.join(","), s.look && `looking at ${s.look.join(",")}`].filter(Boolean).join(" ");
  if (s.action === "press") return `xr press ${s.hand ?? "right"} ${s.button ?? "trigger"} ${pressMs(s)}ms`;
  return "xr exit";
}

/** The rotation, as a quaternion, of something at `from` that faces `to` with its -z and is not tilted sideways. */
export function facing(from: Vec3, to: Vec3): [number, number, number, number] {
  const [x, y, z] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const flat = Math.hypot(x, z);
  if (flat + Math.abs(y) < 1e-6) throw new Error('"look" is the place of the part itself: give a point away from it');
  const yaw = flat < 1e-6 ? 0 : Math.atan2(-x, -z) / 2;
  const pitch = Math.atan2(y, flat) / 2;
  return [Math.cos(yaw) * Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch), -Math.sin(yaw) * Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
}

/** Puts the headset in, and notes when a session asks for its first frame: only then has the page finished its setup. */
const XR_INIT = `(() => {
  const device = new IWER.XRDevice(IWER.metaQuest3);
  device.installRuntime({ forceInstall: true });
  const xr = window.__tsXr = { device, asked: false, drawing: false, error: '' };
  const request = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async (...args) => {
    xr.asked = true;
    try {
      const session = await request(...args);
      const raf = session.requestAnimationFrame.bind(session);
      session.requestAnimationFrame = (cb) => { xr.drawing = true; return raf(cb); };
      return session;
    } catch (e) {
      xr.error = String(e);
      throw e;
    }
  };
})();`;

interface Placed {
  position: { x: number; y: number; z: number; set(x: number, y: number, z: number): void };
  quaternion: { set(x: number, y: number, z: number, w: number): void };
}

interface PageXr {
  __tsXr: {
    device: Placed & {
      activeSession?: { end(): Promise<void> };
      controllers: Record<"left" | "right", Placed & { updateButtonValue(id: string, value: number): void }>;
    };
    asked: boolean;
    drawing: boolean;
    error: string;
  };
}

/** The init scripts of the headset. Throws with what to install when IWER is not there. */
export async function xrInit(): Promise<string[]> {
  await loadOptional("iwer", "An xr step");
  return [readFileSync(createRequire(import.meta.url).resolve("iwer/build/iwer.min.js"), "utf8"), XR_INIT];
}

async function enter(page: Page, selector: string | undefined): Promise<void> {
  if (await inSession(page)) throw new Error("the page is in an XR session already");
  await page.evaluate(() => void Object.assign((globalThis as unknown as PageXr).__tsXr, { asked: false, drawing: false, error: "" }));
  try {
    await page.click(selector ?? ENTER_BUTTONS, { timeout: ENTER_MS });
  } catch (e) {
    if ((e as Error).name !== "TimeoutError") throw e;
    throw new Error(selector ? `nothing to click at ${selector}` : `no button that enters XR (looked for ${ENTER_BUTTONS}): name the page's own with "selector"`);
  }
  // counted in turns of a real timer: the page's own clock may be paused
  const problem = await page.evaluate(async (turns: number) => {
    const g = globalThis as unknown as PageXr & { setTimeout(f: () => void, ms: number): void };
    const xr = g.__tsXr;
    for (let i = 0; i < turns && !xr.drawing && !xr.error; i++) await new Promise<void>((ok) => g.setTimeout(ok, 10));
    if (xr.drawing) return "";
    if (xr.error) return `the session was refused: ${xr.error}`;
    return xr.asked ? "the session started, but the page draws no frame in it" : "the click started no XR session";
  }, ENTER_MS / 10);
  if (problem) throw new Error(problem);
  await waitFrames(page, 1); // the controllers connect with the first frame
}

const inSession = (page: Page): Promise<boolean> => page.evaluate(() => !!(globalThis as unknown as PageXr).__tsXr.device.activeSession);

const setButton = (page: Page, hand: "left" | "right", button: string, value: number): Promise<void> =>
  page.evaluate(([h, b, v]: ["left" | "right", string, number]) => (globalThis as unknown as PageXr).__tsXr.device.controllers[h].updateButtonValue(b, v), [hand, button, value] as ["left" | "right", string, number]);

export async function runXrStep(page: Page, s: XrStep): Promise<void> {
  if (s.action === "enter") return enter(page, s.selector);
  if (!(await inSession(page))) throw new Error('the page is in no XR session: {"type":"xr","action":"enter"} starts one');
  if (s.action === "exit") return page.evaluate(() => (globalThis as unknown as PageXr).__tsXr.device.activeSession?.end());
  if (s.action === "move") {
    const at = await page.evaluate(
      ([part, position]: [string, Vec3 | undefined]) => {
        const { device } = (globalThis as unknown as PageXr).__tsXr;
        const p = (part === "head" ? device : device.controllers[part as "left" | "right"]).position;
        if (position) p.set(...position);
        return [p.x, p.y, p.z] as Vec3;
      },
      [s.part, s.position] as [string, Vec3 | undefined],
    );
    if (!s.look) return;
    return page.evaluate(
      ([part, q]: [string, [number, number, number, number]]) => {
        const { device } = (globalThis as unknown as PageXr).__tsXr;
        (part === "head" ? device : device.controllers[part as "left" | "right"]).quaternion.set(...q);
      },
      [s.part, facing(at, s.look)] as [string, [number, number, number, number]],
    );
  }
  const hand = s.hand ?? "right";
  const button = s.button ?? "trigger";
  await setButton(page, hand, button, 1);
  try {
    // buttons are read once per frame: a page slower than the step must still see it
    if (virtualDt(page) === undefined) await waitFrames(page, 1);
    await settle(page, pressMs(s));
  } finally {
    await setButton(page, hand, button, 0);
  }
}
