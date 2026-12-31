import { describe, expect, it } from "vitest";
import { findThree } from "../src/api/install.js";
import { buildIndex } from "../src/api/index-builder.js";
import { formatSearch, lookup, search, suggest } from "../src/api/lookup.js";

const install = findThree(process.cwd());
const index = install ? buildIndex(install) : undefined;

describe("api index (needs three in node_modules)", () => {
  it("finds the installed three", () => {
    expect(install?.release).toBeGreaterThan(150);
  });
  it("indexes core, webgpu and addon exports", () => {
    expect(index?.exports.has("Mesh")).toBe(true);
    expect(index?.exports.has("WebGLRenderer")).toBe(true);
    expect(index?.exports.get("SRGBColorSpace")?.importPath).toBe("three");
    expect(index?.exports.get("WebGPURenderer")?.importPath).toBe("three/webgpu");
    expect(index?.exports.get("OrbitControls")?.importPath).toBe("three/addons/controls/OrbitControls.js");
  });
  it("resolves classes re-exported through a local export list (materials/Materials.js)", () => {
    for (const name of ["MeshStandardMaterial", "MeshBasicMaterial", "ShaderMaterial", "Material"]) {
      const e = index?.getEntry(name);
      expect(e?.file, name).toMatch(new RegExp(`src/materials/${name}\\.js$`));
    }
    const r = lookup(index!, "MeshStandardMaterial.roughness");
    expect(r.found).toBe(true);
  });
  it("looks up a class with constructor and inheritance", () => {
    const r = lookup(index!, "Mesh");
    expect(r.found).toBe(true);
    expect(r.text).toContain("import { Mesh } from 'three';");
    expect(r.text).toContain("Extends: Object3D");
    expect(r.text).toContain("geometry");
  });
  it("looks up a member, also inherited", () => {
    const r = lookup(index!, "THREE.Mesh.add");
    expect(r.found).toBe(true);
    expect(r.text).toContain("inherited from Object3D");
  });
  it("finds members documented only by an @name Class#member tag", () => {
    for (const q of ["Mesh.position", "Object3D.rotation", "Object3D.quaternion", "Object3D.scale"]) {
      const r = lookup(index!, q);
      expect(r.found, q).toBe(true);
      expect(r.text, q).not.toContain("no documented member");
    }
    const pos = lookup(index!, "Mesh.position");
    expect(pos.text).toContain("Vector3");
    expect(pos.text).toContain("inherited from Object3D");
    expect(lookup(index!, "WebGLRenderer.shadowMap").found).toBe(true);
    const cls = lookup(index!, "Object3D").text;
    for (const n of ["position", "rotation", "quaternion", "scale"]) expect(cls).toContain(`\`${n}\``);
  });
  it("reads deprecation from the source", () => {
    expect(lookup(index!, "Clock").text).toContain("Deprecated");
  });
  it("looks up a constant", () => {
    expect(lookup(index!, "SRGBColorSpace").text).toContain("Constant");
  });
  it("suggests near names for a typo", () => {
    expect(suggest(index!, "WebGLRendrer")).toContain("WebGLRenderer");
    expect(suggest(index!, "")).toEqual([]);
    expect(suggest(index!, "   ")).toEqual([]);
    const r = lookup(index!, "Geometry");
    expect(r.found).toBe(false);
  });
  it("answers a renamed or removed name with the current one, and a typo with spelling", () => {
    const box = lookup(index!, "BoxBufferGeometry");
    expect(box.found).toBe(false);
    expect(box.text).toContain("was renamed to `BoxGeometry` (removed in r144)");
    expect(box.text).toContain("import { BoxGeometry } from 'three';");
    expect(box.text).not.toContain("`BufferGeometry`");
    expect(box.renamedTo).toBe("BoxGeometry");
    expect(lookup(index!, "PlaneBufferGeometry").renamedTo).toBe("PlaneGeometry");
    const geo = lookup(index!, "Geometry");
    expect(geo.text).toContain("was removed");
    expect(geo.text).toContain("setAttribute('position'");
    expect(geo.renamedTo).toBeUndefined();
    const typo = lookup(index!, "Vector33");
    expect(typo.text).toContain("Did you mean");
    expect(typo.renamedTo).toBeUndefined();
  });
  it("searches names and members", () => {
    expect(search(index!, "orbitcontrols")[0]?.name).toBe("OrbitControls");
    const hits = search(index!, "raycast", { members: true });
    expect(hits.some((h) => h.member === "raycast")).toBe(true);
    expect(formatSearch(index!, hits)).toContain("raycast");
  });
});
