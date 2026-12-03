// Surgical mechanics layer for the LapChole trainer:
// smoke/blood/bile particles, bleeding sources and their control, gallbladder-bed adhesions,
// free gallbladder extraction into a retrieval bag, and fascia closure with interrupted sutures.
// All positions are in anatomy-local metres (real size); the anatomy group may be scaled (×1 / ×3).
import * as THREE from 'three';

// ------------------------------------------------------------------ audio
let actx = null, buzzGain = null;
export function initAudio() {
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  try {
    actx = new AudioContext();
    const o = actx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 115;
    const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    buzzGain = actx.createGain(); buzzGain.gain.value = 0;
    o.connect(lp).connect(buzzGain).connect(actx.destination); o.start();
  } catch { actx = null; }
}
export function setBuzz(on) { if (actx) buzzGain.gain.setTargetAtTime(on ? 0.05 : 0, actx.currentTime, 0.02); }
export function beep(kind) {
  if (!actx) return;
  const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
  o.frequency.value = { ok: 880, err: 170, warn: 440, click: 1500 }[kind] || 660;
  o.type = kind === 'err' ? 'square' : 'sine';
  const d = kind === 'err' ? 0.35 : 0.14;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(kind === 'err' ? 0.08 : 0.12, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + d + 0.05);
}

