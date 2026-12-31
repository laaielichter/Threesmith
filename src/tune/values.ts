/**
 * In the page: the values a person can change by hand (camera, lights, placement, materials, background, fog,
 * exposure), as they were once the page had loaded, and which of them are different now. three_session installs it.
 */

export interface LiveChange {
  /** The object's name (camera, renderer, scene and fog for those); empty when it has none. */
  object: string;
  type: string;
  prop: string;
  kind: "number" | "boolean" | "color" | "vector";
  was: unknown;
  now: unknown;
  /** How many objects of the scene have this name, when it is more than one. */
  shared?: number;
}

export interface LiveChanges {
  changes: LiveChange[];
  /** Objects that came into the scene after the page had loaded: remembered from now on. */
  added: number;
}

export const VALUES_INIT = `(() => {
  const w = window;
  if (w.__tsValues) return;
  const PLACE = ['position', 'rotation', 'scale', 'visible', 'castShadow', 'receiveShadow'];
  const LIGHT = ['color', 'groundColor', 'intensity', 'distance', 'angle', 'penumbra', 'decay', 'width', 'height'];
  const CAMERA = ['position', 'rotation', 'fov', 'near', 'far', 'zoom'];
  const FOG = ['color', 'near', 'far', 'density'];
  const MATERIAL = ['color', 'emissive', 'emissiveIntensity', 'roughness', 'metalness', 'opacity', 'transparent', 'wireframe', 'flatShading', 'envMapIntensity', 'clearcoat', 'clearcoatRoughness', 'transmission', 'thickness', 'ior', 'sheen', 'sheenColor', 'sheenRoughness', 'iridescence', 'attenuationColor', 'attenuationDistance', 'specular', 'shininess', 'bumpScale', 'displacementScale', 'lightMapIntensity', 'aoMapIntensity', 'size', 'linewidth'];
  const r = (n) => Math.round(n * 1e4) / 1e4 + 0;
  /** A value in a form that can be written as code. */
  const read = (v) => v && v.isColor ? { kind: 'color', v: '#' + v.getHexString() } : v && (v.isVector2 || v.isVector3 || v.isVector4 || v.isEuler) ? { kind: 'vector', v: v.toArray().slice(0, v.isEuler ? 3 : undefined).map(r) } : typeof v === 'number' ? { kind: 'number', v: r(v) } : typeof v === 'boolean' ? { kind: 'boolean', v } : typeof v === 'string' ? { kind: 'string', v } : { kind: 'other', v: v === undefined ? 'undefined' : (v && v.constructor && v.constructor.name) || typeof v };
  // what a person drags with, and the outlines three draws around things, are no part of the scene
  const tool = (o) => o.isTransformControls || o.isTransformControlsRoot || /Helper$/.test(o.type) || /(?:Helper|^TransformControls\\w*)$/.test((o.constructor && o.constructor.name) || '');
  let before = new WeakMap();

  /** Calls f(thing, props, object name, type, prefix) for everything whose values are watched, once per thing. */
  const each = (f) => {
    const ts = w.__threesmith;
    const seen = new Set();
    const once = (thing, ...rest) => { if (thing && !seen.has(thing)) { seen.add(thing); f(thing, ...rest); } };
    const { scene, camera, renderer } = ts;
    once(camera, CAMERA, 'camera', camera && camera.type, '');
    once(renderer, ['toneMappingExposure'], 'renderer', 'renderer', '');
    if (scene) { once(scene, ['background'], 'scene', 'Scene', ''); once(scene.fog, FOG, 'fog', 'Fog', ''); }
    const walk = (o) => {
      if (tool(o)) return;
      once(o, o.isCamera ? CAMERA : o.isLight ? PLACE.concat(LIGHT) : PLACE, o.name, o.type, '');
      if (o.material && !Array.isArray(o.material)) once(o.material, MATERIAL, o.name, o.type, 'material.');
      for (const c of o.children) walk(c);
    };
    for (const s of ts.scenes()) for (const c of s.children) walk(c);
  };
  const values = (thing, props) => {
    const out = {};
    for (const p of props) { const x = read(thing[p]); if (x.kind !== 'other' && x.kind !== 'string') out[p] = x; }
    return out;
  };

  w.__tsValues = {
    read,
    remember() { before = new WeakMap(); each((thing, props) => before.set(thing, values(thing, props))); },
    changes() {
      const changes = []; const names = new Map(); let added = 0;
      for (const s of w.__threesmith.scenes()) s.traverse((o) => { if (o.name) names.set(o.name, (names.get(o.name) || 0) + 1); });
      each((thing, props, object, type, prefix) => {
        const now = values(thing, props);
        const old = before.get(thing);
        if (!old) { before.set(thing, now); if (!prefix) added++; return; }
        for (const p of Object.keys(now)) {
          if (!old[p] || JSON.stringify(old[p].v) === JSON.stringify(now[p].v)) continue;
          const shared = names.get(object) || 0;
          changes.push({ object, type, prop: prefix + p, kind: now[p].kind, was: old[p].v, now: now[p].v, ...(shared > 1 ? { shared } : {}) });
        }
      });
      return { changes, added };
    },
  };
})();`;
