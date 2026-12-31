import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer(); renderer.setSize(320, 240); document.body.appendChild(renderer.domElement);
renderer.domElement.style.touchAction = 'none';
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x203040);
const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100); camera.position.z = 6;
const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0xffffff })); box.name = 'box'; scene.add(box);
const seen = window.seen = { touchAtLoad: 'ontouchstart' in window, touches: 0, clicks: 0, pads: 0, padsAtLoad: navigator.getGamepads().filter(Boolean).length, held: [] };
let last = [];
const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
const points = (e) => [...e.touches].map((t) => ({ clientX: t.clientX, clientY: t.clientY }));
addEventListener('touchstart', (e) => { last = points(e); seen.touches = Math.max(seen.touches, last.length); });
addEventListener('touchmove', (e) => {
  const now = points(e);
  if (now.length === 1) box.position.x += (now[0].clientX - last[0].clientX) / 100;
  else box.scale.multiplyScalar(spread(now) / spread(last));
  last = now;
});
addEventListener('click', () => { seen.clicks++; box.position.y = 1; });
addEventListener('gamepadconnected', (e) => { seen.pads++; seen.id = e.gamepad.id; });
let before = 0;
renderer.setAnimationLoop((t) => {
  const pad = navigator.getGamepads()[0], dt = (t - before) / 1000; before = t;
  if (pad) {
    box.position.x += pad.axes[0] * 2 * dt;
    pad.buttons.forEach((b, i) => { if (b.pressed && !seen.held.includes(i)) seen.held.push(i); });
    if (pad.buttons[0].pressed) box.position.y = 1;
  }
  renderer.render(scene, camera);
});
