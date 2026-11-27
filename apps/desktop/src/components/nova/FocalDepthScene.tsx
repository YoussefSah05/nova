//! On-demand depth geometry behind Home artwork. No animation loop or pointer capture.
import { Canvas } from "@react-three/fiber";

function Panels({ color }: { color: string | null }) {
  const tint = color ? `rgb(${color})` : "#b77735";
  return (
    <group position={[1.9, 0.2, 0]} rotation={[0, -0.26, 0]}>
      <mesh position={[1.4, 0.55, -2.6]} rotation={[0, -0.24, 0.1]}>
        <planeGeometry args={[2.1, 2.9]} />
        <meshBasicMaterial color={tint} transparent opacity={0.12} depthWrite={false} />
      </mesh>
      <mesh position={[2.25, -0.55, -1.8]} rotation={[0, -0.4, -0.12]}>
        <planeGeometry args={[1.75, 2.45]} />
        <meshBasicMaterial color="#edbb78" transparent opacity={0.11} depthWrite={false} />
      </mesh>
      <mesh position={[0.85, -0.9, -1.2]} rotation={[0, 0.18, 0.2]}>
        <planeGeometry args={[1.3, 1.85]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.06} depthWrite={false} />
      </mesh>
    </group>
  );
}

export default function FocalDepthScene({ color }: { color: string | null }) {
  return (
    <div className="focal-depth" aria-hidden>
      <Canvas
        frameloop="demand"
        dpr={[1, 1.5]}
        gl={{ alpha: true, antialias: false, powerPreference: "low-power" }}
        camera={{ position: [0, 0, 6], fov: 48 }}
      >
        <Panels color={color} />
      </Canvas>
    </div>
  );
}
