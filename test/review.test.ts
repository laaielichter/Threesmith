import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatMarkdown, formatText } from "../src/review/format.js";
import { gradeOf, penaltyOf, score } from "../src/review/review.js";
import { stripComments } from "../src/review/source.js";
import { ids, reviewFiles } from "./helpers.js";
import { CASES } from "./rules.cases.js";
import { RULES } from "../src/review/rules.js";

const modern = readFileSync("test/fixtures/modern.js", "utf8");
const legacy = readFileSync("test/fixtures/legacy.js", "utf8");

describe("review", () => {
  it("does not read the word import in other code as a three import (it broke the whole review)", () => {
    const code = "// how to import (x) => {}\nconst re = /^import (?:type )?{(string>) ?? {}).filter(([k]) => k)}/;\nconst hint = `import { ${a} }`;\nexport const s = \"} from 'three'\";\nimport { Mesh } from 'three';\nimport { WebGPURenderer } from 'three/webgpu';\n";
    expect(() => reviewFiles({ "a.ts": code })).not.toThrow();
  });

  it("passes modern code cleanly", () => {
    const r = reviewFiles({ "main.js": modern });
    expect(r.findings.map((f) => `${f.rule}:${f.line}`)).toEqual([]);
    expect(r.score).toBe(100);
    expect(r.grade).toBe("A+");
  });

  it("catches outdated and broken code", () => {
    const r = reviewFiles({ "main.js": legacy });
    const got = new Set(ids(r));
    for (const id of [
      "output-encoding",
      "texture-encoding",
      "buffer-geometry-alias",
      "geometry-class",
      "three-math",
      "camera-near-zero",
      "shadows-not-enabled",
      "pixel-ratio-uncapped",
      "alloc-in-loop",
      "create-heavy-in-loop",
      "traverse-in-loop",
      "apply-matrix",
      "addons-path",
      "unknown-symbol",
      "no-resize-handling",
      "animation-loop",
    ]) {
      expect(got, `missing ${id}`).toContain(id);
    }
    expect(r.score!).toBeLessThan(60);
    expect(r.counts.error).toBeGreaterThan(3);
  });

  it("reports renderer.outputEncoding = sRGBEncoding once, not also as a texture encoding", () => {
    const r = reviewFiles({ "a.js": "import * as THREE from 'three';\nrenderer.outputEncoding = THREE.sRGBEncoding;\ntex.encoding = THREE.sRGBEncoding;\n" });
    expect(r.findings.filter((f) => f.line === 2).map((f) => f.rule)).toEqual(["output-encoding"]);
    expect(r.findings.filter((f) => f.line === 3).map((f) => f.rule)).toEqual(["texture-encoding"]);
  });

  it("explains unknown symbols with a suggestion and the right import path", () => {
    const r = reviewFiles({ "main.js": legacy });
    const msgs = r.findings.filter((f) => f.rule === "unknown-symbol").map((f) => f.message + (f.fix ?? ""));
    expect(msgs.join("\n")).toContain("WebGLRenderer");
    expect(msgs.join("\n")).toContain("three/addons/controls/OrbitControls.js");
    expect(msgs.join("\n")).toContain("three/webgpu");
  });

  it("knows a typo'd addon path does not exist", () => {
    const r = reviewFiles({ "a.js": "import * as THREE from 'three';\nimport { X } from 'three/addons/controls/NoSuchControls.js';\nnew THREE.Scene();\n" });
    expect(ids(r)).toContain("unknown-symbol");
  });

  it("gates rules by the pinned version", () => {
    const src = "import * as THREE from 'three';\nconst r = new THREE.WebGLRenderer();\nr.outputEncoding = THREE.sRGBEncoding;\n";
    const pinned = reviewFiles({ "a.js": src });
    expect(pinned.findings.find((f) => f.rule === "output-encoding")?.severity).toBe("error");
  });

  it("ignores comments", () => {
    const r = reviewFiles({ "a.js": "import * as THREE from 'three';\n// renderer.outputEncoding = THREE.sRGBEncoding\n/* new THREE.Geometry() */\nnew THREE.Scene();\n" });
    expect(ids(r)).not.toContain("output-encoding");
    expect(ids(r)).not.toContain("geometry-class");
  });

  it("flags code in html script tags and unpinned CDN", () => {
    const html = `<script type="importmap">{"imports":{"three":"https://unpkg.com/three/build/three.module.js"}}</script>\n<script type="module">import * as THREE from 'three'; const s = new THREE.Scene();</script>`;
    expect(ids(reviewFiles({ "index.html": html }))).toContain("cdn-unpinned");
  });

  it("does not run on projects without three", () => {
    const r = reviewFiles({ "a.js": "console.log(1)" });
    expect(r.score).toBeNull();
    expect(formatText(r)).toContain("No three.js code");
  });

  it("disables rules", () => {
    const r = reviewFiles({ "main.js": legacy }, { disable: ["apply-matrix"] });
    expect(ids(r)).not.toContain("apply-matrix");
  });

  it("flags mismatched @types/three", () => {
    const r = reviewFiles({ "package.json": JSON.stringify({ dependencies: { three: "^0.187.0", "@types/three": "^0.170.0" } }), "a.js": modern });
    expect(ids(r)).toContain("types-mismatch");
  });

  it("reports a single number on the set line with a fix for the affected transform", () => {
    const code = "import * as THREE from 'three';\nconst mesh = new THREE.Mesh();\nmesh.scale\n  .set(-0.5);\nmesh.position.set(1);\n";
    const hits = reviewFiles({ "a.js": code }).findings.filter((f) => f.rule === "scale-set-one-number");
    expect(hits.map((f) => f.line)).toEqual([4, 5]);
    expect(hits[0]!.fix).toContain("scale.setScalar( -0.5 )");
    expect(hits[1]!.fix).toContain("position.set( 1, 0, 0 )");
  });

  it("flags small literals and unconverted Math.PI only in the PerspectiveCamera field of view", () => {
    const lines = [
      "import { PerspectiveCamera, MathUtils } from 'three';",
      "new PerspectiveCamera(1.2, aspect);",
      "new PerspectiveCamera(Math.min(angle, Math.PI / 2), aspect);",
      "new PerspectiveCamera(4, Math.PI, 0.1, 100);",
      "new PerspectiveCamera(angle * 180 / Math.PI, aspect);",
      "new PerspectiveCamera(MathUtils.radToDeg(Math.PI / 3), aspect);",
      "new PerspectiveCamera(2 * zoom, aspect);",
      "new PerspectiveCamera();",
    ];
    const r = reviewFiles({ "a.js": lines.join("\n") });
    const hits = r.findings.filter((f) => f.rule === "camera-fov-radians");
    expect(hits.map((f) => f.line)).toEqual([2, 3]);
    expect(hits[0]!.message).toContain("degrees");
    expect(hits[0]!.fix).toContain("radToDeg");
  });

  it("reports degrees passed to rotateX/Y/Z on objects and geometries", () => {
    const T = "import * as THREE from 'three';\n";
    const lines = [
      "plane.rotateX(-90);",
      "cube.rotateY(180);",
      "plane.geometry.rotateZ(-270);",
      "mesh.rotateX( 45 );",
    ];
    const r = reviewFiles({ "a.js": `${T}${lines.join("\n")}\n` });
    const hits = r.findings.filter((f) => f.rule === "rotation-degrees");
    expect(hits.map((f) => f.line)).toEqual([2, 3, 4, 5]);
    for (let i = 0; i < lines.length; i++) {
      const d = [90, 180, 270, 45][i]!;
      expect(hits[i]!.message).toContain(`${d} here`);
      expect(hits[i]!.fix).toContain(`THREE.MathUtils.degToRad( ${d} )`);
    }
  });

  it("keeps rotate methods quiet when the argument is radians, an expression or a near miss", () => {
    const T = "import * as THREE from 'three';\n";
    const quiet = [
      "mesh.rotateX(Math.PI / 2);",
      "mesh.rotateX(-Math.PI / 2);",
      "mesh.rotateY(0.5);",
      "mesh.rotateY(delta * 2);",
      "mesh.rotateZ(angle);",
      "mesh.rotateX(90.5);",
      "mesh.rotateX(0.90);",
      "mesh.rotateY(1800);",
      "mesh.rotateX(THREE.MathUtils.degToRad(90));",
    ].join("\n");
    expect(ids(reviewFiles({ "a.js": `${T}${quiet}\n` }))).not.toContain("rotation-degrees");
  });

  it("reports a multiline array argument on the lookAt call line", () => {
    const code = "import * as THREE from 'three';\nconst camera = new THREE.PerspectiveCamera();\ncamera.lookAt(\n  [1, 2, 3],\n);\n";
    expect(reviewFiles({ "a.js": code }).findings).toMatchObject([{ rule: "lookat-array", line: 3 }]);
  });

  it("resize-no-renderer-size stays quiet for a helper setSize, a composer, R3F and a camera-only helper", () => {
    const T = "import * as THREE from 'three';\nconst renderer = new THREE.WebGLRenderer();\n";
    const cam = "const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\n";
    const cases: [string, string][] = [
      ["helper", `${T}${cam}function resize() { renderer.setSize(window.innerWidth, window.innerHeight); }\nwindow.addEventListener("resize", () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); resize(); });\n`],
      ["composer", `${T}${cam}let composer;\nwindow.onresize = () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); composer.setSize(innerWidth, innerHeight); };\n`],
      ["r3f", "import { Canvas } from '@react-three/fiber';\nimport * as THREE from 'three';\nconst camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\nwindow.addEventListener(\"resize\", () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });\n"],
      ["camera-only", "import * as THREE from 'three';\nexport function watch(camera: THREE.PerspectiveCamera) {\n  window.addEventListener(\"resize\", () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });\n}\n"],
    ];
    for (const [name, src] of cases) expect(ids(reviewFiles({ "a.js": src })), name).not.toContain("resize-no-renderer-size");
  });

  it("formats text and markdown", () => {
    const r = reviewFiles({ "main.js": legacy });
    expect(formatText(r)).toContain("/100");
    expect(formatMarkdown(r)).toContain("### Threesmith review");
  });
});