// ------------------------------------------------------------------ particles
function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,0.8)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const DOT = dotTexture();
class Pool {
  constructor(parent, { count, color, size, opacity = 1, gravity = 0, drag = 0, additive = false, stick = false }) {
    Object.assign(this, { count, gravity, drag, stick, baseSize: size, floorY: -1 });
    this.pos = new Float32Array(count * 3).fill(-100);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.points = new THREE.Points(this.geo, new THREE.PointsMaterial({
      color, size, map: DOT, transparent: true, opacity, depthWrite: false, sizeAttenuation: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    parent.add(this.points);
    this.next = 0;
  }
  emit(p, v, life) {
    const i = this.next; this.next = (i + 1) % this.count;
    this.pos.set([p.x, p.y, p.z], i * 3); this.vel.set([v.x, v.y, v.z], i * 3); this.life[i] = life;
  }
  clear() { this.life.fill(0); this.pos.fill(-100); this.geo.attributes.position.needsUpdate = true; }
  update(dt, k) {
    this.points.material.size = this.baseSize * k;
    const P = this.pos, V = this.vel;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { P[i * 3 + 1] = -100; continue; }
      V[i * 3 + 1] -= this.gravity * dt;
      const f = 1 - this.drag * dt;
      V[i * 3] *= f; V[i * 3 + 1] *= f; V[i * 3 + 2] *= f;
      P[i * 3] += V[i * 3] * dt; P[i * 3 + 1] += V[i * 3 + 1] * dt; P[i * 3 + 2] += V[i * 3 + 2] * dt;
      if (this.stick && P[i * 3 + 1] < this.floorY) { P[i * 3 + 1] = this.floorY; V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0; }
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3();
const Y = new THREE.Vector3(0, 1, 0);

export class Surgery {
  /**
   * @param {object} o
   * @param {THREE.Group} o.anatomy   anatomy root (may be scaled)
   * @param {Map} o.structures        name -> structure (shared with app)
   * @param {object} o.rig            app rig state (bones, rest)
   * @param {object} o.ui             { msg(text, cls), penalty(n, text), critical(text) }
   */
  constructor({ anatomy, structures, rig, ui }) {
    Object.assign(this, { anatomy, structures, rig, ui });
    this.root = new THREE.Group(); this.root.name = 'SurgeryLayer';
    anatomy.add(this.root);
    this.blood = new Pool(this.root, { count: 1500, color: 0x7a0606, size: 0.0024, gravity: 0.6, drag: 0.8, stick: true });
    this.bile = new Pool(this.root, { count: 600, color: 0x9bbf2a, size: 0.002, gravity: 0.5, drag: 0.8, stick: true });
    this.smoke = new Pool(this.root, { count: 500, color: 0xd8d2cc, size: 0.012, opacity: 0.28, gravity: -0.02, drag: 1.5 });
    this.spark = new Pool(this.root, { count: 200, color: 0xffb347, size: 0.0016, gravity: 0.3, drag: 2, additive: true });
    this.emitters = [];
    this.bloodLoss = 0;
    this.time = 0;
    this.bed = [];               // gallbladder-bed adhesions
    this.extract = { offset: new THREE.Vector3(), drag: null, removed: false };
    this.makeBag();
    this.wound = new Wound(this.root);
  }

  setFloor(y) { for (const p of [this.blood, this.bile]) p.floorY = y; }

  spray(pool, p, n, speed, life, up = 0) {
    for (let i = 0; i < n; i++) {
      _v.set(Math.random() - 0.5, Math.random() - 0.5 + up, Math.random() - 0.5).multiplyScalar(speed);
      this[pool].emit(p, _v, life * (0.6 + Math.random() * 0.8));
    }
  }

  // ---------------------------------------------------------------- bleeding / bile
  /** type 'blood' | 'bile'; rate ml/s (bile: visual intensity); stop: {clip, hook (seconds of coagulation), never} */
  addSource({ type, rate, pos, struct = null, hook = 0, ttl, label }) {
    const e = { type, rate, pos: pos.clone(), struct, hook, cautery: 0, active: true, ttl, label };
    this.emitters.push(e);
    return e;
  }
  activeSources() { return this.emitters.filter(e => e.active); }
  /** A clip placed at local point p on structure `struct` stops sources on that structure nearby. */
  clipAt(p, struct) {
    let stopped = 0;
    for (const e of this.emitters) {
      if (!e.active) continue;
      if (e.pos.distanceTo(p) < 0.012 && (!e.struct || !struct || e.struct === struct || e.pos.distanceTo(p) < 0.005)) { e.active = false; stopped++; }
    }
    if (stopped) { this.ui.msg('Источник остановлен клипсой.', 'good'); beep('ok'); }
    return stopped;
  }
  /** Hook coagulating at local point p. Returns true if it is working on a source. */
  coagulateAt(p, dt) {
    let on = false;
    for (const e of this.emitters) {
      if (!e.active || !e.hook || e.pos.distanceTo(p) > 0.008) continue;
      on = true; e.cautery += dt;
      if (e.cautery >= e.hook) { e.active = false; this.ui.msg('Кровотечение остановлено коагуляцией.', 'good'); beep('ok'); }
    }
    return on;
  }

  // ---------------------------------------------------------------- gallbladder-bed adhesions
  gbMesh() {
    const s = this.structures.get('Gallbladder');
    return s?.meshes.find(m => !m.userData.excluded && !m.userData.twin && m.geometry) || null;
  }
  liverMesh() {
    const s = this.structures.get('Liver');
    return s?.meshes.find(m => !m.userData.twin && m.geometry) || null;
  }
  /** World → anatomy-local vertex position (skinning + morphs applied). */
  vertexLocal(mesh, i, out) {
    mesh.getVertexPosition(i, out);
    out.applyMatrix4(mesh.matrixWorld);
    return this.anatomy.worldToLocal(out);
  }

  clearBed() {
    for (const a of this.bed) { a.mesh.removeFromParent(); this.structures.delete(a.name); }
    this.bed = [];
  }

  buildBed(count = 16) {
    this.clearBed();
    const gb = this.gbMesh(), liver = this.liverMesh();
    if (!gb || !liver) return;
    this.anatomy.updateMatrixWorld(true);
    // candidate GB vertices close to the liver surface
    const lpos = liver.geometry.attributes.position, gpos = gb.geometry.attributes.position;
    const lstep = Math.max(1, Math.floor(lpos.count / 6000)), gstep = Math.max(1, Math.floor(gpos.count / 1500));
    const L = [];
    for (let i = 0; i < lpos.count; i += lstep) L.push({ i, p: this.vertexLocal(liver, i, new THREE.Vector3()) });
    const cand = [];
    for (let i = 0; i < gpos.count; i += gstep) {
      const p = this.vertexLocal(gb, i, new THREE.Vector3());
      let best = null, bd = 0.009;
      for (const l of L) { const d = l.p.distanceTo(p); if (d < bd && d > 0.0015) { bd = d; best = l; } }
      if (best) cand.push({ gi: i, li: best.i, p, d: bd });
    }
    if (!cand.length) return;
    // farthest-point sampling for an even spread along the bed
    const pick = [cand[Math.floor(cand.length / 2)]];
    while (pick.length < Math.min(count, cand.length)) {
      let far = null, fd = -1;
      for (const c of cand) {
        let m = Infinity; for (const q of pick) m = Math.min(m, q.p.distanceTo(c.p));
        if (m > fd) { fd = m; far = c; }
      }
      if (fd < 0.004) break;
      pick.push(far);
    }
    const geo = new THREE.CylinderGeometry(1, 1, 1, 6);
    const mat = new THREE.MeshStandardMaterial({ color: 0xf1e2d4, roughness: 0.55, transparent: true, opacity: 0.92 });
    pick.forEach((c, n) => {
      const name = `BedAdhesion_${String(n + 1).padStart(2, '0')}`;
      const mesh = new THREE.Mesh(geo, mat.clone());
      mesh.name = name; mesh.userData.struct = name; mesh.userData.dissectable = true; mesh.userData.bed = true;
      mesh.userData.origMaterial = mesh.material;
      this.root.add(mesh);
      const a = { name, gb, liver, gi: c.gi, li: c.li, mesh, r: 0.0007 + Math.random() * 0.0004, a: new THREE.Vector3(), b: new THREE.Vector3(), burn: 0 };
      this.bed.push(a);
      this.structures.set(name, { name, label: 'Спайка ложа жёлчного пузыря', meshes: [mesh], clips: [], cut: false, critical: false, local: new Float32Array(c.p.toArray()) });
    });
    this.updateBed();
  }
  bedLeft() { return this.bed.filter(a => !a.mesh.userData.removed).length; }
  updateBed() {
    for (const a of this.bed) {
      if (a.mesh.userData.removed && !a.mesh.visible) continue;
      this.vertexLocal(a.gb, a.gi, a.a);
      this.vertexLocal(a.liver, a.li, a.b);
      _u.subVectors(a.b, a.a);
      const len = Math.max(0.0005, _u.length());
      a.mesh.position.copy(a.a).addScaledVector(_u, 0.5);
      a.mesh.quaternion.setFromUnitVectors(Y, _u.normalize());
      a.mesh.scale.set(a.r, len, a.r);
    }
  }
  /** Nearest live bed adhesion to local point p within radius. */
  bedNear(p, radius) {
    let best = null, bd = radius;
    for (const a of this.bed) {
      if (a.mesh.userData.removed) continue;
      const l = new THREE.Line3(a.a, a.b); l.closestPointToPoint(p, true, _w);
      const d = _w.distanceTo(p);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  // ---------------------------------------------------------------- extraction
  makeBag() {
    this.bag = new THREE.Group(); this.bag.name = 'RetrievalBag';
    this.bag.position.set(-0.1, 0.035, 0.125);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0016, 10, 48),
      new THREE.MeshBasicMaterial({ color: 0x46e6ff, transparent: true, opacity: 0.85 }));
    ring.rotation.x = -Math.PI / 2;
    const sack = new THREE.Mesh(new THREE.SphereGeometry(0.021, 24, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xcfe9f5, roughness: 0.35, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
    const c = document.createElement('canvas'); c.width = 512; c.height = 96;
    const g = c.getContext('2d'); g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, 512, 96);
    g.fillStyle = '#7ff3ff'; g.font = '600 40px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Контейнер для извлечения', 256, 50);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, toneMapped: false }));
    label.scale.set(0.07, 0.013, 1); label.position.y = 0.03; label.renderOrder = 999;
    this.bag.add(ring, sack, label);
    this.bag.userData.ring = ring;
    this.bag.visible = false;
    this.root.add(this.bag);
  }

  /** Meshes that make up the gallbladder in the current scenario (GB + stones). */
  gbParts() {
    const out = [];
    for (const [k, s] of this.structures) if (/^(Gallbladder|GB_|Stone_)/.test(k)) for (const m of s.meshes) if (!m.userData.excluded) out.push(m);
    return out;
  }
  gbCenter(out) {
    const m = this.gbMesh(); if (!m) return null;
    this.anatomy.updateMatrixWorld(true);          // bones may have moved this frame
    const box = new THREE.Box3();
    const pos = m.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 300));
    for (let i = 0; i < pos.count; i += step) box.expandByPoint(this.vertexLocal(m, i, _w));
    return box.getCenter(out);
  }
  startExtract(originLocal) {
    this.extract.drag = { origin: originLocal.clone(), off0: this.extract.offset.clone() };
    this.ui.msg('Пузырь свободен — перенесите его в контейнер (голубое кольцо) и отпустите.', 'good');
  }
  updateExtract(currentLocal) {
    const d = this.extract.drag; if (!d) return;
    this.extract.offset.copy(d.off0).add(_v.subVectors(currentLocal, d.origin));
    this.applyGbOffset();
  }
  endExtract() {
    if (!this.extract.drag) return false;
    this.extract.drag = null;
    const c = this.gbCenter(new THREE.Vector3());
    if (c && c.distanceTo(this.bag.position) < 0.035) { this.removeGb(); return true; }
    return false;
  }
  applyGbOffset() {
    const off = this.extract.offset, k = this.anatomy.scale.x;
    const root = this.rig.bones?.GB_Root, gb = this.gbMesh();
    if (root && gb?.isSkinnedMesh) {
      const rest = this.rig.rest.GB_Root;
      root.position.copy(rest.p); root.updateMatrixWorld(true);
      const w = root.getWorldPosition(new THREE.Vector3()).addScaledVector(off, k);
      root.position.copy(root.parent.worldToLocal(w));
    } else {
      for (const m of this.gbParts()) {
        if (!m.userData.restPos) m.userData.restPos = m.position.clone();
        m.position.copy(m.userData.restPos);
        // offset is anatomy-local; convert into the mesh parent's space (ignores parent rotation/scale for simplicity)
        m.parent.updateMatrixWorld(true);
        const s = new THREE.Vector3(); m.parent.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
        m.position.addScaledVector(off, k / s.x);
      }
    }
  }
  removeGb() {
    this.extract.removed = true;
    for (const m of this.gbParts()) { m.visible = false; m.userData.extracted = true; }
    for (const a of this.bed) { a.mesh.visible = false; a.mesh.userData.removed = true; }
    for (const e of this.emitters) if (e.gbSide || (e.struct && /^(Gallbladder|GB_)/.test(e.struct))) e.active = false;
    this.bag.visible = false;
    this.ui.msg('Жёлчный пузырь извлечён в контейнер.', 'good'); beep('ok');
  }

