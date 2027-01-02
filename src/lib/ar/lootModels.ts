/**
 * Trailhead Arcade PBR 3D Loot Model Factory for Three.js.
 * Matches docs/design-handoff/STYLE_GUIDE.md & loota-mobile's CoinEntity / GiftCardEntity:
 *  - Gold Coin: Brushed metallic gold (#FFC21A / #FFE066) with embossed rim
 *    (supporting all 4 CoinStyles: classic, thickRim, detailed, beveled) and 4-point compass star.
 *  - Epic Gift Card: Glossy iridescent purple-to-pink card (#A78BFA -> #8B5CF6 -> #EC4899)
 *    with raised metallic gold cross-ribbon and 4-point white/gold sparkle bow.
 *  - Perceptual Grounding: Soft radial ground light-pool shadow + distant horizon light shaft.
 */

import { findCardBrand, type CardBrand } from '@/lib/cardBrands';
import { CARD_LOGOS } from '@/lib/cardLogos';
import * as THREE from 'three';
import { DESIGN_TOKENS, type CoinStyle } from './experienceConfig';
import type { LootObjectType } from './types';

function createSoftRadialTexture(innerRgba: string, outerRgba: string, size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.04,
      size / 2,
      size / 2,
      size * 0.5
    );
    grad.addColorStop(0, innerRgba);
    grad.addColorStop(0.55, outerRgba);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function paintBrandFace(ctx: CanvasRenderingContext2D, brand: CardBrand): void {
  const grad = ctx.createLinearGradient(0, 0, 512, 320);
  grad.addColorStop(0, brand.from);
  grad.addColorStop(1, brand.to);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 320);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const fitText = (text: string, y: number, from: number, color: string) => {
    ctx.fillStyle = color;
    let size = from;
    do {
      ctx.font = `900 ${size}px system-ui, -apple-system, sans-serif`;
      size -= 4;
    } while (ctx.measureText(text).width > 440 && size > 24);
    ctx.fillText(text, 256, y);
  };

  const logo = CARD_LOGOS[brand.id];
  if (logo) {
    const box = 216;
    ctx.save();
    ctx.translate(256 - box / 2, 134 - box / 2);
    ctx.scale(box / 24, box / 24);
    ctx.fillStyle = brand.ink;
    ctx.fill(new Path2D(logo));
    ctx.restore();
    fitText(`${brand.name} Gift Card`, 266, 36, brand.accent);
  } else {
    fitText(brand.name, 142, 112, brand.ink);
    ctx.fillStyle = brand.accent;
    ctx.fillRect(176, 214, 160, 10);
    fitText('GIFT CARD', 262, 34, brand.accent);
  }

  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 12;
  ctx.strokeRect(12, 12, 488, 296);
}

