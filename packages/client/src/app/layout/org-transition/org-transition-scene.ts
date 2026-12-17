// cspell:words clearcoat fract glsl lerp metalness pmrem Segoe
/**
 * The 3D switch between organizations, drawn with three.js. Loaded only when
 * someone first switches, so the app never pays for three.js up front.
 *
 * The old organization's mark sits on a glossy tile in the middle of a
 * backdrop of its color. The tile turns over, and as it passes edge-on the
 * page underneath switches organization, particles burst in the new color and
 * the backdrop takes it on. The new mark settles, then the tile rushes toward
 * the viewer and everything fades, leaving the new organization's pages.
 *
 * Not unit-tested: jsdom has no WebGL. The overlay that runs it is, with this
 * module replaced, and the end-to-end tests switch organizations for real.
 */
import {
  AdditiveBlending,
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NeutralToneMapping,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Points,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  type Texture,
  TorusGeometry,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { OrgFace, PlayingTransition } from '../../core/organization/org-transition';
import { getContrastColor } from '../../shared/utils/color-utils';
import { getInitials } from '../../shared/utils/user-display';

/** The whole transition, in milliseconds, and its phases. */
const DURATION = 1900;
const INTRO_END = 320;
const FLIP_START = 280;
const FLIP_END = 1060;
const OUTRO_START = 1380;

/** Where the face of the tile turns away: the switch happens here, unseen. */
const MIDPOINT = (FLIP_START + FLIP_END) / 2;

const PARTICLES = 900;
const FONT = '600 {size}px Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const progress = (t: number, start: number, end: number) => clamp01((t - start) / (end - start));
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeInCubic = (x: number) => x ** 3;
const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const easeOutBack = (x: number) => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2;

/** A face of the tile: the organization's initials on its color, with a soft sheen. */
function markTexture(face: OrgFace): CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const base = new Color(face.color);
  const light = base.clone().lerp(new Color('#ffffff'), 0.22);
  const dark = base.clone().lerp(new Color('#000000'), 0.28);
  const gradient = ctx.createLinearGradient(0, 0, size, size);
  gradient.addColorStop(0, `#${light.getHexString()}`);
  gradient.addColorStop(1, `#${dark.getHexString()}`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const sheen = ctx.createRadialGradient(
    size * 0.3,
    size * 0.2,
    0,
    size * 0.3,
    size * 0.2,
    size * 0.8,
  );
  sheen.addColorStop(0, 'rgba(255,255,255,0.28)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = getContrastColor(face.color);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = FONT.replace('{size}', '210');
  ctx.fillText(getInitials(face.name), size / 2, size / 2 + 10);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** The organization's name, written under the tile. */
function labelTexture(face: OrgFace, caption: string): { texture: CanvasTexture; aspect: number } {
  const width = 1536;
  const height = 320;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = FONT.replace('{size}', '64');
  ctx.fillText(caption, width / 2, 70);
  ctx.fillStyle = '#ffffff';
  let fontSize = 128;
  ctx.font = FONT.replace('{size}', String(fontSize));
  // Long names shrink to fit.
  while (ctx.measureText(face.name).width > width - 120 && fontSize > 48) {
    fontSize -= 6;
    ctx.font = FONT.replace('{size}', String(fontSize));
  }
  ctx.fillText(face.name, width / 2, 200);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return { texture, aspect: width / height };
}

/** A full-screen backdrop: a glow of the organization's color fading to near black. */
function backdrop(from: Color, to: Color): Mesh<PlaneGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uFrom: { value: from },
      uTo: { value: to },
      uMix: { value: 0 },
      uAlpha: { value: 0 },
      uTime: { value: 0 },
      uAspect: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uFrom;
      uniform vec3 uTo;
      uniform float uMix;
      uniform float uAlpha;
      uniform float uTime;
      uniform float uAspect;
      varying vec2 vUv;

      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

      void main() {
        vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
        float r = length(p);
        vec3 tint = mix(uFrom, uTo, uMix);
        vec3 deep = mix(vec3(0.02, 0.02, 0.05), tint * 0.18, 0.6);
        float glow = exp(-r * r * 3.2);
        // Slow rays turning around the middle.
        float a = atan(p.y, p.x);
        float rays = 0.5 + 0.5 * sin(a * 9.0 + uTime * 0.0012);
        vec3 color = mix(deep, tint * 1.15, glow * 0.85) + tint * rays * glow * 0.12;
        // A little grain, so the gradient doesn't band.
        color += (hash(vUv * 1024.0 + uTime) - 0.5) / 255.0;
        gl_FragColor = vec4(color, uAlpha);
      }
    `,
  });
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}

/** Soft round sprites for the burst. */
function particles(color: Color): {
  points: Points<BufferGeometry, ShaderMaterial>;
  velocities: Float32Array;
} {
  const positions = new Float32Array(PARTICLES * 3);
  const velocities = new Float32Array(PARTICLES * 3);
  const sizes = new Float32Array(PARTICLES);
  for (let i = 0; i < PARTICLES; i++) {
    // On a shell around the tile, flying outward.
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const dir = [s * Math.cos(theta), s * Math.sin(theta) * 0.8, u * 0.6];
    const radius = 1.2 + Math.random() * 0.5;
    const speed = 2.5 + Math.random() * 5.5;
    for (let k = 0; k < 3; k++) {
      positions[i * 3 + k] = dir[k]! * radius;
      velocities[i * 3 + k] = dir[k]! * speed;
    }
    sizes[i] = 0.4 + Math.random() * 1.6;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('size', new BufferAttribute(sizes, 1));
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: {
      uColor: { value: color },
      uAlpha: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float size;
      uniform float uPixelRatio;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * 26.0 * uPixelRatio / -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(mix(uColor, vec3(1.0), a * 0.55), a * uAlpha);
      }
    `,
  });
  return { points: new Points(geometry, material), velocities };
}

