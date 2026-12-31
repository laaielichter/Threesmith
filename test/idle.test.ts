import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { formatIdle, hiddenIssue, idle, idleIssue, type IdleRaw } from "../src/check/idle.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();

const raw = (o: Partial<IdleRaw> = {}): IdleRaw => ({ contexts: ["webgl2"], ticks: 180, frames: 180, repeated: 179, draws: 360, changedPixels: 0, totalPixels: 480_000, hidden: { timers: 0, frames: 0 }, ...o });

describe("idle: when a page that stands still gets the finding", () => {
  it("names the measured numbers and what to do", () => {
    const issue = idleIssue(raw(), 3);
    expect(issue).toMatchObject({ kind: "idle-drawing", severity: "warn" });
    expect(issue!.message).toContain("180 frames drawn in 3 s, 0 pixels changed");
    expect(issue!.message).toContain("Draw on demand");
  });

  it("stays quiet when one pixel changed, when nothing was drawn, and for a frame now and then", () => {
    expect(idleIssue(raw({ changedPixels: 1 }), 3)).toBeUndefined();
    expect(idleIssue(raw({ frames: 0, repeated: 0, draws: 0 }), 3)).toBeUndefined();
    expect(idleIssue(raw({ frames: 1, repeated: 0 }), 0.5)).toBeUndefined();
    expect(idleIssue(raw({ frames: 3, repeated: 2 }), 3)).toBeUndefined();
  });

  it("counts a loop that a slow renderer holds under two frames a second, and a timer that redraws", () => {
    expect(idleIssue(raw({ ticks: 4, frames: 4, repeated: 3 }), 3)).toBeDefined();
    expect(idleIssue(raw({ frames: 30, repeated: 29 }), 3)).toBeDefined();
  });
});

describe("idle: when a hidden page gets the finding", () => {
  const hidden = (timers: number, frames: number, seconds = 3) => hiddenIssue(raw({ hidden: { timers, frames } }), seconds);

  it("names the measured numbers and what to do", () => {
    const issue = hidden(180, 90);
    expect(issue).toMatchObject({ kind: "hidden-work", severity: "warn" });
    expect(issue!.message).toContain("180 timer callbacks ran and 90 frames were drawn in 3 s while the page was hidden");
    expect(issue!.message).toContain("The hidden tab is simulated: its timers ran at full speed");
    expect(issue!.message).toContain("visibilitychange");
  });

  it("says in the output too that the hidden tab is simulated", () => {
    const r = { ...raw(), ok: true, url: "http://127.0.0.1/", seconds: 3, measured: true, issues: [] };
    expect(formatIdle(r)).toContain("Hidden for 3 s (simulated, timers at full speed): 0 timer callback(s) ran, 0 frame(s) drawn");
  });

  it("counts timers that do not draw, and drawing without a timer", () => {
    expect(hidden(6, 0)).toBeDefined();
    expect(hidden(0, 3)).toBeDefined();
  });

  it("stays quiet for a timer that was waiting, a slow one, and a last picture", () => {
    expect(hidden(0, 0)).toBeUndefined();
    expect(hidden(2, 1, 0.5)).toBeUndefined();
    expect(hidden(3, 2)).toBeUndefined();
  });
});

const page = (loop: string): string =>
  gamePage(`import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer(); renderer.setSize(200, 150); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100); camera.position.z = 5;
const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial()); box.rotation.set(0.4, 0.6, 0); scene.add(box);
const draw = () => renderer.render(scene, camera);
${loop}`);

const run = (loop: string, o: Partial<Parameters<typeof idle>[0]> = {}) => idle({ target: page(loop), wait: 300, warmupMs: 200, seconds: 1.5, ...o });

