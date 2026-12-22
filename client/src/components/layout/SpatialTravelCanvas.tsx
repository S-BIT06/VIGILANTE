import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';

/**
 * High-immersion Three.js 3D spatial corridor inspired by techfest.org:
 * - Volumetric octagonal chamfered portal arches with glowing molten-gold rims
 *   and translucent obsidian armor frames so depth travel is unmistakable.
 * - Flanking 3D floating obsidian monolith pylons with burnished gold edges
 *   passing directly alongside the camera viewport on scroll.
 * - Dual perspective runway rails & glowing energy nodes receding into pure #000000 void.
 * - Scroll velocity drives FOV warp & Z-camera flight speed so scrolling feels
 *   like physically traveling deeper into the 3D UI space.
 */
export const SpatialTravelCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x000000, 0.0115);

    const camera = new THREE.PerspectiveCamera(
      68,
      window.innerWidth / window.innerHeight,
      0.1,
      260,
    );

    // Sweeping 3D curved flight path
    const spline = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.3, 12),
      new THREE.Vector3(3.4, 1.1, -34),
      new THREE.Vector3(-3.8, -0.8, -82),
      new THREE.Vector3(3.2, 0.9, -132),
      new THREE.Vector3(-2.6, -0.3, -184),
      new THREE.Vector3(0, 0.2, -236),
    ]);

    const disposables: Array<{ dispose: () => void }> = [];

    // 1. Volumetric Octagonal Portal Gates (Torus rim + inner gold wireframe + corner beacons)
    const portalGroup = new THREE.Group();
    const portalCount = 22;

    const primaryRimGeo = new THREE.TorusGeometry(9.5, 0.075, 8, 8);
    const secondaryRimGeo = new THREE.TorusGeometry(7.6, 0.045, 8, 8);
    const outerFrameGeo = new THREE.TorusGeometry(12.2, 0.035, 6, 8);
    const beaconGeo = new THREE.OctahedronGeometry(0.24, 0);
    disposables.push(primaryRimGeo, secondaryRimGeo, outerFrameGeo, beaconGeo);

    const brightGoldMat = new THREE.MeshBasicMaterial({
      color: 0xffd07b,
      transparent: true,
      opacity: 0.72,
    });
    const burnishedMat = new THREE.MeshBasicMaterial({
      color: 0xd4a24c,
      transparent: true,
      opacity: 0.48,
    });
    const deepFrameMat = new THREE.MeshBasicMaterial({
      color: 0x5c4623,
      transparent: true,
      opacity: 0.52,
    });
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xffd07b,
      transparent: true,
      opacity: 0.95,
    });
    disposables.push(brightGoldMat, burnishedMat, deepFrameMat, beaconMat);

    const portalRings: THREE.Group[] = [];
    for (let i = 0; i < portalCount; i++) {
      const t = i / (portalCount - 1);
      const pos = spline.getPointAt(t);
      const tangent = spline.getTangentAt(t);

      const gate = new THREE.Group();
      gate.position.copy(pos);
      gate.lookAt(pos.clone().add(tangent));

      const mainRim = new THREE.Mesh(
        primaryRimGeo,
        i % 2 === 0 ? brightGoldMat : burnishedMat,
      );
      mainRim.rotation.z = Math.PI / 8;

      const innerRim = new THREE.Mesh(
        secondaryRimGeo,
        i % 3 === 0 ? brightGoldMat : deepFrameMat,
      );

      const outerRim = new THREE.Mesh(outerFrameGeo, deepFrameMat);
      outerRim.rotation.z = Math.PI / 8;

      gate.add(mainRim, innerRim, outerRim);

      // 4 Glowing beacons mounted on major portal vertices
      for (let b = 0; b < 4; b++) {
        const angle = (b / 4) * Math.PI * 2 + Math.PI / 4;
        const beacon = new THREE.Mesh(beaconGeo, beaconMat);
        beacon.position.set(Math.cos(angle) * 9.5, Math.sin(angle) * 9.5, 0);
        gate.add(beacon);
      }

      portalRings.push(gate);
      portalGroup.add(gate);
    }
    scene.add(portalGroup);

    // 2. Flanking 3D Floating Obsidian Armor Monoliths with Gold Wireframe Edges
    const monolithGeo = new THREE.BoxGeometry(1.4, 5.2, 1.4);
    const monolithEdgeGeo = new THREE.EdgesGeometry(monolithGeo);
    const obsidianMat = new THREE.MeshBasicMaterial({
      color: 0x09090b,
      transparent: true,
      opacity: 0.88,
    });
    const monolithLineMat = new THREE.LineBasicMaterial({
      color: 0xd4a24c,
      transparent: true,
      opacity: 0.65,
    });
    disposables.push(monolithGeo, monolithEdgeGeo, obsidianMat, monolithLineMat);

    const monoliths: THREE.Group[] = [];
    for (let i = 0; i < 24; i++) {
      const t = (i + 0.5) / 25;
      const basePos = spline.getPointAt(t);
      const side = i % 2 === 0 ? -1 : 1;
      const mGroup = new THREE.Group();
      mGroup.position.set(
        basePos.x + side * (7.2 + (i % 3) * 1.6),
        basePos.y + ((i % 5) - 2) * 1.5,
        basePos.z,
      );
      mGroup.rotation.set(i * 0.2, i * 0.4, side * 0.18);

      const solid = new THREE.Mesh(monolithGeo, obsidianMat);
      const wire = new THREE.LineSegments(monolithEdgeGeo, monolithLineMat);
      mGroup.add(solid, wire);
      monoliths.push(mGroup);
      scene.add(mGroup);
    }

    // 3. Illuminated Runway Grids (Floor & Ceiling)
    const floorGrid = new THREE.GridHelper(320, 72, 0xd4a24c, 0x262016);
    floorGrid.position.set(0, -8.8, -110);
    scene.add(floorGrid);

    const ceilGrid = new THREE.GridHelper(320, 72, 0x8f703b, 0x181510);
    ceilGrid.position.set(0, 8.8, -110);
    scene.add(ceilGrid);

    // 4. Longitudinal Glowing Runway Tubes following the spline
    const runwayMat = new THREE.MeshBasicMaterial({
      color: 0xf5a642,
      transparent: true,
      opacity: 0.55,
    });
    disposables.push(runwayMat);

    for (const [ox, oy] of [
      [-6.8, -5.2],
      [6.8, -5.2],
      [-6.8, 5.2],
      [6.8, 5.2],
    ]) {
      const railCurve = new THREE.CatmullRomCurve3(
        spline.getPoints(30).map((p) => new THREE.Vector3(p.x + ox, p.y + oy, p.z)),
      );
      const tubeGeo = new THREE.TubeGeometry(railCurve, 80, 0.045, 5, false);
      disposables.push(tubeGeo);
      scene.add(new THREE.Mesh(tubeGeo, runwayMat));
    }

    // 5. High-Speed 3D Amber Warp Streaks (LineSegments streaming along Z)
    const streakCount = 260;
    const streakPos = new Float32Array(streakCount * 6);
    const streakSeeds: Array<{ x: number; y: number; z: number; len: number }> = [];
    for (let i = 0; i < streakCount; i++) {
      const x = (Math.random() - 0.5) * 26;
      const y = (Math.random() - 0.5) * 18;
      const z = 14 - Math.random() * 250;
      const len = 1.2 + Math.random() * 2.5;
      streakSeeds.push({ x, y, z, len });
      streakPos[i * 6] = x;
      streakPos[i * 6 + 1] = y;
      streakPos[i * 6 + 2] = z;
      streakPos[i * 6 + 3] = x;
      streakPos[i * 6 + 4] = y;
      streakPos[i * 6 + 5] = z - len;
    }
    const streakGeo = new THREE.BufferGeometry();
    streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3));
    const streakMat = new THREE.LineBasicMaterial({
      color: 0xffd07b,
      transparent: true,
      opacity: 0.68,
    });
    disposables.push(streakGeo, streakMat);
    scene.add(new THREE.LineSegments(streakGeo, streakMat));

    // Dynamic flight state: scroll position, scroll velocity, mouse parallax, route warp
    let targetScrollT = 0;
    let currentScrollT = 0;
    let prevScrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    let scrollVelocity = 0;
    let mouseX = 0;
    let mouseY = 0;
    let smoothMouseX = 0;
    let smoothMouseY = 0;
    let warpSpeed = 0;
    let timeAcc = 0;

    const updateScroll = () => {
      const maxScroll = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      const y = window.scrollY;
      scrollVelocity = Math.min(1.6, scrollVelocity + Math.abs(y - prevScrollY) * 0.0045);
      prevScrollY = y;
      targetScrollT = Math.max(0, Math.min(1, y / maxScroll));
    };
    updateScroll();

    const onMouseMove = (e: MouseEvent) => {
      mouseX = (e.clientX / window.innerWidth - 0.5) * 2;
      mouseY = (e.clientY / window.innerHeight - 0.5) * 2;
    };

    const onWarp = () => {
      warpSpeed = 1.4;
    };

    const onResize = () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    };

    window.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('vigilante:warp', onWarp);
    window.addEventListener('resize', onResize);

    let rafId = 0;
    const renderFrame = () => {
      if (!reducedMotion) {
        timeAcc += 0.012;
        warpSpeed *= 0.91;
        scrollVelocity *= 0.88;
      }

      currentScrollT += (targetScrollT - currentScrollT) * 0.085;
      smoothMouseX += (mouseX - smoothMouseX) * 0.06;
      smoothMouseY += (mouseY - smoothMouseY) * 0.06;

      // Travel aggressively along the spline as user scrolls (0.02 -> 0.88)
      const idleSlide = reducedMotion ? 0 : (Math.sin(timeAcc * 0.35) + 1) * 0.012;
      const t = Math.min(0.92, Math.max(0.015, currentScrollT * 0.82 + idleSlide + warpSpeed * 0.04));
      const lookT = Math.min(0.99, t + 0.055);

      const camPos = spline.getPointAt(t);
      const lookPos = spline.getPointAt(lookT);

      camera.position.set(
        camPos.x + smoothMouseX * 1.45,
        camPos.y - smoothMouseY * 0.95,
        camPos.z,
      );
      camera.lookAt(
        lookPos.x + smoothMouseX * 0.6,
        lookPos.y - smoothMouseY * 0.4,
        lookPos.z,
      );

      // Subtle cockpit banking + dynamic warp FOV kick while scrolling fast or switching routes
      camera.rotation.z += -smoothMouseX * 0.045;
      camera.fov = 68 + Math.min(22, scrollVelocity * 11 + warpSpeed * 16);
      camera.updateProjectionMatrix();

      // Rotate portals and floating monoliths dynamically as user travels past them
      portalRings.forEach((ring, idx) => {
        ring.rotation.z =
          timeAcc * (idx % 2 === 0 ? 0.14 : -0.14) + currentScrollT * (idx % 2 === 0 ? 1.4 : -1.4);
      });

      monoliths.forEach((m, idx) => {
        m.rotation.y += reducedMotion ? 0 : 0.004 * (idx % 2 === 0 ? 1 : -1);
      });

      // Stream warp streaks dynamically based on scroll velocity & route transitions
      if (!reducedMotion) {
        const attr = streakGeo.getAttribute('position') as THREE.BufferAttribute;
        const speed = 0.22 + scrollVelocity * 1.65 + warpSpeed * 3.4;
        const stretch = 1 + scrollVelocity * 2.5 + warpSpeed * 4.5;

        for (let i = 0; i < streakCount; i++) {
          const s = streakSeeds[i];
          s.z += speed;
          if (s.z > camera.position.z + 8) {
            s.z = camera.position.z - 220;
          }
          const idx = i * 6;
          streakPos[idx] = s.x;
          streakPos[idx + 1] = s.y;
          streakPos[idx + 2] = s.z;
          streakPos[idx + 3] = s.x;
          streakPos[idx + 4] = s.y;
          streakPos[idx + 5] = s.z - s.len * stretch;
        }
        attr.needsUpdate = true;
      }

      renderer.render(scene, camera);
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('vigilante:warp', onWarp);
      window.removeEventListener('resize', onResize);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
    />
  );
};