/** Frees everything the scene put on the GPU. */
function dispose(root: Object3D): void {
  root.traverse((object) => {
    const mesh = object as Partial<Mesh>;
    mesh.geometry?.dispose();
    const materials = ([] as Material[]).concat((mesh.material as Material | Material[]) ?? []);
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if ((value as Texture | null)?.isTexture) (value as Texture).dispose();
      }
      material.dispose();
    }
  });
}

/**
 * Plays the switch on `canvas`, calling `playing.midpoint()` as the tile
 * turns edge-on, and resolves once it has finished and freed what it used.
 * Throws straight away if the browser can't draw WebGL.
 */
export function playOrgTransition(
  canvas: HTMLCanvasElement,
  playing: PlayingTransition,
): Promise<void> {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  // Neutral tone mapping keeps the organizations' colors as they are picked.
  renderer.toneMapping = NeutralToneMapping;

  const from = playing.from ?? playing.to;
  const fromColor = new Color(from.color);
  const toColor = new Color(playing.to.color);

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = environment;
  // Enough reflection to read as glossy, not so much that it washes out the faces.
  scene.environmentIntensity = 0.45;

  const camera = new PerspectiveCamera(35, 1, 0.1, 100);

  const sky = backdrop(fromColor, toColor);
  scene.add(sky);

  scene.add(new AmbientLight(0xffffff, 0.35));
  const key = new DirectionalLight(0xffffff, 1.3);
  key.position.set(-3, 4, 6);
  scene.add(key);
  const rim = new DirectionalLight(toColor, 1.6);
  rim.position.set(4, -2, -4);
  scene.add(rim);

  // The tile: the old mark on its front, the new one on its back.
  const edge = new MeshPhysicalMaterial({
    color: fromColor.clone(),
    metalness: 0.2,
    roughness: 0.3,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
    transparent: true,
  });
  // The face glows with its own picture, so the organization's color reads true
  // under the lights, which add the shading and the clear coat's highlights.
  const face = (org: OrgFace) => {
    const texture = markTexture(org);
    return new MeshPhysicalMaterial({
      map: texture,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0.4,
      metalness: 0,
      roughness: 0.4,
      clearcoat: 1,
      clearcoatRoughness: 0.1,
      transparent: true,
    });
  };
  const front = face(from);
  const back = face(playing.to);
  // Box faces in order: +x, -x, +y, -y, +z (front), -z (back).
  const tile = new Mesh(new RoundedBoxGeometry(2.2, 2.2, 0.34, 8, 0.24), [
    edge,
    edge,
    edge,
    edge,
    front,
    back,
  ]);
  const tileGroup = new Group();
  tileGroup.add(tile);
  tileGroup.position.y = 0.35;
  scene.add(tileGroup);

  // A thin ring that opens out as the new organization arrives.
  const ring = new Mesh(
    new TorusGeometry(1.75, 0.018, 12, 160),
    new MeshBasicMaterial({
      color: toColor,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  ring.position.y = tileGroup.position.y;
  scene.add(ring);

  // The names under the tile, one fading into the other.
  const label = (org: OrgFace, caption: string) => {
    const { texture, aspect } = labelTexture(org, caption);
    const height = 0.62;
    const mesh = new Mesh(
      new PlaneGeometry(height * aspect, height),
      new MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthWrite: false }),
    );
    mesh.position.y = -1.42;
    scene.add(mesh);
    return mesh;
  };
  const fromLabel = label(from, 'Leaving');
  const toLabel = label(playing.to, 'Switching to');

  const burst = particles(toColor);
  burst.points.position.y = tileGroup.position.y;
  burst.points.material.uniforms['uPixelRatio']!.value = pixelRatio;
  scene.add(burst.points);
  const positions = burst.points.geometry.getAttribute('position') as BufferAttribute;

  const resize = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // A narrow screen needs the camera further back to fit the names.
    camera.position.z = 8.5 / Math.min(1, camera.aspect * 1.25);
    camera.updateProjectionMatrix();
    sky.material.uniforms['uAspect']!.value = camera.aspect;
  };
  resize();
  window.addEventListener('resize', resize);

  return new Promise((resolve) => {
    const start = performance.now();
    let last = start;
    let frame = 0;
    let midpointPassed = false;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(frame);
      clearTimeout(safety);
      window.removeEventListener('resize', resize);
      playing.midpoint();
      dispose(scene);
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      resolve();
    };
    // A hidden tab draws no frames; the switch still happens, on time.
    const safety = setTimeout(finish, DURATION + 1500);

    const tick = (now: number) => {
      const t = now - start;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      const intro = easeOutCubic(progress(t, 0, INTRO_END));
      const flip = easeInOutCubic(progress(t, FLIP_START, FLIP_END));
      const outro = progress(t, OUTRO_START, DURATION);

      // Backdrop: in, taking on the new color through the flip, then out.
      const sky_ = sky.material.uniforms;
      sky_['uAlpha']!.value = intro * (1 - easeInCubic(outro));
      sky_['uMix']!.value = flip;
      sky_['uTime']!.value = t;

      // The tile: pops in, turns over, floats, then rushes at the viewer.
      const pop = easeOutBack(progress(t, 0, INTRO_END + 120));
      const rush = easeInCubic(outro);
      tileGroup.scale.setScalar((0.55 + 0.45 * pop) * (1 + rush * 2.6));
      tileGroup.position.z = Math.sin(flip * Math.PI) * 0.9 + rush * 3.2;
      tileGroup.rotation.y = flip * Math.PI + Math.sin(t / 420) * 0.06 * (1 - rush);
      tileGroup.rotation.x =
        0.28 * (1 - intro) + Math.sin(flip * Math.PI) * 0.22 + Math.sin(t / 530) * 0.04;
      edge.color.copy(fromColor).lerp(toColor, flip);
      const tileOpacity = 1 - progress(t, OUTRO_START + 160, DURATION - 80);
      edge.opacity = front.opacity = back.opacity = tileOpacity;

      // The names: the old one leaves as the tile starts to turn, the new one arrives after.
      const leaving = progress(t, FLIP_START, MIDPOINT);
      (fromLabel.material as MeshBasicMaterial).opacity = intro * (1 - leaving);
      (toLabel.material as MeshBasicMaterial).opacity =
        easeOutCubic(progress(t, MIDPOINT, FLIP_END + 60)) * (1 - easeInCubic(outro));
      toLabel.position.y = -1.42 - 0.18 * (1 - easeOutCubic(progress(t, MIDPOINT, FLIP_END)));

      if (!midpointPassed && t >= MIDPOINT) {
        midpointPassed = true;
        playing.midpoint();
      }

      // The burst, from the switch on.
      if (midpointPassed) {
        const age = (t - MIDPOINT) / 1000;
        const drag = Math.exp(-age * 2.2);
        const array = positions.array as Float32Array;
        for (let i = 0; i < array.length; i++) array[i]! += burst.velocities[i]! * dt * drag;
        positions.needsUpdate = true;
        burst.points.material.uniforms['uAlpha']!.value =
          Math.min(1, age * 6) * (1 - progress(t, MIDPOINT + 500, DURATION - 100));
        burst.points.rotation.z += dt * 0.25;

        const open = easeOutCubic(progress(t, MIDPOINT, DURATION));
        ring.scale.setScalar(1 + open * 5);
        (ring.material as MeshBasicMaterial).opacity = 0.9 * (1 - open);
      }

      renderer.render(scene, camera);
      if (t >= DURATION) finish();
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });
}
