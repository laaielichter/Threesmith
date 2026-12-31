import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ci } from "../src/ci.js";
import { writeFiles } from "../src/project/journal.js";
import { project, THREE_DIR } from "./helpers.js";

describe("ci receipt", () => {
  it("passes clean code and fails broken code", async () => {
    const good = await ci({ path: project({ "a.js": readFileSync("test/fixtures/modern.js", "utf8") }), three: THREE_DIR, minScore: 90 });
    expect(good.ok).toBe(true);
    expect(good.markdown).toContain("✅ pass");
    const bad = await ci({ path: project({ "a.js": readFileSync("test/fixtures/legacy.js", "utf8") }), three: THREE_DIR, minScore: 90 });
    expect(bad.ok).toBe(false);
    expect(bad.reasons.join(" ")).toContain("below the minimum");
    expect(bad.markdown).toContain("❌ fail");
  });

  it("rejects an invalid failOn or minScore before reviewing", async () => {
    const dir = project({});
    await expect(ci({ path: dir, failOn: "warning" as never })).rejects.toThrow('--fail-on must be error, warn, info or none (got "warning")');
    await expect(ci({ path: dir, minScore: Number("abc") })).rejects.toThrow('--min-score must be a number from 0 to 100 (got "NaN")');
    await expect(ci({ path: dir, minScore: 101 })).rejects.toThrow('--min-score must be a number from 0 to 100 (got "101")');
  });
});

