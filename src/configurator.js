import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';

// ---- World constants. The shoe is normalised to SHOE_LEN (≈ 30 cm real) → 1 cm ≈ 0.077 units.
const SHOE_LEN = 2.3;
const DISC_R = SHOE_LEN * 0.6; // diameter = 1.2 × shoe length: sits just under the shoe
// Camera framing keeps the previous disc size as its reference, so the shoe isn't re-framed.
const FRAME_R = SHOE_LEN * 0.65;
const DISC_H = 0.065;
const FLOAT = 0.155; // ≈ 2 cm above the disc
const HOVER_AMP = 0.023; // ±3 mm → 6 mm travel
const HOVER_PERIOD = 4;
const IDLE_PERIOD = 40; // one turn per 40 s
const IDLE_RESUME_MS = 4000;
const IDLE_START_MS = 4000; // after landing: side view holds this long before the idle spin
const FOV = 18; // long lens: flatter, product-photo perspective
const PARALLAX_MAX = THREE.MathUtils.degToRad(3);
const TAU = Math.PI * 2;

/**
 * Camera presets (theta: azimuth from +Z, toe points +X; phi: polar angle from +Y).
 * Rest (hero) = clean lateral side profile ("//FOAM" sole print), toe pointing right; every return to rest ends here.
 */
export const VIEWS = {
  hero: { theta: 0, phi: 1.44, zoom: 1 },
  side: { theta: 0, phi: 1.44, zoom: 1 },
  front: { theta: Math.PI / 2, phi: 1.32, zoom: 0.92 },
  back: { theta: -Math.PI / 2, phi: 1.32, zoom: 0.92 },
  sole: { theta: 0, phi: 1.5, zoom: 0.98, pose: 'sole' },
};

/** Shoe poses: the Sole view lifts the shoe and rolls it so the outsole faces the camera. */
const POSES = {
  rest: { lift: 0, tilt: 0 },
  sole: { lift: 0.62, tilt: -1.2 },
};

/** Hotspots: rays (in shoe-centred space) that find surface points on the mesh. */
// Toe is at +X. The heel ray comes in at an angle so its dot still faces the side-view camera.
const HOTSPOTS = [
  { id: 'heel', origin: [-4, 0.02, 1.2], dir: [1, 0, -0.35] },
  { id: 'knit', origin: [0.55, -0.2, 4], dir: [0, 0, -1] },
  { id: 'sole', origin: [-0.2, -0.44, 4], dir: [0, 0, -1] },
];

const ease = {
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
};

/** Damped spring step response (zeta < 1 → ~2% overshoot, soft settle, no bounce). */
function spring(t, zeta = 0.78, omega = 10) {
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
}

