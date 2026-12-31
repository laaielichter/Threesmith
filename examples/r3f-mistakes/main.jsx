// A small React Three Fiber scene with the mistakes coding agents make most in R3F.
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Canvas, useFrame, useGLTF } from '@react-three/fiber';
import * as THREE from 'three';

function Robot() {
  const ref = useRef();
  const [count, setCount] = useState( 0 );
  // A new material in the component body is made again on every render.
  const material = new THREE.MeshStandardMaterial( { color: 0x44aa88 } );
  // The model is loaded without a Suspense boundary above it.
  const { scene } = useGLTF( '/models/robot.glb' );

  useFrame( ( state ) => {
    // React state set on every frame re-renders the whole scene 60 times a second.
    setCount( ( value ) => value + 1 );
    // A clone() on every frame allocates and stutters.
    const next = state.clock.elapsedTime.toFixed( 0 );
    ref.current.position.copy( ref.current.position.clone().setY( Number( next ) % 2 ) );
    // R3F already renders every frame; this draws it a second time.
    state.gl.render( state.scene, state.camera );
  } );

  return (
    <group ref={ ref }>
      <mesh material={ material }>
        <boxGeometry args={ [ 1, 1, 1 ] } />
      </mesh>
      <primitive object={ scene } position={ [ 2, 0, 0 ] } />
      <meshStandardMaterial />
      <span>{ count }</span>
    </group>
  );
}

function App() {
  // frameloop="demand" renders only on changes, and nothing calls invalidate().
  return (
    <Canvas role="img" aria-label="A robot and a spinning box" frameloop="demand" camera={ { position: [ 3, 2, 5 ] } }>
      <ambientLight intensity={ 1 } />
      <directionalLight position={ [ 3, 5, 4 ] } />
      <Robot />
    </Canvas>
  );
}

createRoot( document.getElementById( 'root' ) ).render( <App /> );
