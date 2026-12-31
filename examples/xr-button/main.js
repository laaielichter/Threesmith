import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';

// A button in the scene that a controller presses: point at it and pull the trigger.
const renderer = new THREE.WebGLRenderer( { antialias: false } );
renderer.setPixelRatio( 1 );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.xr.enabled = true;
document.body.append( renderer.domElement, VRButton.createButton( renderer ) );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0x334455 );
scene.add( new THREE.HemisphereLight( 0xffffff, 0x444444, 3 ) );

const camera = new THREE.PerspectiveCamera( 70, window.innerWidth / window.innerHeight, 0.1, 50 );
camera.position.set( 0, 1.6, 0 );

const button = new THREE.Mesh( new THREE.BoxGeometry( 0.3, 0.3, 0.1 ), new THREE.MeshStandardMaterial( { color: 0xcc3333 } ) );
button.name = 'button';
button.position.set( 0, 1.4, - 1.5 );
button.userData.presses = 0;

const floor = new THREE.Mesh( new THREE.PlaneGeometry( 8, 8 ), new THREE.MeshStandardMaterial( { color: 0x667788 } ) );
floor.rotation.x = - Math.PI / 2;
scene.add( button, floor );

const raycaster = new THREE.Raycaster();

for ( const index of [ 0, 1 ] ) {

	const controller = renderer.xr.getController( index );
	controller.addEventListener( 'selectstart', () => {

		raycaster.setFromXRController( controller );
		if ( raycaster.intersectObject( button ).length === 0 ) return;
		button.userData.presses ++;
		button.material.color.set( 0x33cc33 );

	} );
	scene.add( controller );

}

window.addEventListener( 'resize', () => {

	if ( renderer.xr.isPresenting ) return;
	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight );

} );

renderer.setAnimationLoop( () => renderer.render( scene, camera ) );
