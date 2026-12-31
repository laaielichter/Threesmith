import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { check, parseSteps } from "../src/check/check.js";
import { play } from "../src/check/play.js";
import { parsePlaySteps, stepLabel, type PlayStep } from "../src/check/steps.js";
import { facing, type XrStep } from "../src/check/xr.js";
import { createServer } from "../src/mcp/server.js";
import { review } from "../src/review/review.js";
import { stopSession } from "../src/session/session.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();
const PAGE = { target: "examples/xr-button", root: ".", width: 320, height: 240, wait: 200 };
const ENTER: XrStep = { type: "xr", action: "enter" };
/** The right controller from below and beside the button, turned to it. */
const AIM: XrStep = { type: "xr", action: "move", part: "right", position: [0.4, 1, -0.3], look: [0, 1.4, -1.5] };
const PRESS: XrStep = { type: "xr", action: "press" };

/** The direction -z points to after the rotation. */
function ahead([x, y, z, w]: readonly number[]): number[] {
  return [-2 * (x! * z! + w! * y!), -2 * (y! * z! - w! * x!), -(1 - 2 * (x! * x! + y! * y!))];
}

describe("xr steps", () => {
  it("reads them and names them in one line", () => {
    const steps = [ENTER, { ...ENTER, selector: "#vr" }, AIM, { type: "xr", action: "move", part: "head", look: [0, 0, 1] }, PRESS, { ...PRESS, hand: "left", button: "squeeze", ms: 300 }, { type: "xr", action: "exit" }];
    expect(parsePlaySteps(steps).map(stepLabel)).toEqual(["xr enter", "xr enter #vr", "xr move right 0.4,1,-0.3 looking at 0,1.4,-1.5", "xr move head looking at 0,0,1", "xr press right trigger 100ms", "xr press left squeeze 300ms", "xr exit"]);
    expect(parseSteps(JSON.stringify(steps))).toEqual(steps);
  });

  it.each<[Record<string, unknown>, RegExp]>([
    [{ action: "start" }, /step 1 \(xr\): "action" must be "enter", "exit", "move" or "press"/],
    [{ action: "enter", selector: 3 }, /"selector" must be a string/],
    [{ action: "move", position: [0, 1, 0] }, /"part" must be "head", "left" or "right"/],
    [{ action: "move", part: "head" }, /give "position", "look" or both/],
    [{ action: "move", part: "head", position: [0, 1] }, /"position" must be \[x, y, z\] in metres/],
    [{ action: "move", part: "left", look: [0, "up", 0] }, /"look" must be \[x, y, z\]/],
    [{ action: "press", hand: "both" }, /"hand" must be "left" or "right"/],
    [{ action: "press", button: "A" }, /"button" must be "trigger" or "squeeze"/],
    [{ action: "press", ms: "long" }, /"ms" must be a number/],
  ])("play and check refuse %j", (step, message) => {
    expect(() => parsePlaySteps([{ type: "xr", ...step }])).toThrow(message);
    expect(() => parseSteps(JSON.stringify([{ type: "xr", ...step }]))).toThrow(message);
  });

  it.each<[[number, number, number]]>([[[0, 0, -1]], [[0, 0, 1]], [[1, 0, 0]], [[-2, 3, 1]], [[0.5, -1, -2]], [[0, 1, 0]], [[0, -1, 0]]])("turns to a point %j away", (d) => {
    const from: [number, number, number] = [1, 2, 3];
    const q = facing(from, [from[0] + d[0], from[1] + d[1], from[2] + d[2]]);
    const n = Math.hypot(...d);
    expect(Math.hypot(...q)).toBeCloseTo(1, 9);
    ahead(q).forEach((v, i) => expect(v).toBeCloseTo(d[i]! / n, 9));
    // not tilted: the x axis stays level
    expect(2 * (q[0] * q[1] + q[3] * q[2])).toBeCloseTo(0, 9);
  });

  it("cannot turn to the place it is at", () => {
    expect(() => facing([1, 2, 3], [1, 2, 3])).toThrow(/give a point away from it/);
  });

  it("says what to install when the emulator is missing", async () => {
    vi.resetModules();
    vi.doMock("iwer", () => {
      throw new Error("Cannot find package 'iwer'");
    });
    try {
      const fresh = await import("../src/check/play.js");
      await expect(fresh.play({ ...PAGE, steps: [ENTER] })).rejects.toThrow("An xr step needs the optional package iwer, which is not installed. Install it next to threesmith: npm install -D iwer");
    } finally {
      vi.doUnmock("iwer");
      vi.resetModules();
    }
  });

  it("the example has nothing to complain about", () => {
    expect(review({ path: "examples/xr-button" }).findings).toEqual([]);
  });
});