  // ---------------------------------------------------------------- reset / update
  reset() {
    this.emitters = []; this.bloodLoss = 0;
    for (const p of [this.blood, this.bile, this.smoke, this.spark]) p.clear();
    this.extract.offset.set(0, 0, 0); this.extract.drag = null; this.extract.removed = false;
    for (const [, s] of this.structures) for (const m of s.meshes) if (m.userData.extracted) {
      m.userData.extracted = false; if (!m.userData.excluded) m.visible = true;
      if (m.userData.restPos) m.position.copy(m.userData.restPos);
    }
    this.bag.visible = false;
    this.wound.reset();
  }

  update(dt, gbFree) {
    this.time += dt;
    const k = this.anatomy.scale.x;
    for (const e of this.emitters) {
      if (!e.active) continue;
      if (e.ttl !== undefined) { e.ttl -= dt; if (e.ttl <= 0) { e.active = false; continue; } }
      if (e.type === 'blood') this.bloodLoss += e.rate * dt;
      const n = e.rate * dt * 30, cnt = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
      this.spray(e.type, e.pos, cnt, 0.05 + e.rate * 0.012, 2.2, 0.4);
    }
    for (const p of [this.blood, this.bile, this.smoke, this.spark]) p.update(dt, k);
    this.updateBed();
    this.bag.visible = gbFree && !this.extract.removed;
    if (this.bag.visible) this.bag.userData.ring.material.opacity = 0.5 + 0.4 * Math.sin(this.time * 5);
    this.wound.update(dt);
  }
}

