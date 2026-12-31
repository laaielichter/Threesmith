import { cpSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { createServer } from "../src/mcp/server.js";
import { codeFor, formatSave, planSave, tuneRead, tuneReset, tuneSet, tweaksOf, type Tweak } from "../src/tune/tune.js";
import { evalIn, pageOp, startSession, stopSession } from "../src/session/session.js";
import { project, THREE_DIR } from "./helpers.js";

const have = !!findChromium();

const MAIN = `import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer();
renderer.setSize(320, 240);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#000000');
const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100);
camera.position.set(0, 0, 5);
const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.name = 'sun';
scene.add(sun);
const lamp = new THREE.PointLight(0xffaa00, 2);
lamp.name = 'lamp';
lamp.intensity = 3;
scene.add(lamp);
const mat = new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.5 });
const crate = new THREE.Mesh(new THREE.BoxGeometry(), mat);
crate.name = 'crate';
crate.position.set(0, 1, 0);
scene.add(crate);
const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5), new THREE.MeshStandardMaterial({ color: 0x00ff00 }));
ball.name = 'ball';
scene.add(ball);
renderer.setAnimationLoop(() => renderer.render(scene, camera));
`;

const tw = (object: string, prop: string, kind: Tweak["kind"], value: unknown, original: unknown = null): Tweak => ({ object, prop, kind, value, original });

describe("tune: back to the source", () => {
  it("writes values in the style of the code", () => {
    expect(codeFor({ kind: "color", value: "#ff8800" }, "0xffffff")).toBe("0xff8800");
    expect(codeFor({ kind: "color", value: "#ff8800" }, "'#000000'")).toBe("'#ff8800'");
    expect(codeFor({ kind: "vector", value: [1, 2.123456, 0] })).toBe("1, 2.1235, 0");
    expect(codeFor({ kind: "number", value: 0.30000000004 })).toBe("0.3");
  });

  it("finds each place a value is set: constructor, assignment, set(), material option, or a new line", () => {
    const dir = project({ "package.json": "{}", "main.js": MAIN });
    const plan = planSave(dir, [
      tw("sun", "intensity", "number", 2.5),
      tw("sun", "color", "color", "#ffeedd"),
      tw("lamp", "intensity", "number", 4),
      tw("camera", "fov", "number", 45),
      tw("crate", "position", "vector", [1, 2, 3]),
      tw("crate", "material.roughness", "number", 0.2),
      tw("crate", "material.metalness", "number", 0.8),
      tw("ball", "material.color", "color", "#0000ff"),
      tw("ball", "material.roughness", "number", 0.9),
      tw("scene", "background", "color", "#112233"),
      tw("renderer", "toneMappingExposure", "number", 1.4),
      tw("ghost", "visible", "boolean", false),
    ]);
    const hows = Object.fromEntries(plan.edits.map((e) => [`${e.tweak.object}.${e.tweak.prop}`, e.how]));
    expect(hows).toEqual({
      "sun.intensity": "constructor",
      "sun.color": "constructor",
      "lamp.intensity": "assignment",
      "camera.fov": "constructor",
      "crate.position": "setter",
      "crate.material.roughness": "option",
      "crate.material.metalness": "option",
      "ball.material.color": "option",
      "ball.material.roughness": "option",
      "scene.background": "assignment",
      "renderer.toneMappingExposure": "insert",
    });
    expect(plan.missing.map((m) => m.tweak.object)).toEqual(["ghost"]);
    const code = plan.files[0]!.data;
    expect(code).toContain("new THREE.DirectionalLight(0xffeedd, 2.5)");
    expect(code).toContain("lamp.intensity = 4;");
    expect(code).toContain("new THREE.PointLight(0xffaa00, 2)");
    expect(code).toContain("new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 100)");
    expect(code).toContain("crate.position.set(1, 2, 3)");
    expect(code).toContain("{ metalness: 0.8, color: 0xff0000, roughness: 0.2 }");
    expect(code).toContain("new THREE.MeshStandardMaterial({ roughness: 0.9, color: 0x0000ff })");
    expect(code).toContain("new THREE.Color('#112233')");
    expect(code).toContain("const renderer = new THREE.WebGLRenderer();\nrenderer.toneMappingExposure = 1.4;\nrenderer.setSize");
    const text = formatSave(plan, undefined);
    expect(text).toContain("main.js:9 constructor: 1 → 2.5  (sun.intensity)");
    expect(text).toContain('not saved: ghost.visible: the code never names an object "ghost"');
    expect(text).toContain("Dry run");
  });
});

describe("tune: values the code does not set as a plain value", () => {
  const plan = (code: string, ...tweaks: Tweak[]) => {
    const p = planSave(project({ "package.json": "{}", "main.js": `const lamp = new THREE.PointLight(0xffffff, 1);\nlamp.name = 'lamp';\n${code}\n` }), tweaks);
    return { code: p.files[0]?.data.split("\n").slice(2).join("\n").trim(), missing: p.missing.map((m) => m.why) };
  };
  const moved = tw("lamp", "position", "vector", [2.4, 3, 0.8], [2, 3, 1]);

  it.each([
    ["lamp.position.set(Math.cos(a) * 2, 3, 1);", "main.js:3 calculates it (Math.cos(a) * 2, 3, 1)"],
    ["lamp.position.set(x, 3, z);", "main.js:3 calculates it"],
    ["lamp.position.copy(start);", "main.js:3 sets it another way (lamp.position.copy(start);)"],
    ["lamp.position.x = base + 1;\nlamp.position.z = 1;", "main.js:3 calculates it (base + 1)"],
    ["lamp.position.set(2, 3, 0);\nlamp.position.z = side;", "main.js:4 calculates it (side)"],
  ])("reports %s and leaves it", (code, why) => {
    const r = plan(code, moved);
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toContain(why);
    expect(r.code).toBeUndefined();
  });

  it.each([
    ["lamp.position.set(2, height(), 1);", "lamp.position.set(2.4, height(), 0.8);"],
    ["lamp.position.set( 2, /* up */ 3, 1 );", "lamp.position.set( 2.4, /* up */ 3, 0.8 );"],
    ["lamp.position.x = 2;\nlamp.position.y = up;\nlamp.position.z = 1;", "lamp.position.x = 2.4;\nlamp.position.y = up;\nlamp.position.z = 0.8;"],
    ["lamp.position.set(0, 3, 1);\nlamp.position.x = 2;", "lamp.position.set(0, 3, 0.8);\nlamp.position.x = 2.4;"],
    ["lamp.position.set(0, 0, 0);\nlamp.position.set(2, 3, 1);", "lamp.position.set(0, 0, 0);\nlamp.position.set(2.4, 3, 0.8);"],
  ])("changes only the numbers that are different in %s", (code, want) => {
    expect(plan(code, moved)).toEqual({ code: want, missing: [] });
  });

  it("finds the value the page started with, not the page's own panel that sets it too", () => {
    const panel = "gui.add(p, 'x').onChange((v) => { lamp.position.x = v; });\ngui.add(p, 'power').onChange((v) => { lamp.intensity = v; });";
    const p = planSave(project({ "package.json": "{}", "main.js": `const lamp = new THREE.PointLight(0xffffff, 1);\nlamp.name = 'lamp';\nlamp.position.set(2, 3, 1);\n${panel}\n` }), [moved, tw("lamp", "intensity", "number", 4, 1)]);
    expect(p.missing).toEqual([]);
    expect(p.files[0]!.data).toBe(`const lamp = new THREE.PointLight(0xffffff, 4);\nlamp.name = 'lamp';\nlamp.position.set(2.4, 3, 0.8);\n${panel}\n`);
  });

  it("reports a material option that is a variable, and a turn that lookAt makes", () => {
    const r = plan("const m = new THREE.MeshBasicMaterial({ color, opacity: 0.5 });\nconst box = new THREE.Mesh(g, m);\nbox.name = 'box';\nbox.lookAt(0, 0, 0);", tw("box", "material.color", "color", "#00ff00", "#ff0000"), tw("box", "rotation", "vector", [0, 1, 0], [0, 0, 0]));
    expect(r.missing).toEqual([expect.stringContaining("main.js:3 calculates it (color)"), expect.stringContaining("main.js:6 sets it another way (box.lookAt(0, 0, 0);)")]);
  });
});

function page(code = MAIN): string {
  const dir = project({
    "package.json": "{}",
    "index.html": `<!doctype html><html><body style="margin:0"><script type="importmap">{"imports":{"three":"./three/three.module.js"}}</script><script type="module" src="./main.js"></script></body></html>`,
    "main.js": code,
  });
  mkdirSync(join(dir, "three"), { recursive: true });
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(THREE_DIR, join(dir, "node_modules", "three"), "dir");
  cpSync(join(THREE_DIR, "build", "three.module.js"), join(dir, "three", "three.module.js"));
  cpSync(join(THREE_DIR, "build", "three.core.js"), join(dir, "three", "three.core.js"));
  return dir;
}

describe.skipIf(!have)("tune in the page (needs Chromium)", () => {
  it("changes values live and refuses what it cannot set", async () => {
    await startSession({ target: page(), wait: 500 }, "tune-a");
    try {
      const r = await tuneSet("tune-a", "sun", "intensity", 3);
      expect([r.before, r.after]).toEqual([1, 3]);
      const c = await tuneSet("tune-a", "crate", "material.color", "#00ff00");
      expect(c.kind).toBe("color");
      expect([c.before, c.after]).toEqual(["#ff0000", "#00ff00"]);
      const p = await tuneSet("tune-a", "camera", "fov", 40);
      expect(p.after).toBe(40);
      await tuneSet("tune-a", "sun", "intensity", 4);
      expect(tweaksOf("tune-a").map((t) => [t.object, t.prop, t.original, t.value])).toEqual([
        ["sun", "intensity", 1, 4],
        ["crate", "material.color", "#ff0000", "#00ff00"],
        ["camera", "fov", 60, 40],
      ]);
      await expect(tuneSet("tune-a", "nobody", "visible", false)).rejects.toThrow(/no object named "nobody"/);
      await expect(tuneSet("tune-a", "crate", "position", 3)).rejects.toThrow(/is a vector/);
    } finally {
      await stopSession("tune-a");
    }
  }, 90_000);

  it("saves the tweaks into the code through MCP, undoably", async () => {
    const dir = page();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ root: dir }).connect(b);
    const c = new Client({ name: "t", version: "0" });
    await c.connect(a);
    const txt = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);
    await c.callTool({ name: "three_session", arguments: { op: "start", target: ".", name: "tune-b", wait: 500 } });
    try {
      expect(txt(await c.callTool({ name: "three_tune", arguments: { op: "set", name: "tune-b", object: "sun", prop: "intensity", value: 2.5 } }))).toContain("sun.intensity: 1 → 2.5");
      expect(txt(await c.callTool({ name: "three_tune", arguments: { op: "save", name: "tune-b" } }))).toContain("Dry run");
      expect(readFileSync(join(dir, "main.js"), "utf8")).toContain("DirectionalLight(0xffffff, 1)");
      expect(txt(await c.callTool({ name: "three_tune", arguments: { op: "save", name: "tune-b", write: true } }))).toMatch(/journal entry #\d+/);
      expect(readFileSync(join(dir, "main.js"), "utf8")).toContain("DirectionalLight(0xffffff, 2.5)");
      expect(txt(await c.callTool({ name: "three_tune", arguments: { op: "list", name: "tune-b" } }))).toContain("No tweaks");
      await c.callTool({ name: "three_undo", arguments: {} });
      expect(readFileSync(join(dir, "main.js"), "utf8")).toContain("DirectionalLight(0xffffff, 1)");
    } finally {
      await stopSession("tune-b");
    }
  }, 90_000);

  it("reads what was changed in the page by hand and saves it, undoably", async () => {
    const dir = page(`${MAIN}lamp.position.set(2, 3, 1);
const orbit = 3;
ball.position.set(orbit * 1, 0, 0);
const wheel = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
wheel.name = 'wheel';
scene.add(wheel, new THREE.Group());
setInterval(() => { wheel.rotation.z += 0.1; }, 10);
`);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ root: dir }).connect(b);
    const c = new Client({ name: "t", version: "0" });
    await c.connect(a);
    const tune = async (args: Record<string, unknown>) => ((await c.callTool({ name: "three_tune", arguments: { name: "tune-c", ...args } })) as { content: { text: string }[] }).content[0]!.text;
    const code = () => readFileSync(join(dir, "main.js"), "utf8");
    const before = code();
    await c.callTool({ name: "three_session", arguments: { op: "start", target: ".", name: "tune-c", wait: 500 } });
    try {
      expect(await tune({ op: "read" })).toContain("No value was changed by hand");
      await evalIn("tune-c", `(() => {
        const { $, scene } = window.__threesmith;
        $('lamp').position.x = 2.4;
        $('lamp').position.z = 0.8;
        $('crate').material.color.set('#00ff00');
        $('sun').intensity = 2.5;
        $('ball').position.x = 5;
        scene.children[scene.children.length - 1].position.y = 1;
      })()`);
      const read = await tune({ op: "read" });
      expect(read).toContain("4 value(s) changed");
      expect(read).toContain("main.js:25 setter: 2, 3, 1 → 2.4, 3, 0.8  (lamp.position)");
      expect(read).toContain("main.js:16 option: 0xff0000 → 0x00ff00  (crate.material.color)");
      expect(read).toContain("main.js:9 constructor: 1 → 2.5  (sun.intensity)");
      expect(read).toContain("not saved: ball.position: main.js:27 calculates it (orbit * 1, 0, 0)");
      expect(read).toContain("not saved: Group.position [0, 0, 0] → [0, 1, 0]: it has no name");
      expect(read).toContain("changes by itself: wheel.rotation");
      expect(code()).toBe(before);

      expect(await tune({ op: "save", write: true })).toMatch(/journal entry #\d+/);
      expect(code()).toBe(before.replace("set(2, 3, 1)", "set(2.4, 3, 0.8)").replace("0xff0000", "0x00ff00").replace("(0xffffff, 1)", "(0xffffff, 2.5)"));
      expect(await tune({ op: "read" })).toContain("No value was changed by hand");
      await c.callTool({ name: "three_undo", arguments: {} });
      expect(code()).toBe(before);
    } finally {
      await stopSession("tune-c");
    }
  }, 90_000);

  it("sees a lamp a person drags with TransformControls, and not the handles", async () => {
    const dir = page(`import { TransformControls } from './three/TransformControls.js';
${MAIN}lamp.position.set(0, 0, 1);
const handles = new TransformControls(camera, renderer.domElement);
handles.attach(lamp);
scene.add(handles.getHelper());
`);
    cpSync(join(THREE_DIR, "examples", "jsm", "controls", "TransformControls.js"), join(dir, "three", "TransformControls.js"));
    await startSession({ target: dir, wait: 500 }, "tune-e");
    try {
      // the middle of the handles moves the lamp in the plane of the picture
      expect((await pageOp({ op: "steps", steps: [{ type: "drag", from: [160, 120], to: [200, 120] }] }, "tune-e")).ok).toBe(true);
      const r = await tuneRead("tune-e");
      expect(r.tweaks.map((t) => `${t.object}.${t.prop}`)).toEqual(["lamp.position"]);
      const [x, y, z] = r.tweaks[0]!.value as number[];
      expect(x).toBeGreaterThan(0.5);
      expect([y, z]).toEqual([0, 1]);
      expect([r.moving, r.unclear]).toEqual([[], []]);
      const plan = planSave(dir, r.tweaks);
      expect(plan.edits.map((e) => [e.from, e.to])).toEqual([["0, 0, 1", `${x}, 0, 1`]]);
    } finally {
      await stopSession("tune-e");
    }
  }, 90_000);

  it("reads again after a change was taken back, limits to one object, and resets", async () => {
    await startSession({ target: page(), wait: 500 }, "tune-d");
    try {
      const js = (code: string) => evalIn("tune-d", `(() => { const $ = (n) => window.__threesmith.$(n); ${code} })()`);
      const names = async (object?: string) => (await tuneRead("tune-d", object)).tweaks.map((t) => `${t.object}.${t.prop}`);
      await js("$('sun').intensity = 2; $('lamp').position.x = 1;");
      expect(await names("lamp")).toEqual(["lamp.position"]);
      expect(await names()).toEqual(["sun.intensity", "lamp.position"]);
      await js("$('sun').intensity = 1;");
      await tuneSet("tune-d", "lamp", "position.y", 4);
      expect(await names()).toEqual(["lamp.position"]);
      expect(tweaksOf("tune-d").map((t) => [t.prop, t.original, t.value])).toEqual([["position", [0, 0, 0], [1, 4, 0]]]);
      expect(await tuneReset("tune-d")).toBe(1);
      expect(await names()).toEqual([]);

      // two objects of one name: which line made the changed one is not known
      await js("const o = $('crate').clone(); o.name = 'lamp'; $('crate').parent.add(o);");
      expect((await tuneRead("tune-d")).added).toBe(1);
      await js("$('lamp').intensity = 9;");
      expect((await tuneRead("tune-d")).unclear.map((u) => u.why)).toEqual(["2 objects have this name"]);
    } finally {
      await stopSession("tune-d");
    }
  }, 90_000);
});