const wrapAngle = (a) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
const clamp = THREE.MathUtils.clamp;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export class Configurator {
  /**
   * @param {HTMLElement} host absolutely-positioned element filling the stage
   * @param {{ isPhone: boolean, finePointer: boolean, coarse: boolean, reducedMotion: () => boolean,
   *           onInteract?: () => void, onRender?: () => void, onLayout?: () => void,
   *           onParallax?: (x: number, y: number) => void }} opts
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.tweens = new Set();
    this.raf = 0;
    this.last = 0;
    this.time = 0;
    this.onScreen = true;
    this.variants = [];
    this.fit = 8;
    this.restY = 0.75;

    // Animated state
    this.drop = 0;
    this.spinLift = 0;
    this.pose = { ...POSES.rest };
    this.poseName = 'rest';
    this.hoverWeight = 0;
    this.idle = { enabled: false, mode: 'free', resumeAt: 0, weight: 0, dragging: false };
    this.parallax = { x: 0, y: 0, tx: 0, ty: 0 };
    this.hotspotsReady = false;
    this.atRest = true; // camera not moved by the user since load / Reset (idle spin doesn't count)
    this.story = null; // { t, start, stops } while the scroll story is active
    this.viewShift = { x: 0, y: 0 };
    this.baseOffY = 0;

    // ---------------------------------------------------------------- renderer
    const renderer = (this.renderer = new THREE.WebGLRenderer({
      antialias: !opts.isPhone,
      alpha: true,
      powerPreference: 'high-performance',
    }));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, opts.isPhone ? 1.5 : 2));
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute(
      'aria-label',
      '3D view of the Stride Runner 01. Drag or use arrow keys to rotate, scroll or plus and minus keys to zoom.'
    );
    host.appendChild(canvas);

    const scene = (this.scene = new THREE.Scene());
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.5;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

    // ---------------------------------------------------------------- 3-point studio light
    // Re-placed relative to the camera every frame, so the rim always outlines the silhouette.
    this.focus = new THREE.Object3D();
    scene.add(this.focus);
    const mk = (color, intensity) => {
      const l = new THREE.DirectionalLight(color, intensity);
      l.target = this.focus;
      scene.add(l);
      return l;
    };
    this.keyLight = mk(0xfff3e6, 2.1);
    this.fillLight = mk(0xdfe9ff, 0.45);
    this.rimLight = mk(0xb9d6ff, 3.2);

    // ---------------------------------------------------------------- pedestal disc
    // Slim disc: small bottom chamfer, soft rounded top bevel.
    this.pedestal = new THREE.Group();
    scene.add(this.pedestal);
    const fr = 0.032;
    const pts = [
      new THREE.Vector2(0.001, -DISC_H),
      new THREE.Vector2(DISC_R - 0.03, -DISC_H),
      new THREE.Vector2(DISC_R, -DISC_H + 0.018),
    ];
    for (let i = 0; i <= 12; i++) {
      const a = (i / 12) * (Math.PI / 2);
      pts.push(new THREE.Vector2(DISC_R - fr + Math.cos(a) * fr, -fr + Math.sin(a) * fr));
    }
    pts.push(new THREE.Vector2(DISC_R * 0.6, 0), new THREE.Vector2(DISC_R * 0.25, 0), new THREE.Vector2(0.001, 0));
    // Satin: soft sheen, weak environment term so it keeps the stage colour at grazing angles.
    this.discMat = new THREE.MeshPhysicalMaterial({
      color: 0x335566,
      roughness: 0.55,
      metalness: 0,
      specularIntensity: 0.12,
      envMapIntensity: 0.35, // no sheen: at this grazing angle it washes the disc out
    });
    // Radial gradient on the top surface (lighter centre → darker edge) and a darker side band.
    this.discMat.onBeforeCompile = (sh) => {
      sh.uniforms.discR = { value: DISC_R };
      sh.vertexShader = 'varying vec3 vDiscPos;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vDiscPos = position;');
      sh.fragmentShader =
        'varying vec3 vDiscPos;\nuniform float discR;\n' +
        sh.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float rr = clamp(length(vDiscPos.xz) / discR, 0.0, 1.0);
          float topF = smoothstep(-0.03, -0.005, vDiscPos.y);
          float grad = mix(1.22, 0.72, smoothstep(0.05, 1.0, rr));
          diffuseColor.rgb *= mix(0.62, grad, topF);`
        );
    };
    this.disc = new THREE.Mesh(new THREE.LatheGeometry(pts, 160), this.discMat);
    this.pedestal.add(this.disc);

    // Thin bright edge highlight
    this.rimMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, toneMapped: false });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(DISC_R - fr * 0.35, 0.0065, 6, 220), this.rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -fr * 0.35;
    this.pedestal.add(rim);

    // Baked soft shadow of the disc on the floor (all devices)
    this.floorShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(DISC_R * 3, DISC_R * 3).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        map: radialTexture([[0, 0.55], [0.4, 0.34], [0.6, 0.08], [1, 0]]),
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.floorShadow.position.y = -DISC_H - 0.001;
    this.floorShadow.renderOrder = 2;
    this.pedestal.add(this.floorShadow);

    // Soft mirrored floor (desktop only)
    if (!opts.isPhone) {
      this.reflector = new Reflector(new THREE.CircleGeometry(DISC_R * 2.1, 96), {
        textureWidth: 512,
        textureHeight: 512,
        clipBias: 0.003,
        shader: FadedReflectorShader,
      });
      this.reflector.rotation.x = -Math.PI / 2;
      this.reflector.position.y = -DISC_H - 0.002;
      this.reflector.material.transparent = true;
      this.reflector.material.depthWrite = false;
      this.reflector.material.uniforms.radius.value = DISC_R * 2.1;
      this.reflector.renderOrder = 1;
      this.pedestal.add(this.reflector);
    }

    // Light ring that pulses outward on the disc
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.985, 1, 160).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    this.ring.position.y = 0.004;
    this.ring.renderOrder = 3;
    this.ring.visible = false;
    this.pedestal.add(this.ring);

    // ---------------------------------------------------------------- shoe rig
    // rig (height) > spinner (variant spin) > tilter (sole pose) > model
    this.rig = new THREE.Group();
    this.spinner = new THREE.Group();
    this.tilter = new THREE.Group();
    this.rig.add(this.spinner);
    this.spinner.add(this.tilter);
    this.rig.visible = false;
    scene.add(this.rig);

    // ---------------------------------------------------------------- controls
    const controls = (this.controls = new OrbitControls(this.camera, canvas));
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.rotateSpeed = 0.75;
    controls.zoomSpeed = 0.7;
    controls.minPolarAngle = 0.35;
    controls.maxPolarAngle = Math.PI / 2 - 0.03; // never below the disc
    controls.target.set(0, this.restY, 0);
    controls.addEventListener('change', () => this.requestRender());
    controls.addEventListener('start', () => {
      this.idle.dragging = true;
      this.idle.mode = 'free';
      this.parallax.tx = this.parallax.ty = 0;
      this.interact();
    });
    controls.addEventListener('end', () => {
      this.idle.dragging = false;
      this.idle.resumeAt = performance.now() + IDLE_RESUME_MS;
      this.requestRender();
    });
    canvas.addEventListener('keydown', (e) => this.onKey(e));
    // The page is a scroll story: a plain wheel scrolls the page; trackpad pinch (ctrl+wheel) zooms.
    host.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey) e.stopPropagation();
      },
      { capture: true }
    );
    // Touch: horizontal drag rotates, vertical swipe scrolls the page, pinch zooms.
    if (opts.coarse) canvas.style.touchAction = 'pan-y';

    // Cursor parallax (desktop, fine pointer only)
    if (opts.finePointer) {
      window.addEventListener('pointermove', (e) => {
        if (this.opts.reducedMotion() || this.idle.dragging) return;
        const r = this.host.getBoundingClientRect();
        this.parallax.tx = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
        this.parallax.ty = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
        this.requestRender();
      });
      document.documentElement.addEventListener('pointerleave', () => {
        this.parallax.tx = this.parallax.ty = 0;
        this.requestRender();
      });
    }

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    new IntersectionObserver(([e]) => {
      this.onScreen = e.isIntersecting;
      if (this.onScreen) this.requestRender();
      else this.stopLoop();
    }).observe(host);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stopLoop();
      else this.requestRender();
    });
    this.resize(true);
  }

  // ================================================================ loading
  async load(url, onProgress) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url, (e) => {
      if (onProgress) onProgress(e.lengthComputable && e.total ? e.loaded / e.total : null);
    });
    const parser = gltf.parser;
    const variantDefs = gltf.userData.gltfExtensions?.KHR_materials_variants?.variants ?? [];

    // Normalise: length SHOE_LEN, centred on the origin (so tilt/spin pivot around the middle).
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    model.scale.multiplyScalar(SHOE_LEN / Math.max(size.x, size.z));
    model.updateMatrixWorld(true);
    box.setFromObject(model);
    model.position.sub(box.getCenter(new THREE.Vector3()));
    this.shoeHeight = box.max.y - box.min.y;
    this.restY = FLOAT + this.shoeHeight / 2;
    this.tilter.add(model);
    this.model = model;

    this.meshes = [];
    model.traverse((o) => {
      if (!o.isMesh) return;
      const def = o.userData.gltfExtensions?.KHR_materials_variants;
      if (def) this.meshes.push({ mesh: o, mappings: def.mappings, mats: [] });
    });

    // Resolve all variant materials once → switching is synchronous (needed mid-spin).
    for (let i = 0; i < variantDefs.length; i++) {
      for (const m of this.meshes) {
        const mp = m.mappings.find((x) => x.variants.includes(i));
        if (!mp) continue;
        m.mesh.material = await parser.getDependency('material', mp.material);
        parser.assignFinalMaterial(m.mesh);
        m.mats[i] = m.mesh.material;
      }
    }
    this.variants = variantDefs.map((v, i) => ({
      index: i,
      name: v.name,
      color: mainColorOf(this.meshes.map((m) => m.mats[i]).find(Boolean)),
    }));
    for (const m of this.meshes) for (const mat of m.mats) if (mat?.map) this.renderer.initTexture(mat.map);

    // Highest vertex (heel tab) – used to place the headline relative to the shoe.
    this.topPoint = highestPoint(model);
    this.localBox = new THREE.Box3().setFromObject(model);
    this.silhouettePts = samplePoints(model, 2500);

    this.findHotspots();
    this.bakeContactShadow();
    this.applyVariant(0);
    this.rig.position.y = this.restY;
    this.controls.target.set(0, this.restY, 0);
    this.resize(true);
    await this.renderer.compileAsync(this.scene, this.camera);
    this.rig.visible = true;
  }

  applyVariant(index) {
    this.currentVariant = index;
    for (const m of this.meshes) if (m.mats[index]) m.mesh.material = m.mats[index];
    this.requestRender();
  }

  findHotspots() {
    const ray = new THREE.Raycaster();
    this.model.updateMatrixWorld(true);
    const nm = new THREE.Matrix3();
    this.hotspots = HOTSPOTS.map((h) => {
      const dir = new THREE.Vector3(...h.dir).normalize();
      ray.set(new THREE.Vector3(...h.origin), dir);
      const hit = ray.intersectObject(this.model, true)[0];
      const screen = { x: 0, y: 0, a: 0 };
      if (!hit) return { id: h.id, point: new THREE.Vector3(), normal: dir.clone().negate(), screen };
      nm.getNormalMatrix(hit.object.matrixWorld);
      const n = hit.face.normal.clone().applyMatrix3(nm).normalize();
      // Blend with the ray direction so the dot's "facing" matches the side it sits on.
      n.lerp(dir.clone().negate(), 0.5).normalize();
      return { id: h.id, point: hit.point.clone().addScaledVector(n, 0.012), normal: n, screen };
    });
  }

  /** Soft contact shadow, baked once with the shoe resting on the disc; scaled/faded with its height. */
  bakeContactShadow() {
    const size = SHOE_LEN * 1.45;
    const camHeight = 0.7;
    const rt = new THREE.WebGLRenderTarget(512, 512);
    const rtBlur = new THREE.WebGLRenderTarget(512, 512);
    rt.texture.generateMipmaps = rtBlur.texture.generateMipmaps = false;

    const geo = new THREE.PlaneGeometry(size, size).rotateX(Math.PI / 2);
    this.shadow = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ map: rt.texture, transparent: true, depthWrite: false, toneMapped: false })
    );
    this.shadow.scale.y = -1;
    this.shadow.position.y = 0.003;
    this.shadow.renderOrder = 2;
    this.scene.add(this.shadow);

    const shadowCam = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0, camHeight);
    shadowCam.rotation.x = Math.PI / 2;
    shadowCam.position.y = 0.003;
    shadowCam.updateMatrixWorld();

    const depthMat = new THREE.ShaderMaterial({
      uniforms: { far: { value: camHeight }, darkness: { value: 1.15 } },
      vertexShader: /* glsl */ `
        varying float vDepth; uniform float far;
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; vDepth = -mv.z / far; }`,
      fragmentShader: /* glsl */ `
        varying float vDepth; uniform float darkness;
        void main() { float a = clamp(1.0 - vDepth, 0.0, 1.0); gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * darkness); }`,
      side: THREE.DoubleSide,
    });

    const r = this.renderer;
    const prevAlpha = r.getClearAlpha();
    r.setClearAlpha(0);
    const tmp = new THREE.Scene();
    tmp.overrideMaterial = depthMat;
    this.rig.position.y = this.shoeHeight / 2; // sole touching y = 0
    tmp.add(this.rig);
    tmp.updateMatrixWorld(true);
    r.setRenderTarget(rt);
    r.clear();
    r.render(tmp, shadowCam);
    this.scene.add(this.rig);

    const blurPlane = new THREE.Mesh(geo);
    blurPlane.position.y = 0.003;
    blurPlane.updateMatrixWorld();
    const hBlur = new THREE.ShaderMaterial(HorizontalBlurShader);
    const vBlur = new THREE.ShaderMaterial(VerticalBlurShader);
    hBlur.depthTest = vBlur.depthTest = false;
    const blur = (amount) => {
      blurPlane.material = hBlur;
      hBlur.uniforms.tDiffuse.value = rt.texture;
      hBlur.uniforms.h.value = amount / 256;
      r.setRenderTarget(rtBlur);
      r.render(blurPlane, shadowCam);
      blurPlane.material = vBlur;
      vBlur.uniforms.tDiffuse.value = rtBlur.texture;
      vBlur.uniforms.v.value = amount / 256;
      r.setRenderTarget(rt);
      r.render(blurPlane, shadowCam);
    };
    blur(3);
    blur(1.4);
    r.setRenderTarget(null);
    r.setClearAlpha(prevAlpha);
    rtBlur.dispose();
    depthMat.dispose();
    hBlur.dispose();
    vBlur.dispose();
  }

  // ================================================================ sizing
  resize(force = false) {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    if (!force && w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;

    // Framing: landscape is height-bound (big shoe), portrait is bound by the disc width.
    const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const narrow = aspect < 1;
    const phone = w < 520;
    // Phones: smaller disc so the shoe can dominate the narrow stage.
    // (Phone disc keeps its previous on-screen size: 0.86 of the old 1.3× disc.)
    const ps = phone ? (0.86 * FRAME_R) / DISC_R : 1;
    this.pedestal.scale.set(ps, 1, ps);
    this.isPhoneLayout = phone;
    const halfH = narrow ? 1.5 : 1.34;
    const halfW = phone ? 1.36 : FRAME_R * (narrow ? 1.05 : 1.12);
    const oldFit = this.fit;
    this.fit = Math.max(halfH / t, halfW / (t * aspect));
    this.controls.minDistance = this.fit * 0.45;
    this.controls.maxDistance = this.fit * 1.3;
    // Push the composition down a little so the headline has room above the shoe.
    // Phones: push down (headline sits above); tablets/desktop: lift up into the free space.
    this.baseOffY = h * (phone ? 0.09 : narrow ? -0.03 : -0.06);
    this.applyViewOffset();

    if (this.reflector) {
      const pr = this.renderer.getPixelRatio();
      this.reflector.getRenderTarget().setSize(Math.round(w * pr * 0.5), Math.round(h * pr * 0.5));
    }

    if (this.story) {
      this.story.stops = null; // rebuilt for the new framing
      this.applyStory();
    } else if (force) {
      this.setSpherical(this.viewSpherical('hero'));
    } else {
      const s = this.getSpherical();
      s.radius *= this.fit / oldFit;
      this.setSpherical(s);
    }
    this.controls.update();
    this.opts.onLayout?.();
    this.render();
  }

  // ================================================================ loop
  requestRender() {
    if (this.raf || document.hidden || !this.onScreen) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  stopLoop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.last = 0;
  }

  get motion() {
    return !this.opts.reducedMotion();
  }

  frame(now) {
    this.raf = 0;
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60;
    this.last = now;
    this.time += dt;
    let active = false;

    for (const tw of this.tweens) {
      const k = Math.min(1, (now - tw.t0) / tw.dur);
      tw.update(k);
      if (k >= 1) {
        this.tweens.delete(tw);
        tw.done?.();
      } else active = true;
    }

    const motion = this.motion;
    // Idle auto-rotate: pauses on interaction, resumes 4 s after.
    const idle = this.idle;
    const idleWanted =
      motion && !this.story && idle.enabled && idle.mode === 'free' && !idle.dragging && !this.camTween && now > idle.resumeAt;
    idle.weight += ((idleWanted ? 1 : 0) - idle.weight) * Math.min(1, dt * 2.5);
    if (idle.weight > 0.001) {
      const s = this.getSpherical();
      s.theta += (TAU / IDLE_PERIOD) * dt * idle.weight;
      this.setSpherical(s);
      active = true;
    }

    // Hover keeps the loop alive (only while visible – see requestRender).
    if (motion && this.hoverWeight > 0) active = true;

    // Parallax easing
    const p = this.parallax;
    const k = 1 - Math.exp(-dt * 5);
    p.x += (p.tx - p.x) * k;
    p.y += (p.ty - p.y) * k;
    if (Math.abs(p.tx - p.x) + Math.abs(p.ty - p.y) > 0.0005) active = true;
    this.opts.onParallax?.(p.x, p.y);

    if (this.story) this.applyStory();
    this.updateRig();
    if (!this.story) this.controls.update();
    this.render();
    if (active) this.requestRender();
    else this.last = 0;
  }

  updateRig() {
    if (!this.shadow) return;
    const hover = this.motion ? Math.sin((this.time * TAU) / HOVER_PERIOD) * HOVER_AMP * this.hoverWeight : 0;
    const lift = this.drop + this.spinLift + this.pose.lift + hover;
    this.rig.position.y = this.restY + lift;
    this.tilter.rotation.x = this.pose.tilt;
    // Contact shadow grows softer & lighter as the shoe rises.
    const h = FLOAT + lift;
    const s = 1 + h * 0.85;
    this.shadow.scale.set(s, -1, s);
    this.shadow.material.opacity = clamp(1.05 - h * 1.7, 0, 1);
  }

  render() {
    const cam = this.camera;
    // Lights follow the camera: key front-left-top, fill front-right-low, rim behind-top.
    const c = this.focus.position.set(0, this.restY, 0);
    const f = _v.copy(c).sub(cam.position).setY(0).normalize();
    const r = _v2.crossVectors(f, cam.up).normalize();
    this.keyLight.position.copy(c).addScaledVector(f, -4).addScaledVector(r, -3).setY(c.y + 5);
    this.fillLight.position.copy(c).addScaledVector(f, -4).addScaledVector(r, 4).setY(c.y + 0.6);
    this.rimLight.position.copy(c).addScaledVector(f, 5).addScaledVector(r, 1.2).setY(c.y + 3.2);

    // Parallax: render from a slightly tilted camera without disturbing the orbit state.
    const p = this.parallax;
    const tilt = Math.abs(p.x) + Math.abs(p.y) > 1e-4;
    let saved;
    if (tilt) {
      saved = cam.position.clone();
      const s = this.getSpherical();
      s.theta -= p.x * PARALLAX_MAX;
      s.phi = clamp(s.phi - p.y * PARALLAX_MAX, 0.1, Math.PI / 2 - 0.01);
      this.setSpherical(s);
    }
    this.renderer.render(this.scene, cam);
    if (this.hotspots) this.projectHotspots();
    this.opts.onRender?.();
    if (tilt) {
      cam.position.copy(saved);
      cam.lookAt(this.controls.target);
    }
  }

  addTween(tw) {
    tw.t0 = performance.now();
    this.tweens.add(tw);
    this.requestRender();
    return tw;
  }

  // ================================================================ projection helpers
  toStage(world) {
    const v = _v.copy(world).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height };
  }

  projectHotspots() {
    this.tilter.updateMatrixWorld(true);
    const camPos = this.camera.position;
    const wp = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (const h of this.hotspots) {
      this.tilter.localToWorld(wp.copy(h.point));
      n.copy(h.normal).transformDirection(this.tilter.matrixWorld);
      const facing = n.dot(_v2.copy(camPos).sub(wp).normalize());
      const s = this.toStage(wp);
      h.screen.x = s.x;
      h.screen.y = s.y;
      // Hidden during entrance/spin and while the shoe is lifted/tilted for the Sole view.
      const shown = this.hotspotsReady && (this.story || Math.abs(this.pose.tilt) < 0.05);
      h.screen.a = shown ? THREE.MathUtils.smoothstep(facing, 0.08, 0.32) : 0;
    }
    this.centerScreen = this.toStage(_v2.set(0, this.rig.position.y, 0));
    // Screen-space bounds of the shoe (labels are kept outside it where there is room).
    const b = this.localBox;
    const rect = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (let i = 0; i < 8; i++) {
      wp.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      const p = this.toStage(this.tilter.localToWorld(wp));
      rect.left = Math.min(rect.left, p.x);
      rect.right = Math.max(rect.right, p.x);
      rect.top = Math.min(rect.top, p.y);
      rect.bottom = Math.max(rect.bottom, p.y);
    }
    this.shoeRect = rect;
  }

  /** Stage-space point of the disc centre (origin of the background wipe). */
  discCenter() {
    return this.toStage(_v2.set(0, 0, 0));
  }

  /**
   * Stage-space y of the shoe's upper body edge in the hero view (for headline placement).
   * Uses the silhouette (top edge per horizontal slice) and takes its median, so the thin
   * heel tab doesn't count as "the top of the shoe".
   */
  headlineAnchorY(xMin = -Infinity, xMax = Infinity) {
    if (!this.silhouettePts) return this.height * 0.4;
    const cam = this.camera.clone();
    const target = new THREE.Vector3(0, this.restY, 0);
    cam.position.setFromSpherical(this.viewSpherical('hero')).add(target);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const BINS = 24;
    // Only the part of the shoe that sits under the given letters (stage px) counts.
    const pts = this.silhouettePts
      .map((p) => {
        const v = _v2.copy(p).add(target).project(cam);
        return [((v.x + 1) / 2) * this.width, ((1 - v.y) / 2) * this.height];
      })
      .filter(([x]) => x >= xMin && x <= xMax);
    // A thin sliver of the shoe (e.g. just the heel edge) under the letters doesn't count.
    if (pts.length < this.silhouettePts.length * 0.05) return this.height * 0.4;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const [x] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    const tops = new Array(BINS).fill(Infinity);
    for (const [x, y] of pts) {
      const b = Math.min(BINS - 1, Math.floor(((x - minX) / (maxX - minX)) * BINS));
      tops[b] = Math.min(tops[b], y);
    }
    const valid = tops.filter(Number.isFinite).sort((a, b) => a - b);
    // 20th percentile from the top: the collar counts, the thin heel tab spike doesn't.
    return valid[Math.floor(valid.length * 0.2)];
  }

  // ================================================================ scroll story
  applyViewOffset() {
    const w = this.width;
    const h = this.height;
    this.camera.setViewOffset(w, h, -this.viewShift.x * w, -(this.baseOffY + this.viewShift.y * h), w, h);
    this.camera.updateProjectionMatrix();
  }

  /** Camera stops of the story (0 = where the user was, 1 knit, 2 heel, 3 sole). */
  buildStoryStops(start) {
    const phone = this.isPhoneLayout;
    const narrow = this.width / this.height < 1;
    const centre = new THREE.Vector3(0, this.restY, 0);
    const side = narrow ? 0 : 0.14; // shoe moves to one side, the panel takes the other
    // Portrait tablets: shoe up, panel below it inside the stage. Phones: panels sit under the stage.
    const shiftY = narrow && !phone ? -0.12 : 0;
    const r = this.fit * (narrow ? 0.82 : 0.8);
    const hs = (id) => this.hotspots.find((h) => h.id === id);
    const detail = (h, x, dTheta, dPhi) => {
      const n = h.normal;
      return {
        sph: new THREE.Spherical(r, clamp(Math.acos(clamp(n.y, -1, 1)) + dPhi, 0.9, 1.48), Math.atan2(n.x, n.z) + dTheta),
        target: centre.clone().lerp(h.point.clone().add(centre), 0.55),
        shift: { x, y: shiftY },
        pose: { ...POSES.rest },
      };
    };
    // Swing toward the toe (+X), so the heel recedes and stays clear of the text panel.
    // Framed on the shoe centre (the framing this step has always had), not on the knit dot.
    const knit = detail({ point: new THREE.Vector3(), normal: new THREE.Vector3(0, 0, 1) }, narrow ? 0 : -0.17, 0.25, -0.12);
    if (!narrow) knit.sph.radius = this.fit * 0.9; // keep the shoe clear of the text panel
    // Heel close-up: the disc reaches far toward the left-hand panel, so this stop sits further
    // right and a little further back than the others (desktop only).
    const heel = detail(hs('heel'), narrow ? 0 : 0.24, 0, -0.1);
    heel.sph.theta = -Math.PI / 2 - 0.55; // rear three-quarter, independent of the angled heel ray
    if (!narrow) heel.sph.radius = this.fit * 0.9;
    return [
      start,
      knit,
      heel,
      {
        sph: new THREE.Spherical(this.fit * (narrow ? 1.0 : 1.02), 1.5, 0.12),
        target: new THREE.Vector3(0, this.restY + POSES.sole.lift, 0),
        shift: { x: -side, y: shiftY },
        pose: { ...POSES.sole },
      },
    ];
  }

  /** Drive the scene from the story position t ∈ [0, 3] (scrubbed by scroll). */
  setStoryT(t) {
    if (t <= 0.0001) {
      if (this.story) this.endStory();
      return;
    }
    if (!this.story) {
      this.cancelCamera();
      if (this.poseTween) this.tweens.delete(this.poseTween);
      this.controls.enabled = false;
      this.story = {
        t,
        stops: null,
        start: {
          sph: this.getSpherical(),
          target: this.controls.target.clone(),
          shift: { x: 0, y: 0 },
          pose: { ...this.pose },
        },
      };
    }
    this.story.t = t;
    this.requestRender();
  }

  endStory() {
    const start = this.story.start;
    this.story = null;
    this.viewShift = { x: 0, y: 0 };
    this.applyViewOffset();
    this.controls.target.copy(start.target);
    this.setSpherical(start.sph);
    Object.assign(this.pose, start.pose);
    this.controls.enabled = true;
    this.controls.update();
    this.idle.resumeAt = performance.now() + IDLE_RESUME_MS;
    // Camera untouched by the user (only the idle spin moved it): settle back on the rest side view.
    if (this.atRest) {
      this.idle.mode = 'free';
      this.animateCamera(this.viewSpherical('hero'), { duration: 700, target: new THREE.Vector3(0, this.restY, 0) });
    }
    this.requestRender();
  }

  applyStory() {
    const st = this.story;
    if (!st.stops) st.stops = this.buildStoryStops(st.start);
    const t = clamp(st.t, 0, st.stops.length - 1);
    const i = Math.min(Math.floor(t), st.stops.length - 2);
    const a = st.stops[i];
    const b = st.stops[i + 1];
    const e = ease.inOutCubic(t - i);
    const lerp = (x, y) => x + (y - x) * e;
    this.controls.target.lerpVectors(a.target, b.target, e);
    this.setSpherical(
      new THREE.Spherical(
        lerp(a.sph.radius, b.sph.radius),
        lerp(a.sph.phi, b.sph.phi),
        a.sph.theta + wrapAngle(b.sph.theta - a.sph.theta) * e
      )
    );
    this.viewShift = { x: lerp(a.shift.x, b.shift.x), y: lerp(a.shift.y, b.shift.y) };
    this.applyViewOffset();
    this.pose.lift = lerp(a.pose.lift, b.pose.lift);
    this.pose.tilt = lerp(a.pose.tilt, b.pose.tilt);
  }

  /** Render one transparent thumbnail per variant (shoe only, hero angle). Returns object URLs. */
  async renderThumbnails(w = 640, h = 420) {
    const r = this.renderer;
    const prevPR = r.getPixelRatio();
    const prevVariant = this.currentVariant;
    const cam = new THREE.PerspectiveCamera(FOV, w / h, 0.1, 100);
    const target = new THREE.Vector3(0, this.restY, 0);
    const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const dist = Math.max(0.8 / t, 1.34 / (t * (w / h)));
    cam.position.setFromSpherical(new THREE.Spherical(dist, VIEWS.hero.phi, VIEWS.hero.theta)).add(target);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const wasVisible = this.rig.visible;
    this.pedestal.visible = false;
    this.rig.visible = true;
    this.updateRig();
    this.shadow.material.opacity = 0.7;
    r.setPixelRatio(1);
    r.setSize(w * 2, h * 2, false);
    const saved = this.camera; // render() places the lights from this.camera
    this.camera = cam;
    const urls = [];
    for (const v of this.variants) {
      this.applyVariant(v.index);
      this.renderer.render(this.scene, cam);
      const c = document.createElement('canvas');
      c.width = w * 2;
      c.height = h * 2;
      c.getContext('2d').drawImage(r.domElement, 0, 0);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      urls.push(URL.createObjectURL(blob));
    }
    this.camera = saved;
    this.pedestal.visible = true;
    this.rig.visible = wasVisible;
    this.applyVariant(prevVariant);
    r.setPixelRatio(prevPR);
    r.setSize(this.width, this.height, false);
    this.render();
    return urls;
  }

  // ================================================================ camera
  getSpherical() {
    return new THREE.Spherical().setFromVector3(_v.copy(this.camera.position).sub(this.controls.target));
  }

  setSpherical(s) {
    this.camera.position.setFromSpherical(s).add(this.controls.target);
    this.camera.lookAt(this.controls.target);
  }

  viewSpherical(name) {
    const v = VIEWS[name];
    return new THREE.Spherical(this.fit * v.zoom, v.phi, v.theta);
  }

  cancelCamera() {
    if (this.camTween) this.tweens.delete(this.camTween);
    this.camTween = null;
  }

  /** Ease the camera (and optionally the orbit target) to a spherical position. */
  animateCamera(to, { duration = 600, easing = ease.inOutCubic, dTheta, target } = {}) {
    this.cancelCamera();
    const from = this.getSpherical();
    const dt = dTheta ?? wrapAngle(to.theta - from.theta);
    const t0 = this.controls.target.clone();
    const t1 = target ? target.clone() : t0.clone();
    const s = new THREE.Spherical();
    const apply = (e) => {
      this.controls.target.lerpVectors(t0, t1, e);
      s.set(from.radius + (to.radius - from.radius) * e, from.phi + (to.phi - from.phi) * e, from.theta + dt * e);
      this.setSpherical(s);
    };
    if (!this.motion || duration <= 0) {
      apply(1);
      this.controls.update();
      this.requestRender();
      return;
    }
    this.camTween = this.addTween({ dur: duration, update: (k) => apply(easing(k)), done: () => (this.camTween = null) });
  }

  setPose(name) {
    if (name === this.poseName) return;
    this.poseName = name;
    const from = { ...this.pose };
    const to = POSES[name];
    if (this.poseTween) this.tweens.delete(this.poseTween);
    if (!this.motion) {
      Object.assign(this.pose, to);
      this.requestRender();
      return;
    }
    this.poseTween = this.addTween({
      dur: 750,
      update: (k) => {
        const e = ease.inOutCubic(k);
        this.pose.lift = from.lift + (to.lift - from.lift) * e;
        this.pose.tilt = from.tilt + (to.tilt - from.tilt) * e;
      },
    });
  }

  /** View buttons: side / front / back / sole (and hero for reset). */
  goTo(name) {
    const v = VIEWS[name];
    const pose = v.pose ?? 'rest';
    this.interact();
    this.idle.mode = name === 'hero' ? 'free' : 'view';
    this.setPose(pose);
    const target = new THREE.Vector3(0, this.restY + POSES[pose].lift, 0);
    this.animateCamera(this.viewSpherical(name), { duration: name === 'sole' ? 800 : 600, target });
  }

  reset() {
    this.goTo('hero');
    this.atRest = true;
    this.idle.resumeAt = performance.now() + IDLE_RESUME_MS;
  }

  /** Hotspot click: ease the camera to look at that detail. */
  focusHotspot(i) {
    const h = this.hotspots[i];
    this.interact();
    this.idle.mode = 'view';
    this.setPose('rest');
    const centre = new THREE.Vector3(0, this.restY, 0);
    const target = centre.clone().lerp(h.point.clone().add(centre), 0.65);
    const n = h.normal;
    const theta = Math.atan2(n.x, n.z);
    const phi = clamp(Math.acos(clamp(n.y, -1, 1)) - 0.12, 0.75, Math.PI / 2 - 0.06);
    this.animateCamera(new THREE.Spherical(this.fit * 0.64, phi, theta), { duration: 700, target });
  }

  interact() {
    this.atRest = false;
    this.cancelCamera();
    this.idle.resumeAt = performance.now() + IDLE_RESUME_MS;
    this.opts.onInteract?.();
  }

  onKey(e) {
    const s = this.getSpherical();
    const step = Math.PI / 9;
    switch (e.key) {
      case 'ArrowLeft': s.theta -= step; break;
      case 'ArrowRight': s.theta += step; break;
      case 'ArrowUp': s.phi -= 0.15; break;
      case 'ArrowDown': s.phi += 0.15; break;
      case '+': case '=': s.radius *= 0.88; break;
      case '-': case '_': s.radius /= 0.88; break;
      default: return;
    }
    e.preventDefault();
    const from = this.getSpherical();
    this.interact();
    this.idle.mode = 'free';
    const c = this.controls;
    s.phi = clamp(s.phi, c.minPolarAngle, c.maxPolarAngle);
    s.radius = clamp(s.radius, c.minDistance, c.maxDistance);
    this.animateCamera(s, { duration: 260, easing: ease.outCubic, dTheta: s.theta - from.theta });
  }

  // ================================================================ wow moments
  pulseRing({ duration = 1100, strength = 0.85, from = 0.3 } = {}) {
    if (!this.motion) return;
    const ring = this.ring;
    ring.visible = true;
    if (this.ringTween) this.tweens.delete(this.ringTween);
    this.ringTween = this.addTween({
      dur: duration,
      update: (k) => {
        const e = ease.outCubic(k);
        ring.scale.setScalar(DISC_R * (from + (1 - from) * e) - 0.01);
        ring.material.opacity = strength * Math.pow(1 - k, 1.6);
      },
      done: () => (ring.visible = false),
    });
  }

  /** Shoe drops in from above and settles on its hover position (damped spring, no bounce). */
  playEntrance({ onLand, onDone } = {}) {
    const finish = () => {
      this.hotspotsReady = true;
      this.idle.enabled = true;
      this.idle.resumeAt = performance.now() + IDLE_START_MS; // hold the side view first
      onDone?.();
      this.requestRender();
    };
    if (!this.motion) {
      this.drop = 0;
      this.hoverWeight = 1;
      onLand?.();
      finish();
      return;
    }
    const H = 3.4;
    const dur = 1300;
    let landed = false;
    this.drop = H;
    this.addTween({
      dur,
      update: (k) => {
        const x = spring((k * dur) / 1000);
        this.drop = H * (1 - x);
        if (!landed && x > 0.96) {
          landed = true;
          this.pulseRing();
          onLand?.();
        }
      },
      done: () => {
        this.drop = 0;
        this.addTween({ dur: 1600, update: (k) => (this.hoverWeight = ease.inOutSine(k)) });
        finish();
      },
    });
  }

  /** Variant switch: lift, one 360° spin, swap colourway at the half turn, settle. ~900 ms. */
  spinToVariant(index, onMid) {
    if (!this.motion) {
      this.applyVariant(index);
      onMid?.();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let swapped = false;
      const wasReady = this.hotspotsReady;
      this.hotspotsReady = false;
      this.addTween({
        dur: 900,
        update: (k) => {
          const e = ease.inOutCubic(k);
          this.spinner.rotation.y = e * TAU;
          this.spinLift = Math.sin(Math.PI * ease.inOutSine(k)) * 0.24;
          if (!swapped && e >= 0.5) {
            swapped = true;
            this.applyVariant(index);
            onMid?.();
          }
        },
        done: () => {
          this.spinner.rotation.y = 0;
          this.spinLift = 0;
          this.hotspotsReady = wasReady;
          this.pulseRing({ duration: 800, strength: 0.45, from: 0.55 });
          resolve();
        },
      });
    });
  }

  setDiscColor(hex, duration = 900) {
    const target = new THREE.Color(hex);
    if (this.colorTween) this.tweens.delete(this.colorTween);
    if (!this.motion || duration <= 0) {
      this.discMat.color.copy(target);
      this.requestRender();
      return;
    }
    const from = this.discMat.color.clone();
    this.colorTween = this.addTween({
      dur: duration,
      update: (k) => this.discMat.color.lerpColors(from, target, ease.inOutCubic(k)),
    });
  }

  setRimOpacity(o) {
    this.rimMat.opacity = o;
    this.requestRender();
  }

  /**
   * Render the current view at 2× onto a canvas painted with `paintBackground`.
   * Reads the WebGL canvas synchronously right after rendering, so preserveDrawingBuffer stays off.
   */
  capture(paintBackground, scale = 2) {
    const r = this.renderer;
    const prevPR = r.getPixelRatio();
    const maxSide = Math.min(r.capabilities.maxTextureSize, 4096);
    const pr = Math.min(scale, maxSide / Math.max(this.width, this.height));
    r.setPixelRatio(pr);
    r.setSize(this.width, this.height, false);
    const story = this.story;
    if (story) {
      // Outside the hero, save the hero composition the user left, not the story close-up.
      this.story = null;
      this.viewShift = { x: 0, y: 0 };
      this.applyViewOffset();
      this.controls.target.copy(story.start.target);
      this.setSpherical(story.start.sph);
      this.pose.lift = story.start.pose.lift;
      this.pose.tilt = story.start.pose.tilt;
    }
    this.updateRig();
    this.render();
    const src = r.domElement;
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d');
    paintBackground(ctx, out.width, out.height);
    ctx.drawImage(src, 0, 0);
    r.setPixelRatio(prevPR);
    r.setSize(this.width, this.height, false);
    if (story) {
      this.story = story;
      this.applyStory();
    }
    this.render();
    return new Promise((res) => out.toBlob(res, 'image/png'));
  }
}