describe("rules: each fires and has a quiet twin", () => {
  for (const c of CASES) {
    it(c.id, () => {
      expect(ids(reviewFiles(c.fire)), "fires").toContain(c.id);
      expect(ids(reviewFiles(c.quiet)), "stays quiet").not.toContain(c.id);
    });
  }
  it("every case names a real rule, ids are unique", () => {
    const known = new Set(RULES.map((r) => r.id));
    expect(known.size).toBe(RULES.length);
    for (const c of CASES) expect(known, c.id).toContain(c.id);
  });
});

describe("position-set-vector", () => {
  it("points to the set call and suggests copying the actual argument", () => {
    const src = [
      "import * as THREE from 'three';",
      "const target = new THREE.Vector3(1, 2, 3);",
      "const offset = target.clone();",
      "mesh.position.set(target);",
      "mesh.position",
      "  .set(offset);",
      "mesh.position.set(other.position);",
      "mesh.position.set(parent.child.scale);",
    ].join("\n");
    const hits = reviewFiles({ "main.js": src }).findings;
    expect(hits.map((f) => f.line)).toEqual([4, 6, 7, 8]);
    expect(hits.map((f) => f.fix)).toEqual(["target", "offset", "other.position", "parent.child.scale"].map((arg) => `.position.copy(${arg});`));
  });

  it("ignores scalars, spreads, unrelated calls and examples in text", () => {
    const src = [
      "import * as THREE from 'three';",
      "let value = new THREE.Vector3();",
      "mesh.scale.set(value);",
      "mesh.position.set(value, 0, 0);",
      "mesh.position.set(...other.position);",
      "mesh.position.set(other.position.x);",
      "const x = value.clone().x;",
      "mesh.position.set(x);",
      "const size = new THREE.Vector3().length();",
      "mesh.position.set(size);",
      "mesh.position.set(unknown);",
      "value = 1;",
      "mesh.position.set(value);",
      "// mesh.position.set(other.position);",
      "const example = 'mesh.position.set(other.scale)';",
    ].join("\n");
    expect(ids(reviewFiles({ "main.js": src }))).not.toContain("position-set-vector");
  });
});