// ------------------------------------------------------------------ fascia closure (umbilical port)
const WW = 0.07, WH = 0.045, LS = 0.036, G0 = 0.0035, SIGMA = 0.0055;
export class Wound {
  constructor(parent) {
    this.group = new THREE.Group(); this.group.name = 'Fascia_Umbilical';
    this.group.position.set(0.035, 0.03, 0.2);
    parent.add(this.group);
    this.stitches = []; this.pending = null; this.dirty = true;
    const mat = new THREE.MeshPhysicalMaterial({ color: 0xe8ddd0, roughness: 0.45, clearcoat: 0.5, side: THREE.DoubleSide });
    const fat = new THREE.MeshStandardMaterial({ color: 0xe9c46a, roughness: 0.6, side: THREE.DoubleSide });
    this.halves = [-1, 1].map(side => {
      const g = new THREE.PlaneGeometry(WW, WH / 2, 56, 10);
      g.rotateX(-Math.PI / 2); g.translate(0, 0, side * WH / 4);
      const m = new THREE.Mesh(g, mat);
      m.name = 'Fascia_Umbilical'; m.userData.wound = true;
      this.group.add(m);
      return { side, geo: g, base: g.attributes.position.array.slice(), mesh: m };
    });
    this.inner = new THREE.Mesh(new THREE.PlaneGeometry(LS + 0.004, 0.016).rotateX(-Math.PI / 2), fat);
    this.inner.position.y = -0.0012; this.inner.name = 'Fascia_Umbilical'; this.group.add(this.inner);
    this.threadMat = new THREE.MeshStandardMaterial({ color: 0x6a3fb5, roughness: 0.5 });
    this.knotGeo = new THREE.SphereGeometry(0.0007, 8, 6);
    this.pendingMark = new THREE.Mesh(new THREE.SphereGeometry(0.0007, 8, 6), this.threadMat);
    this.pendingMark.visible = false; this.group.add(this.pendingMark);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x7ff3ff, transparent: true, opacity: 0.65 });
    this.guides = [];
    for (let i = 0; i < 5; i++) for (const side of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.CircleGeometry(0.0006, 10).rotateX(-Math.PI / 2), dotMat);
      d.userData = { x: -0.012 + i * 0.006, side }; this.group.add(d); this.guides.push(d);
    }
    const c = document.createElement('canvas'); c.width = 512; c.height = 96;
    const g = c.getContext('2d'); g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, 0, 512, 96);
    g.fillStyle = '#fff'; g.font = '600 36px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Апоневроз пупочного порта', 256, 50);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, toneMapped: false }));
    label.scale.set(0.06, 0.011, 1); label.position.set(0, 0.012, -0.02); label.renderOrder = 999;
    this.group.add(label);
    this.update(0);
  }
  meshes() { return [...this.halves.map(h => h.mesh), this.inner]; }
  reset() {
    for (const s of this.stitches) { s.mesh?.removeFromParent(); s.knot.removeFromParent(); }
    this.stitches = []; this.pending = null; this.dirty = true;
  }
  profile(x) { const u = (2 * x) / LS; return Math.abs(u) >= 1 ? 0 : Math.sqrt(1 - u * u); }
  gapAt(x) {
    let c = 1;
    for (const s of this.stitches) c *= 1 - s.k * Math.exp(-(((x - s.x) / SIGMA) ** 2));
    return G0 * this.profile(x) * c;
  }
  openFraction() { let m = 0; for (let x = -LS / 2; x <= LS / 2; x += 0.0006) m = Math.max(m, this.gapAt(x) / G0); return m; }
  isClosed() { return this.stitches.length >= 4 && this.openFraction() < 0.3; }

  /** Needle bite at a world-space point. */
  bite(world) {
    const q = this.group.worldToLocal(world.clone());
    if (Math.abs(q.y) > 0.006 || Math.abs(q.x) > LS / 2 + 0.003 || Math.abs(q.z) > 0.015) return { kind: 'miss' };
    const side = q.z < 0 ? -1 : 1;
    const d = Math.abs(q.z) - this.gapAt(q.x);
    if (d > 0.007) return { kind: 'miss' };
    let warn = null;
    if (d < 0.001) warn = 'Вкол слишком близко к краю апоневроза — прорежется (нужно ~5–10 мм)';
    else if (d > 0.0045) warn = 'Вкол слишком далеко от края';
    const bd = Math.max(0.0008, Math.min(0.005, d));
    if (!this.pending || this.pending.side === side) { this.pending = { side, x: q.x, d: bd }; return { kind: 'first', warn }; }
    if (Math.abs(this.pending.x - q.x) > 0.004) { this.pending = { side, x: q.x, d: bd }; return { kind: 'first', warn: 'Выкол должен быть напротив вкола. Начат новый стежок.' }; }
    const x = (this.pending.x + q.x) / 2, p = this.pending; this.pending = null;
    if (this.stitches.some(s => Math.abs(s.x - x) < 0.002)) return { kind: 'bad', warn: 'Слишком близко к соседнему шву' };
    const st = { x, d1: p.d, d2: bd, side1: p.side, k: 0, mesh: null, knot: new THREE.Mesh(this.knotGeo, this.threadMat) };
    this.group.add(st.knot); this.stitches.push(st); this.dirty = true;
    return { kind: 'stitch', warn, count: this.stitches.length };
  }
  update(dt) {
    for (const s of this.stitches) if (s.k < 1) { s.k = Math.min(1, s.k + dt * 1.6); this.dirty = true; }
    if (this.dirty) {
      for (const h of this.halves) {
        const pos = h.geo.attributes.position, b = h.base;
        for (let i = 0; i < pos.count; i++) {
          const x = b[i * 3], z0 = b[i * 3 + 2], gap = this.gapAt(x);
          pos.setXYZ(i, x, -0.0012 * (gap / G0) * Math.exp(-Math.abs(z0) / 0.003), z0 + h.side * gap * Math.exp(-Math.abs(z0) / 0.007));
        }
        pos.needsUpdate = true; h.geo.computeVertexNormals();
      }
      for (const s of this.stitches) {
        const g = this.gapAt(s.x), z1 = s.side1 * (g + s.d1), z2 = -s.side1 * (g + s.d2);
        const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(s.x, 0.0002, z1), new THREE.Vector3(s.x, 0.0028, (z1 + z2) / 2), new THREE.Vector3(s.x, 0.0002, z2));
        const geo = new THREE.TubeGeometry(curve, 12, 0.00028, 6, false);
        if (s.mesh) { s.mesh.geometry.dispose(); s.mesh.geometry = geo; } else { s.mesh = new THREE.Mesh(geo, this.threadMat); this.group.add(s.mesh); }
        s.knot.position.set(s.x + 0.0004, 0.0016, (z1 + z2) / 2 + 0.0007);
      }
      this.dirty = false;
    }
    for (const d of this.guides) d.position.set(d.userData.x, 0.0003, d.userData.side * (this.gapAt(d.userData.x) + 0.0028));
    if (this.pending) {
      this.pendingMark.position.set(this.pending.x, 0.0004, this.pending.side * (this.gapAt(this.pending.x) + this.pending.d));
      this.pendingMark.visible = true;
    } else this.pendingMark.visible = false;
  }
}