describe.skipIf(!existsSync("dist/cli.js"))("built cli", () => {
  it("keeps CommonJS-only projects outside graded review and dry-run fixes", () => {
    const renderer = "const renderer = new T.WebGLRenderer(); renderer.outputEncoding = T.sRGBEncoding;";
    const custom = "const custom = { applyMatrix(x) { return x; } }; custom.applyMatrix(1);";
    const call = "const T = require('three'); new T.Color(255, 0, 0);";
    for (const src of ["const T = require('three'); " + renderer, call, "function demo(require) { " + call + custom + " }"]) {
      const dir = project({ "main.cjs": src });
      const run = (cmd: string, format: string) => execFileSync(process.execPath, ["dist/cli.js", cmd, dir, format], { encoding: "utf8" });
      expect(run("review", "--compact").trimEnd()).toBe("No three.js code found in " + dir + " (1 files scanned).");
      expect(JSON.parse(run("review", "--json"))).toMatchObject({ threeFiles: 0, score: null, grade: null, categories: [], findings: [] });
      expect(JSON.parse(run("fix", "--json"))).toMatchObject({ total: 0, written: false, files: [] });
      expect(readFileSync(join(dir, "main.cjs"), "utf8")).toBe(src);
    }
    const dir = project({ "main.js": "import * as T from 'three'; " + renderer });
    const result = JSON.parse(execFileSync(process.execPath, ["dist/cli.js", "review", dir, "--json"], { encoding: "utf8" }));
    expect(result.threeFiles).toBe(1);
    expect(result.findings).toContainEqual(expect.objectContaining({ rule: "output-encoding" }));
  }, 30_000);

  it("model build refuses an --out that is not .glb before writing anything (#52)", () => {
    const dir = project({});
    for (const name of ["x.txt", "x.gltf", "x", "x.GLB"]) {
      const file = join(dir, name);
      const bad = spawnSync("node", ["dist/cli.js", "model", "build", "car", "-o", file]);
      expect(bad.status, name).toBe(2);
      expect(bad.stderr.toString(), name).toContain("threesmith: --out must end in .glb");
      expect(bad.stderr.toString(), name).toContain(name);
      expect(existsSync(file), name).toBe(false);
    }
    const good = join(dir, "car.glb");
    const ok = spawnSync("node", ["dist/cli.js", "model", "build", "car", "-o", good]);
    expect(ok.status).toBe(0);
    expect(readFileSync(good).subarray(0, 4).toString("latin1")).toBe("glTF");
  }, 60_000);

  it("model kinds filters by word and suggests when none match (#210)", () => {
    const all = spawnSync("node", ["dist/cli.js", "model", "kinds"]);
    expect(all.status).toBe(0);
    expect(all.stdout.toString()).toContain("house:");
    const tree = spawnSync("node", ["dist/cli.js", "model", "kinds", "tree"]);
    expect(tree.status).toBe(0);
    expect(tree.stdout.toString()).toMatch(/tree: /);
    expect(tree.stdout.toString()).not.toContain("house:");
    const none = spawnSync("node", ["dist/cli.js", "model", "kinds", "saleboat"]);
    expect(none.status).toBe(1);
    expect(none.stdout.toString()).toMatch(/No kind matches "saleboat".*Did you mean .*sailboat/);
  }, 30_000);

  it("prints version and exit codes", () => {
    expect(execFileSync("node", ["dist/cli.js", "--version"]).toString().trim()).toMatch(/^\d+\.\d+\.\d+/);
    const dir = project({ "a.js": "import * as THREE from 'three';\nnew THREE.Geometry();\n" });
    const r = spawnSync("node", ["dist/cli.js", "review", dir, "--three", THREE_DIR, "--fail-on", "error"]);
    expect(r.status).toBe(1);
    expect(r.stdout.toString()).toContain("geometry-class");
    const miss = spawnSync("node", ["dist/cli.js", "api", "Nope", "--three", THREE_DIR]);
    expect(miss.status).toBe(1);

    const badDisable = spawnSync("node", ["dist/cli.js", "review", dir, "--three", THREE_DIR, "--disable", "output-encodin"]);
    expect(badDisable.status).toBe(2);
    expect(badDisable.stderr.toString()).toContain('unknown rule "output-encodin" in --disable (did you mean output-encoding?)');

    const badFix = spawnSync("node", ["dist/cli.js", "fix", dir, "--only", "output-encodin"]);
    expect(badFix.status).toBe(2);
    expect(badFix.stderr.toString()).toContain('unknown rule "output-encodin" in --only (did you mean output-encoding?)');

    const disabled = spawnSync("node", ["dist/cli.js", "review", dir, "--three", THREE_DIR, "--disable", "geometry-class"]);
    expect(disabled.status).toBe(0);
    expect(disabled.stdout.toString()).not.toContain("geometry-class");

    // doctor and undo take the folder as an argument too, like review and scan
    const pos = spawnSync("node", ["dist/cli.js", "doctor", "examples/agent-mistakes", "--no-env"]).stdout.toString();
    expect(pos).toMatch(/^Threesmith doctor: \d+ error/);
    expect(spawnSync("node", ["dist/cli.js", "doctor", "--path", "examples/agent-mistakes", "--no-env"]).stdout.toString()).toBe(pos);
    expect(spawnSync("node", ["dist/cli.js", "undo", dir, "--list"]).stdout.toString()).toContain("No Threesmith writes");

    const badLimit = spawnSync("node", ["dist/cli.js", "search", "Vector3", "--three", THREE_DIR, "--limit", "abc"]);
    expect(badLimit.status).toBe(2);
    expect(badLimit.stderr.toString()).toContain('threesmith: --limit must be a whole number of 1 or more (got "abc")');

    const zeroLimit = spawnSync("node", ["dist/cli.js", "search", "Vector3", "--three", THREE_DIR, "--limit", "0"]);
    expect(zeroLimit.status).toBe(2);
    expect(zeroLimit.stderr.toString()).toContain('threesmith: --limit must be a whole number of 1 or more (got "0")');

    const negLimit = spawnSync("node", ["dist/cli.js", "search", "Vector3", "--three", THREE_DIR, "--limit", "-3"]);
    expect(negLimit.status).toBe(2);
    expect(negLimit.stderr.toString()).toContain('threesmith: --limit must be a whole number of 1 or more (got "-3")');

    const goodLimit = spawnSync("node", ["dist/cli.js", "search", "Vector3", "--three", THREE_DIR, "--limit", "1"]);
    expect(goodLimit.status).toBe(0);
    expect(goodLimit.stdout.toString()).toContain("Vector3");

    for (const value of ["abc", "0", "-3", "1.5"]) {
      const badReviewLimit = spawnSync("node", ["dist/cli.js", "review", dir, "--three", THREE_DIR, "--limit", value]);
      expect(badReviewLimit.status).toBe(2);
      expect(badReviewLimit.stderr.toString()).toContain(`threesmith: --limit must be a whole number of 1 or more (got "${value}")`);

      const badAssetsLimit = spawnSync("node", ["dist/cli.js", "assets", dir, "--limit", value]);
      expect(badAssetsLimit.status).toBe(2);
      expect(badAssetsLimit.stderr.toString()).toContain(`threesmith: --limit must be a whole number of 1 or more (got "${value}")`);
    }

    const goodReviewLimit = spawnSync("node", ["dist/cli.js", "review", dir, "--three", THREE_DIR, "--limit", "1"]);
    expect(goodReviewLimit.status).toBe(0);
    expect(goodReviewLimit.stdout.toString()).toContain("geometry-class");

    const goodAssetsLimit = spawnSync("node", ["dist/cli.js", "assets", dir, "--limit", "1"]);
    expect(goodAssetsLimit.status).toBe(0);
  });

  it("rejects a bad --budget of perf, leaks and device with exit code 2 before a browser starts", () => {
    const dir = project({ "a.js": "import * as THREE from 'three';\n" });
    const cycle = '{"type":"wait","ms":50}';
    const perfKeys = "frameMs, calls, triangles, textures, geometries, programs, firstFrameMs, longTaskMs, blockingMs, shaderMs, loadKb, scriptKb, modelKb, textureKb, requests";
    const leakKeys = "geometries, textures, programs, objects, scenes, undisposed, heapKb";
    const cases: Array<[string[], string]> = [
      [["perf", dir, "--budget", "framems=1"], `--budget: unknown key "framems" (${perfKeys}); did you mean frameMs?`],
      [["perf", dir, "--budget", "calls=1,bogus=2"], `--budget: unknown key "bogus" (${perfKeys})`],
      [["perf", dir, "--budget", "textureMb=1"], `--budget: unknown key "textureMb" (${perfKeys})`],
      [["perf", dir, "--budget", "frameMs=abc,calls=0"], '--budget: "frameMs" must be a number of 0 or more (got "abc")'],
      [["perf", dir, "--budget", "calls=-1"], '--budget: "calls" must be a number of 0 or more (got "-1")'],
      [["perf", dir, "--budget", "calls"], '--budget: "calls" must be a number of 0 or more (got "")'],
      [["perf", dir, "--budget", "calls="], '--budget: "calls" must be a number of 0 or more (got "")'],
      [["perf", dir, "--budget", "calls=Infinity"], '--budget: "calls" must be a number of 0 or more (got "Infinity")'],
      [["leaks", dir, "--cycle", cycle, "--budget", "geometrys=0"], `--budget: unknown key "geometrys" (${leakKeys}); did you mean geometries?`],
      [["leaks", dir, "--cycle", cycle, "--budget", "calls=1"], `--budget: unknown key "calls" (${leakKeys})`],
      [["leaks", dir, "--cycle", cycle, "--budget", "heapKb=abc"], '--budget: "heapKb" must be a number of 0 or more (got "abc")'],
      [["leaks", dir, "--cycle", cycle, "--budget", "textures"], '--budget: "textures" must be a number of 0 or more (got "")'],
      [["device", dir, "--budget", "textureMB=8"], '--budget: unknown key "textureMB" (frameMs, textureMb); did you mean textureMb?'],
      [["device", dir, "--budget", "frameMs=-5"], '--budget: "frameMs" must be a number of 0 or more (got "-5")'],
    ];
    for (const [args, message] of cases) {
      const r = spawnSync("node", ["dist/cli.js", ...args], { timeout: 20_000 });
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr.toString(), args.join(" ")).toContain(`threesmith: ${message}`);
    }
  });

  it("rejects perf --seconds and leaks --cycles outside their range with exit code 2 before a browser starts", () => {
    const dir = project({ "a.js": "import * as THREE from 'three';\n" });
    const cycle = '{"type":"wait","ms":50}';
    const cases: Array<[string[], string]> = [
      ...["abc", "0", "0.4", "121", "-1", "", "Infinity"].map((v): [string[], string] => [["perf", dir, "--seconds", v, "--no-save"], `--seconds must be a number from 0.5 to 120 (got "${v}")`]),
      ...["abc", "0", "1", "1.5", "201", "-3", ""].map((v): [string[], string] => [["leaks", dir, "--cycle", cycle, "--cycles", v], `--cycles must be a whole number from 2 to 200 (got "${v}")`]),
    ];
    for (const [args, message] of cases) {
      const r = spawnSync("node", ["dist/cli.js", ...args], { timeout: 20_000 });
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr.toString(), args.join(" ")).toContain(`threesmith: ${message}`);
    }

    // the ranges are named in the help text, and the defaults stay
    const perfHelp = spawnSync("node", ["dist/cli.js", "perf", "--help"]).stdout.toString().replace(/\s+/g, " ");
    expect(perfHelp).toContain('--seconds <n> how long to measure, 0.5 to 120 (default: "5")');
    const leaksHelp = spawnSync("node", ["dist/cli.js", "leaks", "--help"]).stdout.toString().replace(/\s+/g, " ");
    expect(leaksHelp).toContain('--cycles <n> how many cycles, 2 to 200 (default: "5")');
  });

  it("rejects invalid check, inspect, page and ci numbers with exit code 2 before a browser starts", () => {
    const dir = project({ "a.js": "import * as THREE from 'three';\n" });
    const cases: Array<[string[], string]> = [
      [["check", dir, "--width", "abc"], '--width must be a whole number of 1 or more (got "abc")'],
      [["check", dir, "--width", "1.5"], '--width must be a whole number of 1 or more (got "1.5")'],
      [["check", dir, "--height", "0"], '--height must be a whole number of 1 or more (got "0")'],
      [["check", dir, "--wait", "abc"], '--wait must be a number of 0 or more (got "abc")'],
      [["check", dir, "--wait", "-1"], '--wait must be a number of 0 or more (got "-1")'],
      [["check", dir, "--wait", ""], '--wait must be a number of 0 or more (got "")'],
      [["check", dir, "--wait", "Infinity"], '--wait must be a number of 0 or more (got "Infinity")'],
      [["check", dir, "--tolerance", "abc"], '--tolerance must be a number from 0 to 1 (got "abc")'],
      [["check", dir, "--tolerance", "2"], '--tolerance must be a number from 0 to 1 (got "2")'],
      [["check", dir, "--tolerance", "-0.1"], '--tolerance must be a number from 0 to 1 (got "-0.1")'],
      [["inspect", dir, "--wait", "abc"], '--wait must be a number of 0 or more (got "abc")'],
      [["inspect", dir, "--leak", "abc"], '--leak must be a number of 0 or more (got "abc")'],
      [["inspect", dir, "--nodes", "0"], '--nodes must be a whole number of 1 or more (got "0")'],
      [["play", dir, "--width", "abc"], '--width must be a whole number of 1 or more (got "abc")'],
      [["play", dir, "--wait", "abc"], '--wait must be a whole number of 1 or more (got "abc")'],
      [["play", dir, "--wait", "0"], '--wait must be a whole number of 1 or more (got "0")'],
      [["play", dir, "--width", ""], '--width must be a whole number of 1 or more (got "")'],
      [["play", dir, "--height", ""], '--height must be a whole number of 1 or more (got "")'],
      [["play", dir, "--seed", "abc"], '--seed must be a whole number (got "abc")'],
      [["play", dir, "--seed", "1.5"], '--seed must be a whole number (got "1.5")'],
      [["play", dir, "--fixed-dt", "abc"], '--fixed-dt must be more than 0 and at most 1000 ms (got "abc")'],
      [["play", dir, "--fixed-dt", "0"], '--fixed-dt must be more than 0 and at most 1000 ms (got "0")'],
      [["compare", dir, "--with", "previous", "--tolerance", "abc"], '--tolerance must be a number from 0 to 1 (got "abc")'],
      [["compare", dir, "--with", "previous", "--wait", "abc"], '--wait must be a number of 0 or more (got "abc")'],
      [["compare", dir, "--bisect", "r160..r188", "--tolerance", "2"], '--tolerance must be a number from 0 to 1 (got "2")'],
      [["perf", dir, "--height", "0"], '--height must be a whole number of 1 or more (got "0")'],
      [["leaks", dir, "--cycle", '{"type":"wait","ms":50}', "--width", "-5"], '--width must be a whole number of 1 or more (got "-5")'],
      [["ci", dir, "--check", dir, "--wait", "abc"], '--wait must be a number of 0 or more (got "abc")'],
    ];
    for (const [args, message] of cases) {
      const r = spawnSync("node", ["dist/cli.js", ...args], { timeout: 20_000 });
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr.toString(), args.join(" ")).toContain(`threesmith: ${message}`);
    }

    const help = spawnSync("node", ["dist/cli.js", "check", "--help"]).stdout.toString().replace(/\s+/g, " ");
    expect(help).toContain('--wait <ms> let the scene run this long (default: "2000")');
    expect(help).toContain('--tolerance <ratio> share of changed pixels that fails the baseline (default: "0.005")');
  });

  it("rejects missing paths before scanning and preserves existing path behavior", () => {
    const missing = join(project({}), "no-such-folder");
    const commands: Array<[string, string[]]> = [
      ["review", []],
      ["fix", []],
      ["ci", []],
      ["doctor", ["--no-env"]],
      ["scan", []],
      ["assets", []],
    ];

    for (const [command, extra] of commands) {
      const result = spawnSync("node", ["dist/cli.js", command, missing, ...extra]);
      expect(result.status).toBe(2);
      expect(result.stderr.toString()).toContain(`threesmith: path not found: ${missing}`);
    }

    const doctorOption = spawnSync("node", ["dist/cli.js", "doctor", "--path", missing, "--no-env"]);
    expect(doctorOption.status).toBe(2);
    expect(doctorOption.stderr.toString()).toContain(`threesmith: path not found: ${missing}`);

    const noThree = project({ "notes.txt": "This folder has no Three.js source." });
    const noThreeReview = spawnSync("node", ["dist/cli.js", "review", noThree]);
    expect(noThreeReview.status).toBe(0);
    expect(noThreeReview.stdout.toString()).toContain("No three.js code found");

    const validCi = spawnSync("node", ["dist/cli.js", "ci", "examples/agent-mistakes-fixed"]);
    expect(validCi.status).toBe(0);

    const singleFile = spawnSync("node", ["dist/cli.js", "review", "examples/agent-mistakes-fixed/main.js", "--three", THREE_DIR]);
    expect(singleFile.status).toBe(0);
  });

  it("validates undo steps before touching journaled files", () => {
    const invalidValues = ["abc", "0", "-2", "1.5"];
    for (const value of invalidValues) {
      const dir = project({ "a.js": "original" });
      writeFiles(dir, "test", "one write", [{ file: "a.js", data: "changed" }]);

      const result = spawnSync("node", ["dist/cli.js", "undo", dir, "--steps", value]);
      expect(result.status).toBe(2);
      expect(result.stderr.toString()).toContain(
        `threesmith: --steps must be a whole number of 1 or more (got "${value}")`,
      );
      expect(readFileSync(join(dir, "a.js"), "utf8")).toBe("changed");

      // --list deliberately ignores --steps, including an invalid value, and proves the journal remains.
      const listed = spawnSync("node", ["dist/cli.js", "undo", dir, "--steps", value, "--list"]);
      expect(listed.status).toBe(0);
      expect(listed.stdout.toString()).toContain("test: one write");
      expect(readFileSync(join(dir, "a.js"), "utf8")).toBe("changed");
    }

    const explicit = project({ "a.js": "original" });
    writeFiles(explicit, "test", "explicit write", [{ file: "a.js", data: "changed" }]);
    const one = spawnSync("node", ["dist/cli.js", "undo", explicit, "--steps", "1"]);
    expect(one.status).toBe(0);
    expect(one.stdout.toString()).toContain("restored a.js");
    expect(readFileSync(join(explicit, "a.js"), "utf8")).toBe("original");

    const defaultDir = project({ "a.js": "original" });
    writeFiles(defaultDir, "test", "default write", [{ file: "a.js", data: "changed" }]);
    const defaultUndo = spawnSync("node", ["dist/cli.js", "undo", defaultDir]);
    expect(defaultUndo.status).toBe(0);
    expect(defaultUndo.stdout.toString()).toContain("restored a.js");
    expect(readFileSync(join(defaultDir, "a.js"), "utf8")).toBe("original");
  });

  it("rejects unmatched scenario names before writing JUnit reports", () => {
    const dir = project({ ".threesmith/scenarios/jump.json": JSON.stringify({ name: "jump", steps: [], expect: ["1 == 1 @ end"] }) });
    const junit = join(dir, "unmatched.xml");
    for (const args of [[], ["--json"]]) {
      const bad = spawnSync("node", ["dist/cli.js", "scenario", "run", "jmup", "--path", dir, "--junit", junit, ...args]);
      expect(bad.status).toBe(2);
      expect(bad.stderr.toString()).toContain('no scenario matches "jmup" (known: jump)');
      expect(existsSync(junit)).toBe(false);
    }
    const empty = project({});
    const noScenarios = spawnSync("node", ["dist/cli.js", "scenario", "run", "--path", empty]);
    expect(noScenarios.status).toBe(0);
    expect(noScenarios.stdout.toString()).toContain("No scenarios to run.");
  });

  it("rejects unknown lesson filters and keeps the valid ones working", () => {
    const badTopic = spawnSync("node", ["dist/cli.js", "lessons", "--topic", "shadowz", "shadow"]);
    expect(badTopic.status).toBe(2);
    expect(badTopic.stderr.toString()).toContain("--topic must be one of rendering, color");
    expect(badTopic.stderr.toString()).toContain('(got "shadowz")');

    const badVerdict = spawnSync("node", ["dist/cli.js", "lessons", "--id", "shadows/acne-and-bias", "--verdict", "helpful"]);
    expect(badVerdict.status).toBe(2);
    expect(badVerdict.stderr.toString()).toContain('--verdict must be helped or wrong (got "helpful")');
    expect(badVerdict.stdout.toString()).not.toContain("recorded:");

    const noId = spawnSync("node", ["dist/cli.js", "lessons", "--verdict", "helped"]);
    expect(noId.status).toBe(2);
    expect(noId.stderr.toString()).toContain("--verdict needs --id");

    const list = spawnSync("node", ["dist/cli.js", "lessons", "--topic", "shadows"]);
    expect(list.status).toBe(0);
    expect(list.stdout.toString()).toContain("shadows/");

    const record = spawnSync("node", ["dist/cli.js", "lessons", "--id", "shadows/acne-and-bias", "--verdict", "helped"]);
    expect(record.status).toBe(0);
    expect(record.stdout.toString()).toContain("recorded: shadows/acne-and-bias helped");

    const typoId = spawnSync("node", ["dist/cli.js", "lessons", "--id", "rendering/opacity-needs-transparen"]);
    expect(typoId.status).toBe(1);
    expect(typoId.stdout.toString().trim()).toBe("no lesson rendering/opacity-needs-transparen. Did you mean rendering/opacity-needs-transparent?");

    const noTopicId = spawnSync("node", ["dist/cli.js", "lessons", "--id", "opacity-needs-transparent"]);
    expect(noTopicId.status).toBe(1);
    expect(noTopicId.stdout.toString().trim()).toBe("no lesson opacity-needs-transparent. Did you mean rendering/opacity-needs-transparent?");

    const unknownId = spawnSync("node", ["dist/cli.js", "lessons", "--id", "zzz"]);
    expect(unknownId.status).toBe(1);
    expect(unknownId.stdout.toString().trim()).toBe("no lesson zzz");

    const typoRule = spawnSync("node", ["dist/cli.js", "lessons", "--rule", "shader-uniform-not-objec"]);
    expect(typoRule.status).toBe(2);
    expect(typoRule.stderr.toString()).toContain('unknown rule "shader-uniform-not-objec". Did you mean shader-uniform-not-object? (threesmith rules lists them)');

    const unknownRule = spawnSync("node", ["dist/cli.js", "lessons", "--rule", "no-such-rule"]);
    expect(unknownRule.status).toBe(2);
    expect(unknownRule.stderr.toString()).toContain('unknown rule "no-such-rule" (threesmith rules lists them)');
    expect(unknownRule.stderr.toString()).not.toContain("Did you mean");

    const quietRule = spawnSync("node", ["dist/cli.js", "lessons", "--rule", "compute-face-normals"]);
    expect(quietRule.status).toBe(1);
    expect(quietRule.stdout.toString()).toContain('no lessons for "compute-face-normals"');

    const knownRule = spawnSync("node", ["dist/cli.js", "lessons", "--rule", "shader-uniform-not-object"]);
    expect(knownRule.status).toBe(0);
  });

  it("explains an empty rules result and rejects an unknown category (#11)", () => {
    const badCategory = spawnSync("node", ["dist/cli.js", "rules", "--category", "perf"]);
    expect(badCategory.status).toBe(2);
    expect(badCategory.stderr.toString()).toContain('threesmith: --category must be correctness, api, performance, lifecycle or color (got "perf")');

    const noMatch = spawnSync("node", ["dist/cli.js", "rules", "nosuchrule"]);
    expect(noMatch.status).toBe(1);
    expect(noMatch.stdout.toString().trim()).toBe('no rule matches "nosuchrule" (threesmith rules lists all of them)');

    const noMatchJson = spawnSync("node", ["dist/cli.js", "rules", "nosuchrule", "--json"]);
    expect(noMatchJson.status).toBe(1);
    expect(JSON.parse(noMatchJson.stdout.toString())).toEqual([]);

    const help = spawnSync("node", ["dist/cli.js", "rules", "--help"]);
    expect(help.status).toBe(0);
    for (const category of ["correctness", "api", "performance", "lifecycle", "color"]) {
      expect(help.stdout.toString()).toContain(category);
    }

    const valid = spawnSync("node", ["dist/cli.js", "rules", "--category", "performance"]);
    expect(valid.status).toBe(0);
  });

  it("rejects an unknown --fail-on and a bad --min-score with exit code 2 (#10)", () => {
    const dir = "examples/agent-mistakes";
    for (const cmd of [["review", dir], ["ci", dir, "--no-scenarios"]]) {
      const badFailOn = spawnSync("node", ["dist/cli.js", ...cmd, "--fail-on", "warning"]);
      expect(badFailOn.status, cmd.join(" ")).toBe(2);
      expect(badFailOn.stderr.toString()).toContain('threesmith: --fail-on must be error, warn, info or none (got "warning")');

      for (const value of ["abc", "-1", "101", ""]) {
        const badScore = spawnSync("node", ["dist/cli.js", ...cmd, "--min-score", value]);
        expect(badScore.status, `${cmd.join(" ")} ${value}`).toBe(2);
        expect(badScore.stderr.toString()).toContain(`threesmith: --min-score must be a number from 0 to 100 (got "${value}")`);
      }
    }
    const warn = spawnSync("node", ["dist/cli.js", "review", dir, "--fail-on", "warn"]);
    expect(warn.status).toBe(1);
    const ciWarn = spawnSync("node", ["dist/cli.js", "ci", dir, "--no-scenarios", "--min-score", "90"]);
    expect(ciWarn.status).toBe(1);
  });

  it("rejects an invalid lessons --limit and keeps valid limits working (#36)", () => {
    for (const value of ["abc", "0", "-3", "1.5"]) {
      const bad = spawnSync("node", ["dist/cli.js", "lessons", "dispose", "--limit", value]);
      expect(bad.status, value).toBe(2);
      expect(bad.stderr.toString(), value).toContain(`threesmith: --limit must be a whole number of 1 or more (got "${value}")`);
    }
    const badRule = spawnSync("node", ["dist/cli.js", "lessons", "--rule", "compute-face-normals", "--limit", "abc"]);
    expect(badRule.status).toBe(2);
    expect(badRule.stderr.toString()).toContain('threesmith: --limit must be a whole number of 1 or more (got "abc")');
    const badError = spawnSync("node", ["dist/cli.js", "lessons", "--error", "WebGL: INVALID_OPERATION", "--limit", "0"]);
    expect(badError.status).toBe(2);
    expect(badError.stderr.toString()).toContain('threesmith: --limit must be a whole number of 1 or more (got "0")');

    const one = spawnSync("node", ["dist/cli.js", "lessons", "dispose", "--limit", "1"]);
    expect(one.status).toBe(0);
    expect(one.stdout.toString()).toContain("memory/dispose:");
    expect(one.stdout.toString()).not.toContain("memory/unmount-renderer:");
  });

  it("rejects an empty api, search or explain query with exit code 2 (#53)", () => {
    for (const args of [["api", ""], ["api", " "], ["api", "THREE."]]) {
      const bad = spawnSync("node", ["dist/cli.js", ...args]);
      expect(bad.status, args.join("|")).toBe(2);
      expect(bad.stderr.toString(), args.join("|")).toContain("threesmith: give a name to look up, e.g. Mesh or WebGLRenderer.setSize");
    }
    const searchEmpty = spawnSync("node", ["dist/cli.js", "search", ""]);
    expect(searchEmpty.status).toBe(2);
    expect(searchEmpty.stderr.toString()).toContain("threesmith: give part of a name to search for, e.g. box");

    for (const args of [["explain", ""], ["explain", "   "]]) {
      const bad = spawnSync("node", ["dist/cli.js", ...args]);
      expect(bad.status, args.join("|")).toBe(2);
      expect(bad.stderr.toString(), args.join("|")).toContain("threesmith: give the error text as an argument or on stdin");
    }
    const stdinEmpty = spawnSync("node", ["dist/cli.js", "explain"], { input: "  \n" });
    expect(stdinEmpty.status).toBe(2);
    expect(stdinEmpty.stderr.toString()).toContain("threesmith: give the error text as an argument or on stdin");

    const api = spawnSync("node", ["dist/cli.js", "api", "Zzzzzzzzz", "--three", THREE_DIR]);
    expect(api.status).toBe(1);
    expect(api.stdout.toString()).toContain("`Zzzzzzzzz` is not exported");
  });

  it("rejects invalid model lint budgets and accepts valid ones", () => {
    const robot = "examples/agent-mistakes/public/models/robot.glb";
    const cases: Array<[string, string]> = [
      ["--max-triangles", "abc"],
      ["--max-triangles", "0"],
      ["--max-triangles", "-5"],
      ["--max-triangles", "1.5"],
      ["--max-draw-calls", "abc"],
      ["--max-draw-calls", "0"],
      ["--max-draw-calls", "-5"],
      ["--max-draw-calls", "1.5"],
    ];
    for (const [flag, value] of cases) {
      const result = spawnSync("node", ["dist/cli.js", "model", "lint", robot, flag, value]);
      expect(result.status).toBe(2);
      expect(result.stderr.toString()).toContain(`${flag} must be a whole number of 1 or more (got "${value}")`);
    }
    for (const flag of ["--max-triangles", "--max-draw-calls"]) {
      const result = spawnSync("node", ["dist/cli.js", "model", "lint", robot, flag, "100000"]);
      expect(result.status).toBe(0);
    }
  });

  it("validates model view options and renders views", () => {
    const robot = "examples/agent-mistakes/public/models/robot.glb";

    const badOnly = spawnSync("node", ["dist/cli.js", "model", "view", robot, "--only", "back"]);
    expect(badOnly.status).toBe(2);
    expect(badOnly.stderr.toString()).toContain('--only must be front, side or top (got "back")');

    const badWidthStr = spawnSync("node", ["dist/cli.js", "model", "view", robot, "--width", "abc"]);
    expect(badWidthStr.status).toBe(2);
    expect(badWidthStr.stderr.toString()).toContain('--width must be a whole number of 1 or more (got "abc")');

    const badWidthZero = spawnSync("node", ["dist/cli.js", "model", "view", robot, "--width", "0"]);
    expect(badWidthZero.status).toBe(2);
    expect(badWidthZero.stderr.toString()).toContain('--width must be a whole number of 1 or more (got "0")');

    const onlyTop = spawnSync("node", ["dist/cli.js", "model", "view", robot, "--only", "top"]);
    expect(onlyTop.status).toBe(0);
    const topOut = onlyTop.stdout.toString();
    expect(topOut).toContain("TOP (from above");
    expect(topOut).not.toContain("FRONT (from +z");
    expect(topOut).not.toContain("SIDE (from the right");

    const withWidth = spawnSync("node", ["dist/cli.js", "model", "view", robot, "--width", "40"]);
    expect(withWidth.status).toBe(0);
    expect(withWidth.stdout.toString()).not.toContain("NaN");
  });

  it("stops quietly when nobody reads its output, as in `model kinds | head -1` (#173)", async () => {
    const child = spawn(process.execPath, ["dist/cli.js", "model", "kinds"], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    // The reader has gone away, as `head -1` does after its one line: its end of the pipe is closed.
    child.stdout.destroy();
    const code = await closed;
    expect(stderr).toBe("");
    expect(code).toBe(0);
  });
});
void join;