describe("missing-target-arg chained calls", () => {
  const head = "import * as THREE from 'three';\nconst mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());\n";
  const hits = (body: string) => reviewFiles({ "main.js": head + body }).findings.filter((f) => f.rule === "missing-target-arg");

  it("reports the chained call on its own line, so disable-line covers it", () => {
    const chain = "const size = new THREE.Box3()\n  .setFromObject(mesh)\n  .getSize();\n";
    expect(hits(chain).map((f) => f.line)).toEqual([5]);
    expect(hits("const size = new THREE.Box3()\n  .setFromObject(mesh)\n  .getSize(); // threesmith-disable-line\n")).toEqual([]);
  });
});

describe("shader-uniform-assign right-hand sides", () => {
  const head = "import * as THREE from 'three';\nconst clock = new THREE.Clock();\nconst mouse = { x: 0, y: 0 };\nconst shared = { value: 0 };\nconst m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uMouse: { value: new THREE.Vector2() }, uColor: { value: new THREE.Color(0xff0000) }, uTex: new THREE.Uniform(null), uPlain: { value: 1 } } });\n";
  const hits = (body: string) => reviewFiles({ "main.js": head + body }).findings.filter((f) => f.rule === "shader-uniform-assign");

  it("reports a variable, a member read, a hex number and an object that is not a uniform", () => {
    const found = hits("function tick(t) {\n  m.uniforms.uTime = t;\n  m.uniforms.uTime = clock.elapsedTime;\n  m.uniforms.uMouse = mouse;\n  m.uniforms.uColor = 0xff0000;\n  m.uniforms['uTime'] = t * 0.001;\n}\n");
    expect(found.map((f) => f.line)).toEqual([7, 8, 9, 10, 11]);
    expect(found[1]?.fix).toBe("material.uniforms.uTime.value = clock.elapsedTime;");
  });

  it("stays quiet for uniform objects, undeclared names and correct writes", () => {
    const body = [
      "const copy = shared;",
      "function tick(t, other) {",
      "  m.uniforms.uTime = { value: t };",
      "  m.uniforms.uTime = new THREE.Uniform(t);",
      "  m.uniforms.uTime = shared;",
      "  m.uniforms.uTime = copy;",
      "  m.uniforms.uTime = other.uniforms.uTime;",
      "  m.uniforms.uTex = other.uTex;",
      "  m.uniforms.uTime = THREE.UniformsUtils.clone(base);",
      "  m.uniforms.uTime.value = t;",
      "  m.uniforms.uUnknown = t;",
      "}",
    ].join("\n");
    expect(hits(body)).toEqual([]);
  });
});