describe.skipIf(!have)("xr steps, in the page", () => {
  const STEPS: PlayStep[] = [
    ENTER,
    PRESS,
    { type: "xr", action: "move", part: "head", position: [0, 1.6, -0.6], look: [0, 1.4, -1.5] },
    AIM,
    PRESS,
    { type: "xr", action: "exit" },
  ];
  const WATCH = ["$('button').userData.presses", "renderer.xr.isPresenting", "camera.position"];

  it.each([{}, { seed: 1 }])("enters, moves and presses the button, clock %j", async (clock) => {
    const r = await play({
      ...PAGE, ...clock, steps: STEPS, watch: WATCH, screenshot: false,
      expect: ["renderer.xr.isPresenting === false @ step 0", "renderer.xr.isPresenting @ step 1", "$('button').userData.presses === 0 @ step 2", "Math.abs(camera.position.z + 0.6) < 0.01 @ step 3", "$('button').userData.presses === 1 @ step 5", "renderer.xr.isPresenting === false @ step 6"],
    });
    expect(r.issues).toEqual([]);
    expect(r.claims.filter((c) => !c.ok)).toEqual([]);
    expect(r.ok).toBe(true);
  }, 60_000);

  it("gives the same values every time on the paused clock", async () => {
    const run = () => play({ ...PAGE, seed: 1, steps: STEPS, watch: WATCH, sampleMs: 16, screenshot: false });
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.ok).toBe(true);
    expect(a.watch.map((w) => w.series)).toEqual(b.watch.map((w) => w.series));
  }, 60_000);

  it("a page without these steps gets no headset", async () => {
    const r = await play({ ...PAGE, watch: ["typeof IWER", "navigator.userAgent.includes('Quest')", "document.querySelector('#VRButton')?.textContent ?? 'none'"], screenshot: false });
    expect(r.watch.map((w) => w.end)).toEqual(["undefined", false, "VR NOT SUPPORTED"]);
  }, 60_000);

  it.each<[string, PlayStep[], RegExp]>([
    ["a step before the session", [PRESS], /step 1 \(xr press right trigger 100ms\) failed: the page is in no XR session/],
    ["a second session", [ENTER, ENTER], /step 2 \(xr enter\) failed: the page is in an XR session already/],
    ["a click that starts nothing", [{ ...ENTER, selector: "canvas" }], /failed: the click started no XR session/],
  ])("says what is wrong with %s", async (_name, steps, message) => {
    const r = await play({ ...PAGE, steps, screenshot: false });
    expect(r.issues.map((i) => i.message).join("\n")).toMatch(message);
  }, 60_000);

  it("check presses the button, and reports an error that only shows up in XR", async () => {
    const good = await check({ ...PAGE, steps: [ENTER, AIM, PRESS] });
    expect(good.issues).toEqual([]);
    const page = gamePage(`import * as THREE from 'three';
      const renderer = new THREE.WebGLRenderer(); renderer.xr.enabled = true; document.body.append(renderer.domElement);
      const go = Object.assign(document.createElement('button'), { id: 'go', textContent: 'Go', style: 'position:absolute;top:0;left:0' }); document.body.append(go);
      go.onclick = async () => renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] }));
      const scene = new THREE.Scene(); scene.background = new THREE.Color('teal'); scene.add(new THREE.AxesHelper());
      const camera = new THREE.PerspectiveCamera(); camera.position.z = 3;
      let hands = 2;
      renderer.setAnimationLoop(() => { renderer.render(scene, camera); if (renderer.xr.isPresenting && hands-- > 0) throw new Error('no hands in XR'); });`);
    const size = { target: page, width: 320, height: 240, wait: 200 };
    const [flat, bad] = await Promise.all([check(size), check({ ...size, steps: [{ ...ENTER, selector: "#go" }] })]);
    expect(flat.issues).toEqual([]);
    expect(bad.ok).toBe(false);
    expect(bad.issues.map((i) => i.message).join("\n")).toContain("no hands in XR");
  }, 60_000);

  it("the server takes them in three_check and three_play, and says why an open page cannot", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(b);
    const c = new Client({ name: "test", version: "0" });
    await c.connect(a);
    const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
      ((await c.callTool({ name, arguments: args })) as { content: { text?: string }[] }).content.map((p) => p.text ?? "").join("\n");
    const { wait, ...page } = PAGE;
    try {
      expect(await call("three_check", { ...page, wait, steps: [ENTER, AIM, PRESS], screenshot: false })).toContain("PASS");
      expect(await call("three_play", { ...page, wait, steps: [ENTER, AIM, PRESS], expect: ["$('button').userData.presses === 1"], screenshot: false })).toContain("PASS");
      expect(await call("three_check", { ...page, steps: [{ type: "xr", action: "move", part: "nose" }] })).toContain('step 1 (xr): "part" must be "head", "left" or "right"');
      await call("three_session", { op: "start", name: "xr-test", target: page.target, root: page.root, wait });
      expect(await call("three_page", { op: "steps", name: "xr-test", steps: [ENTER] })).toContain("xr steps work in three_play and three_check, not in a page that is open already");
    } finally {
      await stopSession("xr-test");
      await c.close();
    }
  }, 60_000);
});
