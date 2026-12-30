/**
 * The brand's server stack as a live 3D scene: board, circuit layer and lid, the
 * traces around them and paper planes in orbit. The "swarm" variant keeps only the
 * planes. The canvas stays transparent so the sky behind shows through.
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { type FlightRoute, flightPoint, layerHeight } from './scene-math';

export type SceneVariant = 'stack' | 'swarm';

export interface SceneFrame {
  /** Seconds since the scene started. */
  time: number;
  /** Entrance progress, from 0 to 1. */
  intro: number;
  /** How open the stack is, from 0 to 1. */
  spread: number;
  /** Extra turn given by dragging, in radians. */
  spin: number;
  /** Pointer position relative to the window, each from -1 to 1. */
  pointerX: number;
  pointerY: number;
  /** Loudness of the music, from 0 to 1. */
  level: number;
}

export interface StackScene {
  resize(width: number, height: number, pixelRatio: number): void;
  render(frame: SceneFrame): void;
  dispose(): void;
}

const VIOLET = 0x8b4dff;
const VIOLET_LIGHT = 0xc79bff;
const GOLD = 0xd9aa55;
const SLAB = 3.4;
const CORNER = 0.34;
const BASE_YAW = -Math.PI / 4;
/** Half width that must stay in view, orbit included. */
const FRAME_RADIUS = { stack: 3.7, swarm: 4.6 };
const FIELD_OF_VIEW = 30;
const CAMERA_PITCH = 0.47;

const ROUTES: readonly FlightRoute[] = [
  { radiusX: 3.3, radiusZ: 2.7, height: 1.25, bob: 0.5, speed: 0.42, phase: 0 },
  { radiusX: 3.7, radiusZ: 3, height: -0.35, bob: 0.4, speed: 0.31, phase: 2.2 },
  { radiusX: 2.9, radiusZ: 3.2, height: 0.5, bob: 0.75, speed: 0.37, phase: 4.3 },
];
const SWARM_ROUTES: readonly FlightRoute[] = Array.from({ length: 11 }, (_, index) => ({
  radiusX: 1.8 + (index % 4) * 0.8,
  radiusZ: 1.6 + ((index * 3) % 5) * 0.5,
  height: -1.8 + ((index * 7) % 11) * 0.36,
  bob: 0.25 + (index % 3) * 0.2,
  speed: (0.22 + (index % 5) * 0.06) * (index % 2 ? -1 : 1),
  phase: index * 1.9,
}));
const TRAIL_POINTS = 36;
const TRAIL_SPAN_S = 1.5;

/** Repeatable pseudo random numbers, so the board looks the same on every visit. */
function seeded(seed: number) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

function canvasTexture(size: number, paint: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) paint(context);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Circuit traces that run at right angles and end in solder pads. */
function circuitTexture(seed: number, color: string) {
  return canvasTexture(512, (context) => {
    const random = seeded(seed);
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 3;
    context.lineCap = 'round';
    for (let trace = 0; trace < 46; trace += 1) {
      let x = 30 + random() * 452;
      let y = 30 + random() * 452;
      context.beginPath();
      context.moveTo(x, y);
      for (let turn = 0; turn < 3; turn += 1) {
        const length = 24 + random() * 90;
        if (turn % 2 === trace % 2) x += random() > 0.5 ? length : -length;
        else y += random() > 0.5 ? length : -length;
        x = Math.min(492, Math.max(20, x));
        y = Math.min(492, Math.max(20, y));
        context.lineTo(x, y);
      }
      context.stroke();
      context.beginPath();
      context.arc(x, y, 5, 0, Math.PI * 2);
      context.fill();
    }
  });
}

function glowTexture() {
  return canvasTexture(128, (context) => {
    const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.25, 'rgba(178,120,255,0.65)');
    gradient.addColorStop(1, 'rgba(120,60,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
  });
}

