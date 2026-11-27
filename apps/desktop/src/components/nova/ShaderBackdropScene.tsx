//! The WebGL half of `ShaderBackdrop`, in its own chunk (three + fiber +
//! shadergradient load only when a backdrop first shows).

import { ShaderGradient, ShaderGradientCanvas } from "@shadergradient/react";

export default function ShaderBackdropScene({
  colors,
  speed,
}: {
  colors: [string, string, string];
  speed: number;
}) {
  return (
    <ShaderGradientCanvas
      className="absolute inset-0"
      pointerEvents="none"
      pixelDensity={1}
      fov={45}
      lazyLoad={false}
      powerPreference="low-power"
    >
      <ShaderGradient
        control="props"
        type="waterPlane"
        animate="on"
        uSpeed={speed}
        uStrength={1.6}
        uDensity={1.1}
        uFrequency={4}
        uAmplitude={0}
        positionX={0}
        positionY={0}
        positionZ={0}
        rotationX={50}
        rotationY={0}
        rotationZ={-60}
        color1={colors[0]}
        color2={colors[1]}
        color3={colors[2]}
        reflection={0.1}
        cAzimuthAngle={180}
        cPolarAngle={80}
        cDistance={2.8}
        cameraZoom={9.1}
        lightType="3d"
        brightness={1}
        grain="on"
        grainBlending={0.3}
      />
    </ShaderGradientCanvas>
  );
}
