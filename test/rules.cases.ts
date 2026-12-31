/**
 * One case per review rule added for shaders, loaders, modules, animation, buffers, cameras, color, deprecations and
 * React Three Fiber: files where the rule must fire, and close variants where it must stay quiet.
 */
export interface RuleCase {
  id: string;
  fire: Record<string, string>;
  quiet: Record<string, string>;
}

import { readFileSync } from "node:fs";

const T = "import * as THREE from 'three';\n";
/** The installed three version (the tests pin node_modules/three). */
const THREE_VERSION = (JSON.parse(readFileSync("node_modules/three/package.json", "utf8")) as { version: string }).version;
const GL = `${T}const renderer = new THREE.WebGLRenderer();\n`;
const GPU = "import * as THREE from 'three/webgpu';\nconst renderer = new THREE.WebGPURenderer();\n";
const R3F = "import { Canvas, useFrame } from '@react-three/fiber';\nimport * as THREE from 'three';\nimport { useState, useMemo } from 'react';\n";

export const CASES: RuleCase[] = [
  // ---- shaders ----
  {
    id: "shader-include-unknown",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ fragmentShader: \`\nvoid main() {\n  gl_FragColor = vec4(1.0);\n  #include <encodings_fragment>\n}\` });\n` },
    quiet: { "a.js": `${T}THREE.ShaderChunk.my_chunk = 'float x;';\nconst m = new THREE.ShaderMaterial({ fragmentShader: \`\n#include <my_chunk>\nvoid main() {\n  gl_FragColor = vec4(1.0);\n  #include <colorspace_fragment>\n}\` });\n` },
  },
  {
    id: "shader-patch-target-missing",
    fire: { "a.js": `${T}const m = new THREE.MeshStandardMaterial();\nm.onBeforeCompile = (shader) => {\n  shader.fragmentShader = shader.fragmentShader.replace('#include <output_fragment>', 'gl_FragColor = vec4(1.0);');\n};\n` },
    quiet: { "a.js": `${T}const m = new THREE.MeshStandardMaterial();\nm.onBeforeCompile = (shader) => {\n  shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', 'gl_FragColor = vec4(1.0);');\n};\n` },
  },
  {
    id: "shader-glsl3-legacy",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, fragmentShader: \`void main() { gl_FragColor = vec4(1.0); }\` });\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, fragmentShader: \`out vec4 fragColor;\nvoid main() { fragColor = texture2D(map, vUv); }\` });\nconst n = new THREE.ShaderMaterial({ fragmentShader: \`void main() { gl_FragColor = vec4(1.0); }\` });\n` },
  },
  {
    id: "shader-version-directive",
    fire: { "a.js": `${T}const fragmentShader = \`#version 300 es\nout vec4 c;\nvoid main() { c = vec4(1.0); }\`;\nconst m = new THREE.ShaderMaterial({ fragmentShader });\n` },
    quiet: { "a.js": `${T}const fragmentShader = \`#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }\`;\nconst m = new THREE.RawShaderMaterial({ fragmentShader });\n` },
  },
  {
    id: "shader-builtin-redeclared",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ vertexShader: \`\nuniform mat4 projectionMatrix;\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }\` });\n` },
    quiet: { "a.js": `${T}const m = new THREE.RawShaderMaterial({ vertexShader: \`\nuniform mat4 projectionMatrix;\nuniform mat4 modelViewMatrix;\nattribute vec3 position;\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }\` });\n` },
  },
  {
    id: "shader-raw-undeclared",
    fire: { "a.js": `${T}const m = new THREE.RawShaderMaterial({ vertexShader: \`\nattribute vec3 position;\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }\` });\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ vertexShader: \`\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }\` });\n` },
  },
  {
    id: "shader-raw-precision",
    fire: { "index.html": `<script id="fs" type="x-shader/x-fragment">\nvoid main() { gl_FragColor = vec4(1.0); }\n</script>\n<script type="module">\nimport * as THREE from 'three';\nconst m = new THREE.RawShaderMaterial({ fragmentShader: document.getElementById('fs').textContent });\n</script>\n` },
    quiet: { "a.js": `${T}const m = new THREE.RawShaderMaterial({ fragmentShader: \`precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }\` });\n` },
  },
  {
    id: "shader-lights-no-uniforms",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ lights: true, uniforms: { uColor: { value: new THREE.Color() } } });\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ lights: true, uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, { uColor: { value: new THREE.Color() } }]) });\n` },
  },
  {
    id: "shader-uniform-not-object",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ uniforms: { uTime: 0.0, uColor: { value: new THREE.Color() } } });\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0.0 }, uTex: new THREE.Uniform(null), ...THREE.UniformsLib.fog } });\n` },
  },
  {
    id: "shader-uniform-assign",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 } } });\nm.uniforms.uTime = performance.now();\n` },
    quiet: { "a.js": `${T}const shared = { uTime: { value: 0 } };\nconst m = new THREE.MeshBasicMaterial();\nm.onBeforeCompile = (s) => { s.uniforms.uTime = shared.uTime; };\nm.userData.uniforms = 1;\n` },
  },
  {
    id: "shader-uniform-assign",
    fire: { "a.js": `${T}const clock = new THREE.Clock();\nconst m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 } } });\nfunction tick(t) { m.uniforms.uTime = t; }\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uMap: new THREE.Uniform(null) } });\nconst sharedUniform = { value: 0 };\nfunction tick(t) { m.uniforms.uTime = sharedUniform; m.uniforms.uMap = sharedUniform; m.uniforms.uTime = { value: t }; m.uniforms.uTime.value = t; }\n` },
  },
  {
    id: "shader-defines-no-update",
    fire: { "a.js": `${T}const m = new THREE.ShaderMaterial({ defines: { FANCY: 1 } });\nwindow.addEventListener('keydown', () => { m.defines.FANCY = 0; });\n` },
    quiet: { "a.js": `${T}const m = new THREE.ShaderMaterial({ defines: { FANCY: 1 } });\nm.defines.EXTRA = '';\nwindow.addEventListener('keydown', () => { m.defines.FANCY = 0; m.needsUpdate = true; });\n` },
  },
  {
    id: "shader-depth-define-renamed",
    fire: { "a.js": `${T}const s = \`\nvoid main() {\n#ifdef USE_LOGDEPTHBUF\n  gl_FragColor = vec4(1.0);\n#endif\n}\`;\n` },
    quiet: { "a.js": `${T}const s = \`\nvoid main() {\n#ifdef USE_LOGARITHMIC_DEPTH_BUFFER\n  gl_FragColor = vec4(1.0);\n#endif\n}\`;\n` },
  },
  {
    id: "shader-inverse-transform-direction",
    fire: { "a.js": `${T}const s = \`void main() { vec3 d = inverseTransformDirection(n, viewMatrix); gl_FragColor = vec4(d, 1.0); }\`;\n` },
    quiet: { "a.js": `${T}const s = \`vec3 inverseTransformDirection(vec3 d, mat4 m) { return d; }\nvoid main() { vec3 d = inverseTransformDirection(n, viewMatrix); gl_FragColor = vec4(d, 1.0); }\`;\n` },
  },
  {
    id: "webgpu-glsl-material",
    fire: { "a.js": `${GPU}const m = new THREE.ShaderMaterial({ fragmentShader: 'void main() {}' });\nrenderer.setAnimationLoop(() => renderer.render(scene, camera));\n` },
    quiet: { "a.js": `${GL}const m = new THREE.ShaderMaterial({ fragmentShader: 'void main() {}' });\nrenderer.setAnimationLoop(() => renderer.render(scene, camera));\n` },
  },
  {
    id: "node-material-webgl",
    fire: { "a.js": `import { WebGLRenderer } from 'three';\nimport { MeshStandardNodeMaterial } from 'three/webgpu';\nconst r = new WebGLRenderer();\nconst m = new MeshStandardNodeMaterial();\n` },
    quiet: { "a.js": "import { WebGLRenderer } from 'three';\nimport { MeshStandardNodeMaterial } from 'three/webgpu';\nimport { WebGLNodesHandler } from 'three/addons/tsl/WebGLNodesHandler.js';\nconst r = new WebGLRenderer();\nr.setNodesHandler(new WebGLNodesHandler());\nconst m = new MeshStandardNodeMaterial();\n" },
  },

  // ---- modules ----
  {
    id: "tsl-import-path",
    fire: { "a.js": "import { WebGPURenderer, uniform } from 'three/webgpu';\nimport { MeshStandardNodeMaterial } from 'three/tsl';\nconst t = uniform(0);\n" },
    quiet: { "a.js": "import { WebGPURenderer, MeshStandardNodeMaterial } from 'three/webgpu';\nimport { uniform, Fn, vec3 } from 'three/tsl';\nconst t = uniform(0);\n" },
  },
  {
    id: "three-src-import",
    fire: { "a.js": `${T}import { Vector3 } from 'three/src/math/Vector3.js';\nconst v = new Vector3();\n` },
    quiet: { "a.js": "import { Vector3 } from 'three';\nconst v = new Vector3();\n" },
  },
  {
    id: "importmap-missing",
    fire: { "index.html": '<script type="module" src="./main.js"></script>\n', "main.js": `${T}new THREE.Scene();\n` },
    quiet: { "index.html": '<script type="module" src="./main.js"></script>\n', "main.js": `${T}new THREE.Scene();\n`, "package.json": JSON.stringify({ devDependencies: { vite: "^7.0.0" } }) },
  },
  {
    id: "addon-path-extension",
    fire: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls';\n` },
    quiet: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\n` },
  },
  {
    id: "rgbe-loader-deprecated",
    fire: { "a.js": `${T}import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';\nnew RGBELoader().load('a.hdr', (t) => {});\n` },
    quiet: { "a.js": `${T}import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';\nconsole.log('RGBELoader was renamed');\nnew HDRLoader().load('a.hdr', (t) => {});\n` },
  },
  {
    id: "deprecated-loader",
    fire: { "a.js": `${T}import { VTKLoader } from 'three/addons/loaders/VTKLoader.js';\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\n` },
  },

  // ---- loaders ----
  {
    id: "ktx2-no-detect-support",
    fire: { "a.js": `${T}import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst ktx2 = new KTX2Loader().setTranscoderPath('/basis/');\n` },
    quiet: { "a.js": `${T}import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst ktx2 = new KTX2Loader().detectSupport(renderer);\n` },
  },
  {
    id: "decoder-not-attached",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';\nconst draco = new DRACOLoader();\nconst loader = new GLTFLoader();\nloader.load('a.glb', (gltf) => scene.add(gltf.scene));\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';\nconst draco = new DRACOLoader();\nconst loader = new GLTFLoader().setDRACOLoader(draco);\nloader.load('a.glb', (gltf) => scene.add(gltf.scene));\n` },
  },
  {
    id: "decoder-setter-assigned",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst loader = new GLTFLoader();\nloader.setKTX2Loader = new KTX2Loader().detectSupport(renderer);\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst loader = new GLTFLoader();\nloader.setKTX2Loader(new KTX2Loader().detectSupport(renderer));\nif (loader.setKTX2Loader === undefined) throw new Error('old three');\n` },
  },
  {
    id: "ktx2-transcoder-version",
    fire: { "a.js": `${T}import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst ktx2 = new KTX2Loader().setTranscoderPath('https://cdn.jsdelivr.net/npm/three@0.150.0/examples/jsm/libs/basis/').detectSupport(renderer);\n` },
    quiet: { "a.js": `${T}import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';\nconst ktx2 = new KTX2Loader().setTranscoderPath('https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}/examples/jsm/libs/basis/').detectSupport(renderer);\nconst local = new KTX2Loader().setTranscoderPath('/basis/');\n` },
  },
  {
    id: "no-context-loss-handler",
    fire: { "a.js": `${GL}const controls = { addEventListener() {} };\nfunction render() { renderer.render(scene, camera); }\ncontrols.addEventListener('change', render);\nrender();\n` },
    quiet: { "a.js": `${GL}const controls = { addEventListener() {} };\nfunction render() { renderer.render(scene, camera); }\ncontrols.addEventListener('change', render);\nrenderer.domElement.addEventListener('webglcontextrestored', render);\nrender();\n` },
  },
  {
    id: "file-loader-no-return",
    fire: { "a.js": `${T}const loader = new THREE.FileLoader();\nconst data = loader.load('a.json');\n` },
    quiet: { "a.js": `${T}const loader = new THREE.FileLoader();\nloader.load('a.json', (data) => {});\nconst tex = new THREE.TextureLoader().load('a.png');\n` },
  },

  // ---- controls ----
  {
    id: "transform-controls-add",
    fire: { "a.js": `${T}import { TransformControls } from 'three/addons/controls/TransformControls.js';\nconst gizmo = new TransformControls(camera, renderer.domElement);\nscene.add(gizmo);\n` },
    quiet: { "a.js": `${T}import { TransformControls } from 'three/addons/controls/TransformControls.js';\nconst gizmo = new TransformControls(camera, renderer.domElement);\nscene.add(gizmo.getHelper());\n` },
  },
  {
    id: "controls-document",
    fire: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nconst c = new OrbitControls(camera, document);\n` },
    quiet: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nconst c = new OrbitControls(camera, document.body);\n` },
  },
  {
    id: "controls-no-element",
    fire: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nconst c = new OrbitControls(camera);\n` },
    quiet: { "a.js": `${T}import { OrbitControls } from 'three/addons/controls/OrbitControls.js';\nconst c = new OrbitControls(camera);\nc.connect(renderer.domElement);\n` },
  },

  // ---- animation ----
  {
    id: "mixer-never-updated",
    fire: { "a.js": `${T}const mixer = new THREE.AnimationMixer(model);\nmixer.clipAction(clip).play();\n` },
    quiet: { "a.js": `${T}const mixer = new THREE.AnimationMixer(model);\nmixer.clipAction(clip).play();\nconst other = new THREE.AnimationMixer(model);\nmixers.push(other);\nrenderer.setAnimationLoop(() => { mixer.update(0.016); });\n` },
  },
  {
    id: "clip-action-unused",
    fire: { "a.js": `${T}const mixer = new THREE.AnimationMixer(model);\nclips.forEach((clip) => { mixer.clipAction(clip); });\nconst walk = mixer.clipAction(clips[0]);\nmixer.update(0);\n` },
    quiet: { "a.js": `${T}const mixer = new THREE.AnimationMixer(model);\nclips.forEach((clip) => mixer.clipAction(clip).play());\nconst walk = mixer.clipAction(clips[0]);\nwalk.play();\nmixer.update(0);\n` },
  },
  {
    id: "clock-elapsed-and-delta",
    fire: { "a.js": `${T}const clock = new THREE.Clock();\nfunction animate() { const t = clock.getElapsedTime(); const dt = clock.getDelta(); }\n` },
    quiet: { "a.js": `${T}const clock = new THREE.Clock();\nconst clock2 = new THREE.Clock();\nfunction animate() { const dt = clock.getDelta(); const t = clock2.getElapsedTime(); }\n` },
  },

  // ---- buffers ----
  {
    id: "instanced-no-needs-update",
    fire: { "a.js": `${T}const mesh = new THREE.InstancedMesh(g, m, 100);\nrenderer.setAnimationLoop(() => {\n  for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrix);\n});\n` },
    quiet: { "a.js": `${T}const mesh = new THREE.InstancedMesh(g, m, 100);\nfor (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrix);\nrenderer.setAnimationLoop(() => {\n  for (let i = 0; i < 100; i++) mesh.setMatrixAt(i, matrix);\n  mesh.instanceMatrix.needsUpdate = true;\n});\n` },
  },
  {
    id: "attribute-no-needs-update",
    fire: { "a.js": `${T}const pos = geometry.attributes.position;\nfunction animate() {\n  for (let i = 0; i < pos.count; i++) pos.setXYZ(i, 0, Math.sin(i), 0);\n}\n` },
    quiet: { "a.js": `${T}const pos = geometry.attributes.position;\nfunction animate() {\n  for (let i = 0; i < pos.count; i++) pos.setXYZ(i, 0, Math.sin(i), 0);\n  pos.needsUpdate = true;\n}\n` },
  },
  {
    id: "buffer-attribute-plain-array",
    fire: { "a.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute("position", new THREE.BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));\ngeometry.setAttribute("color", new THREE.InstancedBufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3));\n` },
    quiet: { "a.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));\ngeometry.setAttribute("color", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3));\nconst vertices = [0, 0, 0];\ngeometry.setAttribute("index", new THREE.BufferAttribute(vertices, 3));\n` },
  },
  {
    id: "attribute-name-plural",
    fire: { "a.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute('positions', new THREE.BufferAttribute(new Float32Array(9), 3));\n` },
    quiet: {
      "a.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));\ngeometry.setAttribute('aOffset', new THREE.BufferAttribute(new Float32Array(9), 3));\nel.setAttribute('colors', 'red blue');\nel.setAttribute('colors', 1);\n`,
      "b.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute('positions', new THREE.BufferAttribute(new Float32Array(9), 3));\nconst m = new THREE.ShaderMaterial({ vertexShader: 'attribute vec3 positions;\nvoid main() { gl_Position = vec4(positions, 1.0); }' });\n`,
      "c.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute('positions', new THREE.BufferAttribute(new Float32Array(9), 3));\nconst m = new THREE.ShaderMaterial({ vertexShader: 'attribute highp vec3 positions;\nvoid main() { gl_Position = vec4(positions, 1.0); }' });\n`,
      "d.js": `${T}const geometry = new THREE.BufferGeometry();\ngeometry.setAttribute('colors', new THREE.BufferAttribute(new Float32Array(9), 3));\nconst c = attribute('colors', 'vec3');\n`,
    },
  },
  {
    id: "update-range-removed",
    fire: { "a.js": `${T}attr.updateRange.offset = 0;\n` },
    quiet: { "a.js": `${T}attr.addUpdateRange(0, 3);\n` },
  },

  // ---- camera ----
  {
    id: "lookat-array",
    fire: { "a.js": `${T}const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\ncamera.position.z = 5;\ncamera.lookAt([0, 0, 0]);\n` },
    quiet: {
      "a.js": `${T}const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\ncamera.position.z = 5;\ncamera.lookAt(0, 0, 0);\ncamera.lookAt(new THREE.Vector3());\ncamera.lookAt(...[0, 0, 0]);\ncamera.lookAt([new THREE.Vector3()][0]);\n// camera.lookAt([0, 0, 0]);\nconst example = 'camera.lookAt([0,0,0])';\n`,
      "Scene.jsx": `${R3F}const view = <perspectiveCamera lookAt={[0, 0, 0]} />;\n`,
    },
  },
  {
    id: "camera-fov-radians",
    fire: { "a.js": `${T}const camera = new THREE.PerspectiveCamera(Math.PI / 3, innerWidth / innerHeight, 0.1, 100);\n` },
    quiet: { "a.js": `${T}const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);\nconst wide = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(1.2), 1, 0.1, 100);\n` },
  },
  {
    id: "camera-aspect-fixed",
    fire: { "a.js": `${GL}renderer.setSize(window.innerWidth, window.innerHeight);\nconst camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100);\nrenderer.render(scene, camera);\n` },
    quiet: { "a.js": `${GL}renderer.setSize(512, 512);\nconst camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100);\nconst cam2 = new THREE.PerspectiveCamera(75, 1, 0.1, 100);\nrenderer.render(scene, camera);\nrenderer.render(scene, cam2);\nfunction resize() { cam2.aspect = innerWidth / innerHeight; }\n` },
  },
  {
    id: "raycast-mouse-window",
    fire: { "a.js": `${GL}renderer.setSize(container.clientWidth, container.clientHeight);\nwindow.addEventListener('pointermove', (e) => { pointer.x = (e.clientX / window.innerWidth) * 2 - 1; });\n` },
    quiet: { "a.js": `${GL}renderer.setSize(window.innerWidth, window.innerHeight);\nwindow.addEventListener('pointermove', (e) => { pointer.x = (e.clientX / window.innerWidth) * 2 - 1; });\n` },
  },
  {
    id: "missing-target-arg",
    fire: { "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());\nconst p = mesh.getWorldPosition();\nconst size = new THREE.Box3().setFromObject(mesh).getSize();\nconsole.log(\`at \${mesh.getWorldScale()}\`);\n` },
    quiet: { "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());\nconst v = new THREE.Vector3();\nmesh.getWorldPosition( v );\nconst box = new THREE.Box3().setFromObject(mesh);\nbox.getSize( new THREE.Vector3() );\nbox.getCenter( v );\n// mesh.getWorldPosition();\nconst s = 'mesh.getWorldScale()';\nclass Panel { getSize() { return 1; } getCenter() { return 2; } area() { return this.getSize() * myPanel.getCenter(); } }\n`, "b.js": `${T}const box = { getSize() { return 1; } };\nbox.getSize();\n` },
  },
  {
    id: "render-args-swapped",
    fire: { "a.js": `${GL}renderer.render(camera, scene);\n` },
    quiet: { "a.js": `${GL}renderer.render(scene, camera);\ncomposer.render(delta);\n` },
  },

  {
    id: "raycast-pixel-coords",
    fire: {
      "a.js": `${GL}const raycaster = new THREE.Raycaster();
window.addEventListener("click", (event) => {
  raycaster.setFromCamera(new THREE.Vector2(event.clientX, event.clientY), camera);
});
`,
      "b.js": `${GL}const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
window.addEventListener("click", (e) => {
  mouse.set(e.pageX, e.pageY);
  raycaster.setFromCamera(mouse, camera);
});
`,
      "c.js": `${GL}const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
window.addEventListener("pointerdown", (e) => {
  pointer.x = e.offsetX;
  pointer.y = e.offsetY;
  raycaster.setFromCamera(pointer, camera);
});
`,
    },
    quiet: {
      "a.js": `${GL}const raycaster = new THREE.Raycaster();
window.addEventListener("click", (event) => {
  const r = renderer.domElement.getBoundingClientRect();
  const pointer = new THREE.Vector2(
    ((event.clientX - r.left) / r.width) * 2 - 1,
    -((event.clientY - r.top) / r.height) * 2 + 1
  );
  raycaster.setFromCamera(pointer, camera);
});
const drag = new THREE.Vector2(event.clientX, event.clientY);
`,
      "b.js": `${GL}const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
window.addEventListener("click", (e) => {
  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
});
`,
      "c.jsx": `${R3F}function Pick() {
  const raycaster = new THREE.Raycaster();
  useFrame((state) => raycaster.setFromCamera(state.pointer, state.camera));
  return null;
}
`,
    },
  },

  // ---- shadows, textures, loops ----
  {
    id: "cast-shadow-no-receiver",
    fire: { "a.js": `${GL}renderer.shadowMap.enabled = true;\nlight.castShadow = true;\nmesh.castShadow = true;\n` },
    quiet: { "a.js": `${GL}renderer.shadowMap.enabled = true;\nlight.castShadow = true;\nmesh.castShadow = true;\nground.receiveShadow = true;\n`, "b.js": `${T}sunLight.castShadow = true;\n` },
  },
  {
    id: "light-target-not-in-scene",
    fire: { "a.js": `${T}const sun = new THREE.DirectionalLight(0xffffff, 2);\nsun.position.set(5, 10, 5);\nsun.target.position.set(0, 0, -20);\nscene.add(sun);\n` },
    quiet: {
      "a.js": `${T}const sun = new THREE.DirectionalLight(0xffffff, 2);\nsun.target.position.set(0, 0, -20);\nscene.add(sun, sun.target);\nconst spot = new THREE.SpotLight(0xffffff);\nspot.target.position.copy(v);\nscene.add(spot.target);\nconst plain = new THREE.DirectionalLight(0xffffff);\nscene.add(plain);\nconst aim = new THREE.DirectionalLight(0xffffff);\naim.target.position.set(1, 2, 3);\naim.target = player;\nconst other = new THREE.Object3D();\nother.position.set(1, 2, 3);\n`,
    },
  },
  {
    id: "gltf-texture-flipy",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nconst tex = new THREE.TextureLoader().load('skin.png');\nnew GLTFLoader().load('a.glb', (gltf) => { gltf.scene.traverse((o) => { if (o.isMesh) o.material.map = tex; }); scene.add(gltf.scene); });\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nconst tex = new THREE.TextureLoader().load('skin.png');\ntex.flipY = false;\nnew GLTFLoader().load('a.glb', (gltf) => { gltf.scene.traverse((o) => { if (o.isMesh) o.material.map = tex; }); scene.add(gltf.scene); });\n` },
  },
  {
    id: "double-animation-loop",
    fire: { "a.js": `${GL}function animate() {\n  requestAnimationFrame(animate);\n  renderer.render(scene, camera);\n}\nrenderer.setAnimationLoop(animate);\n` },
    quiet: { "a.js": `${GL}function animate() {\n  renderer.render(scene, camera);\n}\nrenderer.setAnimationLoop(animate);\n` },
  },
  {
    id: "stencil-not-enabled",
    fire: { "a.js": `${GL}const m = new THREE.MeshBasicMaterial({ stencilWrite: true, stencilRef: 1 });\n` },
    quiet: { "a.js": `${T}const renderer = new THREE.WebGLRenderer({ stencil: true });\nconst m = new THREE.MeshBasicMaterial({ stencilWrite: true, stencilRef: 1 });\n` },
  },
  {
    id: "add-gltf-result",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nconst loader = new GLTFLoader();\nloader.load('a.glb', (gltf) => { scene.add(gltf); });\nconst model = await loader.loadAsync('b.glb');\nscene.add(model);\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nimport { FBXLoader } from 'three/addons/loaders/FBXLoader.js';\nconst loader = new GLTFLoader();\nloader.load('a.glb', (gltf) => { scene.add(gltf.scene); });\nnew FBXLoader().load('a.fbx', (fbx) => scene.add(fbx));\n` },
  },
  {
    id: "color-components-255",
    fire: { "a.js": `${T}new THREE.Color(255, 128, 0);\n` },
    quiet: { "a.js": `${T}new THREE.Color(1, 0.5, 0);\n` },
  },
  {
    id: "color-assign-number",
    fire: { "a.js": `${T}const material = new THREE.MeshStandardMaterial();\nmaterial.color = 0xff0000;\nlight.color = '#ffffff';\n` },
    quiet: { "a.js": `${T}const material = new THREE.MeshStandardMaterial();\nmaterial.color.set(0xff0000);\nlabel.style.color = '#ffffff';\n` },
  },
  {
    id: "readonly-transform-assign",
    fire: { "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry());\nmesh.position = new THREE.Vector3(1, 2, 3);\nmesh.rotation = new THREE.Euler(0, 1, 0);\nmesh.scale = 2;\nmesh.quaternion = new THREE.Quaternion();\n` },
    quiet: { "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry());\nmesh.position.set(1, 2, 3);\nmesh.position.x = 1;\nmesh.position.copy(v);\nmesh.scale.multiplyScalar(2);\nif (mesh.position == v) {}\nclass Particle { constructor() { this.position = new THREE.Vector3(); } }\nconst particle = { position: null };\nparticle.position = new THREE.Vector3();\nconst light = new THREE.PointLight();\nlight.color = '#ffffff';\n` },
  },
  {
    id: "scale-set-one-number",
    fire: { "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nmesh.scale.set(2);\n` },
    quiet: {
      "a.js": `${T}const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nmesh.scale.setScalar(2);\nmesh.scale.set(2, 2, 2);\nmesh.scale.set(...size);\nmesh.position.set(1, 0, 0);\nmesh.position.set(...coords);\nmesh.position.set(getPosition());\nconst example = 'mesh.scale.set(2)';\n`,
      "box.jsx": `${R3F}function Box({ ref }) {\n  useFrame(() => { ref.current.scale.set(getScale()); ref.current.position.set(1); });\n  return <mesh ref={ref} scale={2} />;\n}\n`,
    },
  },
  {
    id: "position-set-vector",
    fire: { "a.js": `${T}const target = new THREE.Vector3(1, 2, 3);\nconst mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nmesh.position.set(target);\n` },
    quiet: { "a.js": `${T}const target = new THREE.Vector3(1, 2, 3);\nconst mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nmesh.position.copy(target);\nmesh.position.set(target.x, target.y, target.z);\n` },
  },
  {
    id: "rotation-degrees",
    fire: { "a.js": `${T}mesh.rotation.x = 90;\ncube.rotation.set(0, 180, 0);\nplane.rotateX(-90);\ncube.rotateY(180);\nplane.geometry.rotateZ(-270);\nmesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 90);\nmesh.rotateOnAxis(new THREE.Vector3(0, 1, 0), 180);\nmesh.rotateOnWorldAxis(axis, -45);\n` },
    quiet: { "a.js": `${T}mesh.rotation.x = Math.PI / 2;\ncube.rotation.set(0, 1.5, 0);\nmesh.rotation.y = 0.90;\nmesh.rotateX(Math.PI / 2);\nmesh.rotateX(-Math.PI / 2);\nmesh.rotateY(0.5);\nmesh.rotateY(delta * 2);\nmesh.rotateZ(angle);\nmesh.rotateX(90.5);\nmesh.rotateX(0.90);\nmesh.rotateY(1800);\nmesh.rotateX(THREE.MathUtils.degToRad(90));\nmesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);\nmesh.rotateOnAxis(new THREE.Vector3(0, 1, 0), 0.02);\nmesh.rotateOnWorldAxis(axis, 90 * Math.PI / 180);\n` },
  },
  {
    id: "linewidth-ignored",
    fire: { "a.js": `${T}const m = new THREE.LineBasicMaterial({ color: 0xffffff, linewidth: 3 });\n` },
    quiet: { "a.js": `${T}import { LineMaterial } from 'three/addons/lines/LineMaterial.js';\nconst m = new LineMaterial({ linewidth: 3 });\nconst b = new THREE.LineBasicMaterial({ linewidth: 1 });\n` },
  },
  {
    id: "basic-material-lit-option",
    fire: { "a.js": `${T}const material = new THREE.MeshBasicMaterial({ color: 0xff8800, roughness: 0.5 });\nconst metal = new THREE.MeshBasicMaterial({ metalness: 0.8 });\nconst glow = new THREE.MeshBasicMaterial({ emissive: 0x222222 });\n` },
    quiet: { "a.js": `${T}const material = new THREE.MeshStandardMaterial({ color: 0xff8800, roughness: 0.5 });\nconst flat = new THREE.MeshBasicMaterial({ color: 0xff8800, transparent: true });\n` },
  },
  {
    id: "renderer-canvas-selector",
    fire: { "a.js": `${T}const renderer = new THREE.WebGLRenderer({ canvas: '#scene' });\nconst gpu = new THREE.WebGPURenderer({ canvas: "app" });\n` },
    quiet: { "a.js": `${T}const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('#scene') });\nconst other = new THREE.WebGLRenderer({ canvas });\nconst gpu = new THREE.WebGPURenderer({ canvas: document.getElementById('app') });\n` },
  },
  {
    id: "loop-called-not-passed",
    fire: { "a.js": `${T}function animate() { renderer.render(scene, camera); }\nrenderer.setAnimationLoop(animate());\nrequestAnimationFrame(animate());\n` },
    quiet: { "a.js": `${T}function animate() { renderer.render(scene, camera); }\nfunction makeLoop() { return () => renderer.render(scene, camera); }\nrenderer.setAnimationLoop(animate);\nrenderer.setAnimationLoop(() => animate());\nrenderer.setAnimationLoop(createLoop());\nrenderer.setAnimationLoop(makeLoop());\n` },
  },

  // ---- color ----
  {
    id: "composer-no-output-pass",
    fire: { "a.js": `${T}import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';\nconst composer = new EffectComposer(renderer);\n` },
    quiet: { "a.js": `${T}import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';\nimport { OutputPass } from 'three/addons/postprocessing/OutputPass.js';\nconst composer = new EffectComposer(renderer);\ncomposer.addPass(new OutputPass());\n` },
  },
  {
    id: "composer-double-gamma",
    fire: { "a.js": `${T}const composer = new EffectComposer(renderer);\ncomposer.addPass(new ShaderPass(GammaCorrectionShader));\ncomposer.addPass(new OutputPass());\n` },
    quiet: { "a.js": `${T}const composer = new EffectComposer(renderer);\ncomposer.addPass(new ShaderPass(FXAAShader));\ncomposer.addPass(new OutputPass());\n` },
  },
  {
    id: "env-map-intensity-ignored",
    fire: { "a.js": `${T}scene.environment = pmrem.fromScene(new RoomEnvironment()).texture;\nconst m = new THREE.MeshStandardMaterial({ envMapIntensity: 0.5 });\n` },
    quiet: { "a.js": `${T}scene.environment = pmrem.fromScene(new RoomEnvironment()).texture;\nscene.environmentIntensity = 0.5;\nconst m = new THREE.MeshStandardMaterial({ envMapIntensity: 0.5 });\n` },
  },

  // ---- renamed options and deprecations ----
  {
    id: "text-geometry-height",
    fire: { "a.js": `${T}const g = new TextGeometry('Hi', { font, size: 1, height: 0.2 });\n` },
    quiet: { "a.js": `${T}const g = new TextGeometry('Hi', { font, size: 1, depth: 0.2 });\nconst p = new THREE.PlaneGeometry(1, 1);\nconst o = { height: 2 };\n` },
  },
  {
    id: "reverse-depth-buffer-option",
    fire: { "a.js": `${T}const r = new THREE.WebGLRenderer({ reverseDepthBuffer: true });\n` },
    quiet: { "a.js": `${T}const r = new THREE.WebGLRenderer({ reversedDepthBuffer: true });\n` },
  },
  {
    id: "color-buffer-type-option",
    fire: { "a.js": `${GPU.split("\n")[0]}\nconst r = new THREE.WebGPURenderer({ colorBufferType: THREE.HalfFloatType });\n` },
    quiet: { "a.js": `${GPU.split("\n")[0]}\nconst r = new THREE.WebGPURenderer({ outputBufferType: THREE.HalfFloatType });\n` },
  },
  {
    id: "pcf-soft-shadow",
    fire: { "a.js": `${GL}renderer.shadowMap.type = THREE.PCFSoftShadowMap;\n` },
    quiet: { "a.js": `${GL}renderer.shadowMap.type = THREE.PCFShadowMap;\n` },
  },
  {
    id: "post-processing-renamed",
    fire: { "a.js": `${GPU}const post = new THREE.PostProcessing(renderer);\n` },
    quiet: { "a.js": `${GPU}const post = new THREE.RenderPipeline(renderer);\n` },
  },
  {
    id: "deprecated-api",
    fire: { "a.js": `${GPU}await renderer.renderAsync(scene, camera);\nconst m = new THREE.MeshPhysicalMaterial({ iridescenceThicknessRange: [100, 400] });\n` },
    quiet: { "a.js": `${GPU}await renderer.init();\nrenderer.render(scene, camera);\nconst m = new THREE.MeshPhysicalMaterial({ iridescenceThicknessMinimum: 100 });\nconst s = new AudioSource();\n` },
  },
  {
    id: "tsl-renamed",
    fire: { "a.js": "import { WebGPURenderer } from 'three/webgpu';\nimport { directionToColor, normalView } from 'three/tsl';\nconst c = directionToColor(normalView);\n" },
    quiet: { "a.js": "import { WebGPURenderer } from 'three/webgpu';\nimport { packNormalToRGB, normalView } from 'three/tsl';\nconst c = packNormalToRGB(normalView);\nconst directionToColor = 1;\n" },
  },
  {
    id: "dispose-without-super",
    fire: { "a.js": "import { InstancedMesh } from 'three';\nclass Trees extends InstancedMesh {\n  dispose() {\n    this.geometry.dispose();\n  }\n}\n" },
    quiet: { "a.js": "import { InstancedMesh, Mesh } from 'three';\nclass Trees extends InstancedMesh {\n  dispose() {\n    super.dispose();\n    this.geometry.dispose();\n  }\n}\nclass Box extends Mesh {\n  dispose() {\n    this.geometry.dispose();\n  }\n}\n" },
  },

  // ---- React Three Fiber ----
  {
    id: "r3f-set-state-in-frame",
    fire: { "a.jsx": `${R3F}function Box() {\n  const [x, setX] = useState(0);\n  useFrame((state, delta) => { setX(x + delta); });\n  return <mesh position-x={x} />;\n}\n` },
    quiet: { "a.jsx": `${R3F}function Box() {\n  const [hovered, setHovered] = useState(false);\n  const ref = useRef();\n  useFrame((state, delta) => { ref.current.rotation.x += delta; });\n  return <mesh ref={ref} onPointerOver={() => setHovered(true)} />;\n}\n` },
  },
  {
    id: "r3f-render-without-priority",
    fire: { "a.jsx": `${R3F}function Render() {\n  useFrame(({ gl, scene, camera }) => { gl.render(scene, camera); });\n  return null;\n}\n` },
    quiet: { "a.jsx": `${R3F}function Render() {\n  useFrame(({ gl, scene, camera }) => { gl.render(scene, camera); }, 1);\n  return null;\n}\n` },
  },
  {
    id: "r3f-new-in-render",
    fire: { "a.jsx": `${R3F}function Box() {\n  const geometry = new THREE.BoxGeometry();\n  return <mesh geometry={geometry} />;\n}\n` },
    quiet: { "a.jsx": `${R3F}function Box() {\n  const geometry = useMemo(() => new THREE.BoxGeometry(), []);\n  const onClick = () => { const m = new THREE.MeshBasicMaterial(); };\n  return <mesh geometry={geometry} onClick={onClick} />;\n}\n` },
  },
  // ---- TSL ----
  {
    id: "tsl-js-operator",
    fire: { "a.js": `${GPU}import { Fn, uv, time, vec3 } from 'three/tsl';\nconst m = new THREE.MeshBasicNodeMaterial();\nm.colorNode = Fn(() => {\n  const stripes = uv().x * 10.0;\n  return vec3(stripes.sin());\n})();\n` },
    quiet: { "a.js": `${GPU}import { Fn, uv, time, vec3 } from 'three/tsl';\nconst m = new THREE.MeshBasicNodeMaterial();\nconst count = 4;\nm.colorNode = Fn(() => {\n  const stripes = uv().x.mul(10.0 * count);\n  for (let i = 0; i < count - 1; i++) stripes.addAssign(i * 0.1);\n  return vec3(stripes.sin());\n})();\nconst label = 'a' + 'b';\n` },
  },
  {
    id: "tsl-js-condition",
    fire: { "a.js": `${GPU}import { Fn, uv, vec3 } from 'three/tsl';\nconst m = new THREE.MeshBasicNodeMaterial();\nm.colorNode = Fn(() => {\n  const c = vec3(0).toVar();\n  if (uv().x.greaterThan(0.5)) c.assign(vec3(1));\n  return c;\n})();\n` },
    quiet: { "a.js": `${GPU}import { Fn, If, uv, vec3, select } from 'three/tsl';\nconst m = new THREE.MeshBasicNodeMaterial();\nconst debug = false;\nm.colorNode = Fn(() => {\n  const c = vec3(0).toVar();\n  If(uv().x.greaterThan(0.5), () => { c.assign(vec3(1)); });\n  if (debug) c.assign(vec3(0.5));\n  return select(uv().y.lessThan(0.2), c, vec3(0));\n})();\n` },
  },
  {
    id: "tsl-assign-outside-fn",
    fire: { "a.js": `${GPU}import { uniform, vec3 } from 'three/tsl';\nconst tint = vec3(0).toVar();\ntint.assign(vec3(1, 0, 0));\n` },
    quiet: { "a.js": `${GPU}import { Fn, uniform, vec3 } from 'three/tsl';\nconst tint = uniform(vec3(0));\ntint.value.set(1, 0, 0);\nconst paint = (c) => { c.assign(vec3(1)); };\nconst m = new THREE.MeshBasicNodeMaterial();\nm.colorNode = Fn(() => { const c = vec3(0).toVar(); paint(c); return c; })();\n` },
  },
  // ---- correctness: resizing ----
  {
    id: "resize-no-renderer-size",
    fire: { "a.js": `${GL}renderer.setSize(window.innerWidth, window.innerHeight);\nconst scene = new THREE.Scene();\nconst camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 100);\nfunction onWindowResize() {\n  camera.aspect = window.innerWidth / window.innerHeight;\n  camera.updateProjectionMatrix();\n}\nwindow.addEventListener("resize", onWindowResize);\nrenderer.setAnimationLoop(() => renderer.render(scene, camera));\n` },
    quiet: { "a.js": `${GL}const scene = new THREE.Scene();\nconst camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\nfunction onWindowResize() {\n  camera.aspect = window.innerWidth / window.innerHeight;\n  camera.updateProjectionMatrix();\n  renderer.setSize(window.innerWidth, window.innerHeight);\n}\nwindow.addEventListener("resize", onWindowResize);\nrenderer.setAnimationLoop(() => renderer.render(scene, camera));\n` },
  },
  {
    id: "frame-rate-lerp",
    fire: { "a.js": `${T}renderer.setAnimationLoop(() => {\n  camera.position.lerp(target, 0.1);\n  renderer.render(scene, camera);\n});\n` },
    quiet: { "a.js": `${T}renderer.setAnimationLoop(() => {\n  camera.position.lerp(target, 1 - Math.exp(-6 * delta));\n  camera.position.x = THREE.MathUtils.damp(camera.position.x, 3, 6, delta);\n  renderer.render(scene, camera);\n});\n` },
  },
  {
    id: "exposure-without-tone-mapping",
    fire: { "a.js": `${T}const renderer = new THREE.WebGLRenderer();\nrenderer.toneMappingExposure = 1.5;\n` },
    quiet: { "a.js": `${T}const renderer = new THREE.WebGLRenderer();\nrenderer.toneMapping = THREE.ACESFilmicToneMapping;\nrenderer.toneMappingExposure = 1.5;\n` },
  },
  {
    id: "instances-never-placed",
    fire: { "a.js": `${T}const trees = new THREE.InstancedMesh(new THREE.ConeGeometry(), new THREE.MeshStandardMaterial(), 100);\nscene.add(trees);\n` },
    quiet: { "a.js": `${T}const trees = new THREE.InstancedMesh(new THREE.ConeGeometry(), new THREE.MeshStandardMaterial(), 100);\nfor (let i = 0; i < 100; i++) trees.setMatrixAt(i, m.makeTranslation(i, 0, 0));\nscene.add(trees);\n` },
  },
  {
    id: "second-animation-loop",
    fire: { "a.js": `${T}function animate() {\n  requestAnimationFrame(animate);\n  renderer.render(scene, camera);\n}\nanimate();\nrestartButton.addEventListener('click', () => { animate(); });\n` },
    quiet: { "a.js": `${T}let frame = 0;\nfunction animate() {\n  frame = requestAnimationFrame(animate);\n  renderer.render(scene, camera);\n}\nanimate();\nrestartButton.addEventListener('click', () => { cancelAnimationFrame(frame); animate(); });\n` },
  },
  {
    id: "keydown-movement",
    fire: { "a.js": `${T}addEventListener('keydown', (e) => {\n  if (e.key === 'w') player.position.z -= 0.5;\n});\n` },
    quiet: { "a.js": `${T}const keys = new Set();\naddEventListener('keydown', (e) => keys.add(e.code));\naddEventListener('keyup', (e) => keys.delete(e.code));\nrenderer.setAnimationLoop(() => {\n  if (keys.has('KeyW')) player.position.z -= 4 * delta;\n});\n` },
  },
  {
    id: "composer-no-render-pass",
    fire: { "a.js": `${T}import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';\nconst composer = new EffectComposer(renderer);\ncomposer.addPass(new UnrealBloomPass(new THREE.Vector2(512, 512), 1, 0.4, 0.8));\ncomposer.addPass(new OutputPass());\n` },
    quiet: { "a.js": `${T}import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';\nconst composer = new EffectComposer(renderer);\ncomposer.addPass(new RenderPass(scene, camera));\ncomposer.addPass(new UnrealBloomPass(new THREE.Vector2(512, 512), 1, 0.4, 0.8));\ncomposer.addPass(new OutputPass());\n` },
  },
  {
    id: "screenshot-empty",
    fire: { "a.js": `${T}const renderer = new THREE.WebGLRenderer();\nbutton.addEventListener('click', () => {\n  const url = renderer.domElement.toDataURL('image/png');\n  save(url);\n});\n` },
    quiet: { "a.js": `${T}const renderer = new THREE.WebGLRenderer();\nbutton.addEventListener('click', () => {\n  renderer.render(scene, camera);\n  const url = renderer.domElement.toDataURL('image/png');\n  save(url);\n});\n` },
  },
  {
    id: "remove-while-iterating",
    fire: { "a.js": `${T}function clearLevel() {\n  scene.children.forEach((child) => scene.remove(child));\n}\n` },
    quiet: { "a.js": `${T}function clearLevel() {\n  scene.clear();\n  [...level.children].forEach((child) => level.remove(child));\n  for (let i = level.children.length - 1; i >= 0; i--) level.remove(level.children[i]);\n}\n` },
  },
  {
    id: "physical-only-option",
    fire: { "a.js": `${T}const glass = new THREE.MeshStandardMaterial({ transmission: 1, roughness: 0 });\n` },
    quiet: { "a.js": `${T}const glass = new THREE.MeshPhysicalMaterial({ transmission: 1, roughness: 0, ior: 1.5 });\nconst wall = new THREE.MeshStandardMaterial({ roughness: 0.8 });\n` },
  },
  {
    id: "position-alias",
    fire: { "a.js": `${T}const start = mesh.position;\nfunction reset() { mesh.position.copy(start); }\nrenderer.setAnimationLoop(() => { mesh.position.x += 0.1; });\n` },
    quiet: { "a.js": `${T}const start = mesh.position.clone();\nfunction reset() { mesh.position.copy(start); }\nconst p = mesh.position;\np.x += 1;\n` },
  },
  {
    id: "alphamap-without-transparent",
    fire: { "a.js": `${T}const leafAlpha = new THREE.TextureLoader().load('/leaf-alpha.png');\nconst leaf = new THREE.MeshStandardMaterial({ alphaMap: leafAlpha });\n` },
    quiet: { "a.js": `${T}const leafAlpha = new THREE.TextureLoader().load('/leaf-alpha.png');\nconst leaf = new THREE.MeshStandardMaterial({ alphaMap: leafAlpha, alphaTest: 0.5 });\nconst soft = new THREE.MeshStandardMaterial({ alphaMap: leafAlpha, transparent: true });\nconst hashed = new THREE.MeshStandardMaterial({ alphaMap: leafAlpha, alphaHash: true });\n` },
  },
  {
    id: "opacity-without-transparent",
    fire: { "a.js": `${T}const glass = new THREE.MeshStandardMaterial({ color: 0x88ccff, opacity: 0.4 });\n` },
    quiet: { "a.js": `${T}const glass = new THREE.MeshStandardMaterial({ color: 0x88ccff, opacity: 0.4, transparent: true });\nconst solid = new THREE.MeshStandardMaterial({ opacity: 1 });\nconst hashed = new THREE.MeshStandardMaterial({ opacity: 0.5, alphaHash: true });\n` },
  },
  {
    id: "extrude-amount-option",
    fire: { "a.js": `${T}const shape = new THREE.Shape();\nconst geometry = new THREE.ExtrudeGeometry(shape, { amount: 5 });\n` },
    quiet: { "a.js": `${T}const shape = new THREE.Shape();\nconst geometry = new THREE.ExtrudeGeometry(shape, { depth: 5, bevelEnabled: false });\n` },
  },
  {
    id: "color-string-no-hash",
    fire: { "a.js": `${T}const material = new THREE.MeshStandardMaterial({ color: 'ff0000' });\n` },
    quiet: { "a.js": `${T}const material = new THREE.MeshStandardMaterial({ color: '#ff0000' });\nconst other = new THREE.MeshStandardMaterial({ color: 'red' });\nconst third = new THREE.Color(0xff0000);\n` },
  },
  {
    id: "raycast-hit-unchecked",
    fire: { "a.js": `${T}const raycaster = new THREE.Raycaster();\naddEventListener('click', () => {\n  const hits = raycaster.intersectObjects(scene.children);\n  hits[0].object.material.color.set('red');\n});\n` },
    quiet: { "a.js": `${T}const raycaster = new THREE.Raycaster();\naddEventListener('click', () => {\n  const hits = raycaster.intersectObjects(scene.children);\n  if (hits.length > 0) hits[0].object.material.color.set('red');\n  const point = hits[0]?.point;\n});\n` },
  },
  {
    id: "shader-fog-uniforms",
    fire: { "a.js": `${T}const material = new THREE.ShaderMaterial({ fog: true, uniforms: { uTime: { value: 0 } }, vertexShader: vs, fragmentShader: fs });\n` },
    quiet: { "a.js": `${T}const material = new THREE.ShaderMaterial({ fog: true, uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 } }]), vertexShader: vs, fragmentShader: fs });\n` },
  },
  {
    id: "normal-map-srgb",
    fire: { "a.js": `${T}const normals = new THREE.TextureLoader().load('/wall-normal.jpg');\nnormals.colorSpace = THREE.SRGBColorSpace;\nconst wall = new THREE.MeshStandardMaterial({ normalMap: normals });\n` },
    quiet: { "a.js": `${T}const color = new THREE.TextureLoader().load('/wall.jpg');\ncolor.colorSpace = THREE.SRGBColorSpace;\nconst normals = new THREE.TextureLoader().load('/wall-normal.jpg');\nconst wall = new THREE.MeshStandardMaterial({ map: color, normalMap: normals });\n` },
  },
  {
    id: "texture-repeat-no-wrap",
    fire: { "a.js": `${T}const tiles = new THREE.TextureLoader().load('/tiles.jpg');\ntiles.colorSpace = THREE.SRGBColorSpace;\ntiles.repeat.set(4, 4);\n` },
    quiet: { "a.js": `${T}const tiles = new THREE.TextureLoader().load('/tiles.jpg');\ntiles.wrapS = tiles.wrapT = THREE.RepeatWrapping;\ntiles.repeat.set(4, 4);\nconst atlas = new THREE.TextureLoader().load('/atlas.jpg');\natlas.repeat.set(0.25, 0.25);\n` },
  },
  {
    id: "canvas-texture-color-space",
    fire: { "a.js": `${T}const canvas = document.createElement('canvas');\ncanvas.getContext('2d').fillRect(0, 0, 10, 10);\nconst label = new THREE.CanvasTexture(canvas);\nconst material = new THREE.MeshBasicMaterial({ map: label });\n` },
    quiet: { "a.js": `${T}const canvas = document.createElement('canvas');\ncanvas.getContext('2d').fillRect(0, 0, 10, 10);\nconst label = new THREE.CanvasTexture(canvas);\nlabel.colorSpace = THREE.SRGBColorSpace;\nconst material = new THREE.MeshBasicMaterial({ map: label });\nconst data = new THREE.CanvasTexture(canvas);\nconst m2 = new THREE.MeshBasicMaterial({ roughnessMap: data });\n` },
  },
  {
    id: "video-texture-autoplay",
    fire: { "a.js": `${T}const video = document.createElement('video');\nvideo.src = '/intro.mp4';\nvideo.play();\nconst screen = new THREE.VideoTexture(video);\nscreen.colorSpace = THREE.SRGBColorSpace;\n` },
    quiet: { "a.js": `${T}const video = document.createElement('video');\nvideo.src = '/intro.mp4';\nvideo.muted = true;\nvideo.playsInline = true;\nvideo.play();\nconst screen = new THREE.VideoTexture(video);\nscreen.colorSpace = THREE.SRGBColorSpace;\n` },
  },
  {
    id: "cast-shadow-on-group",
    fire: { "a.js": `${T}new GLTFLoader().load('/robot.glb', (gltf) => {\n  gltf.scene.castShadow = true;\n  scene.add(gltf.scene);\n});\n` },
    quiet: { "a.js": `${T}new GLTFLoader().load('/robot.glb', (gltf) => {\n  gltf.scene.traverse((o) => { if (o.isMesh) o.castShadow = true; });\n  scene.add(gltf.scene);\n});\n` },
  },
  {
    id: "mixer-milliseconds",
    fire: { "a.js": `${GL}const mixer = new THREE.AnimationMixer(model);\nrenderer.setAnimationLoop((time) => {\n  mixer.update(time);\n  renderer.render(scene, camera);\n});\n` },
    quiet: { "a.js": `${GL}const mixer = new THREE.AnimationMixer(model);\nconst timer = new THREE.Timer();\nrenderer.setAnimationLoop((time) => {\n  timer.update(time);\n  mixer.update(timer.getDelta());\n  renderer.render(scene, camera);\n});\n`, "b.jsx": `${R3F}function Rig() {\n  const mixer = new THREE.AnimationMixer(model);\n  useFrame((state, delta) => { mixer.update(delta); });\n  return null;\n}\n` },
  },
  {
    id: "loader-return-value",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nconst model = new GLTFLoader().load('/robot.glb');\nscene.add(model);\nconst loader = new GLTFLoader();\nconst other = loader.load('/other.glb');\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nconst texture = new THREE.TextureLoader().load('/wood.jpg');\nconst gltf = await new GLTFLoader().loadAsync('/robot.glb');\nscene.add(gltf.scene);\nconst loader = new GLTFLoader();\nloader.load('a.glb', (gltf) => scene.add(gltf.scene));\n` },
  },
  {
    id: "matrix-auto-update-off",
    fire: { "a.js": `${T}const rock = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nrock.matrixAutoUpdate = false;\nrock.position.set(4, 0, 2);\nscene.add(rock);\n` },
    quiet: { "a.js": `${T}const rock = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial());\nrock.matrixAutoUpdate = false;\nrock.position.set(4, 0, 2);\nrock.updateMatrix();\nscene.add(rock);\n` },
  },
  {
    id: "raycast-not-recursive",
    fire: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nnew GLTFLoader().load('/robot.glb', (gltf) => {\n  const robot = gltf.scene;\n  scene.add(robot);\n  addEventListener('click', () => {\n    const hits = raycaster.intersectObject(robot, false);\n    if (hits.length) select(robot);\n  });\n});\n` },
    quiet: { "a.js": `${T}import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nnew GLTFLoader().load('/robot.glb', (gltf) => {\n  const robot = gltf.scene;\n  scene.add(robot);\n  addEventListener('click', () => {\n    const hits = raycaster.intersectObject(robot);\n    const ground = raycaster.intersectObject(floorMesh, false);\n    if (hits.length) select(robot);\n  });\n});\n` },
  },
  // ---- cameras ----
  {
    id: "projection-not-updated",
    fire: {
      "a.js": `${T}const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\naddEventListener('wheel', () => {\n  camera.zoom += 0.1;\n});\n`,
    },
    quiet: {
      "a.js": `${T}const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);\ncamera.near = 0.5;\naddEventListener('wheel', () => {\n  camera.zoom += 0.1;\n  camera.updateProjectionMatrix();\n});\nconst settings = { zoom: 1 };\nsettings.zoom = 2;\n`,
    },
  },
  // ---- cameras ----
  {
    id: "shadow-camera-not-updated",
    fire: {
      "a.js": `${T}const sun = new THREE.DirectionalLight();\naddEventListener('click', () => {\n  sun.shadow.camera.left = -50;\n  sun.shadow.camera.right = 50;\n});\n`,
    },
    quiet: {
      "a.js": `${T}const sun = new THREE.DirectionalLight();\nsun.shadow.camera.left = -50;\naddEventListener('click', () => {\n  sun.shadow.camera.right = 50;\n  sun.shadow.camera.updateProjectionMatrix();\n});\n`,
    },
  },
];
