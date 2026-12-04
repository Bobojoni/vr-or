// Flexible tubular structures (cystic duct, cystic artery): a Verlet / position-based chain along the vessel's
// centreline drives the mesh. The ends follow the original skinning (so gallbladder traction stretches the tube),
// the middle has inertia and sags, clips ride on the chain and pinch the lumen, and a cut splits the chain into
// two stumps that recoil and close.
import * as THREE from 'three';

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion();

export class FlexTube {
  /** skinned: the SkinnedMesh from the rigged model — or a static Mesh (anatomy variant), which then follows
   *  the rig through bindDriver() (the same-named tube of the rigged model);
   *  root: the object (anatomy) whose local space is used. */
  constructor(skinned, root, { particles = 18, gravity = 3.5 } = {}) {
    this.name = skinned.name; this.skinned = skinned; this.root = root;
    this.static = !skinned.isSkinnedMesh; this.tracked = [];
    root.updateMatrixWorld(true);
    this.toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(skinned.matrixWorld);
    const pos = skinned.geometry.attributes.position, n = pos.count;
    this.rest = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { this.skin(i, _v); this.rest.set([_v.x, _v.y, _v.z], i * 3); }
    this.N = particles; this.gravityMag = gravity;
    this.buildCentreline();
    this.bindVertices();
    if (!this.static) this.pickTargets();
    // render mesh: plain geometry in root space, same material and name (scenario/pick logic keys on the name)
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.rest.slice(), 3));
    for (const k of ['normal', 'uv']) if (skinned.geometry.attributes[k]) g.setAttribute(k, skinned.geometry.attributes[k].clone());
    if (skinned.geometry.index) g.setIndex(skinned.geometry.index.clone());
    this.mesh = new THREE.Mesh(g, skinned.material);
    this.mesh.name = skinned.name; this.mesh.userData.flex = this;
    this.mesh.castShadow = skinned.castShadow; this.mesh.receiveShadow = skinned.receiveShadow;
    this.clips = []; this.cutAt = -1;
    this.x = []; this.xp = []; this.tg = [];
    for (let i = 0; i < this.N; i++) { this.x.push(this.P0[i].clone()); this.xp.push(this.P0[i].clone()); this.tg.push(this.P0[i].clone()); }
    this.gravity = new THREE.Vector3();
  }
  skin(i, out) {
    out.fromBufferAttribute(this.skinned.geometry.attributes.position, i);
    if (!this.static) this.skinned.applyBoneTransform(i, out);
    return out.applyMatrix4(this.toRoot);
  }
  // ---- centreline: PCA axis, then two rounds of "project on polyline, bin by arclength, take centroids"
  buildCentreline() {
    const R = this.rest, n = R.length / 3, c = new THREE.Vector3();
    for (let i = 0; i < n; i++) c.x += R[i * 3], c.y += R[i * 3 + 1], c.z += R[i * 3 + 2];
    c.divideScalar(n);
    let ax = new THREE.Vector3(1, 0.3, 0.2).normalize();
    for (let it = 0; it < 12; it++) {
      const nx = new THREE.Vector3();
      for (let i = 0; i < n; i++) { _v.set(R[i * 3] - c.x, R[i * 3 + 1] - c.y, R[i * 3 + 2] - c.z); nx.addScaledVector(_v, _v.dot(ax)); }
      ax = nx.normalize();
    }
    let param = new Float32Array(n);
    for (let i = 0; i < n; i++) param[i] = (R[i * 3] - c.x) * ax.x + (R[i * 3 + 1] - c.y) * ax.y + (R[i * 3 + 2] - c.z) * ax.z;
    let poly = this.binCentroids(param, 20);
    for (let round = 0; round < 2; round++) {
      param = this.projectAll(poly).s;
      poly = this.binCentroids(param, 20);
    }
    // resample to N equally spaced particles, extending to the extreme projections
    if (poly.length < 2) throw new Error('FlexTube: degenerate centreline for ' + this.name);
    const { s } = this.projectAll(poly);
    const cum = [0]; for (let j = 1; j < poly.length; j++) cum.push(cum[j - 1] + poly[j].distanceTo(poly[j - 1]));
    const L = cum[cum.length - 1];
    let smin = Infinity, smax = -Infinity; for (const v of s) { smin = Math.min(smin, v); smax = Math.max(smax, v); }
    smin = Math.max(smin, -0.15 * L); smax = Math.min(smax, 1.15 * L);
    const at = (d) => {
      if (d <= 0) return poly[0].clone().addScaledVector(_w.subVectors(poly[1], poly[0]).normalize(), d);
      if (d >= L) return poly[poly.length - 1].clone().addScaledVector(_w.subVectors(poly[poly.length - 1], poly[poly.length - 2]).normalize(), d - L);
      let j = 1; while (cum[j] < d) j++;
      return poly[j - 1].clone().lerp(poly[j], (d - cum[j - 1]) / Math.max(1e-9, cum[j] - cum[j - 1]));
    };
    this.P0 = []; for (let i = 0; i < this.N; i++) this.P0.push(at(smin + (smax - smin) * i / (this.N - 1)));
    this.L0 = []; for (let i = 0; i < this.N - 1; i++) this.L0.push(this.P0[i].distanceTo(this.P0[i + 1]));
    this.seg = (smax - smin) / (this.N - 1);
  }
  binCentroids(param, nb) {
    const R = this.rest, n = param.length; let lo = Infinity, hi = -Infinity;
    for (const p of param) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
    const acc = Array.from({ length: nb }, () => ({ c: new THREE.Vector3(), k: 0 }));
    for (let i = 0; i < n; i++) {
      const b = Math.min(nb - 1, Math.floor((param[i] - lo) / (hi - lo + 1e-9) * nb));
      acc[b].c.x += R[i * 3]; acc[b].c.y += R[i * 3 + 1]; acc[b].c.z += R[i * 3 + 2]; acc[b].k++;
    }
    const out = acc.filter(a => a.k > 0).map(a => a.c.divideScalar(a.k));
    // light smoothing keeps the polyline from zig-zagging across the lumen
    for (let it = 0; it < 2; it++) for (let j = 1; j < out.length - 1; j++) out[j].lerp(_v.addVectors(out[j - 1], out[j + 1]).multiplyScalar(0.5), 0.5);
    return out;
  }
  projectAll(poly) {
    const R = this.rest, n = R.length / 3, s = new Float32Array(n);
    const cum = [0]; for (let j = 1; j < poly.length; j++) cum.push(cum[j - 1] + poly[j].distanceTo(poly[j - 1]));
    const p = new THREE.Vector3(), d = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      p.set(R[i * 3], R[i * 3 + 1], R[i * 3 + 2]); let best = Infinity, bs = 0;
      for (let j = 0; j < poly.length - 1; j++) {
        d.subVectors(poly[j + 1], poly[j]); const len = d.length(); if (len < 1e-9) continue; d.divideScalar(len);
        let t = _v.subVectors(p, poly[j]).dot(d);
        const tc = (j === 0 ? Math.max(t, -1) : Math.max(t, 0)), tt = (j === poly.length - 2 ? tc : Math.min(tc, len));
        const dist = _v.copy(poly[j]).addScaledVector(d, Math.max(tt, j === 0 ? -1 : 0)).distanceToSquared(p);
        if (dist < best) { best = dist; bs = cum[j] + tt; }
      }
      s[i] = bs;
    }
    return { s };
  }
  // ---- frames along a chain (parallel transport)
  frames(P) {
    const N = P.length, T = [], Nn = [];
    for (let i = 0; i < N; i++) T.push(new THREE.Vector3().subVectors(P[Math.min(N - 1, i + 1)], P[Math.max(0, i - 1)]).normalize());
    const n0 = new THREE.Vector3(0, 1, 0); if (Math.abs(n0.dot(T[0])) > 0.9) n0.set(1, 0, 0);
    n0.addScaledVector(T[0], -n0.dot(T[0])).normalize(); Nn.push(n0);
    for (let i = 1; i < N; i++) { _q.setFromUnitVectors(T[i - 1], T[i]); Nn.push(Nn[i - 1].clone().applyQuaternion(_q)); }
    return { T, N: Nn };
  }
  bindVertices() {
    const R = this.rest, n = R.length / 3, P = this.P0, F = this.frames(P);
    if (this.refN0 === undefined) this.refN0 = F.N[0].clone();
    this.vi = new Int16Array(n); this.vf = new Float32Array(n); this.vo = new Float32Array(n * 3); this.vs = new Float32Array(n);
    const p = new THREE.Vector3(), d = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      p.set(R[i * 3], R[i * 3 + 1], R[i * 3 + 2]); let best = Infinity, bj = 0, bt = 0;
      for (let j = 0; j < P.length - 1; j++) {
        d.subVectors(P[j + 1], P[j]); const len = d.length(); if (len < 1e-9) continue; d.divideScalar(len);
        let t = _v.subVectors(p, P[j]).dot(d) / len;
        t = THREE.MathUtils.clamp(t, j === 0 ? -0.5 : 0, j === P.length - 2 ? 1.5 : 1);
        const dist = _v.copy(P[j]).lerp(P[j + 1], t).distanceToSquared(p);
        if (dist < best) { best = dist; bj = j; bt = t; }
      }
      const C = _v.copy(P[bj]).lerp(P[bj + 1], bt);
      const f = THREE.MathUtils.clamp(bt, 0, 1);
      const T = F.T[bj].clone().lerp(F.T[bj + 1], f).normalize(), Nv = F.N[bj].clone().lerp(F.N[bj + 1], f).normalize(), B = new THREE.Vector3().crossVectors(T, Nv);
      _w.subVectors(p, C);
      this.vi[i] = bj; this.vf[i] = bt; this.vs[i] = bj + bt;
      this.vo[i * 3] = _w.dot(T); this.vo[i * 3 + 1] = _w.dot(Nv); this.vo[i * 3 + 2] = _w.dot(B);
    }
  }
  // each particle's target = the original skinned mesh near it (K nearest rest vertices, offset-corrected)
  pickTargets() {
    const R = this.rest, n = R.length / 3, K = 8;
    this.tIdx = []; this.tOff = [];
    for (const P of this.P0) {
      const d = []; for (let i = 0; i < n; i++) d.push([(R[i * 3] - P.x) ** 2 + (R[i * 3 + 1] - P.y) ** 2 + (R[i * 3 + 2] - P.z) ** 2, i]);
      d.sort((a, b) => a[0] - b[0]); const idx = d.slice(0, K).map(e => e[1]);
      const m = new THREE.Vector3(); for (const i of idx) m.x += R[i * 3], m.y += R[i * 3 + 1], m.z += R[i * 3 + 2]; m.divideScalar(K);
      this.tIdx.push(idx); this.tOff.push(P.clone().sub(m));
    }
  }
  // ---- static (variant) tubes: driven by the same-named tube of the rigged model. Particle at length fraction u
  // takes the base tube's skinned displacement at the same fraction; the ends are matched by which one lies on
  // the gallbladder, so the origin (hepatic artery, CBD) stays put and the gallbladder end follows traction.
  bindDriver(driver, gbDist) {
    this.driver = driver;
    const gbEnd = (P0, N) => gbDist(P0[0]) <= gbDist(P0[N - 1]) ? 0 : 1;
    this.flip = gbEnd(this.P0, this.N) !== gbEnd(driver.P0, driver.N);
  }
  targets() {
    if (this.static) {
      const d = this.driver, M = d.N - 1;
      d.targets();                                   // the base tube is hidden in variants: refresh its targets here
      for (let p = 0; p < this.N; p++) {
        let u = p / (this.N - 1); if (this.flip) u = 1 - u;
        const q = u * M, j = Math.min(M - 1, Math.floor(q)), f = q - j;
        _v.subVectors(d.tg[j], d.P0[j]); _w.subVectors(d.tg[j + 1], d.P0[j + 1]);
        this.tg[p].copy(this.P0[p]).add(_v.lerp(_w, f));
      }
      return;
    }
    this.skinTargets(); if (this.anchorW) for (let p = 0; p < this.N; p++) if (this.anchorW[p]) this.tg[p].lerp(this.P0[p], this.anchorW[p]);
  }
  /** an end touching a rigid structure at rest (origin on the hepatic artery, junction with the CBD) stays there;
   *  the hold fades out over the first ~30 % of the tube */
  anchorEnds(pts, tol = 0.0015) {
    const near = (P) => { let b = Infinity; for (let k = 0; k < pts.length; k += 3) b = Math.min(b, (pts[k] - P.x) ** 2 + (pts[k + 1] - P.y) ** 2 + (pts[k + 2] - P.z) ** 2); return Math.sqrt(b); };
    const a = [near(this.P0[0]) < tol, near(this.P0[this.N - 1]) < tol];
    this.anchorW = a[0] || a[1] ? new Float32Array(this.N) : null;
    if (this.anchorW) for (let p = 0; p < this.N; p++) {
      const u = p / (this.N - 1);
      this.anchorW[p] = Math.max(a[0] ? 1 - THREE.MathUtils.smoothstep(u, 0, 0.3) : 0, a[1] ? 1 - THREE.MathUtils.smoothstep(1 - u, 0, 0.3) : 0);
    }
    this.anchored = a; return a;
  }
  skinTargets() {
    const sk = this.skinned; let top = sk.skeleton.bones[0]; while (top.parent && top.parent.isBone) top = top.parent;
    (top.parent || top).updateMatrixWorld(true);
    // the detached skinned mesh keeps its old matrixWorld / bindMatrixInverse (they cancel out), so skinning gives
    // world positions; convert them with the root's CURRENT inverse (the anatomy may have been moved / scaled)
    this.root.updateWorldMatrix(true, false);
    this.toRoot.copy(this.root.matrixWorld).invert().multiply(this.skinned.matrixWorld);
    for (let p = 0; p < this.N; p++) {
      const t = this.tg[p].set(0, 0, 0);
      for (const i of this.tIdx[p]) t.add(this.skin(i, _v));
      t.divideScalar(this.tIdx[p].length).add(this.tOff[p]);
    }
  }
  // ---- simulation
  /** keep an object with a .pos (bleeding / bile source, root space) glued to the chain */
  track(e) { if (e?.pos) { e.s = this.paramAt(e.pos); this.tracked.push(e); } return e; }
  reset() {
    this.cutAt = -1; this.clips = []; this.tracked = [];
    this.targets();
    for (let i = 0; i < this.N; i++) { this.x[i].copy(this.tg[i]); this.xp[i].copy(this.tg[i]); }
    this.deform();
  }
  linked(j) { return this.cutAt < 0 || j !== this.cutAt; }   // link j joins particles j and j+1
  update(dt, looseness = 0) {
    if (this.mesh.userData.excluded || !this.mesh.parent) return;
    this.targets();
    this._m4 = this._m4 || new THREE.Matrix4();
    _v.set(0, -1, 0).transformDirection(this._m4.copy(this.root.matrixWorld).invert());
    const sc = this.root.scale.x || 1;
    this.gravity.copy(_v).multiplyScalar(this.gravityMag / sc);
    const N = this.N, x = this.x, xp = this.xp, tg = this.tg;
    // tissue support: the Calot fat holds the tube in place; dissected / cut it hangs more freely
    const hold = this.cutAt >= 0 ? 0.004 : THREE.MathUtils.lerp(0.15, 0.006, THREE.MathUtils.clamp(looseness, 0, 1));
    const mass = (this._mass = this._mass || new Float32Array(N)).fill(1);
    for (const c of this.clips) { const i = Math.round(c.s); for (let k = -1; k <= 1; k++) if (mass[i + k] !== undefined) mass[i + k] += 0.6; }
    const steps = 3, h = Math.min(dt, 1 / 30) / steps;
    for (let st = 0; st < steps; st++) {
      for (let i = 0; i < N; i++) {
        _w.subVectors(x[i], xp[i]).multiplyScalar(0.94);
        xp[i].copy(x[i]); x[i].add(_w).addScaledVector(this.gravity, h * h * mass[i]);
      }
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < N; i++) {
          if (i === 0 || i === N - 1) x[i].copy(tg[i]);
          else if (i <= 1 || i >= N - 2) x[i].lerp(tg[i], 0.5);
          else x[i].lerp(tg[i], hold / 8);
        }
        for (let j = 0; j < N - 1; j++) {
          if (!this.linked(j)) continue;
          // rest length follows the skinned target (traction stretches the tube); stumps recoil a little
          let len = tg[j].distanceTo(tg[j + 1]);
          if (this.cutAt >= 0 && Math.abs(j - this.cutAt) <= 2) len *= 0.8;
          const d = _v.subVectors(x[j + 1], x[j]), l = d.length() || 1e-9, corr = (l - len) / l * 0.5;
          const wa = (j === 0) ? 0 : 1, wb = (j + 1 === N - 1) ? 0 : 1, ws = wa + wb || 1;
          x[j].addScaledVector(d, corr * 2 * wa / ws); x[j + 1].addScaledVector(d, -corr * 2 * wb / ws);
        }
        for (let j = 0; j < N - 2; j++) {   // bending: keep i and i+2 from folding onto each other
          if (!this.linked(j) || !this.linked(j + 1)) continue;
          const min = 0.92 * tg[j].distanceTo(tg[j + 2]);
          const d = _v.subVectors(x[j + 2], x[j]), l = d.length() || 1e-9;
          if (l < min) { const c = (l - min) / l * 0.25; if (j > 0) x[j].addScaledVector(d, c); if (j + 2 < N - 1) x[j + 2].addScaledVector(d, -c); }
        }
      }
    }
    this.deform();
  }
  // ---- chain sampling: position / frame at continuous particle parameter s (respecting the cut)
  sample(s, F, outC, outT, outN) {
    const N = this.N, x = this.x;
    let j = Math.floor(s), f = s - j;
    if (this.cutAt >= 0 && j === this.cutAt) {    // inside the broken link: extrapolate from the stump's own end
      const side = f < 0.5 ? j : j + 1, e = f < 0.5 ? f : f - 1;
      outT.copy(F.T[side]); outN.copy(F.N[side]);
      return outC.copy(x[side]).addScaledVector(F.T[side], e * this.seg);
    }
    if (j < 0) { outT.copy(F.T[0]); outN.copy(F.N[0]); return outC.copy(x[0]).addScaledVector(F.T[0], s * this.seg); }
    if (j >= N - 1) { outT.copy(F.T[N - 1]); outN.copy(F.N[N - 1]); return outC.copy(x[N - 1]).addScaledVector(F.T[N - 1], (s - (N - 1)) * this.seg); }
    outT.copy(F.T[j]).lerp(F.T[j + 1], f).normalize(); outN.copy(F.N[j]).lerp(F.N[j + 1], f).normalize();
    return outC.copy(x[j]).lerp(x[j + 1], f);
  }
  chainFrames() {
    const N = this.N, x = this.x;
    if (!this._F) { this._F = { T: [], N: [] }; for (let i = 0; i < N; i++) { this._F.T.push(new THREE.Vector3()); this._F.N.push(new THREE.Vector3()); } }
    if (!this._T00) this._T00 = this.frames(this.P0).T[0].clone();
    const T = this._F.T, Nn = this._F.N;
    for (let i = 0; i < N; i++) {
      // neighbours on the same side of the cut only
      let a = Math.max(0, i - 1), b = Math.min(N - 1, i + 1);
      if (this.cutAt >= 0 && i === this.cutAt) b = i;
      if (this.cutAt >= 0 && i === this.cutAt + 1) a = i;
      if (a === b) { if (i === this.cutAt + 1) b = Math.min(N - 1, i + 1); else a = Math.max(0, i - 1); }
      T[i].subVectors(x[b], x[a]).normalize();
    }
    // transport the rest normal so the cross-section does not spin
    const n0 = Nn[0].copy(this.refN0); _q.setFromUnitVectors(this._T00, T[0]); n0.applyQuaternion(_q);
    n0.addScaledVector(T[0], -n0.dot(T[0])).normalize();
    for (let i = 1; i < N; i++) { _q.setFromUnitVectors(T[i - 1], T[i]); Nn[i].copy(Nn[i - 1]).applyQuaternion(_q); }
    return this._F;
  }
  deform() {
    const F = this.chainFrames(), pos = this.mesh.geometry.attributes.position, n = pos.count;
    const C = new THREE.Vector3(), T = new THREE.Vector3(), Nv = new THREE.Vector3(), B = new THREE.Vector3();
    const pinchW = 0.0016 / this.seg, capL = 0.0028 / this.seg;
    for (let i = 0; i < n; i++) {
      const s = this.vs[i];
      this.sample(s, F, C, T, Nv); B.crossVectors(T, Nv);
      let r = 1;
      for (const c of this.clips) { const d = (s - c.s) / pinchW; r *= 1 - 0.62 * Math.exp(-d * d); }
      let along = this.vo[i * 3];
      if (this.cutAt >= 0) {   // rounded, closed stumps on both sides of the cut
        const d = Math.abs(s - (this.cutAt + 0.5)) / capL;
        if (d < 1) { r *= Math.max(0.08, Math.sqrt(d)); along *= d; }
      }
      pos.setXYZ(i, C.x + T.x * along + (Nv.x * this.vo[i * 3 + 1] + B.x * this.vo[i * 3 + 2]) * r,
        C.y + T.y * along + (Nv.y * this.vo[i * 3 + 1] + B.y * this.vo[i * 3 + 2]) * r,
        C.z + T.z * along + (Nv.z * this.vo[i * 3 + 1] + B.z * this.vo[i * 3 + 2]) * r);
    }
    pos.needsUpdate = true;
    // bounding box too: Mesh.raycast rejects rays against a stale box once the tube has moved
    this.mesh.geometry.computeVertexNormals(); this.mesh.geometry.computeBoundingBox(); this.mesh.geometry.computeBoundingSphere();
    for (const e of this.tracked) e.pos.copy(this.sample(e.s, F, C, T, Nv));
    for (const c of this.clips) {
      this.sample(c.s, F, C, T, Nv); B.crossVectors(T, Nv);
      c.entry.pos.copy(C);
      _q.setFromRotationMatrix(this._m4c = (this._m4c || new THREE.Matrix4()).makeBasis(T, Nv, B));
      c.entry.obj.quaternion.copy(_q).multiply(c.qRel);
      c.entry.obj.position.copy(C).add(_v.copy(c.oRel).applyQuaternion(_q));
    }
  }
  /** continuous particle parameter of the chain point nearest to p (root space) */
  paramAt(p) {
    let best = Infinity, bs = 0; const d = new THREE.Vector3();
    for (let j = 0; j < this.N - 1; j++) {
      d.subVectors(this.x[j + 1], this.x[j]); const l2 = d.lengthSq() || 1e-12;
      const t = THREE.MathUtils.clamp(_v.subVectors(p, this.x[j]).dot(d) / l2, 0, 1);
      const dist = _v.copy(this.x[j]).addScaledVector(d, t).distanceToSquared(p);
      if (dist < best) { best = dist; bs = j + t; }
    }
    return bs;
  }
  /** {center, tangent} at the chain point nearest to p — replaces the static local frame for clips / cuts */
  frameAt(p) {
    const F = this.chainFrames(), C = new THREE.Vector3(), T = new THREE.Vector3(), Nv = new THREE.Vector3();
    this.sample(this.paramAt(p), F, C, T, Nv);
    return { center: C, tangent: T };
  }
  /** a clip entry {obj, pos} placed by the app: it now rides on the chain */
  attachClip(entry) {
    const s = this.paramAt(entry.pos), F = this.chainFrames();
    const C = new THREE.Vector3(), T = new THREE.Vector3(), Nv = new THREE.Vector3();
    this.sample(s, F, C, T, Nv); const B = new THREE.Vector3().crossVectors(T, Nv);
    _q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(T, Nv, B));
    const inv = _q.clone().invert();
    this.clips.push({ entry, s, qRel: inv.clone().multiply(entry.obj.quaternion), oRel: entry.obj.position.clone().sub(C).applyQuaternion(inv) });
  }
  cut(p) { this.cutAt = THREE.MathUtils.clamp(Math.floor(this.paramAt(p)), 1, this.N - 3); }
}

