import React from 'react';
import { SpatialTravelCanvas } from './SpatialTravelCanvas';

/**
 * Pure black (#000000) obsidian stage powered by the volumetric Three.js 3D
 * travel corridor with minimal vignette so 3D portals and depth rails remain bold.
 */
export const AppBackground: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#000000]"
    >
      {/* Live 3D Three.js volumetric corridor */}
      <SpatialTravelCanvas />

      {/* Warm radial golden core glow centered in tunnel horizon */}
      <div
        className="absolute left-1/2 top-[34%] h-[540px] w-[720px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-25 blur-[130px]"
        style={{
          background:
            'radial-gradient(circle, rgba(255, 208, 123, 0.34) 0%, rgba(212, 162, 76, 0.1) 45%, rgba(0, 0, 0, 0) 75%)',
        }}
      />

      {/* Light edge vignette only — keeps 3D portals and particles brightly visible */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 35%, rgba(0,0,0,0.42) 100%)',
        }}
      />

      {/* Matte anodized obsidian grain */}
      <div className="obsidian-grain absolute inset-0" />
    </div>
  );
};