describe.skipIf(!have)("idle (needs Chromium)", () => {
  it("finds a still page that keeps drawing", async () => {
    const r = await run("renderer.setAnimationLoop(draw);");
    const text = formatIdle(r);
    expect(r, text).toMatchObject({ ok: true, measured: true, changedPixels: 0, totalPixels: 200 * 150 });
    expect(r.frames, text).toBeGreaterThan(5);
    expect(r.repeated).toBe(r.frames - 1);
    expect(r.issues.map((i) => i.kind)).toEqual(["idle-drawing"]); // the loop stops while the page is hidden
    expect(r.hidden, text).toEqual({ timers: 0, frames: 0 });
    expect(text).toContain("DRAWS WHILE NOTHING CHANGES");
    expect(text).toContain(`${r.frames} frames drawn in 1.5 s, 0 pixels changed`);
  }, 60_000);

  it("gives none to a page that draws on demand", async () => {
    const r = await run("draw();");
    expect(r).toMatchObject({ ok: true, frames: 0, draws: 0, issues: [] });
    expect(formatIdle(r)).toContain("Nothing was drawn: the page draws on demand.");
  }, 60_000);

  it("gives none to a page that moves, a short movement in a still loop included", async () => {
    const spin = await run("renderer.setAnimationLoop(() => { box.rotation.y += 0.05; draw(); });");
    expect(spin.issues, formatIdle(spin)).toEqual([]);
    expect(spin.changedPixels).toBeGreaterThan(100);
    // out and back again within a few frames: the first and the last picture are the same
    const blink = await run("let n = 0; renderer.setAnimationLoop(() => { box.position.x = n++ % 40 === 39 ? 1 : 0; draw(); });", { seed: 1 });
    expect(blink.issues, formatIdle(blink)).toEqual([]);
    expect(blink.changedPixels).toBeGreaterThan(100);
    expect(blink.repeated).toBeGreaterThan(blink.frames / 2);
  }, 60_000);

  it("takes several render() calls of one frame as one picture, and sees a loop on a timer", async () => {
    // two passes in callbacks of their own: only the second one stays on the screen
    const passes = await run("const other = new THREE.Scene(); other.background = new THREE.Color(0xff0000); const loop = () => { requestAnimationFrame(loop); renderer.render(other, camera); }; const last = () => { requestAnimationFrame(last); draw(); }; loop(); last();");
    expect(passes.issues.map((i) => i.kind), formatIdle(passes)).toEqual(["idle-drawing"]);
    const timer = await run("setInterval(draw, 100);");
    expect(timer.issues.map((i) => i.kind), formatIdle(timer)).toEqual(["idle-drawing", "hidden-work"]);
    expect(timer.hidden.frames, formatIdle(timer)).toBeGreaterThan(2);
  }, 60_000);

  it("finds timers that go on in a hidden page, with a paused clock too", async () => {
    // the timer starts long before the page is hidden, and only the loop draws
    const game = "setInterval(() => { box.rotation.y += 0.05; }, 50); renderer.setAnimationLoop(draw);";
    for (const o of [{}, { seed: 1 }]) {
      const r = await run(game, o);
      const text = formatIdle(r);
      expect(r.issues.map((i) => i.kind), text).toEqual(["hidden-work"]);
      expect(r.hidden.timers, text).toBeGreaterThan(5);
      expect(r.hidden.frames, text).toBe(0);
      expect(text).toContain("WORKS WHILE HIDDEN");
    }
  }, 60_000);

  it("gives none to a page that stops its timers when it is hidden", async () => {
    const r = await run("let t = setInterval(() => { box.rotation.y += 0.05; draw(); }, 50); document.addEventListener('visibilitychange', () => { if (document.hidden && document.visibilityState === 'hidden') clearInterval(t); });");
    expect(r.issues, formatIdle(r)).toEqual([]);
    expect(r.frames).toBeGreaterThan(5);
    expect(r.hidden).toEqual({ timers: 0, frames: 0 });
  }, 60_000);

  it("says so when a step fails, and measures nothing", async () => {
    const r = await run("renderer.setAnimationLoop(draw);", { steps: [{ type: "eval", js: "throw new Error('no such level')" }] });
    expect(r).toMatchObject({ ok: false, measured: false, frames: 0 });
    expect(formatIdle(r)).toContain("[step-failed]");
  }, 60_000);
});