/** Put the flex mesh (vertices in root space) where `old` was, compensating the parent's transform. */
function swapIn(old, f, root) {
  const parent = old.parent; parent.remove(old);
  parent.add(f.mesh);
  root.updateWorldMatrix(true, false); parent.updateWorldMatrix(true, false);
  new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(root.matrixWorld)
    .decompose(f.mesh.position, f.mesh.quaternion, f.mesh.scale);
}

/** Replace the named skinned tubes of the rigged model by flexible ones. Returns the FlexTube list. */
export function setupFlex(scene, root, names) {
  const out = [];
  for (const name of names) {
    const node = scene.getObjectByName(name); if (!node) continue;
    const skins = node.isSkinnedMesh ? [node] : node.children.filter(c => c.isSkinnedMesh);
    if (skins.length !== 1) { if (skins.length) console.warn('flex: ' + name + ' has ' + skins.length + ' skinned primitives, left rigid'); continue; }
    const mesh = skins[0];
    const f = new FlexTube(mesh, root);
    f.mesh.name = name; f.node = node;
    swapIn(mesh, f, root);
    mesh.name = name + '__skin';                 // kept only as the source of the skinned targets
    if (node !== mesh && !node.children.length) node.name = name + '__empty';
    out.push(f);
  }
  // rigid neighbours (non-skinned ducts / arteries) anchor the tube ends that touch them
  root.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), v = new THREE.Vector3(), pts = [];
  scene.traverse(o => {
    const rigid = /^(Duct_|Artery_)/.test(o.name) || /^(Duct_|Artery_)/.test(o.parent?.name || '');
    if (!o.isMesh || o.isSkinnedMesh || o.userData.flex || !rigid) return;
    const pa = o.geometry.attributes.position, M = new THREE.Matrix4().copy(inv).multiply(o.matrixWorld);
    for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(M); pts.push(v.x, v.y, v.z); }
  });
  for (const f of out) { f.anchorEnds(pts); f.reset(); }
  return out;
}