/** The cloud of the brand, with its cross cut in dark metal as on the lid art. */
async function emblemTextures(markUrl: string) {
  const image = new Image();
  image.src = markUrl;
  await image.decode();
  const paint = (cross: [number, number, number], cloud: (r: number, g: number, b: number) => number[]) =>
    canvasTexture(512, (context) => {
      context.drawImage(image, 0, 0, 512, 512);
      const pixels = context.getImageData(0, 0, 512, 512);
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
        const isCross = r > 200 && g > 200 && b > 200;
        const [nr, ng, nb] = isCross ? cross : cloud(r, g, b);
        data[i] = nr!;
        data[i + 1] = ng!;
        data[i + 2] = nb!;
      }
      context.putImageData(pixels, 0, 0);
    });
  return {
    color: paint([34, 26, 52], (r, g, b) => [r, g, b]),
    glow: paint([0, 0, 0], (r, g, b) => [r * 0.8, g * 0.8, b * 0.8]),
  };
}

function roundedOutline(size: number, radius: number, height: number) {
  const half = size / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-half + radius, -half);
  shape.lineTo(half - radius, -half);
  shape.quadraticCurveTo(half, -half, half, -half + radius);
  shape.lineTo(half, half - radius);
  shape.quadraticCurveTo(half, half, half - radius, half);
  shape.lineTo(-half + radius, half);
  shape.quadraticCurveTo(-half, half, -half, half - radius);
  shape.lineTo(-half, -half + radius);
  shape.quadraticCurveTo(-half, -half, -half + radius, -half);
  const points = shape.getPoints(8).map((point) => new THREE.Vector3(point.x, height, point.y));
  return new THREE.BufferGeometry().setFromPoints(points);
}

function glowSprite(map: THREE.Texture, scale: number, opacity: number) {
  const material = new THREE.SpriteMaterial({
    map,
    opacity,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(scale);
  return sprite;
}

function flat(size: number, material: THREE.Material, height: number) {
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = height;
  return plane;
}

/** Dark board with components, gold screws and pins around the edges. */
function buildBoard() {
  const group = new THREE.Group();
  const shell = new THREE.MeshStandardMaterial({ color: 0x1b1330, metalness: 0.65, roughness: 0.4 });
  group.add(new THREE.Mesh(new RoundedBoxGeometry(SLAB + 0.2, 0.28, SLAB + 0.2, 4, 0.1), shell));

  const traces = circuitTexture(7, 'rgba(146,92,255,0.85)');
  group.add(flat(SLAB - 0.2, new THREE.MeshBasicMaterial({ map: traces, transparent: true }), 0.146));

  const random = seeded(11);
  const chips = new THREE.InstancedMesh(
    new RoundedBoxGeometry(1, 1, 1, 2, 0.08),
    new THREE.MeshStandardMaterial({ color: 0x2a2342, metalness: 0.5, roughness: 0.35 }),
    26,
  );
  const placer = new THREE.Object3D();
  for (let i = 0; i < chips.count; i += 1) {
    const big = i < 8;
    placer.position.set((random() - 0.5) * (SLAB - 0.7), 0.19, (random() - 0.5) * (SLAB - 0.7));
    placer.scale.set(big ? 0.42 : 0.14, big ? 0.12 : 0.09, big ? 0.34 : 0.2);
    placer.updateMatrix();
    chips.setMatrixAt(i, placer.matrix);
  }
  group.add(chips);

  const gold = new THREE.MeshStandardMaterial({ color: GOLD, metalness: 1, roughness: 0.28 });
  const corner = SLAB / 2 - 0.16;
  for (const [x, z] of [
    [-corner, -corner],
    [corner, -corner],
    [-corner, corner],
    [corner, corner],
  ]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.028, 10, 24), gold);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x!, 0.155, z!);
    group.add(ring);
  }

  const perSide = 24;
  const pins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 0.24, 0.16), gold, perSide * 4);
  const edge = SLAB / 2 + 0.06;
  for (let side = 0; side < 4; side += 1) {
    for (let i = 0; i < perSide; i += 1) {
      const along = -SLAB / 2 + 0.28 + (i * (SLAB - 0.56)) / (perSide - 1);
      const sign = side % 2 ? 1 : -1;
      placer.position.set(side < 2 ? along : sign * edge, -0.2, side < 2 ? sign * edge : along);
      placer.rotation.set(0, side < 2 ? 0 : Math.PI / 2, 0);
      placer.scale.set(1, 1, 1);
      placer.updateMatrix();
      pins.setMatrixAt(side * perSide + i, placer.matrix);
    }
  }
  group.add(pins);
  return group;
}

