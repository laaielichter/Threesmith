import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { feel } from "../src/check/feel.js";
import { fingers, gamepadState } from "../src/check/input.js";
import { play } from "../src/check/play.js";
import { parsePlaySteps, stepLabel, type PlayStep } from "../src/check/steps.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();
/** A box that moves by swipe and by stick, grows by pinch and jumps by tap or A. */
const thumbs = () => gamePage(readFileSync(join(import.meta.dirname, "fixtures", "run", "thumbs.js"), "utf8"));
const SIZE = { width: 320, height: 240, wait: 200 };

describe("touch and gamepad steps", () => {
  it("reads them and names them in one line", () => {
    const steps = parsePlaySteps('[{"type":"tap","selector":"#go"},{"type":"tap","x":20,"y":30},{"type":"swipe","from":[10,20],"to":[90,20]},{"type":"pinch","x":50,"y":60,"from":80,"to":20,"ms":300},{"type":"gamepad","buttons":["A","RB"],"left":[1,0],"ms":500},{"type":"gamepad","right":[0,-1]}]');
    expect(steps.map(stepLabel)).toEqual(["tap #go", "tap 20,30", "swipe 10,20 -> 90,20 200ms", "pinch 50,60 80 -> 20 300ms", "gamepad A+RB left 1,0 500ms", "gamepad right 0,-1 100ms"]);
  });

  it.each<[unknown, RegExp]>([
    [{ type: "tap" }, /\(tap\): give a "selector" or "x" and "y"/],
    [{ type: "swipe", from: [1, 2] }, /"to" must be \[x, y\]/],
    [{ type: "swipe", from: [1, 2], to: [3, 4], ms: "fast" }, /"ms" must be a number/],
    [{ type: "gamepad" }, /give "buttons", "left" or "right"/],
    [{ type: "gamepad", buttons: "A" }, /must be a list/],
    [{ type: "gamepad", left: [2, 0] }, /"left" must be \[x, y\], each from -1 to 1/],
    [{ type: "gamepad", buttons: ["Strat"] }, /step 1 \(gamepad\): Unknown gamepad button: "Strat"\. Did you mean "Start"\? Buttons: A, B, X, Y, LB/],
    [{ type: "gamepad", buttons: ["a"] }, /Did you mean "A"\?/],
    [{ type: "gamepad", buttons: ["Cross"] }, /Did you mean "A"\?/],
    [{ type: "gamepad", buttons: ["DPad Up"] }, /Did you mean "Up"\?/],
    [{ type: "gamepad", buttons: ["Z"] }, /Unknown gamepad button: "Z"\. Buttons/],
  ])("refuses %j", (step, message) => {
    expect(() => parsePlaySteps([step])).toThrow(message);
  });

  it("knows where the fingers are and which buttons are down", () => {
    expect(fingers({ type: "swipe", from: [0, 10], to: [100, 30] }, 0.5)).toEqual([[50, 20]]);
    expect(fingers({ type: "pinch", x: 100, y: 50, from: 80, to: 40 }, 1)).toEqual([[80, 50], [120, 50]]);
    expect(gamepadState({ type: "gamepad", buttons: ["A", "Right"], right: [0, -1] })).toEqual({ buttons: [0, 15], axes: [0, 0, 0, -1] });
  });
});

describe.skipIf(!have)("touch and gamepad steps, in the page", () => {
  const STEPS: PlayStep[] = [
    { type: "swipe", from: [60, 120], to: [160, 120], ms: 200 },
    { type: "pinch", x: 160, y: 120, from: 50, to: 100 },
    { type: "tap", x: 160, y: 120 },
    { type: "gamepad", left: [-1, 0], ms: 500 },
    { type: "gamepad", buttons: ["RB", "Right"] },
  ];
  const WATCH = ["$('box').position.x", "$('box').scale.x", "seen"];

  // the same steps in real time, where frames come when they come, and on the paused clock
  it.each([{}, { seed: 1 }])("a swipe and a stick move the box, clock %j", async (clock) => {
    const r = await play({ target: thumbs(), ...SIZE, ...clock, steps: STEPS, watch: WATCH, expect: ["$('box').position.x > 0.9 @ step 1", "$('box').scale.x > 1.9 @ step 2", "$('box').position.y === 1 @ step 3", "$('box').position.x < 0.5 @ step 4"], screenshot: false });
    expect(r.issues).toEqual([]);
    expect(r.claims.every((c) => c.ok), JSON.stringify(r.claims)).toBe(true);
    expect(r.watch[2]!.end).toMatchObject({ touchAtLoad: true, touches: 2, clicks: 1, pads: 1, padsAtLoad: 0, held: [5, 15] });
  }, 60_000);

  it("gives the same values every time on the paused clock", async () => {
    const run = () => play({ target: thumbs(), ...SIZE, seed: 1, steps: STEPS, watch: WATCH, sampleMs: 16, screenshot: false });
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.watch.map((w) => w.series)).toEqual(b.watch.map((w) => w.series));
    // the fingers move with the frames, not all at once
    expect(a.watch[0]!.series.length).toBeGreaterThan(15);
  }, 60_000);

  it("a page without these steps gets neither a touch screen nor a gamepad", async () => {
    const r = await play({ target: thumbs(), ...SIZE, watch: ["seen.touchAtLoad", "navigator.getGamepads.toString().includes('native')"], screenshot: false });
    expect(r.watch.map((w) => w.end)).toEqual([false, true]);
  }, 60_000);

  it.each<[PlayStep]>([
    [{ type: "swipe", from: [60, 120], to: [160, 120] }],
    [{ type: "gamepad", left: [1, 0] }],
    [{ type: "gamepad", buttons: ["A"] }],
    [{ type: "tap", selector: "canvas" }],
    [{ type: "pinch", x: 160, y: 120, from: 50, to: 100 }],
  ])("feel measures %j", async (input) => {
    const r = await feel({ target: thumbs(), ...SIZE, input, watchMs: 400 });
    expect(r.issues).toEqual([]);
    expect(r.report?.noise).toBe(0);
    // a tap is a click once the finger is up again, after 100 ms
    expect(r.report?.responseMs).toBeLessThanOrEqual(input.type === "tap" ? 133 : 50);
    expect(r.report?.scene?.changed.map((c) => c.path)).toEqual(["Scene > box"]);
  }, 60_000);
});