// ================================================================ helpers

/** Reflector shader with opacity and a radial fade mask. */
const FadedReflectorShader = {
  name: 'FadedReflectorShader',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    opacity: { value: 0.15 },
    radius: { value: 4 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec2 vPos;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vPos = position.xy;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float opacity;
    uniform float radius;
    varying vec4 vUv;
    varying vec2 vPos;
    #include <logdepthbuf_pars_fragment>
    void main() {
      #include <logdepthbuf_fragment>
      vec4 base = texture2DProj(tDiffuse, vUv);
      float d = length(vPos) / radius;
      float mask = 1.0 - smoothstep(0.25, 0.95, d);
      gl_FragColor = vec4(base.rgb, base.a * opacity * mask);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

/** White radial gradient whose alpha is the falloff (used with a black material colour). */
function radialTexture(stops) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [o, a] of stops) g.addColorStop(o, `rgba(255,255,255,${a})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/** Every n-th vertex of the model (shoe-centred space), for silhouette estimates. */
function samplePoints(root, max) {
  const out = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / max));
    for (let i = 0; i < pos.count; i += step) {
      out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
    }
  });
  return out;
}

function highestPoint(root) {
  let best = null;
  const v = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (!best || v.y > best.y) best = v.clone();
    }
  });
  return best;
}

/**
 * The variant's "main" colour, sampled from its base-colour texture: the dominant hue among
 * saturated pixels (if there are enough of them), otherwise the dominant non-white tone.
 */
function mainColorOf(material) {
  if (!material) return '#888888';
  const base = material.color ? `#${material.color.getHexString(THREE.SRGBColorSpace)}` : '#888888';
  const img = material.map?.image;
  if (!img) return base;
  const N = 96;
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, N, N);
  const d = ctx.getImageData(0, 0, N, N).data;
  const hues = Array.from({ length: 12 }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  const tones = Array.from({ length: 8 }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  const add = (e, r, g, b) => { e.n++; e.r += r; e.g += g; e.b += b; };
  let chromatic = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 510;
    const delta = max - min;
    const s = delta === 0 ? 0 : delta / (255 - Math.abs(max + min - 255));
    if (s > 0.2 && delta > 24 && l > 0.1 && l < 0.92) {
      let h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      if (h < 0) h += 6;
      add(hues[Math.floor(h * 2) % 12], r, g, b);
      chromatic++;
    } else if (l < 0.9) {
      add(tones[Math.min(7, Math.floor(l * 8))], r, g, b);
    }
  }
  const top = (arr) => arr.reduce((a, b) => (b.n > a.n ? b : a));
  const best = chromatic > N * N * 0.015 ? top(hues) : top(tones);
  if (!best.n) return base;
  const hex = (x) => Math.round(x / best.n).toString(16).padStart(2, '0');
  return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`;
}
