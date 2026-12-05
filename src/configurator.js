import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';

// ---- Scene constants (world units, shoe is normalised to SHOE_LEN long) ----
const SHOE_LEN = 2.3;
const PED_R = 1.55;
const PED_H = 0.46;
const FOV = 26;
const TARGET = new THREE.Vector3(0, 0.3, 0);
const TAU = Math.PI * 2;

/** Camera presets as spherical angles around the target (theta: azimuth from +Z, phi: polar from +Y). */
export const VIEWS = {
  hero: { theta: -0.62, phi: 1.24, zoom: 1 },
  side: { theta: 0, phi: 1.4, zoom: 1 },
  front: { theta: Math.PI / 2, phi: 1.36, zoom: 0.92 },
  back: { theta: -Math.PI / 2, phi: 1.36, zoom: 0.92 },
  top: { theta: 0, phi: 0.14, zoom: 1.02 },
};

const easings = {
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
};

const wrapAngle = (a) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};

const _v = new THREE.Vector3();

export class Configurator {
  /**
   * @param {HTMLElement} host element the canvas is appended to (fills the stage)
   * @param {{ isMobile: boolean, reducedMotion: () => boolean, onInteract?: () => void }} opts
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.tweens = new Set();
    this.raf = 0;
    this.variants = [];
    this.currentVariant = -1;
    this.fit = 8;

    // Renderer: transparent so the HTML headline + CSS gradient show through.
    const renderer = (this.renderer = new THREE.WebGLRenderer({
      antialias: !opts.isMobile,
      alpha: true,
      powerPreference: 'high-performance',
    }));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    this.maxPixelRatio = opts.isMobile ? 1.5 : 2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxPixelRatio));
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
    scene.environmentIntensity = 0.9;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(-2.5, 6, 4);
    scene.add(key);

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

    // Pedestal: lathe profile = cylinder with a small rounded top edge.
    const pts = [new THREE.Vector2(0, -PED_H), new THREE.Vector2(PED_R, -PED_H)];
    const fr = 0.05;
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * (Math.PI / 2);
      pts.push(new THREE.Vector2(PED_R - fr + Math.cos(a) * fr, -fr + Math.sin(a) * fr));
    }
    pts.push(new THREE.Vector2(0, 0));
    this.pedestalMat = new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.92, metalness: 0 });
    const pedestal = new THREE.Mesh(new THREE.LatheGeometry(pts, 128), this.pedestalMat);
    scene.add(pedestal);

    // Controls
    const controls = (this.controls = new OrbitControls(this.camera, canvas));
    controls.target.copy(TARGET);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.rotateSpeed = 0.75;
    controls.zoomSpeed = 0.7;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI / 2 - 0.03; // never below the pedestal top
    controls.addEventListener('change', () => this.requestRender());
    controls.addEventListener('start', () => this.interact());

    canvas.addEventListener('keydown', (e) => this.onKey(e));

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize(true);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelAnimationFrame(this.raf);
        this.raf = 0;
      } else {
        this.requestRender();
      }
    });
  }

  // ---------------------------------------------------------------- loading
  async load(url, onProgress) {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url, (e) => {
      if (onProgress) onProgress(e.lengthComputable && e.total ? e.loaded / e.total : null);
    });
    this.parser = gltf.parser;
    const ext = gltf.userData.gltfExtensions?.KHR_materials_variants;
    const variantDefs = ext?.variants ?? [];

    const root = gltf.scene;
    // Normalise: longest horizontal side = SHOE_LEN, centred, sole on y = 0.
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    root.scale.multiplyScalar(SHOE_LEN / Math.max(size.x, size.z));
    root.updateMatrixWorld(true);
    box.setFromObject(root);
    const c = box.getCenter(new THREE.Vector3());
    root.position.x -= c.x;
    root.position.z -= c.z;
    root.position.y -= box.min.y;
    this.shoe = root;

    this.meshes = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const def = o.userData.gltfExtensions?.KHR_materials_variants;
      o.userData.originalMaterial = o.material;
      if (def) this.meshes.push({ mesh: o, mappings: def.mappings });
    });

    // Resolve every variant material up front so switching is instant.
    this.variants = await Promise.all(
      variantDefs.map(async (v, index) => {
        const mats = await Promise.all(
          this.meshes.map(({ mappings }) => {
            const m = mappings.find((mp) => mp.variants.includes(index));
            return m ? this.parser.getDependency('material', m.material) : null;
          })
        );
        const main = mats.find(Boolean);
        return { index, name: v.name, color: mainColorOf(main) };
      })
    );
    for (const v of this.variants) await this.applyVariant(v.index, false);

    this.scene.add(root);
    this.bakeContactShadow();
    if (this.variants.length) await this.applyVariant(0, false);
    await this.renderer.compileAsync(this.scene, this.camera);
    this.requestRender();
  }

  async applyVariant(index, render = true) {
    this.currentVariant = index;
    await Promise.all(
      this.meshes.map(async ({ mesh, mappings }) => {
        const m = mappings.find((mp) => mp.variants.includes(index));
        if (m) {
          mesh.material = await this.parser.getDependency('material', m.material);
          this.parser.assignFinalMaterial(mesh);
          if (mesh.material.map) this.renderer.initTexture(mesh.material.map);
        } else {
          mesh.material = mesh.userData.originalMaterial;
        }
      })
    );
    if (render) this.requestRender();
  }

  /** Soft contact shadow baked once (the shoe never moves relative to the pedestal). */
  bakeContactShadow() {
    const size = SHOE_LEN * 1.35;
    const camHeight = 0.55;
    const rtSize = 512;
    const rt = new THREE.WebGLRenderTarget(rtSize, rtSize);
    const rtBlur = new THREE.WebGLRenderTarget(rtSize, rtSize);
    rt.texture.generateMipmaps = rtBlur.texture.generateMipmaps = false;

    const group = new THREE.Group();
    group.position.y = 0.002;
    const geo = new THREE.PlaneGeometry(size, size).rotateX(Math.PI / 2);
    const plane = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ map: rt.texture, transparent: true, depthWrite: false, opacity: 1, toneMapped: false })
    );
    plane.scale.y = -1;
    plane.renderOrder = 1;
    group.add(plane);

    const shadowCam = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0, camHeight);
    shadowCam.rotation.x = Math.PI / 2;
    group.add(shadowCam);
    this.scene.add(group);
    group.updateMatrixWorld(true);

    const depthMat = new THREE.ShaderMaterial({
      uniforms: { near: { value: 0 }, far: { value: camHeight }, darkness: { value: 1.25 } },
      vertexShader: /* glsl */ `
        varying float vDepth;
        uniform float near; uniform float far;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vDepth = (-mv.z - near) / (far - near);
        }`,
      fragmentShader: /* glsl */ `
        varying float vDepth;
        uniform float darkness;
        void main() {
          float a = clamp(1.0 - vDepth, 0.0, 1.0);
          gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * darkness);
        }`,
      side: THREE.DoubleSide,
    });

    const r = this.renderer;
    const prevAlpha = r.getClearAlpha();
    r.setClearAlpha(0);
    const tmp = new THREE.Scene();
    tmp.overrideMaterial = depthMat;
    const parent = this.shoe.parent;
    tmp.add(this.shoe);
    r.setRenderTarget(rt);
    r.clear();
    r.render(tmp, shadowCam);
    parent.add(this.shoe);

    const blurPlane = new THREE.Mesh(geo);
    blurPlane.position.copy(group.position);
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
    blur(2.2);
    blur(0.9);
    r.setRenderTarget(null);
    r.setClearAlpha(prevAlpha);
    rtBlur.dispose();
    depthMat.dispose();
    hBlur.dispose();
    vBlur.dispose();
  }

  // ---------------------------------------------------------------- sizing
  resize(initial = false) {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    if (!initial && w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const narrow = w / h < 1;
    const aspect = w / h;
    const halfW = aspect < 0.8 ? 1.8 : narrow ? 2.05 : 2.75;
    const halfH = narrow ? 1.5 : 1.72;
    // On portrait stages aim a little higher so the composition sits lower in the frame.
    this.controls.target.y = narrow ? 0.45 : TARGET.y;
    const oldFit = this.fit;
    this.fit = Math.max(halfH / t, halfW / (t * this.camera.aspect));
    this.controls.minDistance = this.fit * 0.55;
    this.controls.maxDistance = this.fit * 1.35;

    if (initial) {
      this.setSpherical(this.viewSpherical('hero'));
    } else {
      const s = this.getSpherical();
      s.radius *= this.fit / oldFit;
      this.setSpherical(s);
    }
    this.controls.update();
    this.render();
  }

  // ---------------------------------------------------------------- render loop
  requestRender() {
    if (this.raf || document.hidden) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  frame(now) {
    this.raf = 0;
    let active = false;
    for (const tw of this.tweens) {
      const k = Math.min(1, (now - tw.t0) / tw.dur);
      tw.update(k);
      if (k >= 1) {
        this.tweens.delete(tw);
        tw.done?.();
      } else active = true;
    }
    this.controls.update(); // emits "change" while damping -> schedules the next frame
    this.render();
    if (active) this.requestRender();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  addTween(tw) {
    tw.t0 = performance.now();
    this.tweens.add(tw);
    this.requestRender();
    return tw;
  }

  // ---------------------------------------------------------------- camera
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
    if (this.camTween) {
      this.tweens.delete(this.camTween);
      this.camTween = null;
    }
  }

  /** Animate the camera to a spherical position. dTheta overrides the shortest-path azimuth delta. */
  animateCamera(to, { duration = 600, ease = easings.inOutCubic, dTheta } = {}) {
    this.cancelCamera();
    const from = this.getSpherical();
    const dt = dTheta ?? wrapAngle(to.theta - from.theta);
    if (this.opts.reducedMotion() || duration <= 0) {
      this.setSpherical(new THREE.Spherical(to.radius, to.phi, from.theta + dt));
      this.controls.update();
      this.requestRender();
      return;
    }
    const s = new THREE.Spherical();
    this.camTween = this.addTween({
      dur: duration,
      update: (k) => {
        const e = ease(k);
        s.radius = from.radius + (to.radius - from.radius) * e;
        s.phi = from.phi + (to.phi - from.phi) * e;
        s.theta = from.theta + dt * e;
        this.setSpherical(s);
      },
      done: () => (this.camTween = null),
    });
  }

  goTo(name) {
    this.animateCamera(this.viewSpherical(name));
  }

  /** One slow 300° turn ending at the hero view. Skippable by any interaction. */
  playIntro() {
    if (this.opts.reducedMotion()) return;
    const hero = this.viewSpherical('hero');
    const turn = (300 * Math.PI) / 180;
    this.setSpherical(new THREE.Spherical(hero.radius * 1.08, hero.phi, hero.theta - turn));
    this.controls.update();
    this.animateCamera(hero, { duration: 4200, ease: easings.inOutSine, dTheta: turn });
  }

  interact() {
    this.cancelCamera();
    this.opts.onInteract?.();
  }

  onKey(e) {
    const s = this.getSpherical();
    const step = Math.PI / 9;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': s.theta -= step; break;
      case 'ArrowRight': s.theta += step; break;
      case 'ArrowUp': s.phi -= 0.15; break;
      case 'ArrowDown': s.phi += 0.15; break;
      case '+': case '=': s.radius *= 0.88; break;
      case '-': case '_': s.radius /= 0.88; break;
      default: handled = false;
    }
    if (!handled) return;
    e.preventDefault();
    this.interact();
    const c = this.controls;
    s.phi = THREE.MathUtils.clamp(s.phi, c.minPolarAngle, c.maxPolarAngle);
    s.radius = THREE.MathUtils.clamp(s.radius, c.minDistance, c.maxDistance);
    const from = this.getSpherical();
    this.animateCamera(s, { duration: 260, ease: easings.outCubic, dTheta: s.theta - from.theta });
  }

  // ---------------------------------------------------------------- look
  setPedestalColor(hex, instant = false) {
    const target = new THREE.Color(hex);
    if (this.colorTween) this.tweens.delete(this.colorTween);
    if (instant || this.opts.reducedMotion()) {
      this.pedestalMat.color.copy(target);
      this.requestRender();
      return;
    }
    const from = this.pedestalMat.color.clone();
    this.colorTween = this.addTween({
      dur: 600,
      update: (k) => this.pedestalMat.color.lerpColors(from, target, easings.inOutCubic(k)),
    });
  }

  /**
   * Render the current view at 2x onto a canvas painted with `paintBackground`.
   * Reads the WebGL canvas synchronously right after rendering, so preserveDrawingBuffer stays off.
   */
  capture(paintBackground, scale = 2) {
    const r = this.renderer;
    const prevPR = r.getPixelRatio();
    const maxSide = Math.min(r.capabilities.maxTextureSize, 4096);
    const pr = Math.min(scale, maxSide / Math.max(this.width, this.height));
    r.setPixelRatio(pr);
    r.setSize(this.width, this.height, false);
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
    this.render();
    return new Promise((res) => out.toBlob(res, 'image/png'));
  }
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
