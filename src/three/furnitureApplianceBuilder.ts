import * as THREE from 'three';
import { FurnitureItem } from '../types/design';
import { getFurnitureEffectiveHeight } from '../data/furnitureApplianceLibrary';

export interface FurnitureResourceTracker {
  trackGeo: <T extends THREE.BufferGeometry>(geo: T) => T;
  trackMat: <T extends THREE.Material>(mat: T) => T;
}

function parseHexColor(color: string | undefined, fallback: number): number {
  if (!color || typeof color !== 'string') return fallback;
  const cleaned = color.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  return parseInt(cleaned, 16);
}

/**
 * Builds a realistic, composite 4–14 part parametric 3D model for every furniture
 * and household appliance item in BlueSpace's F. Furniture & Appliances Library.
 *
 * Conventions:
 * - Bottom-center pivot at local y = 0 so every floor item sits flush on the floor slab,
 *   and wall/countertop items sit flush at `elevationZ` without floating.
 * - Real-world dimensions `(w, h, d)` drive all proportions parametrically.
 * - All geometries and materials are tracked via `tracker` for zero GPU leaks.
 */
export function buildParametricFurnitureOrAppliance(
  item: FurnitureItem,
  tracker: FurnitureResourceTracker
): THREE.Group {
  const g = new THREE.Group();
  const { trackGeo, trackMat } = tracker;

  const w = Math.max(0.12, item.width);
  const d = Math.max(0.06, item.depth);
  const h = Math.max(0.08, getFurnitureEffectiveHeight(item));

  const addBox = (
    bw: number,
    bh: number,
    bd: number,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
    cast = true
  ) => {
    const m = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(Math.max(0.01, bw), Math.max(0.01, bh), Math.max(0.01, bd))),
      mat
    );
    m.position.set(px, py, pz);
    m.castShadow = cast;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  const addCyl = (
    rt: number,
    rb: number,
    ch: number,
    segs: number,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
    cast = true
  ) => {
    const m = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(Math.max(0.005, rt), Math.max(0.005, rb), Math.max(0.01, ch), segs)),
      mat
    );
    m.position.set(px, py, pz);
    m.castShadow = cast;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  // Shared PBR material factories with realistic roughness/metalness contrast
  const makeWood = (fallback = 0x5c3d28) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: parseHexColor(item.color, fallback),
        roughness: 0.58,
        metalness: 0.05,
      })
    );
  const makeFabric = (fallback = 0x334155) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: parseHexColor(item.color, fallback),
        roughness: 0.88,
        metalness: 0.0,
      })
    );
  const makeEnamel = (fallback = 0xf1f5f9) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: parseHexColor(item.color, fallback),
        roughness: 0.2,
        metalness: 0.14,
      })
    );
  const makeSteel = (fallback = 0xb8c4d0) =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: parseHexColor(item.color, fallback),
        roughness: 0.24,
        metalness: 0.86,
      })
    );
  const darkMetal = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.32, metalness: 0.78 }));
  const chromeMat = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.14, metalness: 0.94 }));
  const oledGlass = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.08, metalness: 0.35 }));
  const smokedGlass = () =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.1,
        metalness: 0.25,
        transparent: true,
        opacity: 0.78,
      })
    );
  const marbleMat = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.24, metalness: 0.08 }));
  const ledCyan = () =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: new THREE.Color(0x00a8ff),
        emissiveIntensity: 1.2,
        roughness: 0.2,
      })
    );
  const ledWarm = () =>
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfde68a,
        emissive: new THREE.Color(0xff9d00),
        emissiveIntensity: 1.1,
        roughness: 0.2,
      })
    );
  const linenMat = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9, metalness: 0.0 }));
  const accentFabric = () =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.8, metalness: 0.0 }));

  switch (item.kind) {
    // ── BEDROOM ────────────────────────────────────────────────────────
    case 'bed':
    case 'single-bed': {
      const wood = makeWood(0x5c3d28);
      const headFabric = trackMat(new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.88, metalness: 0.0 }));
      const duvetMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85, metalness: 0.0 }));
      const linen = linenMat();
      const pillowMat = accentFabric();
      const legMat = darkMetal();

      const legH = Math.min(0.12, h * 0.12);
      const frameH = Math.min(0.24, h * 0.24);
      const matH = Math.min(0.22, h * 0.22);

      // 4 tapered feet
      [
        [-w / 2 + 0.08, -d / 2 + 0.08],
        [w / 2 - 0.08, -d / 2 + 0.08],
        [-w / 2 + 0.08, d / 2 - 0.08],
        [w / 2 - 0.08, d / 2 - 0.08],
      ].forEach(([lx, lz]) => addCyl(0.032, 0.022, legH, 8, legMat, lx, legH / 2, lz, false));

      // Platform frame
      addBox(w, frameH, d, wood, 0, legH + frameH / 2, 0);
      // Upholstered headboard with wood trim
      addBox(w + 0.1, h - legH, 0.12, headFabric, 0, legH + (h - legH) / 2, -d / 2 + 0.06);
      addBox(w + 0.12, 0.04, 0.14, wood, 0, h - 0.02, -d / 2 + 0.06);
      // Mattress
      addBox(w - 0.08, matH, d - 0.16, linen, 0, legH + frameH + matH / 2, 0.04);
      // Folded duvet blanket
      const duvetTopY = legH + frameH + matH + 0.04;
      addBox(w - 0.04, 0.08, d * 0.58, duvetMat, 0, duvetTopY, d * 0.17);
      // Pillows (1 for single bed, 2 for queen/king)
      const pillowY = legH + frameH + matH + 0.06;
      if (item.kind === 'single-bed' || w < 1.3) {
        addBox(w * 0.62, 0.12, 0.36, pillowMat, 0, pillowY, -d / 2 + 0.36);
      } else {
        addBox(w * 0.36, 0.12, 0.36, pillowMat, -w * 0.23, pillowY, -d / 2 + 0.36);
        addBox(w * 0.36, 0.12, 0.36, pillowMat, w * 0.23, pillowY, -d / 2 + 0.36);
      }
      break;
    }

    case 'bedside-table': {
      const wood = makeWood(0x6d4c33);
      const metal = darkMetal();
      const brass = trackMat(new THREE.MeshStandardMaterial({ color: 0xd4a054, roughness: 0.25, metalness: 0.85 }));
      const shadeMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xfef3c7,
          emissive: new THREE.Color(0xf59e0b),
          emissiveIntensity: 0.35,
          roughness: 0.7,
        })
      );
      const legH = h * 0.22;
      const bodyH = h * 0.72;
      [
        [-w / 2 + 0.05, -d / 2 + 0.05],
        [w / 2 - 0.05, -d / 2 + 0.05],
        [-w / 2 + 0.05, d / 2 - 0.05],
        [w / 2 - 0.05, d / 2 - 0.05],
      ].forEach(([lx, lz]) => addCyl(0.018, 0.014, legH, 8, metal, lx, legH / 2, lz, false));
      addBox(w, bodyH, d, wood, 0, legH + bodyH / 2, 0);
      addBox(w + 0.02, 0.03, d + 0.02, wood, 0, legH + bodyH + 0.015, 0);
      // 2 drawer fronts + brass handles
      addBox(w * 0.88, bodyH * 0.42, 0.02, wood, 0, legH + bodyH * 0.26, d / 2 + 0.008, false);
      addBox(w * 0.88, bodyH * 0.42, 0.02, wood, 0, legH + bodyH * 0.73, d / 2 + 0.008, false);
      addBox(w * 0.26, 0.02, 0.025, brass, 0, legH + bodyH * 0.26, d / 2 + 0.022, false);
      addBox(w * 0.26, 0.02, 0.025, brass, 0, legH + bodyH * 0.73, d / 2 + 0.022, false);
      // Small bedside lamp on top
      const topY = legH + bodyH + 0.03;
      addCyl(0.045, 0.055, 0.14, 12, brass, 0, topY + 0.07, -0.02, false);
      addCyl(0.08, 0.11, 0.15, 14, shadeMat, 0, topY + 0.2, -0.02, false);
      break;
    }

    case 'dressing-table': {
      const wood = makeWood(0x6b4c35);
      const marble = marbleMat();
      const mirror = trackMat(new THREE.MeshStandardMaterial({ color: 0xbfdbfe, roughness: 0.06, metalness: 0.94 }));
      const cushion = makeFabric(0x475569);
      const tableH = Math.min(0.78, h * 0.48);

      // Left pedestal + right leg + tabletop
      addBox(w * 0.34, tableH, d, wood, -w * 0.32, tableH / 2, 0);
      addBox(0.05, tableH, d * 0.85, wood, w * 0.46, tableH / 2, 0);
      addBox(w + 0.02, 0.04, d + 0.02, marble, 0, tableH + 0.02, 0);
      // Tall framed mirror panel
      const mirrorH = Math.max(0.55, h - tableH - 0.06);
      addBox(w * 0.78, mirrorH, 0.04, wood, 0, tableH + 0.04 + mirrorH / 2, -d / 2 + 0.03);
      addBox(w * 0.7, mirrorH - 0.08, 0.02, mirror, 0, tableH + 0.04 + mirrorH / 2, -d / 2 + 0.055, false);
      // Padded stool tucked under
      addBox(0.38, 0.4, 0.34, wood, w * 0.15, 0.2, d * 0.25);
      addBox(0.4, 0.07, 0.36, cushion, w * 0.15, 0.43, d * 0.25);
      break;
    }

    // ── LIVING ROOM ────────────────────────────────────────────────────
    case 'sofa': {
      const fabric = makeFabric(0x334155);
      const cushionMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85, metalness: 0.0 }));
      const accent = accentFabric();
      const marble = marbleMat();
      const metal = darkMetal();

      const sofaD = d * 0.62;
      const sofaZ = -d * 0.16;
      const seatH = h * 0.44;
      // Legs
      [
        [-w / 2 + 0.08, sofaZ - sofaD / 2 + 0.08],
        [w / 2 - 0.08, sofaZ - sofaD / 2 + 0.08],
        [-w / 2 + 0.08, sofaZ + sofaD / 2 - 0.08],
        [w / 2 - 0.08, sofaZ + sofaD / 2 - 0.08],
      ].forEach(([lx, lz]) => addCyl(0.025, 0.018, 0.1, 8, metal, lx, 0.05, lz, false));
      // Base, backrest, armrests
      addBox(w, seatH - 0.12, sofaD, fabric, 0, 0.1 + (seatH - 0.12) / 2, sofaZ);
      addBox(w, h * 0.56, 0.2, fabric, 0, h - h * 0.28, sofaZ - sofaD / 2 + 0.1);
      addBox(0.18, h * 0.52, sofaD, fabric, -w / 2 + 0.09, 0.1 + h * 0.26, sofaZ);
      addBox(0.18, h * 0.52, sofaD, fabric, w / 2 - 0.09, 0.1 + h * 0.26, sofaZ);
      // 3 Seat cushions + throw pillows
      const cW = (w - 0.4) / 3;
      for (let i = 0; i < 3; i++) {
        addBox(cW - 0.03, 0.13, sofaD * 0.8, cushionMat, -w / 2 + 0.2 + cW * (i + 0.5), seatH + 0.04, sofaZ + 0.05);
      }
      const p1 = addBox(0.32, 0.28, 0.11, accent, -w / 2 + 0.36, seatH + 0.2, sofaZ - sofaD * 0.2);
      p1.rotation.z = 0.18;
      const p2 = addBox(0.32, 0.28, 0.11, accent, w / 2 - 0.36, seatH + 0.2, sofaZ - sofaD * 0.2);
      p2.rotation.z = -0.18;
      // Companion coffee table in front
      addBox(w * 0.52, 0.05, Math.min(0.54, d * 0.34), marble, 0, 0.38, d * 0.36);
      addBox(w * 0.42, 0.34, Math.min(0.42, d * 0.26), metal, 0, 0.17, d * 0.36);
      break;
    }

    case 'l-sofa': {
      const fabric = makeFabric(0x475569);
      const cushionMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.86, metalness: 0.0 }));
      const accent = accentFabric();
      const metal = darkMetal();

      const mainD = Math.min(0.95, d * 0.46);
      const chaiseW = Math.min(1.0, w * 0.36);
      const seatH = h * 0.45;
      // Main sofa run along back edge
      addBox(w, seatH - 0.08, mainD, fabric, 0, 0.08 + (seatH - 0.08) / 2, -d / 2 + mainD / 2);
      addBox(w, h * 0.54, 0.2, fabric, 0, h - h * 0.27, -d / 2 + 0.1);
      addBox(0.18, h * 0.52, mainD, fabric, -w / 2 + 0.09, 0.08 + h * 0.26, -d / 2 + mainD / 2);
      // Right-hand chaise lounge extending forward
      addBox(chaiseW, seatH - 0.08, d, fabric, w / 2 - chaiseW / 2, 0.08 + (seatH - 0.08) / 2, 0);
      addBox(0.18, h * 0.52, d * 0.72, fabric, w / 2 - 0.09, 0.08 + h * 0.26, -d * 0.14);
      // Seat cushions
      addBox(w - chaiseW - 0.22, 0.13, mainD - 0.24, cushionMat, -chaiseW / 2 + 0.08, seatH + 0.04, -d / 2 + mainD / 2 + 0.08);
      addBox(chaiseW - 0.22, 0.13, d - 0.24, cushionMat, w / 2 - chaiseW / 2 - 0.05, seatH + 0.04, 0.08);
      // Accent pillows + plinth shadow feet
      const p1 = addBox(0.34, 0.3, 0.12, accent, -w / 2 + 0.42, seatH + 0.22, -d / 2 + 0.28);
      p1.rotation.z = 0.15;
      const p2 = addBox(0.34, 0.3, 0.12, accent, w / 2 - 0.38, seatH + 0.22, -d / 2 + 0.28);
      p2.rotation.z = -0.15;
      addBox(w - 0.12, 0.08, mainD - 0.12, metal, 0, 0.04, -d / 2 + mainD / 2, false);
      addBox(chaiseW - 0.12, 0.08, d - 0.12, metal, w / 2 - chaiseW / 2, 0.04, 0, false);
      break;
    }

    case 'armchair': {
      const fabric = makeFabric(0x854d0e);
      const wood = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c3d28, roughness: 0.6, metalness: 0.05 }));
      const pillow = linenMat();
      const seatH = h * 0.46;
      [
        [-w / 2 + 0.08, -d / 2 + 0.08],
        [w / 2 - 0.08, -d / 2 + 0.08],
        [-w / 2 + 0.08, d / 2 - 0.08],
        [w / 2 - 0.08, d / 2 - 0.08],
      ].forEach(([lx, lz]) => addCyl(0.025, 0.016, 0.2, 8, wood, lx, 0.1, lz));
      addBox(w, 0.18, d, fabric, 0, 0.2 + 0.09, 0);
      addBox(w - 0.26, 0.12, d * 0.78, fabric, 0, seatH + 0.02, 0.06);
      addBox(w, h * 0.54, 0.18, fabric, 0, h - h * 0.27, -d / 2 + 0.09);
      addBox(0.14, h * 0.46, d * 0.9, fabric, -w / 2 + 0.07, 0.2 + h * 0.23, 0);
      addBox(0.14, h * 0.46, d * 0.9, fabric, w / 2 - 0.07, 0.2 + h * 0.23, 0);
      addBox(w * 0.48, 0.22, 0.1, pillow, 0, seatH + 0.18, -d * 0.24);
      break;
    }

    case 'coffee-table': {
      const topMat = makeEnamel(0xe2e8f0);
      const metal = darkMetal();
      const shelfMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c3d28, roughness: 0.62, metalness: 0.05 }));
      addBox(w, 0.045, d, topMat, 0, h - 0.022, 0);
      addBox(w - 0.14, 0.03, d - 0.14, shelfMat, 0, h * 0.32, 0);
      [
        [-w / 2 + 0.05, -d / 2 + 0.05],
        [w / 2 - 0.05, -d / 2 + 0.05],
        [-w / 2 + 0.05, d / 2 - 0.05],
        [w / 2 - 0.05, d / 2 - 0.05],
      ].forEach(([lx, lz]) => addBox(0.032, h - 0.04, 0.032, metal, lx, (h - 0.04) / 2, lz));
      break;
    }

    case 'tv-unit': {
      const wood = makeWood(0x5c3d28);
      const metal = darkMetal();
      const screen = oledGlass();
      const led = ledCyan();
      const consoleH = Math.min(0.48, h * 0.34);
      // Console credenza
      addBox(w, consoleH - 0.08, d, wood, 0, 0.08 + (consoleH - 0.08) / 2, 0);
      addBox(w * 0.85, 0.08, d * 0.92, metal, 0, 0.04, 0, false);
      // Soundbar on top
      addBox(0.1, 0.065, d * 0.45, metal, w * 0.12, consoleH + 0.035, 0);
      // TV pedestal + large OLED panel
      const tvH = Math.max(0.52, h - consoleH - 0.18);
      const tvW = d * 0.72;
      addBox(0.14, 0.18, 0.22, metal, -w * 0.1, consoleH + 0.09, 0);
      addBox(0.055, tvH, tvW, metal, -w * 0.1, consoleH + 0.16 + tvH / 2, 0);
      addBox(0.015, tvH - 0.05, tvW - 0.06, screen, -w * 0.065, consoleH + 0.16 + tvH / 2, 0, false);
      addBox(0.01, 0.015, 0.05, led, -w * 0.06, consoleH + 0.18, 0, false);
      break;
    }

    case 'smart-tv': {
      const bezel = makeEnamel(0x0f172a);
      const screen = oledGlass();
      const bracket = darkMetal();
      const led = ledCyan();
      const barH = 0.055;
      const tvH = Math.max(0.32, h - barH - 0.035);
      const tvCenterY = barH + 0.035 + tvH / 2;
      // Compact wall soundbar seated cleanly at local y = 0
      addBox(w * 0.62, barH, Math.max(0.06, d * 0.8), bracket, 0, barH / 2, d * 0.1);
      // Wall bracket behind TV
      addBox(w * 0.42, tvH * 0.4, Math.max(0.03, d * 0.45), bracket, 0, tvCenterY, -d / 2 + d * 0.22);
      // Slim TV housing + glossy OLED display
      addBox(w, tvH, Math.max(0.035, d * 0.55), bezel, 0, tvCenterY, d * 0.12);
      addBox(w - 0.04, tvH - 0.04, 0.012, screen, 0, tvCenterY, d * 0.4, false);
      // Standby LED indicator on lower bezel
      addBox(0.04, 0.012, 0.012, led, 0, barH + 0.05, d * 0.41, false);
      break;
    }

    // ── DINING & CHAIRS ────────────────────────────────────────────────
    case 'dining-table': {
      const wood = makeWood(0x5c3d28);
      const cushionMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85, metalness: 0.0 }));
      const metal = darkMetal();
      // Tabletop & 4 legs
      addBox(w, 0.065, d, wood, 0, h - 0.032, 0);
      [
        [-w / 2 + 0.1, -d / 2 + 0.1],
        [w / 2 - 0.1, -d / 2 + 0.1],
        [-w / 2 + 0.1, d / 2 - 0.1],
        [w / 2 - 0.1, d / 2 - 0.1],
      ].forEach(([lx, lz]) => addCyl(0.034, 0.026, h - 0.06, 10, metal, lx, (h - 0.06) / 2, lz));
      // 4 or 6 dining chairs scaled cleanly along table length
      const chairsPerSide = w >= 1.65 ? 3 : 2;
      const spacing = (w - 0.36) / chairsPerSide;
      for (let i = 0; i < chairsPerSide; i++) {
        const cx = -w / 2 + 0.18 + spacing * (i + 0.5);
        [-d / 2 - 0.24, d / 2 + 0.24].forEach((cz) => {
          addBox(0.4, 0.055, 0.4, cushionMat, cx, 0.46, cz);
          addBox(0.4, 0.4, 0.045, wood, cx, 0.68, cz + (cz > 0 ? 0.18 : -0.18));
          addCyl(0.016, 0.014, 0.45, 6, metal, cx - 0.16, 0.225, cz - 0.16, false);
          addCyl(0.016, 0.014, 0.45, 6, metal, cx + 0.16, 0.225, cz + 0.16, false);
        });
      }
      break;
    }

    case 'dining-chair': {
      const wood = makeWood(0x5c3d28);
      const cushion = trackMat(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.86, metalness: 0.0 }));
      const seatH = h * 0.52;
      [
        [-w / 2 + 0.04, -d / 2 + 0.04],
        [w / 2 - 0.04, -d / 2 + 0.04],
        [-w / 2 + 0.04, d / 2 - 0.04],
        [w / 2 - 0.04, d / 2 - 0.04],
      ].forEach(([lx, lz]) => addCyl(0.02, 0.015, seatH, 8, wood, lx, seatH / 2, lz));
      addBox(w, 0.06, d, cushion, 0, seatH + 0.03, 0);
      addBox(w, h - seatH - 0.05, 0.05, wood, 0, seatH + 0.05 + (h - seatH - 0.05) / 2, -d / 2 + 0.03);
      break;
    }

    case 'office-chair': {
      const meshMat = makeFabric(0x1e293b);
      const metal = chromeMat();
      const dark = darkMetal();
      const seatH = h * 0.44;
      // 5-star caster base
      addCyl(0.035, 0.035, seatH - 0.08, 12, metal, 0, 0.08 + (seatH - 0.08) / 2, 0);
      for (let i = 0; i < 5; i++) {
        const ang = (i * Math.PI * 2) / 5;
        const spoke = addBox(0.28, 0.028, 0.032, dark, Math.cos(ang) * 0.14, 0.06, Math.sin(ang) * 0.14, false);
        spoke.rotation.y = -ang;
        addCyl(0.025, 0.025, 0.04, 8, dark, Math.cos(ang) * 0.27, 0.02, Math.sin(ang) * 0.27, false);
      }
      // Seat, armrests, ergonomic backrest & headrest
      addBox(w * 0.82, 0.08, d * 0.78, meshMat, 0, seatH, 0.02);
      addBox(0.06, 0.22, d * 0.55, dark, -w * 0.44, seatH + 0.12, 0);
      addBox(0.06, 0.22, d * 0.55, dark, w * 0.44, seatH + 0.12, 0);
      addBox(w * 0.74, h * 0.44, 0.06, meshMat, 0, seatH + h * 0.24, -d * 0.34);
      addBox(w * 0.44, h * 0.12, 0.06, meshMat, 0, h - h * 0.06, -d * 0.34);
      break;
    }

    // ── STORAGE & CABINETS ─────────────────────────────────────────────
    case 'wardrobe': {
      const wood = makeWood(0x6b4c35);
      const trim = trackMat(new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.65, metalness: 0.08 }));
      const handle = chromeMat();
      // Plinth + main carcass + top cornice
      addBox(w - 0.04, 0.08, d - 0.04, trim, 0, 0.04, 0);
      addBox(w, h - 0.12, d, wood, 0, 0.08 + (h - 0.12) / 2, 0);
      addBox(w + 0.04, 0.04, d + 0.04, trim, 0, h - 0.02, 0);
      // 3 Door panels with vertical reveals & chrome handles
      const doors = w >= 1.4 ? 3 : 2;
      const doorW = (w - 0.06) / doors;
      for (let i = 0; i < doors; i++) {
        const dx = -w / 2 + 0.03 + doorW * (i + 0.5);
        addBox(doorW - 0.015, h - 0.16, 0.022, wood, dx, 0.08 + (h - 0.16) / 2, d / 2 + 0.011, false);
        const hx = dx + (i === doors - 1 ? -doorW * 0.35 : doorW * 0.35);
        addBox(0.018, 0.28, 0.028, handle, hx, h * 0.52, d / 2 + 0.032, false);
      }
      break;
    }

    case 'kitchen-cabinet': {
      const laminate = makeEnamel(0xcbd5e1);
      const carcass = trackMat(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.08 }));
      const handle = chromeMat();
      const underLed = ledWarm();
      addBox(w, h, d, carcass, 0, h / 2, 0);
      const doors = Math.max(2, Math.round(w / 0.45));
      const dw = (w - 0.04) / doors;
      for (let i = 0; i < doors; i++) {
        const dx = -w / 2 + 0.02 + dw * (i + 0.5);
        addBox(dw - 0.014, h - 0.03, 0.022, laminate, dx, h / 2, d / 2 + 0.012, false);
        addBox(dw * 0.32, 0.016, 0.024, handle, dx, 0.08, d / 2 + 0.03, false);
      }
      // Subtle under-cabinet LED task light strip
      addBox(w * 0.88, 0.012, 0.025, underLed, 0, 0.008, -d * 0.25, false);
      break;
    }

    case 'kitchen-island': {
      const baseMat = makeFabric(0x334155);
      const marble = marbleMat();
      const handle = chromeMat();
      const cabH = h - 0.05;
      addBox(w - 0.08, cabH, d - 0.18, baseMat, 0, cabH / 2, -0.05);
      // Overhanging breakfast quartz slab
      addBox(w + 0.06, 0.055, d + 0.06, marble, 0, h - 0.028, 0);
      // Drawer handles on work side
      const cols = 3;
      const cw = (w - 0.16) / cols;
      for (let i = 0; i < cols; i++) {
        const cx = -(w - 0.16) / 2 + cw * (i + 0.5);
        addBox(cw * 0.4, 0.018, 0.025, handle, cx, cabH * 0.76, -d / 2 + 0.03, false);
        addBox(cw * 0.4, 0.018, 0.025, handle, cx, cabH * 0.38, -d / 2 + 0.03, false);
      }
      break;
    }

    case 'bookshelf': {
      const wood = makeWood(0x5c3d28);
      const bookColors = [0x0284c7, 0xd97706, 0x059669, 0x7c3aed, 0xe11d48];
      // Side walls + back panel
      addBox(0.035, h, d, wood, -w / 2 + 0.018, h / 2, 0);
      addBox(0.035, h, d, wood, w / 2 - 0.018, h / 2, 0);
      addBox(w, h, 0.02, wood, 0, h / 2, -d / 2 + 0.01);
      // 5 horizontal shelves + colorful book blocks
      const shelves = 5;
      for (let i = 0; i <= shelves; i++) {
        const sy = (i / shelves) * (h - 0.04) + 0.02;
        addBox(w - 0.04, 0.03, d - 0.02, wood, 0, sy, 0);
        if (i < shelves && i > 0) {
          const bMat = trackMat(
            new THREE.MeshStandardMaterial({
              color: bookColors[i % bookColors.length],
              roughness: 0.72,
              metalness: 0.04,
            })
          );
          addBox(w * 0.32, (h / shelves) * 0.62, d * 0.65, bMat, -w * 0.22 + (i % 2) * w * 0.36, sy + (h / shelves) * 0.33, 0, false);
        }
      }
      break;
    }

    // ── KITCHEN & APPLIANCES ───────────────────────────────────────────
    case 'kitchen-counter': {
      const cabMat = makeFabric(0x334155);
      const marble = marbleMat();
      const dark = darkMetal();
      const sinkMat = chromeMat();
      const cabH = h - 0.06;
      addBox(w, cabH, d, cabMat, 0, cabH / 2, 0);
      addBox(w + 0.04, 0.06, d + 0.04, marble, 0, h - 0.03, 0);
      // 4-burner hob & SS sink + goose-neck faucet
      addBox(w * 0.65, 0.02, Math.min(0.68, d * 0.26), dark, 0, h + 0.01, -d * 0.22);
      addBox(w * 0.62, 0.03, Math.min(0.56, d * 0.22), sinkMat, 0, h + 0.005, d * 0.24);
      addCyl(0.016, 0.018, 0.26, 8, sinkMat, -w * 0.28, h + 0.13, d * 0.24, false);
      break;
    }

    case 'refrigerator': {
      const steel = makeSteel(0x94a3b8);
      const dark = darkMetal();
      const chrome = chromeMat();
      const dispLed = ledCyan();
      // Main chassis
      addBox(w, h, d * 0.88, steel, 0, h / 2, -d * 0.05);
      // Upper fridge & lower freezer doors (split reveal)
      const splitY = h * 0.36;
      addBox(w - 0.02, h - splitY - 0.03, d * 0.1, steel, 0, splitY + (h - splitY) / 2, d * 0.44);
      addBox(w - 0.02, splitY - 0.03, d * 0.1, steel, 0, splitY / 2, d * 0.44);
      // Horizontal seam shadow
      addBox(w + 0.004, 0.018, d * 0.11, dark, 0, splitY, d * 0.44, false);
      // Vertical brushed chrome handles
      addBox(0.028, h * 0.38, 0.036, chrome, -w * 0.38, splitY + (h - splitY) * 0.42, d * 0.51);
      addBox(0.028, splitY * 0.65, 0.036, chrome, -w * 0.38, splitY * 0.52, d * 0.51);
      // Water / ice dispenser recess + blue temperature LED
      addBox(w * 0.28, h * 0.18, 0.03, dark, w * 0.18, h * 0.66, d * 0.485, false);
      addBox(w * 0.18, 0.028, 0.012, dispLed, w * 0.18, h * 0.77, d * 0.495, false);
      break;
    }

    case 'microwave-oven': {
      const body = makeEnamel(0x1e293b);
      const glass = oledGlass();
      const chrome = chromeMat();
      const led = ledCyan();
      // Feet + outer metal shell
      addBox(w, h - 0.02, d, body, 0, 0.02 + (h - 0.02) / 2, 0);
      // Smoked glass door on left 72%
      addBox(w * 0.66, h * 0.74, 0.022, glass, -w * 0.13, h * 0.52, d / 2 + 0.008, false);
      // Handle + right control panel + LED timer
      addBox(0.022, h * 0.58, 0.03, chrome, w * 0.17, h * 0.52, d / 2 + 0.024, false);
      addBox(w * 0.2, h * 0.74, 0.018, darkMetal(), w * 0.34, h * 0.52, d / 2 + 0.006, false);
      addBox(w * 0.14, h * 0.16, 0.01, led, w * 0.34, h * 0.76, d / 2 + 0.018, false);
      break;
    }

    case 'dishwasher': {
      const steel = makeSteel(0xcbd5e1);
      const dark = darkMetal();
      const chrome = chromeMat();
      const led = ledCyan();
      // Kickplate + stainless door body
      addBox(w - 0.02, 0.08, d - 0.06, dark, 0, 0.04, -0.02);
      addBox(w, h - 0.08, d, steel, 0, 0.08 + (h - 0.08) / 2, 0);
      // Top control fascia + handle bar + LED readout
      addBox(w - 0.01, 0.1, 0.02, dark, 0, h - 0.06, d / 2 + 0.008, false);
      addBox(w * 0.68, 0.024, 0.034, chrome, 0, h - 0.15, d / 2 + 0.024, false);
      addBox(0.11, 0.028, 0.012, led, w * 0.22, h - 0.06, d / 2 + 0.02, false);
      break;
    }

    case 'gas-stove': {
      const glass = makeEnamel(0x0f172a);
      const brass = trackMat(new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.3, metalness: 0.82 }));
      const chrome = chromeMat();
      addBox(w, h * 0.65, d, glass, 0, h * 0.35, 0);
      // 4 brass burners + pan grates
      [
        [-w * 0.24, -d * 0.2],
        [w * 0.24, -d * 0.2],
        [-w * 0.24, d * 0.16],
        [w * 0.24, d * 0.16],
      ].forEach(([bx, bz], i) => {
        const r = i % 2 === 0 ? 0.065 : 0.052;
        addCyl(r, r * 1.1, h * 0.38, 14, brass, bx, h * 0.82, bz, false);
      });
      // 4 rotary front knobs
      for (let i = 0; i < 4; i++) {
        addCyl(0.018, 0.02, 0.024, 10, chrome, -w * 0.3 + i * (w * 0.2), h * 0.72, d * 0.42, false);
      }
      break;
    }

    case 'chimney-hood': {
      const steel = makeSteel(0x334155);
      const glass = smokedGlass();
      const led = ledWarm();
      // Vertical duct flue + horizontal canopy hood
      const hoodH = Math.min(0.18, h * 0.25);
      addBox(w * 0.34, h - hoodH, d * 0.56, steel, 0, hoodH + (h - hoodH) / 2, -d * 0.18);
      addBox(w, hoodH * 0.7, d, steel, 0, hoodH * 0.35, 0);
      addBox(w + 0.04, 0.022, d + 0.04, glass, 0, hoodH * 0.72, 0.01, false);
      // Dual warm task lights underneath
      addBox(0.12, 0.015, 0.06, led, -w * 0.28, 0.01, -d * 0.25, false);
      addBox(0.12, 0.015, 0.06, led, w * 0.28, 0.01, -d * 0.25, false);
      break;
    }

    case 'water-purifier': {
      const body = makeEnamel(0xf8fafc);
      const tank = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xbae6fd,
          roughness: 0.15,
          metalness: 0.1,
          transparent: true,
          opacity: 0.72,
        })
      );
      const chrome = chromeMat();
      const led = ledCyan();
      addBox(w, h * 0.48, d, body, 0, h * 0.76, 0);
      addBox(w * 0.94, h * 0.48, d * 0.92, tank, 0, h * 0.26, 0);
      addBox(0.04, 0.05, 0.06, chrome, 0, 0.06, d / 2 + 0.025, false);
      addBox(w * 0.35, 0.018, 0.012, led, 0, h * 0.84, d / 2 + 0.008, false);
      break;
    }

    // ── LAUNDRY & BATHROOM ─────────────────────────────────────────────
    case 'washing-machine':
    case 'dryer': {
      const enamel = makeEnamel(item.kind === 'dryer' ? 0xcbd5e1 : 0xe2e8f0);
      const dark = darkMetal();
      const chrome = chromeMat();
      const glass = smokedGlass();
      const led = ledCyan();
      // Main cabinet
      addBox(w, h, d, enamel, 0, h / 2, 0);
      // Top control panel fascia + detergent drawer + program dial
      addBox(w * 0.32, 0.11, 0.018, enamel, -w * 0.3, h - 0.08, d / 2 + 0.008, false);
      addBox(w * 0.36, 0.1, 0.016, dark, w * 0.26, h - 0.08, d / 2 + 0.008, false);
      addBox(0.09, 0.032, 0.01, led, w * 0.26, h - 0.08, d / 2 + 0.018, false);
      const dial = addCyl(0.036, 0.036, 0.026, 14, chrome, 0, h - 0.08, d / 2 + 0.016, false);
      dial.rotation.x = Math.PI / 2;
      // Front porthole drum ring + smoked glass window
      const drumR = Math.min(w, h) * 0.32;
      const ring = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(drumR, 0.032, 12, 24)), chrome);
      ring.position.set(0, h * 0.44, d / 2 + 0.018);
      g.add(ring);
      const drumGlass = addCyl(drumR - 0.02, drumR - 0.02, 0.025, 20, glass, 0, h * 0.44, d / 2 + 0.01, false);
      drumGlass.rotation.x = Math.PI / 2;
      break;
    }

    case 'geyser': {
      const enamel = makeEnamel(0xf1f5f9);
      const capMat = darkMetal();
      const chrome = chromeMat();
      const led = ledWarm();
      const radius = Math.min(w, d) * 0.48;
      const stubH = 0.08;
      const bodyH = Math.max(0.2, h - stubH - 0.06);
      // Hot & cold inlet/outlet copper/chrome stubs at base (seated at y = 0)
      addCyl(0.014, 0.014, stubH, 8, chrome, -radius * 0.36, stubH / 2, 0, false);
      addCyl(0.014, 0.014, stubH, 8, chrome, radius * 0.36, stubH / 2, 0, false);
      // Vertical cylindrical insulated storage tank
      addCyl(radius * 0.98, radius * 0.98, 0.03, 20, capMat, 0, stubH + 0.015, 0);
      addCyl(radius, radius, bodyH, 20, enamel, 0, stubH + 0.03 + bodyH / 2, 0);
      addCyl(radius * 0.98, radius * 0.98, 0.03, 20, capMat, 0, h - 0.015, 0);
      // Front temperature dial + indicator LED
      addBox(radius * 0.8, 0.08, 0.025, capMat, 0, stubH + bodyH * 0.3, radius + 0.005, false);
      addBox(0.05, 0.018, 0.012, led, 0, stubH + bodyH * 0.3, radius + 0.02, false);
      break;
    }

    case 'vanity': {
      const wood = makeWood(0x5c3d28);
      const marble = marbleMat();
      const mirror = trackMat(new THREE.MeshStandardMaterial({ color: 0x93c5fd, roughness: 0.06, metalness: 0.94 }));
      const chrome = chromeMat();
      const cabH = Math.min(0.8, h * 0.44);
      addBox(w, cabH, d, wood, 0, cabH / 2, 0);
      addBox(w + 0.04, 0.05, d + 0.04, marble, 0, cabH + 0.025, 0);
      // Ceramic countertop basin + faucet
      addCyl(Math.min(w, d) * 0.34, Math.min(w, d) * 0.28, 0.12, 16, linenMat(), 0, cabH + 0.1, 0.02);
      addCyl(0.016, 0.018, 0.22, 8, chrome, 0, cabH + 0.16, -d * 0.3, false);
      // Backlit wall mirror above vanity
      const mirrorH = Math.max(0.65, h - cabH - 0.32);
      addBox(w * 0.82, mirrorH, 0.03, mirror, 0, cabH + 0.32 + mirrorH / 2, -d * 0.44);
      break;
    }

    case 'wc-toilet': {
      const porcelain = makeEnamel(0xf8fafc);
      const chrome = chromeMat();
      // Cistern tank at rear
      addBox(w * 0.92, h * 0.52, d * 0.28, porcelain, 0, h * 0.72, -d / 2 + d * 0.15);
      addBox(0.07, 0.025, 0.04, chrome, 0, h, -d / 2 + d * 0.15, false);
      // Pedestal base & bowl + lid
      addCyl(w * 0.36, w * 0.28, h * 0.46, 16, porcelain, 0, h * 0.23, d * 0.08);
      addCyl(w * 0.46, w * 0.38, 0.14, 18, porcelain, 0, h * 0.48, d * 0.12);
      addBox(w * 0.88, 0.04, d * 0.62, porcelain, 0, h * 0.56, d * 0.12);
      break;
    }

    case 'bathtub': {
      const acrylic = makeEnamel(0xf8fafc);
      const waterMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xbae6fd,
          roughness: 0.1,
          metalness: 0.15,
          transparent: true,
          opacity: 0.7,
        })
      );
      const chrome = chromeMat();
      // Outer tub walls (4 sides around basin)
      const wallT = 0.08;
      addBox(w, 0.08, d, acrylic, 0, 0.04, 0);
      addBox(w, h, wallT, acrylic, 0, h / 2, -d / 2 + wallT / 2);
      addBox(w, h, wallT, acrylic, 0, h / 2, d / 2 - wallT / 2);
      addBox(wallT, h, d - wallT * 2, acrylic, -w / 2 + wallT / 2, h / 2, 0);
      addBox(wallT, h, d - wallT * 2, acrylic, w / 2 - wallT / 2, h / 2, 0);
      // Interior water level + chrome filler spout
      addBox(w - wallT * 2.1, 0.02, d - wallT * 2.1, waterMat, 0, h * 0.68, 0, false);
      addCyl(0.02, 0.024, h + 0.22, 10, chrome, -w / 2 + 0.02, (h + 0.22) / 2, -d / 2 + 0.02, false);
      addBox(0.18, 0.024, 0.024, chrome, -w / 2 + 0.1, h + 0.18, -d / 2 + 0.04, false);
      break;
    }

    // ── CLIMATE & UTILITIES ────────────────────────────────────────────
    case 'split-ac': {
      const body = makeEnamel(0xf8fafc);
      const louverMat = darkMetal();
      const led = ledCyan();
      // Sleek curved-front indoor split AC housing
      addBox(w, h, d * 0.85, body, 0, h / 2, -d * 0.06);
      addBox(w - 0.02, h * 0.66, d * 0.2, body, 0, h * 0.62, d * 0.4);
      // Dark airflow discharge vent + angled deflector vane
      addBox(w * 0.88, h * 0.18, 0.04, louverMat, 0, h * 0.16, d * 0.42, false);
      const vane = addBox(w * 0.86, 0.018, 0.055, body, 0, h * 0.1, d * 0.47, false);
      vane.rotation.x = 0.45;
      // Digital 24°C indicator LED bar
      addBox(0.1, 0.03, 0.01, led, w * 0.3, h * 0.56, d * 0.505, false);
      break;
    }

    case 'air-cooler': {
      const body = makeEnamel(0xe2e8f0);
      const grille = darkMetal();
      const led = ledCyan();
      addBox(w, h, d, body, 0, h / 2, 0);
      // Front louvered airflow grille + top control ring
      addBox(w * 0.78, h * 0.44, 0.03, grille, 0, h * 0.64, d / 2 + 0.01, false);
      addBox(w * 0.72, h * 0.24, 0.02, grille, 0, h * 0.24, d / 2 + 0.008, false);
      addBox(w * 0.32, 0.022, 0.022, led, 0, h * 0.94, d / 2 + 0.008, false);
      break;
    }

    // ── STUDY & HOME OFFICE ────────────────────────────────────────────
    case 'desk':
    default: {
      const wood = makeWood(0x5c3d28);
      const metal = darkMetal();
      const screen = oledGlass();
      const chrome = chromeMat();
      // Desktop slab + steel frame legs + right drawer pedestal
      addBox(w, 0.045, d, wood, 0, h - 0.022, 0);
      addBox(w * 0.28, h - 0.05, d - 0.06, wood, w / 2 - w * 0.16, (h - 0.05) / 2, 0);
      addBox(0.04, h - 0.04, d - 0.08, metal, -w / 2 + 0.05, (h - 0.04) / 2, 0);
      // Drawer handles
      addBox(w * 0.14, 0.018, 0.022, chrome, w / 2 - w * 0.16, h * 0.68, d / 2 - 0.018, false);
      addBox(w * 0.14, 0.018, 0.022, chrome, w / 2 - w * 0.16, h * 0.32, d / 2 - 0.018, false);
      // Monitor stand + widescreen display + keyboard
      addCyl(0.02, 0.06, 0.16, 10, metal, -w * 0.08, h + 0.08, -d * 0.24, false);
      addBox(Math.min(0.62, w * 0.45), 0.36, 0.03, screen, -w * 0.08, h + 0.26, -d * 0.24);
      addBox(0.38, 0.014, 0.13, metal, -w * 0.08, h + 0.01, d * 0.12, false);
      break;
    }
  }

  return g;
}
