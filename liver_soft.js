// Soft liver edge: a small position-based node network (≈128 nodes over the caudal part of the liver) drives the
// 40k-vertex liver mesh on the GPU. Each node is held to its target (rest + Retract_Edge morph) — stiff deep in the
// liver, soft at the free inferior edge — and shape-preserving links tie neighbours together. Instrument tips dent
// the surface, a blunt instrument can hook under the edge and lift it, and the morph-driven lift gets inertia.
// Per vertex: 4 node indices + weights (attributes); per node: displacement + rotation (float texture, row 0 / 1).
import * as THREE from 'three';

const PATCHED = new WeakSet();
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _m4 = new THREE.Matrix4();

export class LiverSoft {
  /**
   * mesh: the liver Mesh (MeshStandard/PhysicalMaterial); morph: index of Retract_Edge (or -1).
   * region(x, y, z): which rest vertices (mesh-local) carry nodes; influence(x, y, z) → 0..1 weight fade for vertices.
   */
  constructor(mesh, { morph = -1, nodes = 128, region, influence, softness } = {}) {
    this.mesh = mesh; this.morph = morph;
    const g = mesh.geometry, P = g.attributes.position, Nr = g.attributes.normal, n = P.count;
    const M = morph >= 0 && g.morphAttributes.position ? g.morphAttributes.position[morph] : null;
    this.relative = g.morphTargetsRelative;
    // ---- nodes: farthest-point sampling over the region's vertices
    const cand = []; for (let i = 0; i < n; i++) if (region(P.getX(i), P.getY(i), P.getZ(i))) cand.push(i);
    if (cand.length < nodes) throw new Error('LiverSoft: region too small');
    const dmin = new Float32Array(cand.length).fill(Infinity);
    let pick = 0; for (let c = 1; c < cand.length; c++) if (P.getZ(cand[c]) > P.getZ(cand[pick])) pick = c;
    const ids = [];
    for (let k = 0; k < nodes; k++) {
      const vi = cand[pick]; ids.push(vi);
      const px = P.getX(vi), py = P.getY(vi), pz = P.getZ(vi); let far = 0, fi = 0;
      for (let c = 0; c < cand.length; c++) {
        const j = cand[c], d = (P.getX(j) - px) ** 2 + (P.getY(j) - py) ** 2 + (P.getZ(j) - pz) ** 2;
        if (d < dmin[c]) dmin[c] = d;
        if (dmin[c] > far) { far = dmin[c]; fi = c; }
      }
      pick = fi;
    }
    this.N = nodes;
    this.r = ids.map(i => new THREE.Vector3().fromBufferAttribute(P, i));                 // rest
    this.m = ids.map(i => M ? new THREE.Vector3().fromBufferAttribute(M, i) : new THREE.Vector3());
    if (M && !this.relative) this.m.forEach((m, k) => m.sub(this.r[k]));
    this.nrm = ids.map(i => new THREE.Vector3().fromBufferAttribute(Nr, i).normalize());
    // spacing, neighbours (k nearest), stiffness
    this.nb = []; let sp = 0;
    for (let i = 0; i < nodes; i++) {
      const d = []; for (let j = 0; j < nodes; j++) if (j !== i) d.push([this.r[i].distanceToSquared(this.r[j]), j]);
      d.sort((a, b) => a[0] - b[0]); this.nb.push(d.slice(0, 6).map(e => e[1])); sp += Math.sqrt(d[0][0]);
    }
    this.h = sp / nodes;
    this.edges = []; const seen = new Set();
    this.nb.forEach((l, i) => l.forEach(j => { const key = i < j ? i * 4096 + j : j * 4096 + i; if (!seen.has(key)) { seen.add(key); this.edges.push([i, j]); } }));
    this.soft = this.r.map((r, i) => softness ? THREE.MathUtils.clamp(softness(r, this.m[i]), 0, 1) : 0.5);
    this.alpha = this.soft.map(s => THREE.MathUtils.lerp(0.22, 0.012, s));
    // ---- state
    // x: equilibrium (position-based solve, no time scale); y / yv: displayed displacement from the target and its
    // velocity — a damped spring (≈4 Hz) toward x − t, which gives the tissue its inertia, overshoot and settling
    this.x = this.r.map(v => v.clone()); this.t = this.r.map(v => v.clone()); this.tPrev = this.r.map(v => v.clone());
    this.y = this.r.map(() => new THREE.Vector3()); this.yv = this.r.map(() => new THREE.Vector3()); this.dp = this.r.map(v => v.clone());
    this.q = this.r.map(() => new THREE.Quaternion());
    this.pin = null; this.awake = 3;
    // ---- vertex binding (4 nearest nodes, Gaussian weights, faded by `influence`)
    const idx = new Float32Array(n * 4), wt = new Float32Array(n * 4), s2 = 1 / (this.h * this.h * 1.2);
    const best = [[0, 0], [0, 0], [0, 0], [0, 0]];
    for (let i = 0; i < n; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i), f = influence ? influence(x, y, z) : 1;
      if (f <= 0) continue;
      for (const b of best) { b[0] = Infinity; b[1] = 0; }
      for (let k = 0; k < nodes; k++) {
        const r = this.r[k], d = (r.x - x) ** 2 + (r.y - y) ** 2 + (r.z - z) ** 2;
        if (d < best[3][0]) { best[3][0] = d; best[3][1] = k; best.sort((a, b) => a[0] - b[0]); }
      }
      let sum = 0; const w = best.map(b => { const e = Math.exp(-b[0] * s2); sum += e; return e; });
      const fade = f * (1 - THREE.MathUtils.smoothstep(Math.sqrt(best[0][0]), 1.5 * this.h, 2.5 * this.h));
      for (let k = 0; k < 4; k++) { idx[i * 4 + k] = best[k][1]; wt[i * 4 + k] = sum > 0 ? w[k] / sum * fade : 0; }
    }
    g.setAttribute('softIdx', new THREE.BufferAttribute(idx, 4));
    g.setAttribute('softW', new THREE.BufferAttribute(wt, 4));
    // ---- node texture + shader
    this.data = new Float32Array(nodes * 2 * 4);
    this.tex = new THREE.DataTexture(this.data, nodes, 2, THREE.RGBAFormat, THREE.FloatType);
    this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter; this.tex.needsUpdate = true;
    this.patch(mesh.material);
    this.upload();
  }
  patch(mat) {
    if (!mat || PATCHED.has(mat)) return;          // (userData is copied by clone(), onBeforeCompile is not)
    PATCHED.add(mat);
    const tex = this.tex, prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, r) => {
      prev?.call(mat, shader, r);
      shader.uniforms.softTex = { value: tex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec4 softIdx; attribute vec4 softW; uniform highp sampler2D softTex;
vec3 softRot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 softN(float id, float w, vec3 n) { return w * softRot(texelFetch(softTex, ivec2(int(id + 0.5), 1), 0), n); }
vec3 softD(float id, float w) { return w * texelFetch(softTex, ivec2(int(id + 0.5), 0), 0).xyz; }`)
        .replace('#include <morphnormal_vertex>', `#include <morphnormal_vertex>
{ float sw = softW.x + softW.y + softW.z + softW.w;
  if (sw > 0.0) { vec3 sn = softN(softIdx.x, softW.x, objectNormal) + softN(softIdx.y, softW.y, objectNormal)
                         + softN(softIdx.z, softW.z, objectNormal) + softN(softIdx.w, softW.w, objectNormal);
                  objectNormal = normalize(sn + (1.0 - min(sw, 1.0)) * objectNormal); } }`)
        .replace('#include <morphtarget_vertex>', `#include <morphtarget_vertex>
transformed += softD(softIdx.x, softW.x) + softD(softIdx.y, softW.y) + softD(softIdx.z, softW.z) + softD(softIdx.w, softW.w);`);
    };
    const key = mat.customProgramCacheKey?.bind(mat);
    mat.customProgramCacheKey = () => (key ? key() : '') + '|liverSoft';
    mat.needsUpdate = true;
  }
  // ---- interaction
  /** start lifting / pushing at p (mesh-local). */
  grab(p) {
    const w = new Float32Array(this.N), s = 1 / (this.h * this.h * 1.1); let wsum = 0;
    for (let i = 0; i < this.N; i++) { w[i] = 0.55 * Math.exp(-this.t[i].distanceToSquared(p) * s); wsum += w[i]; }
    if (wsum < 0.05) return false;
    this.pin = { p0: p.clone(), D: new THREE.Vector3(), w }; this.awake = 3; return true;
  }
  /** move the grabbed point to p (mesh-local); returns the stretch (m) — the caller decides when it slips. */
  drag(p) { if (!this.pin) return 0; this.pin.D.subVectors(p, this.pin.p0); this.awake = 3; return this.pin.D.length(); }
  release() { this.pin = null; this.awake = 3; }
  reset() {
    this.pin = null; this.targets();
    for (let i = 0; i < this.N; i++) { this.x[i].copy(this.t[i]); this.tPrev[i].copy(this.t[i]); this.y[i].set(0, 0, 0); this.yv[i].set(0, 0, 0); this.q[i].identity(); }
    this.upload(); this.awake = 0;
  }
  targets() {
    const k = this.morph >= 0 ? this.mesh.morphTargetInfluences[this.morph] || 0 : 0;
    const moved = k !== this.k; this.k = k;
    for (let i = 0; i < this.N; i++) this.t[i].copy(this.r[i]).addScaledVector(this.m[i], k);
    return moved;
  }
  /** dt seconds; tips: [{p: Vector3 mesh-local, r: radius}] instrument tips that may press on the surface */
  update(dt, tips = []) {
    this.patch(this.mesh.material);     // the app may swap the liver material (x-ray, procedure reset): keep it patched
    const N = this.N, x = this.x, t = this.t, nrm = this.nrm, y = this.y, yv = this.yv;
    if (this.targets()) {               // morph moved (fundus traction): the soft edge lags behind, then catches up
      for (let i = 0; i < N; i++) { y[i].addScaledVector(_v.subVectors(t[i], this.tPrev[i]), -0.7 * this.soft[i]); this.tPrev[i].copy(t[i]); }
      this.awake = 3;
    }
    // contacts: only tips close to the surface wake the solver
    const act = [];
    for (const tp of tips) {
      for (let i = 0; i < N; i++) {
        _v.subVectors(tp.p, x[i]); const d = _v.dot(nrm[i]);
        if (d < tp.r && d > -0.03 && _v.addScaledVector(nrm[i], -d).lengthSq() < (1.6 * this.h) ** 2) { act.push(tp); this.awake = 3; break; }
      }
    }
    if (this.awake <= 0) return false;
    // ---- equilibrium (warm-started)
    const R = 1.1 * this.h, R2 = 1 / (R * R);
    for (let it = 0; it < 8; it++) {
      for (let i = 0; i < N; i++) x[i].lerp(t[i], this.alpha[i]);
      for (const [i, j] of this.edges) {          // keep each link's offset close to the target shape's
        _v.subVectors(x[j], x[i]).sub(_w.subVectors(t[j], t[i])).multiplyScalar(0.18);
        x[i].add(_v); x[j].sub(_v);
      }
      if (this.pin) { const { w, D } = this.pin; for (let i = 0; i < N; i++) if (w[i] > 1e-3) x[i].lerp(_v.copy(t[i]).add(D), w[i]); }
      for (const tp of act) for (let i = 0; i < N; i++) {      // the surface yields under the tip
        _v.subVectors(tp.p, x[i]); const d = _v.dot(nrm[i]);
        if (d >= tp.r || d < -0.03) continue;
        const lat2 = _v.addScaledVector(nrm[i], -d).lengthSq(), f = Math.exp(-lat2 * R2);
        if (f > 0.02) x[i].addScaledVector(nrm[i], (d - tp.r) * f * 0.6);
      }
    }
    // ---- displayed displacement: damped spring toward the equilibrium (semi-implicit Euler, 2 substeps)
    const om = 2 * Math.PI * 4, ze = 0.35, steps = 2, h = Math.min(dt, 1 / 30) / steps;
    let rest = 0;
    for (let st = 0; st < steps; st++) for (let i = 0; i < N; i++) {
      _v.subVectors(x[i], t[i]).sub(y[i]).multiplyScalar(om * om).addScaledVector(yv[i], -2 * ze * om);
      yv[i].addScaledVector(_v, h); y[i].addScaledVector(yv[i], h);
    }
    for (let i = 0; i < N; i++) {
      rest = Math.max(rest, yv[i].lengthSq() * 1e-2, y[i].lengthSq(), x[i].distanceToSquared(t[i]));
      this.dp[i].copy(t[i]).add(y[i]);
    }
    this.rotations(); this.upload();
    if (!this.pin && !act.length && rest < 1e-10) {       // settled: snap to rest and sleep
      if (--this.awake <= 0) { for (let i = 0; i < N; i++) { x[i].copy(t[i]); y[i].set(0, 0, 0); yv[i].set(0, 0, 0); this.q[i].identity(); } this.upload(); }
    } else this.awake = 3;
    return true;
  }
  /** per-node rotation (shape matching over the neighbourhood, Müller et al. 2016 iterative extraction) */
  rotations() {
    const A = new THREE.Matrix3(), e = A.elements, Rm = new THREE.Matrix3(), r = Rm.elements;
    const c0 = new THREE.Vector3(), c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), om = new THREE.Vector3();
    const a0 = new THREE.Vector3(), a1 = new THREE.Vector3(), a2 = new THREE.Vector3();
    for (let i = 0; i < this.N; i++) {
      e.fill(0);
      for (const j of this.nb[i]) {
        _v.subVectors(this.dp[j], this.dp[i]); _w.subVectors(this.t[j], this.t[i]);
        // A += v w^T (column-major)
        e[0] += _v.x * _w.x; e[1] += _v.y * _w.x; e[2] += _v.z * _w.x;
        e[3] += _v.x * _w.y; e[4] += _v.y * _w.y; e[5] += _v.z * _w.y;
        e[6] += _v.x * _w.z; e[7] += _v.y * _w.z; e[8] += _v.z * _w.z;
      }
      a0.set(e[0], e[1], e[2]); a1.set(e[3], e[4], e[5]); a2.set(e[6], e[7], e[8]);
      const q = this.q[i];
      for (let it = 0; it < 6; it++) {
        Rm.setFromMatrix4(_m4.makeRotationFromQuaternion(q));
        c0.set(r[0], r[1], r[2]); c1.set(r[3], r[4], r[5]); c2.set(r[6], r[7], r[8]);
        om.set(0, 0, 0).add(_v.crossVectors(c0, a0)).add(_v.crossVectors(c1, a1)).add(_v.crossVectors(c2, a2))
          .divideScalar(Math.abs(c0.dot(a0) + c1.dot(a1) + c2.dot(a2)) + 1e-12);
        const wl = om.length(); if (wl < 1e-9) break;
        _q.setFromAxisAngle(om.divideScalar(wl), Math.min(wl, 0.5)); q.premultiply(_q).normalize();
      }
    }
  }
  upload() {
    const D = this.data, N = this.N;
    for (let i = 0; i < N; i++) {
      _v.copy(this.y[i]);
      D[i * 4] = _v.x; D[i * 4 + 1] = _v.y; D[i * 4 + 2] = _v.z; D[i * 4 + 3] = 0;
      const q = this.q[i], o = (N + i) * 4; D[o] = q.x; D[o + 1] = q.y; D[o + 2] = q.z; D[o + 3] = q.w;
    }
    this.tex.needsUpdate = true;
  }
  /** softness (0 stiff … 1 free edge) of the liver around p (mesh-local); 0 outside the soft region */
  softAt(p) {
    let b = Infinity, bi = -1;
    for (let i = 0; i < this.N; i++) { const d = this.t[i].distanceToSquared(p); if (d < b) { b = d; bi = i; } }
    return bi >= 0 && Math.sqrt(b) < 1.5 * this.h ? this.soft[bi] : 0;
  }
  /** current soft displacement of the surface at node nearest to p (for diagnostics / tests) */
  maxDisplacement() { let m = 0; for (let i = 0; i < this.N; i++) m = Math.max(m, this.y[i].length()); return m; }
}
