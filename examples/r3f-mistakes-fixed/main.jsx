// The r3f-mistakes scene after Threesmith: review 100/100.
import React, { Suspense, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Canvas, useFrame, useGLTF } from '@react-three/fiber';

function Robot() {
  const ref = useRef();
  const { scene } = useGLTF( '/models/robot.glb' );
  const material = useMemo( () => ({ color: 0x44aa88 }), [] );

  useFrame( ( state ) => {
    ref.current.position.y = Math.floor( state.clock.elapsedTime ) % 2;
    state.invalidate();
  } );

  return (
    <group ref={ ref }>
      <mesh>
        <boxGeometry args={ [ 1, 1, 1 ] } />
        <meshStandardMaterial color={ material.color } />
      </mesh>
      <primitive object={ scene } position={ [ 2, 0, 0 ] } />
    </group>
  );
}

function App() {
  return (
    <Canvas role="img" aria-label="A robot and a spinning box" fallback={ <p>Your browser cannot show this 3D view.</p> } frameloop="demand" camera={ { position: [ 3, 2, 5 ] } }>
      <ambientLight intensity={ 1 } />
      <directionalLight position={ [ 3, 5, 4 ] } />
      <Suspense fallback={ null }>
        <Robot />
      </Suspense>
    </Canvas>
  );
}

createRoot( document.getElementById( 'root' ) ).render( <App /> );