function createGiftCardFaceTexture(brand?: CardBrand): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  if (ctx && brand) {
    paintBrandFace(ctx, brand);
  } else if (ctx) {
    // Iridescent Epic Purple -> Magenta gradient matching STYLE_GUIDE.md
    const grad = ctx.createLinearGradient(0, 0, 512, 320);
    grad.addColorStop(0, DESIGN_TOKENS.colors.epicBright);
    grad.addColorStop(0.55, DESIGN_TOKENS.colors.epic);
    grad.addColorStop(1, DESIGN_TOKENS.colors.epicPink);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 320);

    // Subtle holographic sheen diagonal band
    const sheen = ctx.createLinearGradient(80, 0, 420, 320);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.45, 'rgba(255,255,255,0.22)');
    sheen.addColorStop(0.55, 'rgba(255,255,255,0.06)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, 512, 320);

    // Deep pine outline frame
    ctx.strokeStyle = DESIGN_TOKENS.colors.ink;
    ctx.lineWidth = 14;
    ctx.strokeRect(10, 10, 492, 300);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFourPointStarShape(outerR: number, innerR: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

/**
 * Sets up bright outdoor studio lighting + synthetic environment reflections
 * so brushed metallic gold coins sparkle convincingly over live camera video.
 */
export function setupLootLighting(scene: THREE.Scene, renderer: THREE.WebGLRenderer): () => void {
  const ambient = new THREE.HemisphereLight(0xfffdf8, 0x31493b, 1.35);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0xfff4d6, 2.2);
  keyLight.position.set(4, 10, 6);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xdceeff, 1.1);
  rimLight.position.set(-6, 5, -5);
  scene.add(rimLight);

  // Build a lightweight procedural PMREM environment for metallic gold shine
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0xeef6ff);

    const skyPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
    );
    skyPanel.position.set(0, 6, 0);
    skyPanel.rotation.x = Math.PI / 2;
    envScene.add(skyPanel);

    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 10),
      new THREE.MeshBasicMaterial({ color: 0xffe066, side: THREE.DoubleSide })
    );
    warmPanel.position.set(6, 2, 5);
    warmPanel.lookAt(0, 0, 0);
    envScene.add(warmPanel);

    const groundPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshBasicMaterial({ color: 0x26c26b, side: THREE.DoubleSide })
    );
    groundPanel.position.set(0, -6, 0);
    groundPanel.rotation.x = Math.PI / 2;
    envScene.add(groundPanel);

    const renderTarget = pmrem.fromScene(envScene, 0.04);
    scene.environment = renderTarget.texture;
    pmrem.dispose();
    disposeLootResources(envScene);
    return () => {
      scene.environment = null;
      renderTarget.dispose();
    };
  } catch {
    // Non-fatal on limited WebGL contexts
    return () => {};
  }
}

export function createTrailheadCoinMesh(style: CoinStyle = 'classic'): THREE.Group {
  const root = new THREE.Group();
  root.name = 'trailhead_coin';

  const radius = 0.24; // ~19 inches diameter in AR for crisp visibility from 15m away
  const totalThickness = 0.046;

  // Rim & center proportions from COIN_STYLES_GUIDE.md
  const profile = {
    classic: { rimPct: 0.12, centerHeightPct: 0.64 },
    thickRim: { rimPct: 0.17, centerHeightPct: 0.52 },
    detailed: { rimPct: 0.13, centerHeightPct: 0.58 },
    beveled: { rimPct: 0.13, centerHeightPct: 0.62 },
  }[style];

  const goldRimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.gold),
    metalness: 0.88,
    roughness: 0.2,
    emissive: new THREE.Color(DESIGN_TOKENS.colors.goldDark),
    emissiveIntensity: 0.18,
    fog: false,
  });

  const goldFaceMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.goldBright),
    metalness: 0.82,
    roughness: 0.26,
    emissive: new THREE.Color(DESIGN_TOKENS.colors.gold),
    emissiveIntensity: 0.14,
    fog: false,
  });

  const starMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.surface),
    metalness: 0.3,
    roughness: 0.25,
    emissive: new THREE.Color(0xfff4cc),
    emissiveIntensity: 0.35,
    fog: false,
  });

  // Outer raised rim ring (hollow cylinder wall via ExtrudeGeometry with hole)
  const rimOuter = new THREE.Shape();
  rimOuter.absarc(0, 0, radius, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path();
  rimHole.absarc(0, 0, radius * (1 - profile.rimPct), 0, Math.PI * 2, true);
  rimOuter.holes.push(rimHole);

  const rimGeo = new THREE.ExtrudeGeometry(rimOuter, {
    depth: totalThickness,
    bevelEnabled: true,
    bevelThickness: style === 'beveled' ? 0.008 : 0.004,
    bevelSize: style === 'beveled' ? 0.008 : 0.004,
    bevelSegments: style === 'beveled' ? 3 : 2,
    curveSegments: 40,
  });
  rimGeo.center();
  const rimMesh = new THREE.Mesh(rimGeo, goldRimMat);
  root.add(rimMesh);

  // Recessed inner center disc
  const centerThickness = totalThickness * profile.centerHeightPct;
  const centerGeo = new THREE.CylinderGeometry(
    radius * (1 - profile.rimPct * 0.7),
    radius * (1 - profile.rimPct * 0.7),
    centerThickness,
    40
  );
  centerGeo.rotateX(Math.PI / 2);
  const centerMesh = new THREE.Mesh(centerGeo, goldFaceMat);
  root.add(centerMesh);

  // Optional stepped inner ridge for 'detailed' style
  if (style === 'detailed') {
    const innerRingGeo = new THREE.TorusGeometry(radius * 0.76, 0.007, 10, 40);
    const frontRidge = new THREE.Mesh(innerRingGeo, goldRimMat);
    frontRidge.position.z = centerThickness * 0.52;
    const backRidge = new THREE.Mesh(innerRingGeo, goldRimMat);
    backRidge.position.z = -centerThickness * 0.52;
    root.add(frontRidge, backRidge);
  }

  // Embossed 4-point Trailhead Compass Star on both front & back faces
  const starShape = createFourPointStarShape(radius * 0.48, radius * 0.16);
  const starGeo = new THREE.ExtrudeGeometry(starShape, {
    depth: 0.009,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.002,
    bevelSegments: 1,
  });
  starGeo.center();

  const frontStar = new THREE.Mesh(starGeo, starMat);
  frontStar.position.z = centerThickness * 0.5 + 0.005;
  const backStar = new THREE.Mesh(starGeo, starMat);
  backStar.position.z = -(centerThickness * 0.5 + 0.005);
  root.add(frontStar, backStar);

  return root;
}