/** Anatomy variants: their (static) tubes matching `re` become flexible, each driven by the base flex tube
 *  `driverFor(name)`; `gb` is the rigged gallbladder (decides which tube end is the gallbladder end). */
export function setupFlexStatic(group, root, driverFor, gb) {
  const out = [], list = [];
  group.traverse(o => { if (o.isMesh && !o.isSkinnedMesh && !o.userData.flex && driverFor(o.name)) list.push(o); });
  if (!list.length) return out;
  // gallbladder surface at rest, in root space (sub-sampled)
  root.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), v = new THREE.Vector3(), G = [];
  if (gb) {
    let top = gb.skeleton.bones[0]; while (top.parent && top.parent.isBone) top = top.parent; (top.parent || top).updateMatrixWorld(true);
    const pa = gb.geometry.attributes.position;
    for (let i = 0; i < pa.count; i += 3) { v.fromBufferAttribute(pa, i); gb.applyBoneTransform(i, v); v.applyMatrix4(gb.matrixWorld).applyMatrix4(inv); G.push(v.x, v.y, v.z); }
  }
  const gbDist = (P) => { let b = Infinity; for (let k = 0; k < G.length; k += 3) b = Math.min(b, (G[k] - P.x) ** 2 + (G[k + 1] - P.y) ** 2 + (G[k + 2] - P.z) ** 2); return b; };
  for (const m of list) {
    try {
      const f = new FlexTube(m, root);
      f.bindDriver(driverFor(m.name), gbDist);
      Object.assign(f.mesh.userData, m.userData, { flex: f });
      swapIn(m, f, root); f.reset(); out.push(f);
    } catch (e) { console.warn('flex (variant) ' + m.name + ':', e.message); }
  }
  return out;
}