/** Translucent layer with the processor glowing inside. */
function buildCircuit(glow: THREE.Texture) {
  const group = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x6d28ff,
    emissive: 0x3b0fb0,
    emissiveIntensity: 0.6,
    metalness: 0.15,
    roughness: 0.08,
    clearcoat: 1,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(new RoundedBoxGeometry(SLAB, 0.42, SLAB, 5, 0.18), glass));
  const rim = new THREE.LineBasicMaterial({
    color: VIOLET_LIGHT,
    transparent: true,
    blending: THREE.AdditiveBlending,
  });
  for (const height of [0.2, -0.2]) group.add(new THREE.LineLoop(roundedOutline(SLAB, CORNER, height), rim));

  const traces = circuitTexture(23, 'rgba(199,155,255,0.95)');
  group.add(
    flat(
      SLAB - 0.35,
      new THREE.MeshBasicMaterial({
        map: traces,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      0.02,
    ),
  );
  const processor = new THREE.MeshStandardMaterial({
    color: VIOLET,
    emissive: VIOLET,
    emissiveIntensity: 1.3,
    metalness: 0.3,
    roughness: 0.3,
  });
  const chip = new THREE.Mesh(new RoundedBoxGeometry(0.95, 0.16, 0.95, 3, 0.05), processor);
  chip.position.y = 0.1;
  const halo = glowSprite(glow, 2.6, 0.55);
  halo.position.y = 0.2;
  group.add(chip, halo);
  return { group, processor, halo };
}

async function buildLid(markUrl: string) {
  const group = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x9a93ad, metalness: 1, roughness: 0.3 });
  group.add(new THREE.Mesh(new RoundedBoxGeometry(SLAB, 0.36, SLAB, 6, 0.17), steel));
  const emblem = await emblemTextures(markUrl);
  const face = new THREE.MeshStandardMaterial({
    map: emblem.color,
    emissiveMap: emblem.glow,
    emissive: 0xffffff,
    emissiveIntensity: 0.85,
    transparent: true,
    metalness: 0.2,
    roughness: 0.4,
  });
  const badge = flat(SLAB * 0.74, face, 0.183);
  // The cross reads upright from where the camera stands.
  badge.rotation.z = -BASE_YAW;
  group.add(badge);
  return { group, face };
}

/** Routes on the floor that leave the stack, with a light running along each. */
function buildFloor(glow: THREE.Texture) {
  const group = new THREE.Group();
  const random = seeded(31);
  const paths: THREE.CurvePath<THREE.Vector3>[] = [];
  const line = new THREE.LineBasicMaterial({
    color: VIOLET,
    transparent: true,
    opacity: 0.45,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  for (let i = 0; i < 16; i += 1) {
    const side = i % 4;
    const offset = (random() - 0.5) * SLAB * 0.8;
    const bend = 0.7 + random() * 0.9;
    const reach = 2.7 + random() * 1.8;
    const shift = (random() - 0.5) * 1.6;
    const local: [number, number][] = [
      [offset, SLAB / 2],
      [offset, SLAB / 2 + bend * 0.5],
      [offset + shift, SLAB / 2 + bend],
      [offset + shift, reach],
    ];
    const points = local.map(([u, v]) => {
      const turned = new THREE.Vector3(u, -1.75, v);
      return turned.applyAxisAngle(new THREE.Vector3(0, 1, 0), (side * Math.PI) / 2);
    });
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), line));
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let p = 1; p < points.length; p += 1) path.add(new THREE.LineCurve3(points[p - 1]!, points[p]!));
    paths.push(path);
    const node = glowSprite(glow, 0.22, 0.9);
    node.position.copy(points.at(-1)!);
    group.add(node);
  }
  const lights = paths.map(() => {
    const light = glowSprite(glow, 0.34, 1);
    group.add(light);
    return light;
  });
  const update = (time: number, level: number) => {
    paths.forEach((path, index) => {
      const progress = (time * (0.22 + level * 0.3) + index * 0.137) % 1;
      path.getPointAt(progress, lights[index]!.position);
    });
  };
  return { group, update };
}