export function createTrailheadGiftCardMesh(brand?: CardBrand): THREE.Group {
  const root = new THREE.Group();
  root.name = 'trailhead_giftcard';

  const width = 0.44;
  const height = 0.28;
  const depth = 0.022;

  const faceTex = createGiftCardFaceTexture(brand);
  const edgeMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(brand?.to ?? DESIGN_TOKENS.colors.epicDark),
    metalness: 0.55,
    roughness: 0.3,
    fog: false,
  });
  const faceMat = new THREE.MeshStandardMaterial({
    map: faceTex,
    metalness: brand ? 0.1 : 0.42,
    roughness: brand ? 0.45 : 0.22,
    emissive: new THREE.Color(brand ? 0xffffff : DESIGN_TOKENS.colors.epic),
    emissiveMap: brand ? faceTex : null,
    emissiveIntensity: brand ? 0.35 : 0.16,
    fog: false,
  });

  const cardGeo = new THREE.BoxGeometry(width, height, depth);
  const cardMesh = new THREE.Mesh(cardGeo, [
    edgeMat,
    edgeMat,
    edgeMat,
    edgeMat,
    faceMat,
    faceMat,
  ]);
  root.add(cardMesh);
  // A ribbon would cover the brand name.
  if (brand) return root;

  // Raised metallic gold cross-ribbon (horizontal + vertical)
  const ribbonMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.gold),
    metalness: 0.85,
    roughness: 0.2,
    emissive: new THREE.Color(DESIGN_TOKENS.colors.goldDark),
    emissiveIntensity: 0.2,
    fog: false,
  });

  const hRibbon = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.006, 0.044, depth + 0.008),
    ribbonMat
  );
  const vRibbon = new THREE.Mesh(
    new THREE.BoxGeometry(0.044, height + 0.006, depth + 0.008),
    ribbonMat
  );
  vRibbon.position.x = -width * 0.16;
  root.add(hRibbon, vRibbon);

  // Center sparkle emblem at ribbon intersection (front & back)
  const bowStar = createFourPointStarShape(0.055, 0.02);
  const bowGeo = new THREE.ExtrudeGeometry(bowStar, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 1,
  });
  bowGeo.center();
  const bowMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.surface),
    metalness: 0.35,
    roughness: 0.2,
    emissive: new THREE.Color(0xfff4cc),
    emissiveIntensity: 0.4,
    fog: false,
  });

  const frontBow = new THREE.Mesh(bowGeo, bowMat);
  frontBow.position.set(-width * 0.16, 0, depth * 0.5 + 0.01);
  const backBow = new THREE.Mesh(bowGeo, bowMat);
  backBow.position.set(-width * 0.16, 0, -(depth * 0.5 + 0.01));
  root.add(frontBow, backBow);

  return root;
}

