/**
 * The cinematic arena. One SceneManager instance owns the renderer, all
 * meshes, lighting, particles and animation sequences. The React layer drives
 * it through high-level methods (introCinematic, playShuffle, revealSequence…)
 * which map 1:1 to server phases.
 *
 * Everything is procedural — geometry, textures, particles — so there are no
 * binary assets to download and first load stays fast (PRD §17.4).
 */
import * as THREE from 'three';
import { Tweens, easings, mulberry32 } from './tween';
import { woodTexture, coconutTexture, coconutBumpMap, silkTexture, glowSprite } from './textures';
import { audio } from '../audio/audio';

const SLOT_X = [-2.35, 0, 2.35];
const SLOT_Z = 0.35;
const CUP_LIFT = 1.5;
const ORB_R = 0.34;

interface Cup {
  group: THREE.Group;
  shell: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  slot: number;
}

class BurstPool {
  points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private count: number;
  private cursor = 0;
  private mat: THREE.PointsMaterial;

  constructor(scene: THREE.Scene, color: number, sprite: THREE.Texture, count = 240, size = 0.16) {
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.mat = new THREE.PointsMaterial({
      color,
      size,
      map: sprite,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  spawn(origin: THREE.Vector3, n: number, speed: number, up = 2.2) {
    for (let i = 0; i < n; i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      this.pos[idx * 3] = origin.x;
      this.pos[idx * 3 + 1] = origin.y;
      this.pos[idx * 3 + 2] = origin.z;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * speed;
      this.vel[idx * 3] = Math.cos(a) * r;
      this.vel[idx * 3 + 1] = Math.random() * up + 0.6;
      this.vel[idx * 3 + 2] = Math.sin(a) * r;
      this.life[idx] = 1;
    }
  }

  update(dt: number) {
    let alive = false;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      alive = true;
      this.life[i] -= dt * 0.9;
      this.vel[i * 3 + 1] -= dt * 3.4; // gravity
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.pos[i * 3 + 1] < 0.02) {
        this.pos[i * 3 + 1] = 0.02;
        this.vel[i * 3 + 1] *= -0.3;
      }
      if (this.life[i] <= 0) this.pos[i * 3 + 1] = -100;
    }
    if (alive) {
      (this.points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}

export class SceneManager {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private tweens = new Tweens();
  private clock = new THREE.Clock();
  private cups: Cup[] = [];
  private pickProxies: THREE.Mesh[] = [];
  private orb!: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private orbLight!: THREE.PointLight;
  private potGroup!: THREE.Group;
  private flyTokens: THREE.Mesh[] = [];
  private lanterns: { mesh: THREE.Mesh; light: THREE.PointLight | null; phase: number }[] = [];
  private embers!: THREE.Points;
  private emberVel!: Float32Array;
  private goldBurst!: BurstPool;
  private jadeBurst!: BurstPool;
  private dustBurst!: BurstPool;
  private silkMat!: THREE.MeshStandardMaterial;
  private auraRing!: THREE.Points;
  private streakLevel = 0;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pickEnabled = false;
  private hovered: number | null = null;
  private shake = 0;
  private idleOrbit = false;
  private camBase = new THREE.Vector3();
  private camLook = new THREE.Vector3(0, 0.5, 0);
  private disposed = false;
  private busy = false;
  onPick: ((slot: number) => void) | null = null;
  onHover: ((slot: number | null) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement, private quality: 'high' | 'low') {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: quality === 'high',
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = quality === 'high';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    this.scene.fog = new THREE.Fog(0x140d08, 9, 26);
    this.scene.background = new THREE.Color(0x140d08);

    this.buildLights();
    this.buildTable();
    this.buildCups();
    this.buildOrb();
    this.buildPot();
    this.buildLanterns();
    this.buildEmbers();
    this.buildAura();

    const sprite = glowSprite();
    this.goldBurst = new BurstPool(this.scene, 0xffc34d, sprite, 260, 0.17);
    this.jadeBurst = new BurstPool(this.scene, 0x7dffb0, sprite, 160, 0.15);
    this.dustBurst = new BurstPool(this.scene, 0x8a7355, glowSprite('150,125,95'), 120, 0.2);

    this.resize();
    this.setCameraPlay(true);
    window.addEventListener('resize', this.resize);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.setAnimationLoop(this.render);
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this.resize);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.tweens.cancelAll();
    this.renderer.dispose();
  }

  setQuality(q: 'high' | 'low') {
    this.quality = q;
    this.renderer.shadowMap.enabled = q === 'high';
    this.resize();
  }

  // ── construction ───────────────────────────────────────────────────────────
  private buildLights() {
    this.scene.add(new THREE.AmbientLight(0x584030, 1.1));
    const key = new THREE.DirectionalLight(0xffd9a0, 2.4);
    key.position.set(4, 9, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = key.shadow.camera.bottom = -7;
    key.shadow.camera.right = key.shadow.camera.top = 7;
    this.scene.add(key);
    const rim = new THREE.PointLight(0xff4422, 18, 30);
    rim.position.set(0, 3, -9);
    this.scene.add(rim);
  }

  private buildTable() {
    const wood = new THREE.MeshStandardMaterial({
      map: woodTexture(),
      roughness: 0.45,
      metalness: 0.15,
    });
    const table = new THREE.Mesh(new THREE.CylinderGeometry(6.2, 6.6, 0.6, 48), wood);
    table.position.y = -0.31;
    table.receiveShadow = true;
    this.scene.add(table);

    this.silkMat = new THREE.MeshStandardMaterial({
      map: silkTexture(),
      roughness: 0.7,
      metalness: 0.05,
      emissive: 0x330000,
      emissiveIntensity: 0.15,
    });
    const mat = new THREE.Mesh(new THREE.CircleGeometry(4.4, 48), this.silkMat);
    mat.rotation.x = -Math.PI / 2;
    mat.position.y = 0.005;
    mat.receiveShadow = true;
    this.scene.add(mat);

    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xc9a227,
      roughness: 0.25,
      metalness: 0.95,
      emissive: 0x3a2a00,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(4.5, 0.08, 12, 64), goldMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    this.scene.add(ring);

    // Three engraved gold circles marking the coconut slots.
    for (const x of SLOT_X) {
      const slotRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.035, 8, 40), goldMat);
      slotRing.rotation.x = -Math.PI / 2;
      slotRing.position.set(x, 0.012, SLOT_Z);
      this.scene.add(slotRing);
    }

    // Dark floor far below for depth.
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(30, 32),
      new THREE.MeshStandardMaterial({ color: 0x0d0805, roughness: 1 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -2.4;
    this.scene.add(floor);
  }

  private buildCups() {
    const husk = coconutTexture();
    const bump = coconutBumpMap();
    // Half-coconut profile: dome with a slight lip.
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= 20; i++) {
      const a = (i / 20) * (Math.PI / 2);
      const r = 0.88 * Math.cos(a) * (1 + 0.04 * Math.sin(i * 2.7));
      const y = 0.78 * Math.sin(a);
      pts.push(new THREE.Vector2(Math.max(r, 0.001), y));
    }
    const shellGeo = new THREE.LatheGeometry(pts, 28);

    for (let slot = 0; slot < 3; slot++) {
      const group = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({
        map: husk,
        bumpMap: bump,
        bumpScale: 0.6,
        color: 0xd9ad7e,
        roughness: 0.8,
        metalness: 0.02,
        emissive: 0x000000,
      });
      const shell = new THREE.Mesh(shellGeo, mat);
      shell.castShadow = true;
      shell.receiveShadow = true;
      group.add(shell);
      // Creamy flesh rim at the mouth of the half-shell.
      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.83, 0.06, 8, 28),
        new THREE.MeshStandardMaterial({ color: 0xf3e7d3, roughness: 0.9 })
      );
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 0.03;
      group.add(rim);
      group.position.set(SLOT_X[slot], 0, SLOT_Z);
      group.rotation.y = Math.random() * Math.PI;
      this.scene.add(group);
      this.cups.push({ group, shell, slot });

      // Generous invisible hit volume per slot: players tap the slot area
      // (ring, cup or the air column above) — vital on small touch screens.
      const proxy = new THREE.Mesh(
        new THREE.CylinderGeometry(1.12, 1.12, CUP_LIFT + 1.4, 12),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      proxy.position.set(SLOT_X[slot], (CUP_LIFT + 1.4) / 2 - 0.1, SLOT_Z);
      proxy.userData.slot = slot;
      this.scene.add(proxy);
      this.pickProxies.push(proxy);
    }
  }

  private buildOrb() {
    this.orb = new THREE.Mesh(
      new THREE.SphereGeometry(ORB_R, 32, 24),
      new THREE.MeshStandardMaterial({
        color: 0x2e8f5b,
        roughness: 0.15,
        metalness: 0.4,
        emissive: 0x1fae62,
        emissiveIntensity: 0.9,
      })
    );
    this.orb.castShadow = true;
    // Gold band around the jade orb.
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(ORB_R * 0.98, 0.035, 8, 32),
      new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.95, roughness: 0.2 })
    );
    band.rotation.x = Math.PI / 2.6;
    this.orb.add(band);
    this.orbLight = new THREE.PointLight(0x35e08a, 6, 6);
    this.orb.add(this.orbLight);
    this.orb.visible = false;
    this.scene.add(this.orb);
  }

  private buildPot() {
    this.potGroup = new THREE.Group();
    this.potGroup.position.set(0, 0, -2.4);
    const tokenGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.06, 20);
    const tokenMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      metalness: 0.9,
      roughness: 0.25,
      emissive: 0x2a1d00,
    });
    const jadeMat = new THREE.MeshStandardMaterial({
      color: 0x2e8f5b,
      metalness: 0.5,
      roughness: 0.3,
    });
    for (let i = 0; i < 10; i++) {
      const tok = new THREE.Mesh(tokenGeo, i % 3 === 2 ? jadeMat : tokenMat);
      tok.position.set(
        (Math.random() - 0.5) * 0.5,
        0.04 + Math.floor(i / 3) * 0.065,
        (Math.random() - 0.5) * 0.4
      );
      tok.rotation.y = Math.random() * Math.PI;
      tok.castShadow = true;
      this.potGroup.add(tok);
    }
    this.potGroup.visible = false;
    this.scene.add(this.potGroup);
    // Pool of tokens used for the fly-to-winner animation.
    for (let i = 0; i < 6; i++) {
      const tok = new THREE.Mesh(tokenGeo, tokenMat);
      tok.visible = false;
      this.flyTokens.push(tok);
      this.scene.add(tok);
    }
  }

  private buildLanterns() {
    const paperMat = () =>
      new THREE.MeshStandardMaterial({
        color: 0xff5a2a,
        emissive: 0xff7733,
        emissiveIntensity: 1.4,
        roughness: 0.8,
      });
    const positions: [number, number, number, boolean][] = [
      [-6.5, 3.2, -4, true],
      [6.5, 3.4, -4, true],
      [-7.5, 4.2, 2, false],
      [7.5, 4.5, 2, false],
      [0, 5.2, -8, false],
    ];
    for (const [x, y, z, hasLight] of positions) {
      const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.55, 16, 12), paperMat());
      lantern.scale.y = 1.25;
      lantern.position.set(x, y, z);
      // Gold caps
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.34, 0.12, 12),
        new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.8, roughness: 0.3 })
      );
      cap.position.y = 0.62;
      lantern.add(cap);
      const tassel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.06, 0.5, 6),
        new THREE.MeshStandardMaterial({ color: 0xaa2211 })
      );
      tassel.position.y = -0.85;
      lantern.add(tassel);
      let light: THREE.PointLight | null = null;
      if (hasLight && this.quality === 'high') {
        light = new THREE.PointLight(0xff8844, 10, 14);
        lantern.add(light);
      }
      this.scene.add(lantern);
      this.lanterns.push({ mesh: lantern, light, phase: Math.random() * 10 });
    }
  }

  private buildEmbers() {
    const count = this.quality === 'high' ? 220 : 80;
    const pos = new Float32Array(count * 3);
    this.emberVel = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 18;
      pos[i * 3 + 1] = Math.random() * 7;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 16 - 2;
      this.emberVel[i] = 0.15 + Math.random() * 0.35;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.embers = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        color: 0xffaa55,
        size: 0.09,
        map: glowSprite('255,170,85'),
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.embers.frustumCulled = false;
    this.scene.add(this.embers);
  }

  private buildAura() {
    const count = 90;
    const pos = new Float32Array(count * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.auraRing = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        color: 0xffb830,
        size: 0.22,
        map: glowSprite(),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.auraRing.visible = false;
    this.auraRing.frustumCulled = false;
    this.scene.add(this.auraRing);
  }

  // ── camera & loop ──────────────────────────────────────────────────────────
  private resize = () => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const ratio = this.quality === 'high' ? Math.min(window.devicePixelRatio, 2) : 1;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.setCameraPlay(false);
  };

  private playCamPos(): THREE.Vector3 {
    // Pull back on narrow (portrait) screens so all three slots stay framed.
    const k = Math.min(1.8, Math.max(1, 1.25 / this.camera.aspect));
    return new THREE.Vector3(0, 5.1 * k, 7.0 * k);
  }

  private setCameraPlay(snap: boolean) {
    this.camBase.copy(this.playCamPos());
    if (snap) {
      this.camera.position.copy(this.camBase);
      this.camera.lookAt(this.camLook);
    }
  }

  private render = () => {
    if (this.disposed) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    this.tweens.update(performance.now());

    // Idle wobble on resting coconuts.
    this.cups.forEach((cup, i) => {
      if (cup.group.position.y < 0.05 && !this.busy) {
        cup.group.rotation.z = Math.sin(t * 1.2 + i * 2.1) * 0.012;
        cup.group.rotation.x = Math.cos(t * 0.9 + i * 1.7) * 0.012;
      }
    });

    // Orb pulse.
    if (this.orb.visible) {
      const pulse = 0.85 + Math.sin(t * 5) * 0.25;
      this.orb.material.emissiveIntensity = pulse;
      this.orbLight.intensity = 4 + pulse * 3;
    }

    // Lantern flicker.
    for (const l of this.lanterns) {
      const flicker = 1.2 + Math.sin(t * 7 + l.phase) * 0.15 + Math.sin(t * 13.7 + l.phase * 2) * 0.1;
      (l.mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = flicker;
      if (l.light) l.light.intensity = 8 + flicker * 2.5;
      l.mesh.position.y += Math.sin(t * 0.8 + l.phase) * 0.0006;
    }

    // Embers drift upward and recycle.
    const ePos = this.embers.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < this.emberVel.length; i++) {
      let y = ePos.getY(i) + this.emberVel[i] * dt;
      if (y > 7.5) y = 0;
      ePos.setY(i, y);
    }
    ePos.needsUpdate = true;

    this.goldBurst.update(dt);
    this.jadeBurst.update(dt);
    this.dustBurst.update(dt);

    // Streak aura: particles orbiting the table edge.
    if (this.auraRing.visible) {
      const aPos = this.auraRing.geometry.attributes.position as THREE.BufferAttribute;
      const n = aPos.count;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + t * 0.7;
        aPos.setXYZ(
          i,
          Math.cos(a) * 4.9,
          0.3 + Math.sin(t * 2.2 + i * 0.7) * 0.25 + (i % 5) * 0.05,
          Math.sin(a) * 4.9
        );
      }
      aPos.needsUpdate = true;
    }

    // Camera: idle orbit on menu, gentle breathing in play, shake decay.
    if (this.idleOrbit) {
      const a = t * 0.12;
      this.camera.position.set(Math.sin(a) * 8.5, 4.6 + Math.sin(t * 0.4) * 0.3, Math.cos(a) * 8.5);
      this.camera.lookAt(0, 0.4, 0);
    } else if (!this.busy) {
      const breathe = Math.sin(t * 0.5) * 0.06;
      this.camera.position.lerp(
        this.camBase.clone().add(new THREE.Vector3(0, breathe, 0)),
        0.04
      );
      this.camera.lookAt(this.camLook);
    }
    if (this.shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
      this.shake *= 0.88;
    }

    this.renderer.render(this.scene, this.camera);
  };

  // ── picking ────────────────────────────────────────────────────────────────
  private updatePointer(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickSlot(): number | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickProxies);
    if (!hits.length) return null;
    return hits[0].object.userData.slot as number;
  }

  private onPointerMove = (e: PointerEvent) => {
    if (!this.pickEnabled) return;
    this.updatePointer(e);
    const slot = this.pickSlot();
    if (slot !== this.hovered) {
      this.hovered = slot;
      this.canvas.style.cursor = slot !== null ? 'pointer' : 'default';
      this.cups.forEach((c) => c.shell.material.emissive.setHex(c.slot === slot ? 0x55401a : 0x000000));
      this.onHover?.(slot);
    }
  };

  private onPointerDown = (e: PointerEvent) => {
    if (!this.pickEnabled) return;
    this.updatePointer(e);
    const slot = this.pickSlot();
    if (slot !== null) this.onPick?.(slot);
  };

  setPickEnabled(enabled: boolean) {
    this.pickEnabled = enabled;
    if (!enabled) {
      this.hovered = null;
      this.canvas.style.cursor = 'default';
      this.cups.forEach((c) => c.shell.material.emissive.setHex(0x000000));
    }
  }

  // ── high-level sequences (driven by server phases) ────────────────────────
  setIdleMode(idle: boolean) {
    this.idleOrbit = idle;
    if (idle) {
      this.potGroup.visible = false;
      this.orb.visible = false;
      this.cups.forEach((c) => this.placeCup(c, c.slot, 0));
    } else {
      this.setCameraPlay(true);
    }
  }

  private cupAt(slot: number): Cup {
    return this.cups.find((c) => c.slot === slot)!;
  }

  private placeCup(cup: Cup, slot: number, y: number) {
    cup.slot = slot;
    cup.group.position.set(SLOT_X[slot], y, SLOT_Z);
  }

  private moveCup(cup: Cup, to: THREE.Vector3, ms: number, ease = easings.inOut, hop = 0): Promise<void> {
    const from = cup.group.position.clone();
    return this.tweens.run(
      ms,
      (k) => {
        cup.group.position.lerpVectors(from, to, k);
        if (hop) cup.group.position.y = from.y + (to.y - from.y) * k + Math.sin(k * Math.PI) * hop;
      },
      ease
    );
  }

  /** Round intro: camera glide, coconuts drop in, pot appears, orb flash. */
  async introCinematic(roundNo: number, durationMs: number) {
    this.busy = true;
    this.idleOrbit = false;
    this.tweens.cancelAll();
    this.busy = true;
    this.orb.visible = false;
    this.potGroup.visible = true;
    this.potGroup.scale.setScalar(0.01);
    void this.tweens.run(600, (k) => this.potGroup.scale.setScalar(k), easings.outBack);
    audio.setTension(0);

    const long = roundNo === 1 && durationMs > 3000;
    const camFrom = long
      ? new THREE.Vector3(-9, 2.2, 9)
      : this.playCamPos().clone().add(new THREE.Vector3(0, 1.4, 1.2));
    const camTo = this.playCamPos();
    this.camera.position.copy(camFrom);

    if (long) {
      // Coconuts drop from above with bounces.
      this.cups.forEach((c, i) => {
        this.placeCup(c, c.slot, 6 + i * 1.5);
      });
      for (let i = 0; i < 3; i++) {
        const cup = this.cups[i];
        void this.tweens
          .delay(300 + i * 280)
          .then(() => {
            audio.thud();
            return this.moveCup(cup, new THREE.Vector3(SLOT_X[cup.slot], 0, SLOT_Z), 700, easings.outBounce);
          });
      }
      // Orb teaser flash in centre.
      void this.tweens.delay(1400).then(async () => {
        this.orb.position.set(0, 1.6, 1.6);
        this.orb.visible = true;
        audio.orbGlow();
        await this.tweens.run(900, (k) => {
          this.orb.position.y = 1.6 + Math.sin(k * Math.PI) * 0.4;
          this.orb.scale.setScalar(0.4 + Math.sin(k * Math.PI) * 0.8 + 0.2);
        });
        this.orb.visible = false;
        this.orb.scale.setScalar(1);
      });
    } else {
      this.cups.forEach((c) => this.placeCup(c, c.slot, 0));
    }

    const look = new THREE.Vector3(0, 0.5, 0);
    await this.tweens.run(
      Math.max(600, durationMs - 400),
      (k) => {
        this.camera.position.lerpVectors(camFrom, camTo, k);
        this.camera.lookAt(look);
      },
      easings.inOut
    );
    this.camBase.copy(camTo);
    this.busy = false;
  }

  /** Hider's view: all cups lift, the orb appears front-centre awaiting placement. */
  async showHiderSetup() {
    this.busy = true;
    audio.lift();
    audio.setTension(1);
    await Promise.all(
      this.cups.map((c) =>
        this.moveCup(c, new THREE.Vector3(SLOT_X[c.slot], CUP_LIFT, SLOT_Z), 650, easings.out)
      )
    );
    this.orb.position.set(0, ORB_R + 0.02, 2.6);
    this.orb.visible = true;
    audio.orbGlow();
    this.busy = false;
  }

  /** Guesser's view while opponent hides: cups stay down, slow suspense. */
  guesserWaiting() {
    audio.setTension(1);
    this.cups.forEach((c) => this.placeCup(c, c.slot, 0));
    this.orb.visible = false;
  }

  /** Hider placed the ball: orb rolls under the chosen cup, cups descend. */
  async placeBallAsHider(slot: number) {
    this.busy = true;
    this.setPickEnabled(false);
    const target = new THREE.Vector3(SLOT_X[slot], ORB_R + 0.02, SLOT_Z);
    const from = this.orb.position.clone();
    audio.slide();
    await this.tweens.run(
      600,
      (k) => {
        this.orb.position.lerpVectors(from, target, k);
        this.orb.rotation.x -= 0.15;
      },
      easings.inOut
    );
    // Cups lower; orb disappears beneath its cup.
    await Promise.all(
      this.cups.map(async (c, i) => {
        await this.tweens.delay(i * 120);
        audio.thud();
        return this.moveCup(c, new THREE.Vector3(SLOT_X[c.slot], 0, SLOT_Z), 450, easings.out);
      })
    );
    this.orb.visible = false;
    this.busy = false;
  }

  /** Cups lower for the guesser after the hiding phase (suspense only). */
  async cupsLowerSuspense() {
    this.cups.forEach((c) => this.placeCup(c, c.slot, 0));
    this.orb.visible = false;
  }

  /**
   * Cosmetic shuffle (PRD §7.3 Option A): seeded so both clients see the same
   * theatre. Cups physically swap slots; because they are indistinguishable,
   * slots are re-labelled afterwards and the server's slot index stays true.
   */
  async playShuffle(pattern: number, seed: number, durationMs: number) {
    this.busy = true;
    this.setPickEnabled(false);
    this.orb.visible = false;
    audio.setTension(1);
    const rng = mulberry32(seed + pattern * 7919);
    const moves = 5 + pattern; // 5–9 moves depending on pattern
    const per = Math.max(280, (durationMs - 300) / moves);

    for (let m = 0; m < moves; m++) {
      const a = Math.floor(rng() * 3);
      let b = Math.floor(rng() * 3);
      if (b === a) b = (a + 1 + Math.floor(rng() * 2)) % 3;
      const cupA = this.cupAt(a);
      const cupB = this.cupAt(b);
      const dir = rng() > 0.5 ? 1 : -1;
      const bulge = 0.9 + rng() * 0.8;
      audio.slide();
      const posA = cupA.group.position.clone();
      const posB = cupB.group.position.clone();
      await this.tweens.run(
        per,
        (k) => {
          const arc = Math.sin(k * Math.PI);
          cupA.group.position.lerpVectors(posA, posB, k);
          cupA.group.position.z += arc * bulge * dir;
          cupA.group.rotation.y += 0.06 * dir;
          cupB.group.position.lerpVectors(posB, posA, k);
          cupB.group.position.z -= arc * bulge * dir;
          cupB.group.rotation.y -= 0.06 * dir;
          // Camera subtly tracks the action.
          this.camera.lookAt(
            this.camLook.clone().add(new THREE.Vector3(Math.sin(k * Math.PI) * 0.3 * dir, 0, 0))
          );
        },
        easings.inOut
      );
      // Re-label: identical cups, so identity follows the slot.
      const sa = cupA.slot;
      cupA.slot = cupB.slot;
      cupB.slot = sa;
      this.placeCup(cupA, cupA.slot, 0);
      this.placeCup(cupB, cupB.slot, 0);
    }
    this.camera.lookAt(this.camLook);
    this.busy = false;
  }

  /** Guessing phase: pulse-highlight enabled when it's the local player's turn. */
  guessingMode(canPick: boolean) {
    audio.setTension(canPick ? 1 : 0);
    this.setPickEnabled(canPick);
  }

  /** The dramatic reveal. */
  async revealSequence(
    guessIndex: number | null,
    hiddenIndex: number,
    correct: boolean,
    localWon: boolean,
    winnerSeat: number,
    mySeat: number
  ) {
    this.busy = true;
    this.setPickEnabled(false);
    audio.setTension(2);

    if (guessIndex !== null) {
      const guessed = this.cupAt(guessIndex);
      // Slow suspense lift.
      audio.lift();
      await this.moveCup(
        guessed,
        new THREE.Vector3(SLOT_X[guessIndex], CUP_LIFT + 0.3, SLOT_Z),
        950,
        easings.inOut
      );
      if (correct) {
        await this.orbRevealAt(guessIndex, true, localWon);
      } else {
        // Empty shell: dust puff, dim the board…
        this.dustBurst.spawn(new THREE.Vector3(SLOT_X[guessIndex], 0.3, SLOT_Z), 50, 1.2, 1.2);
        audio.thud();
        void this.tweens.run(400, (k) => {
          this.silkMat.emissiveIntensity = 0.15 * (1 - k * 0.8);
        });
        await this.tweens.delay(700);
        // …then the true cup glows ominously and lifts.
        const trueCup = this.cupAt(hiddenIndex);
        void this.tweens.run(500, (k) => {
          trueCup.shell.material.emissive.setHex(0x224422);
          trueCup.shell.material.emissiveIntensity = k;
        });
        audio.lift();
        await this.moveCup(
          trueCup,
          new THREE.Vector3(SLOT_X[hiddenIndex], CUP_LIFT + 0.3, SLOT_Z),
          800,
          easings.inOut
        );
        trueCup.shell.material.emissiveIntensity = 0;
        trueCup.shell.material.emissive.setHex(0x000000);
        await this.orbRevealAt(hiddenIndex, false, localWon);
      }
    } else {
      // Timeout: no guess was made — just show where it was.
      const trueCup = this.cupAt(hiddenIndex);
      audio.lift();
      await this.moveCup(
        trueCup,
        new THREE.Vector3(SLOT_X[hiddenIndex], CUP_LIFT + 0.3, SLOT_Z),
        900,
        easings.inOut
      );
      await this.orbRevealAt(hiddenIndex, false, localWon);
    }

    // Tokens fly toward the winner's side of the table.
    await this.tokensFly(winnerSeat === mySeat);
    void this.tweens.run(500, (k) => {
      this.silkMat.emissiveIntensity = 0.15 * k + 0.03;
    });
    audio.setTension(0);
    this.busy = false;
  }

  private async orbRevealAt(slot: number, celebrated: boolean, localWon: boolean) {
    this.orb.position.set(SLOT_X[slot], ORB_R + 0.02, SLOT_Z);
    this.orb.visible = true;
    const origin = new THREE.Vector3(SLOT_X[slot], 0.6, SLOT_Z);
    if (localWon) {
      audio.winChime();
      this.goldBurst.spawn(origin, 160, 2.6, 3.2);
      this.jadeBurst.spawn(origin, 80, 1.8, 2.6);
      this.shake = 0.12;
    } else {
      audio.loseSting();
      this.jadeBurst.spawn(origin, 40, 1.2, 1.6);
      this.shake = 0.05;
    }
    if (celebrated) {
      await this.tweens.run(600, (k) => {
        this.orb.scale.setScalar(1 + Math.sin(k * Math.PI) * 0.45);
      });
    } else {
      await this.tweens.delay(500);
    }
  }

  private async tokensFly(towardMe: boolean) {
    audio.coins();
    const targetZ = towardMe ? 6.5 : -7.5;
    const targetY = towardMe ? 2.2 : 1.2;
    await Promise.all(
      this.flyTokens.map(async (tok, i) => {
        tok.position.copy(this.potGroup.position).add(new THREE.Vector3((i - 2.5) * 0.15, 0.3, 0));
        tok.visible = true;
        const from = tok.position.clone();
        const to = new THREE.Vector3((i - 2.5) * 0.6, targetY, targetZ);
        await this.tweens.delay(i * 70);
        await this.tweens.run(
          700,
          (k) => {
            tok.position.lerpVectors(from, to, k);
            tok.position.y += Math.sin(k * Math.PI) * 1.6;
            tok.rotation.x += 0.25;
            tok.rotation.z += 0.18;
          },
          easings.inOut
        );
        tok.visible = false;
      })
    );
    this.potGroup.visible = false;
  }

  /** Escalating streak effects (PRD §12.6). */
  setStreakLevel(level: number) {
    if (level === this.streakLevel) return;
    this.streakLevel = level;
    // 5+: board glow intensifies; 7+: golden aura orbits the arena.
    const glow = level >= 5 ? 0.5 : 0.15;
    void this.tweens.run(800, (k) => {
      this.silkMat.emissiveIntensity = 0.15 + (glow - 0.15) * k;
    });
    this.auraRing.visible = level >= 7;
    if (level >= 7) audio.streakRiser();
  }

  resetForMatch() {
    this.tweens.cancelAll();
    this.busy = false;
    this.orb.visible = false;
    this.potGroup.visible = false;
    this.cups.forEach((c, i) => this.placeCup(c, i, 0));
    this.setStreakLevel(0);
    this.setPickEnabled(false);
  }
}