describe("color-components-255", () => {
  const hits = (src: string, file = "main.js") => reviewFiles({ [file]: src }).findings.filter((f) => f.rule === "color-components-255");

  it("suggests working-space and CSS alternatives at the constructor's line", () => {
    const [hit] = hits("import { Color as Tint } from 'three/webgpu';\n// palette\nnew Tint(\n  255, /* green */ 128, 0,\n);");
    expect(hit).toMatchObject({ file: "main.js", line: 3, category: "color", severity: "warn" });
    expect(hit?.message).toContain("0 to 1");
    expect(hit?.message).toContain("may be intentional for HDR");
    expect(hit?.fix).toContain("working-space bytes use new Tint( 255 / 255, 128 / 255, 0 )");
    expect(hit?.fix).toContain("CSS sRGB bytes use new Tint( 'rgb(255, 128, 0)' )");
  });

  it("recognizes named, namespace and global constructors and locally constructed receivers", () => {
    const found = hits([
      "import { Color } from 'three';",
      "import * as T from 'three/webgpu';",
      "const tint = new Color(2, 1, 1);",
      "new T.Color(2, 1, 1);",
      "new THREE.Color(2, 1, 1);",
      "tint.setRGB(2, 1, 1);",
      "new T.Color().setRGB(2, 1, 1);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([3, 4, 5, 6, 7]);
    expect(found[4]?.fix).toContain("new T.Color().setStyle( 'rgb(2, 1, 1)' )");
    expect(hits("new THREE.Color(2, 1, 1);")).toHaveLength(1);
  });

  it("uses the original setter receiver, setStyle and decimal CSS bytes", () => {
    const found = hits([
      "import * as T from 'three';",
      "function paint(color) { color.setRGB(4, 2, 1); }",
      "const mesh = new T.Mesh();",
      "mesh.material.color.setRGB(0xff, 1_28, +0);",
      "const tint = new T.Color();",
      "tint.setRGB(2e1, 0b10, 0o7);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([2, 4, 6]);
    expect(found[0]?.fix).toContain("color.setStyle( 'rgb(4, 2, 1)' )");
    expect(found[1]?.fix).toContain("mesh.material.color.setRGB( 255 / 255, 128 / 255, 0 )");
    expect(found[1]?.fix).toContain("mesh.material.color.setStyle( 'rgb(255, 128, 0)' )");
    expect(found[2]?.fix).toContain("tint.setStyle( 'rgb(20, 2, 7)' )");
  });

  it("warns on finite above-one HDR values without inventing a CSS byte triple", () => {
    const found = hits("new THREE.Color(2.5, .25, -1);\nnew THREE.Color(256, 0, 1);");
    expect(found).toHaveLength(2);
    for (const f of found) {
      expect(f.severity).toBe("warn");
      expect(f.fix).toContain("HDR");
      expect(f.fix).not.toMatch(/rgb\(|\/ 255/);
    }
  });

  it("stays quiet for in-range, CSS, hex, dynamic, non-finite and other signatures", () => {
    expect(hits([
      "import { Color } from 'three';",
      "const color = new Color(1, .5, 0);",
      "new Color(1, 1, 1); color.setRGB(0.2, 0.2, 0.2);",
      "new Color(0xff8800); new Color('orange'); new Color(255);",
      "color.setStyle('rgb(255, 128, 0)');",
      "new Color(r, g, b); color.setRGB(r / 255, g / 255, b / 255);",
      "new Color(2 + 2, 1, 1); new Color(1e400, 2, 1); new Color(4n, 2, 1);",
      "new Color(2, 0, 0, space); color.setRGB(2, 0, 0, space);",
      "color.setHSL(240, 1, 1); color.setScalar(255);",
    ].join("\n"))).toEqual([]);
  });

  it("resolves inner shadows without hiding a genuine call in an outer scope", () => {
    const found = hits([
      "import { Color as Tint } from 'three';",
      "const tint = new Tint();",
      "function use(THREE) { new THREE.Color(255, 0, 0); }",
      "const inner = Tint => new Tint(255, 0, 0);",
      "{ class Tint {} new Tint(255, 0, 0); }",
      "function paint(tint) { tint.setRGB(255, 0, 0); }",
      "const local = { setRGB() {} };",
      "{ const color = local; color.setRGB(255, 0, 0); }",
      "new THREE.Color(255, 0, 0);",
      "new Tint(255, 0, 0);",
      "tint.setRGB(255, 0, 0);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([9, 10, 11]);
    expect(hits("{ const THREE = graphics; new THREE.Color(2, 0, 0); }\nnew THREE.Color(2, 0, 0);").map((f) => f.line)).toEqual([2]);
    const localVar = "import * as T from 'three';\nfunction other() { if (ok) { var T = graphics; } new T.Color(2, 0, 0); }\nnew T.Color(2, 0, 0);";
    expect(hits(localVar).map((f) => f.line)).toEqual([3]);
  });

  it("skips foreign imports, reassigned colors and arbitrary setRGB methods", () => {
    expect(hits([
      "import * as THREE from './graphics'; import { Color, color } from './palette';",
      "import { Color as Real } from 'three';",
      "new THREE.Color(255, 0, 0); new Color(255, 0, 0); color.setRGB(255, 0, 0);",
      "let tint = new Real(); tint = other; tint.setRGB(255, 0, 0);",
      "function paint(x) { x.setRGB(255, 0, 0); x.foo.color.setRGB(255, 0, 0); }",
      "const mesh = new THREE.Mesh(); mesh.material.color.setRGB(255, 0, 0);",
      "const unused = new Real();",
    ].join("\n"))).toEqual([]);
    expect(hits("import type { Color } from 'three';\nnew Color(255, 0, 0);", "main.ts")).toEqual([]);
    expect(hits("import { type Color } from 'three';\nfunction paint(color) { color.setRGB(2, 1, 1); }", "main.ts")).toEqual([]);
  });

  it("ignores calls and pretend imports in comments, strings and multiline template text", () => {
    const found = hits([
      "import { Scene } from 'three';",
      "// new THREE.Color(255, 0, 0);",
      "/* color.setRGB(255, 0, 0); */",
      "\"import { Color } from 'three';\";",
      "new Color(255, 0, 0);",
      "'color.setRGB(255, 0, 0)';",
      "`template",
      "new THREE.Color(255, 0, 0)`;",
      "new THREE.Color(2, 0, 0);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([9]);
  });

  it("checks explicitly typed parameters against their imports", () => {
    const found = hits([
      "import * as T from 'three'; import { Color as Tint } from 'three';",
      "import { Color, Mesh } from './graphics';",
      "function paint(c: T.Color) { c.setRGB(4, 2, 1); }",
      "function paintTint(t: Tint) { t.setRGB(4, 2, 1); }",
      "function paintMesh(m: T.Mesh) { m.material.color.setRGB(4, 2, 1); }",
      "function foreign(color: Color, mesh: Mesh) { color.setRGB(4, 2, 1); mesh.material.color.setRGB(4, 2, 1); }",
    ].join("\n"), "main.ts");
    expect(found.map((f) => f.line)).toEqual([3, 4, 5]);
  });

  it("keeps embedded script offsets in the containing HTML file", () => {
    const found = hits([
      "<p>new THREE.Color(255, 0, 0)</p>",
      "<!-- <script>new THREE.Color(255, 0, 0);</script> -->",
      "<script type='text/plain'>new THREE.Color(255, 0, 0);</script>",
      "<script>",
      "new THREE.Color(255, 0, 0);",
      "</script>",
    ].join("\n"), "index.html");
    expect(found.map((f) => f.line)).toEqual([5]);
  });

  it("recognizes color on local materials and the material of a LineSegments object", () => {
    const found = hits([
      "import { MeshBasicMaterial as Mat, LineSegments } from 'three';",
      "const material = new Mat();",
      "material.color.setRGB(255, 128, 0);",
      "const edges = new LineSegments(geometry, material);",
      "edges.material.color.setRGB(9, 2, 1);",
      "const other = getMaterial();",
      "other.color.setRGB(9, 2, 1);",
      "import { LineSegments as Foreign } from './graphics';",
      "const foreign = new Foreign();",
      "foreign.material.color.setRGB(9, 2, 1);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([3, 5]);
    expect(found[0]?.fix).toContain("material.color.setStyle(");
    expect(found[1]?.fix).toContain("edges.material.color.setStyle(");
  });

  it("resolves literal CommonJS bindings and distinguishes a local require function", () => {
    const found = hits([
      "const T = require('three');",
      "const { Color: Tint } = require('three/webgpu');",
      "new T.Color(255, 128, 0);",
      "new Tint(255, 128, 0);",
      "function use(require) { const C = require('three'); new C.Color(255, 0, 0); }",
      "const THREE = require('./graphics');",
      "new THREE.Color(255, 0, 0);",
    ].join("\n"), "main.cjs");
    expect(found.map((f) => f.line)).toEqual([3, 4]);
    expect(reviewFiles({ "main.cjs": "\"const T = require('three');\";" }).threeFiles).toBe(0);
  });

  it("scopes for-of bindings to the loop and keeps the imported Color outside", () => {
    const found = hits([
      "import { Color } from 'three';",
      "new Color(2, 0, 0);",
      "for (const Color of constructors) { new Color(2, 0, 0); }",
      "for (let Color of constructors) new Color(2, 0, 0);",
      "new Color(2, 0, 0);",
    ].join("\n"));
    expect(found.map((f) => f.line)).toEqual([2, 5]);
  });

  it("ignores regexp delimiters and still finds a subsequent constructor", () => {
    const src = "import { Color } from 'three';\nconst bracket = /\\(/;\nconst both = /[()]/; new Color(2, 0, 0);";
    expect(hits(src).map((f) => f.line)).toEqual([3]);
  });

  it("skips JSX display text while checking JavaScript in expression containers", () => {
    const src = [
      "import { Color } from 'three';",
      "const badge = <><span style={{ color: 'red' }}>new Color(2, 0, 0)</span>",
      "It's {new Color(2, 0, 0)}",
      "new Color(2, 0, 0)",
      "{show ? <i>new Color(2, 0, 0)</i> : null}",
      "<b>{new Color(2, 0, 0)}</b></>;",
      "new Color(2, 0, 0);",
    ].join("\n");
    for (const file of ["main.jsx", "main.tsx"]) expect(hits(src, file).map((f) => f.line)).toEqual([3, 6, 7]);
  });

  it("keeps quotes inside regex literals separate from strings and following code", () => {
    const src = [
      "import { Color } from 'three';",
      "const quoted = /[\"']/; new Color(2, 0, 0);",
      "const label = 're = /new Color(2, 0, 0)/';",
      "const again = /[\"']/; // new Color(3, 0, 0)",
      "/* a comment across lines",
      "new Color(3, 0, 0); */",
      "new Color(2, 0, 0);",
    ].join("\n");
    expect(hits(src).map((f) => f.line)).toEqual([2, 7]);
  });

  it("limits a named class expression's shadow to the class", () => {
    const src = [
      "import { Color } from 'three';",
      "const Custom = class Color { make() { return new Color(255, 0, 0); } };",
      "new Color(255, 0, 0);",
    ].join("\n");
    expect(hits(src).map((f) => f.line)).toEqual([3]);
  });

  it("only reviews script elements outside quoted markup attributes", () => {
    const src = [
      '<section title="> <script>new THREE.Color(255, 0, 0);</script>">preview</section>',
      "<aside title='multiline",
      "<script>new THREE.Color(255, 0, 0);</script>'></aside>",
      "<script data-label=' type=module' type='text/plain'>new THREE.Color(255, 0, 0);</script>",
      "<script data-label='> type=plain'>new THREE.Color(255, 0, 0);</script>",
    ].join("\n");
    expect(hits(src, "index.html").map((f) => f.line)).toEqual([5]);
  });

  it("accepts three.js CDN module URLs and rejects similarly named modules", () => {
    for (const spec of [
      "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js",
      "https://unpkg.com/three@0.187.0/build/three.module.min.js",
    ]) {
      expect(hits(`<script type="module">\nimport { Color as C } from '${spec}';\nnew C(9, 2, 1);\n</script>`, "index.html").map((f) => f.line)).toEqual([3]);
    }
    const remote = "import { Color as C } from 'https://esm.sh/three@0.187.0'; new C(9, 2, 1);";
    expect(reviewFiles({ "main.js": remote })).toMatchObject({ threeFiles: 0, score: null, findings: [] });
    expect(hits("import * as THREE from 'https://unpkg.com/three-other/build/three.module.js';\nnew THREE.Color(9, 2, 1);")).toEqual([]);
  });

  it("uses type-only imports for annotated receivers and respects generic type shadows", () => {
    const found = hits([
      "import type { Color as Tint } from 'three';",
      "function paint(c: Tint) { c.setRGB(255, 128, 0); }",
      "function generic<Tint>(c: Tint) { c.setRGB(255, 128, 0); }",
      "const arrow = <Tint,>(c: Tint) => c.setRGB(255, 128, 0);",
      "class Palette<Tint> { paint(c: Tint) { c.setRGB(255, 128, 0); } }",
      "new Tint(255, 128, 0);",
      "const annotated: Tint = getTint();",
      "annotated.setRGB(255, 128, 0);",
    ].join("\n"), "main.ts");
    expect(found.map((f) => f.line)).toEqual([2, 8]);
  });

  it("handles a decorator and preserves a grouped new receiver in both examples", () => {
    const found = hits("import { Color } from 'three';\n@decorated\nclass Scene {}\n(new Color).setRGB(255, 128, 0);", "main.ts");
    expect(found.map((f) => f.line)).toEqual([4]);
    expect(found[0]?.fix).toContain("(new Color).setRGB( 255 / 255, 128 / 255, 0 )");
    expect(found[0]?.fix).toContain("(new Color).setStyle( 'rgb(255, 128, 0)' )");
  });

  it("skips raw textarea text and framework template bindings while reviewing scripts", () => {
    const html = "<textarea><script>new THREE.Color(255, 0, 0)</script></textarea>\n<script>new THREE.Color(255, 0, 0)</script>";
    expect(hits(html, "index.html").map((f) => f.line)).toEqual([2]);
    const component = '<template><div :color="new THREE.Color(255, 0, 0)" /></template>\n<script setup>\nnew THREE.Color(255, 0, 0);\n</script>';
    expect(hits(component, "Scene.vue").map((f) => f.line)).toEqual([3]);
    expect(hits("import { Color } from 'three';\nconst label = `value: ${new Color(255, 0, 0)}`;")).toEqual([]);
  });

  it("leaves reassigned parameters, secondary declarations and regex source quiet", () => {
    expect(hits([
      "import * as T from 'three';",
      "function paint(color) { color = another(); color.setRGB(255, 0, 0); }",
      "const first = 1, color = another(); color.setRGB(255, 0, 0);",
      "const pattern = /new T.Color(255, 128, 0)/;",
      "{ const x = 1, T = graphics; new T.Color(255, 0, 0); }",
    ].join("\n"))).toEqual([]);
  });

  it("position-item-size scopes custom shader exceptions and still reports standard meshes in mixed projects", () => {
    const crossFile = reviewFiles({
      "bad.js": [
        "import * as THREE from 'three';",
        "const bad = new THREE.BufferGeometry();",
        "bad.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 2));",
        "new THREE.Mesh(bad, new THREE.MeshStandardMaterial());",
      ].join("\n"),
      "quad.js": [
        "import * as THREE from 'three';",
        "const quad = new THREE.BufferGeometry();",
        "quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 2));",
        "new THREE.Mesh(quad, new THREE.RawShaderMaterial({ vertexShader: 'attribute vec2 position; void main() { gl_Position = vec4(position, 0.0, 1.0); }' }));",
      ].join("\n"),
    });
    const crossHits = crossFile.findings.filter((f) => f.rule === "position-item-size");
    expect(crossHits.map((f) => `${f.file}:${f.line}`)).toEqual(["bad.js:3"]);

    const sameFile = reviewFiles({
      "mixed.js": [
        "import * as THREE from 'three';",
        "const bad = new THREE.BufferGeometry();",
        "bad.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 2));",
        "const stdMat = new THREE.MeshStandardMaterial();",
        "new THREE.Mesh(bad, stdMat);",
        "const quad = new THREE.BufferGeometry();",
        "quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 2));",
        "const quadMat = new THREE.RawShaderMaterial({ vertexShader: 'attribute vec2 position; void main() { gl_Position = vec4(position, 0.0, 1.0); }' });",
        "new THREE.Mesh(quad, quadMat);",
      ].join("\n"),
    });
    const sameHits = sameFile.findings.filter((f) => f.rule === "position-item-size");
    expect(sameHits.map((f) => `${f.file}:${f.line}`)).toEqual(["mixed.js:3"]);
  });
});

describe("scoring", () => {
  it("is monotonic and bounded", () => {
    expect(penaltyOf("error", 1)).toBeLessThan(penaltyOf("error", 3));
    expect(penaltyOf("error", 50)).toBe(penaltyOf("error", 5));
    expect(score([]).total).toBe(100);
    expect(gradeOf(100)).toBe("A+");
    expect(gradeOf(40)).toBe("F");
  });
  it("strips comments but keeps offsets", () => {
    const s = "a // x\nb /* y\nz */ c";
    expect(stripComments(s)).toHaveLength(s.length);
    expect(stripComments(s)).not.toContain("x");
  });
});

describe("no false alarms on three's own addons", () => {
  it("finds no unknown symbols across examples/jsm", async () => {
    const { review } = await import("../src/review/review.js");
    const r = review({ path: "node_modules/three/examples/jsm" });
    expect(r.threeFiles).toBeGreaterThan(100);
    expect(r.findings.filter((f) => f.rule === "unknown-symbol")).toEqual([]);
    expect(r.findings.filter((f) => f.rule === "lookat-array")).toEqual([]);
    expect(r.findings.filter((f) => f.rule === "color-components-255")).toEqual([]);
    expect(r.findings.filter((f) => f.rule === "scale-set-one-number")).toEqual([]);
    expect(r.findings.filter((f) => f.rule === "position-set-vector")).toEqual([]);
    expect(r.findings.filter((f) => f.rule === "camera-fov-radians")).toEqual([]);
  });
});

describe("html scripts", () => {
  it("reads a module script whose end tag has other capitals or a space", () => {
    const r = reviewFiles({ "index.html": `<script type="module">import * as THREE from 'three';</SCRIPT >` });
    expect(ids(r)).toContain("importmap-missing");
  });
});