/** Sparks rising through the layers. */
function buildSparks(count: number, glow: THREE.Texture) {
  const random = seeded(53);
  const positions = new Float32Array(count * 3);
  const speeds = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    positions.set([(random() - 0.5) * 5, random() * 5 - 2.2, (random() - 0.5) * 5], i * 3);
    speeds[i] = 0.12 + random() * 0.4;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    map: glow,
    color: VIOLET_LIGHT,
    size: 0.13,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const points = new THREE.Points(geometry, material);
  let last = 0;
  const update = (time: number, level: number) => {
    const elapsed = Math.min(0.1, Math.max(0, time - last));
    last = time;
    for (let i = 0; i < count; i += 1) {
      const next = positions[i * 3 + 1]! + speeds[i]! * elapsed * (1 + level * 4);
      positions[i * 3 + 1] = next > 2.8 ? -2.2 : next;
    }
    geometry.attributes.position!.needsUpdate = true;
  };
  return { group: points, update };
}

function paperPlaneGeometry() {
  const nose = [0, 0, 0.62];
  const tail = [0, 0, -0.26];
  const left = [-0.46, 0.05, -0.42];
  const right = [0.46, 0.05, -0.42];
  const keel = [0, -0.22, -0.34];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([nose, left, tail, nose, tail, right, nose, tail, keel].flat(), 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}

/** Paper planes on their oval routes, each drawing a fading wake. */
function buildPlanes(routes: readonly FlightRoute[], size: number) {
  const group = new THREE.Group();
  const geometry = paperPlaneGeometry();
  const paper = new THREE.MeshStandardMaterial({
    color: 0xa57bff,
    emissive: 0x5a22d6,
    emissiveIntensity: 0.75,
    metalness: 0.2,
    roughness: 0.45,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  const wake = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const colors = new Float32Array(TRAIL_POINTS * 3);
  const tint = new THREE.Color(VIOLET_LIGHT);
  for (let i = 0; i < TRAIL_POINTS; i += 1) {
    const fade = (1 - i / TRAIL_POINTS) ** 2;
    colors.set([tint.r * fade, tint.g * fade, tint.b * fade], i * 3);
  }

  const flyers = routes.map((route) => {
    const body = new THREE.Mesh(geometry, paper);
    body.scale.setScalar(size);
    const trail = new THREE.BufferGeometry();
    trail.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3), 3));
    trail.setAttribute('color', new THREE.BufferAttribute(colors.slice(), 3));
    const streak = new THREE.Line(trail, wake);
    streak.frustumCulled = false;
    group.add(body, streak);
    return { route, body, trail };
  });

  const ahead = new THREE.Vector3();
  const update = (time: number) => {
    for (const { route, body, trail } of flyers) {
      const now = flightPoint(route, time);
      const next = flightPoint(route, time + 0.05);
      body.position.set(now.x, now.y, now.z);
      body.lookAt(ahead.set(next.x, next.y, next.z));
      // Banks into the turn.
      body.rotateZ(Math.sin(time * route.speed * 2 + route.phase) * 0.45);
      const attribute = trail.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < TRAIL_POINTS; i += 1) {
        const past = flightPoint(route, time - (i / TRAIL_POINTS) * TRAIL_SPAN_S);
        attribute.setXYZ(i, past.x, past.y, past.z);
      }
      attribute.needsUpdate = true;
    }
  };
  return { group, update };
}