function createSoftBeaconTexture(rgb: [number, number, number]): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const [r, g, b] = rgb;

    // Smooth 2D Gaussian-feathered vertical light veil:
    //  - Horizontal falloff dissolves cleanly to 0 before left/right edges
    //  - Vertical falloff softly blooms around the lower-middle core and fades out at top & bottom
    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1); // 0 = top, 1 = bottom
      // Vertical envelope: smooth rise from bottom (1 -> 0.58) and gentle sky fade toward top (0.58 -> 0)
      const vBottom = Math.min(1, Math.max(0, (1 - ny) / 0.22));
      const vTop = Math.min(1, Math.max(0, ny / 0.72));
      const vSmooth =
        (vBottom * vBottom * (3 - 2 * vBottom)) *
        Math.pow(vTop * vTop * (3 - 2 * vTop), 1.35);

      // Soft warm core boost near center-lower region where distance pill sits
      const coreDist = (ny - 0.56) / 0.24;
      const coreBoost = 0.65 + 0.55 * Math.exp(-coreDist * coreDist);

      for (let x = 0; x < w; x++) {
        const nx = (x / (w - 1)) * 2 - 1; // -1..1
        // Gaussian horizontal feathering (reaches ~0 well before |nx| = 1)
        const hGauss = Math.exp(-5.2 * nx * nx);
        // Edge clamp to guarantee exact zero alpha at canvas border
        const edgeFade = Math.max(0, 1 - Math.pow(Math.abs(nx), 4));
        const alpha = Math.min(1, vSmooth * hGauss * edgeFade * coreBoost);

        const idx = (y * w + x) * 4;
        // Brighten core slightly toward sunlit white for a natural atmospheric glow
        const coreWhite = Math.min(1, alpha * 0.55);
        data[idx] = Math.round(r + (255 - r) * coreWhite);
        data[idx + 1] = Math.round(g + (255 - g) * coreWhite);
        data[idx + 2] = Math.round(b + (255 - b) * coreWhite);
        data[idx + 3] = Math.round(alpha * 225);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function createFarDistanceLabelSprite(isEpic: boolean): {
  sprite: THREE.Sprite;
  updateText: (text: string) => void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;

  let lastText = '';

  const updateText = (text: string) => {
    if (!ctx || text === lastText) return;
    lastText = text;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const padX = 24;
    const padY = 24;
    const pillW = canvas.width - padX * 2;
    const pillH = canvas.height - padY * 2;
    const radius = pillH / 2;
    const accentColor = isEpic ? DESIGN_TOKENS.colors.epicBright : DESIGN_TOKENS.colors.gold;

    // Deep grounding shadow + high-contrast Deep Pine fill so the pill pops over bright glow & sky
    ctx.save();
    ctx.shadowColor = 'rgba(10, 20, 14, 0.72)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 6;
    drawRoundedRect(ctx, padX, padY, pillW, pillH, radius);
    ctx.fillStyle = 'rgba(22, 38, 29, 0.96)';
    ctx.fill();
    ctx.restore();

    // Bold outer accent keyline matching Trailhead Arcade rarity
    drawRoundedRect(ctx, padX, padY, pillW, pillH, radius);
    ctx.lineWidth = 10;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    // Subtle sunlit inner rim for tactile depth
    drawRoundedRect(ctx, padX + 7, padY + 7, pillW - 14, pillH - 14, radius - 7);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.25)';
    ctx.stroke();

    // Vibrant loot accent dot on left
    ctx.beginPath();
    ctx.arc(padX + 66, canvas.height / 2, 22, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = DESIGN_TOKENS.colors.surface;
    ctx.stroke();

    // Large, unmistakable monospace distance readout (auto-shrinks slightly for "+N" cluster suffix)
    const fontSize = text.length > 9 ? 66 : text.length > 7 ? 78 : 94;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = DESIGN_TOKENS.colors.surface;
    ctx.font = `900 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2 + 28, canvas.height / 2 + 3);
    ctx.restore();

    tex.needsUpdate = true;
  };

  updateText('100 ft');

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
    fog: false,
  });
  const sprite = new THREE.Sprite(mat);
  // Always draw strictly above farBeacon (renderOrder = 10) & horizonSparkle (11)
  sprite.renderOrder = 20;
  sprite.visible = false;
  return { sprite, updateText };
}

function createHorizonSparkleTexture(): THREE.CanvasTexture {
  const size = 128;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Soft warm champagne-starlight halo
    const halo = ctx.createRadialGradient(half, half, 0, half, half, half);
    halo.addColorStop(0, 'rgba(255, 255, 250, 1)');
    halo.addColorStop(0.18, 'rgba(255, 240, 190, 0.85)');
    halo.addColorStop(0.45, 'rgba(255, 216, 118, 0.28)');
    halo.addColorStop(1, 'rgba(255, 216, 118, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, size, size);

    // Crisp 4-point diamond starlight rays
    const drawRay = (angleRad: number, length: number, thickness: number, alpha: number) => {
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(angleRad);
      const grad = ctx.createLinearGradient(-length, 0, length, 0);
      grad.addColorStop(0, 'rgba(255, 232, 165, 0)');
      grad.addColorStop(0.35, `rgba(255, 246, 214, ${(alpha * 0.65).toFixed(2)})`);
      grad.addColorStop(0.5, `rgba(255, 255, 255, ${alpha.toFixed(2)})`);
      grad.addColorStop(0.65, `rgba(255, 246, 214, ${(alpha * 0.65).toFixed(2)})`);
      grad.addColorStop(1, 'rgba(255, 232, 165, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-length, 0);
      ctx.quadraticCurveTo(0, -thickness, length, 0);
      ctx.quadraticCurveTo(0, thickness, -length, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    drawRay(0, half * 0.94, 5.5, 0.95);
    drawRay(Math.PI / 2, half * 0.94, 5.5, 0.95);
    drawRay(Math.PI / 4, half * 0.56, 3.2, 0.52);
    drawRay((3 * Math.PI) / 4, half * 0.56, 3.2, 0.52);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface LootEntityBundle {
  root: THREE.Group;
  visual: THREE.Group;
  groundShadow: THREE.Mesh;
  focusRing: THREE.Mesh;
  horizonSparkle: THREE.Mesh;
  farBeacon: THREE.Mesh;
  farDistanceSprite: THREE.Sprite;
  updateFarDistanceText: (text: string) => void;
}

let sharedShadowTexture: THREE.CanvasTexture | null = null;
let sharedSparkleTexture: THREE.CanvasTexture | null = null;
let sharedGoldBeaconTexture: THREE.CanvasTexture | null = null;
let sharedEpicBeaconTexture: THREE.CanvasTexture | null = null;

// Basic materials reference shared beacon/shadow/sparkle textures. Label and card
// textures belong to the sprite or model being released.
export function disposeLootResources(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) geometries.add(node.geometry);
    if (node instanceof THREE.Mesh || node instanceof THREE.Sprite) {
      const list = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of list) materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    if (material instanceof THREE.SpriteMaterial || material instanceof THREE.MeshStandardMaterial) {
      material.map?.dispose();
    }
    material.dispose();
  }
}

/**
 * Builds the complete AR loot entity with:
 *  - Animated visual mesh (Coin or Epic Gift Card)
 *  - Projected soft ground light-pool shadow for spatial stability cues
 *  - Pulsing focus halo ring (shown when targeted in summon hotspot)
 *  - Generic 4-point horizon sparkle (>30m off-center) + big expanded glow & distance pill when scanned into center
 */
export function createLootEntityBundle(
  objectType: LootObjectType,
  coinStyle: CoinStyle,
  templates: Map<string, THREE.Group>,
  cardBrand?: string | null
): LootEntityBundle {
  const root = new THREE.Group();
  const isEpic = objectType === 'giftCard';

  // Clone only transforms. Extruded geometry, materials and gift card faces
  // are expensive to build and identical for every pin of a given style.
  const brand = isEpic ? findCardBrand(cardBrand) : undefined;
  const key = isEpic ? `giftCard:${brand?.id ?? ''}` : coinStyle;
  let template = templates.get(key);
  if (!template) {
    template = isEpic ? createTrailheadGiftCardMesh(brand) : createTrailheadCoinMesh(coinStyle);
    templates.set(key, template);
  }
  const visual = template.clone();
  root.add(visual);

  // Soft projected ground shadow / glow disc
  if (!sharedShadowTexture) {
    sharedShadowTexture = createSoftRadialTexture(
      'rgba(22, 38, 29, 0.42)',
      'rgba(255, 194, 26, 0.16)'
    );
  }
  const shadowMat = new THREE.MeshBasicMaterial({
    map: sharedShadowTexture,
    transparent: true,
    depthWrite: false,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });
  const groundShadow = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 0.85), shadowMat);
  groundShadow.rotation.x = -Math.PI / 2;
  // Loot hovers just under phone height, so the ground is about this far below it.
  groundShadow.position.y = -1.32;
  root.add(groundShadow);

  // Focus halo ring (Trailhead Blaze Orange / Gold ring)
  const ringColor = isEpic
    ? DESIGN_TOKENS.colors.epicBright
    : DESIGN_TOKENS.colors.goldBright;
  const focusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.38, 40),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(ringColor),
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  root.add(focusRing);

  // Generic 4-point starlight sparkle along the virtual horizon (>100 ft)
  if (!sharedSparkleTexture) {
    sharedSparkleTexture = createHorizonSparkleTexture();
  }
  const horizonSparkle = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: sharedSparkleTexture,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    })
  );
  horizonSparkle.name = 'horizon_sparkle';
  horizonSparkle.renderOrder = 11;
  horizonSparkle.visible = false;
  root.add(horizonSparkle);

  // Soft Gaussian-feathered vertical glow plane (billboarded around Y in ARViewport)
  if (!sharedGoldBeaconTexture) {
    sharedGoldBeaconTexture = createSoftBeaconTexture([255, 198, 42]);
  }
  if (!sharedEpicBeaconTexture) {
    sharedEpicBeaconTexture = createSoftBeaconTexture([167, 139, 250]);
  }
  const farBeacon = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 2.4),
    new THREE.MeshBasicMaterial({
      map: isEpic ? sharedEpicBeaconTexture : sharedGoldBeaconTexture,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    })
  );
  farBeacon.renderOrder = 10;
  farBeacon.visible = false;
  root.add(farBeacon);

  // Distance badge centered cleanly above the discernible miniature 3D model
  const { sprite: farDistanceSprite, updateText: updateFarDistanceText } =
    createFarDistanceLabelSprite(isEpic);
  root.add(farDistanceSprite);

  return {
    root,
    visual,
    groundShadow,
    focusRing,
    horizonSparkle,
    farBeacon,
    farDistanceSprite,
    updateFarDistanceText,
  };
}

/**
 * Debug 360-degree horizon ring matching loota-mobile's ARViewContainer+Horizon.swift
 */
export function createDebugHorizonRing(): THREE.Mesh {
  const geo = new THREE.TorusGeometry(25, 0.06, 12, 72);
  geo.rotateX(Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(DESIGN_TOKENS.colors.skyBright),
    transparent: true,
    opacity: 0.55,
  });
  const ring = new THREE.Mesh(geo, mat);
  ring.visible = false;
  return ring;
}