export async function createStackScene(
  canvas: HTMLCanvasElement,
  { variant, markUrl, dense }: { variant: SceneVariant; markUrl: string; dense: boolean },
): Promise<StackScene> {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
  const studio = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = studio.fromScene(room, 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.55;

  const key = new THREE.DirectionalLight(0xffffff, 1.7);
  key.position.set(-3, 6, 4);
  const rim = new THREE.PointLight(VIOLET, 38, 16);
  rim.position.set(3.5, 0.5, -2.5);
  const fill = new THREE.PointLight(0xff7ae0, 14, 14);
  fill.position.set(-4, -0.5, 2);
  scene.add(key, rim, fill);

  const glow = glowTexture();
  const rig = new THREE.Group();
  scene.add(rig);

  let layers: THREE.Group[] = [];
  let processor: THREE.MeshStandardMaterial | null = null;
  let halo: THREE.Sprite | null = null;
  let face: THREE.MeshStandardMaterial | null = null;
  let floor: ReturnType<typeof buildFloor> | null = null;
  const stack = new THREE.Group();

  if (variant === 'stack') {
    const circuit = buildCircuit(glow);
    const lid = await buildLid(markUrl);
    layers = [buildBoard(), circuit.group, lid.group];
    processor = circuit.processor;
    halo = circuit.halo;
    face = lid.face;
    stack.add(...layers);
    floor = buildFloor(glow);
    stack.add(floor.group);
    rig.add(stack);
  }

  const planes = variant === 'stack' ? buildPlanes(ROUTES, 0.72) : buildPlanes(SWARM_ROUTES, 0.8);
  const sparks = buildSparks(dense ? 170 : 70, glow);
  scene.add(planes.group, sparks.group);

  const resize = (width: number, height: number, pixelRatio: number) => {
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    // Far enough for the orbit to fit, whichever side of the canvas is shorter.
    const tangent = Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW) / 2);
    const distance = FRAME_RADIUS[variant] / (tangent * Math.min(camera.aspect, 1.15));
    camera.position.set(0, Math.sin(CAMERA_PITCH) * distance, Math.cos(CAMERA_PITCH) * distance);
    camera.lookAt(0, -0.1, 0);
    camera.updateProjectionMatrix();
  };

  const render = ({ time, intro, spread, spin, pointerX, pointerY, level }: SceneFrame) => {
    stack.rotation.y = BASE_YAW + spin + pointerX * 0.45 + Math.sin(time * 0.24) * 0.12;
    rig.rotation.x = pointerY * 0.14;
    rig.position.y = Math.sin(time * 0.9) * 0.07;
    layers.forEach((layer, index) => {
      layer.position.y = layerHeight(index, spread, intro);
      // Opening the stack also fans the layers, which shows that they are separate parts.
      layer.rotation.y = (index - 1) * spread * 0.28;
    });
    if (processor) processor.emissiveIntensity = 1.2 + Math.sin(time * 2.4) * 0.25 + level * 3;
    if (halo) halo.material.opacity = 0.4 + level * 0.6 + spread * 0.2;
    if (face) face.emissiveIntensity = 0.75 + level * 1.4;
    floor?.update(time, level);
    sparks.update(time, level);
    planes.update(time);
    renderer.render(scene, camera);
  };

  const dispose = () => {
    const textures = new Set<THREE.Texture>([glow, environment.texture]);
    scene.traverse((object) => {
      const drawable = object as THREE.Mesh;
      drawable.geometry?.dispose();
      for (const material of [drawable.material].flat()) {
        if (!material) continue;
        const { map, emissiveMap } = material as THREE.MeshStandardMaterial;
        for (const texture of [map, emissiveMap]) if (texture) textures.add(texture);
        material.dispose();
      }
    });
    for (const texture of textures) texture.dispose();
    environment.dispose();
    studio.dispose();
    renderer.dispose();
  };

  return { resize, render, dispose };
}
