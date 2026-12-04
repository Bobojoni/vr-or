// Fast ray picking for the trainer: BVH (three-mesh-bvh) on big static meshes, and BVH'd invisible proxies for
// meshes that deform (liver morph, skinned gallbladder) — their positions are re-baked only when the deformation
// changes. Brute-force three.js raycasting over all organs cost ~12 ms per ray (≈40 ms on Quest).
import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

const MIN_TRIS = 1200;
const _v = new THREE.Vector3();

export class PickAccel {
  constructor() { this.proxies = new Map(); }
  /** the object to raycast instead of `m` (m itself, BVH-accelerated, or its proxy) */
  forMesh(m) {
    const g = m.geometry;
    const deforming = m.isSkinnedMesh || (m.morphTargetInfluences && g.morphAttributes.position && g.morphAttributes.position.length);
    if (deforming) return this.proxy(m);
    if (g.userData.noBVH) return m;
    if (!g.boundsTree) {
      const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (tris < MIN_TRIS) { g.userData.noBVH = true; return m; }
      g.boundsTree = new MeshBVH(g);
    }
    if (m.raycast !== acceleratedRaycast) m.raycast = acceleratedRaycast;
    return m;
  }
  signature(m) {
    let s = m.morphTargetInfluences ? m.morphTargetInfluences.join(',') : '';
    if (m.isSkinnedMesh) for (const b of m.skeleton.bones) { const e = b.matrixWorld.elements; s += '|' + (e[0] + e[5] * 3 + e[10] * 7).toFixed(5) + ',' + e[12].toFixed(5) + ',' + e[13].toFixed(5) + ',' + e[14].toFixed(5); }
    return s;
  }
  proxy(m) {
    let p = this.proxies.get(m);
    if (!p) {
      const n = m.geometry.attributes.position.count, g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      if (m.geometry.index) g.setIndex(m.geometry.index);
      p = new THREE.Mesh(g, m.material);
      p.userData = m.userData;                  // shared: struct, removed, fade … stay in sync with the real mesh
      p.matrixAutoUpdate = false; p.raycast = acceleratedRaycast; p.proxyOf = m; p.sig = null;
      this.proxies.set(m, p);
    }
    p.material = m.material;
    const sig = this.signature(m);
    if (sig !== p.sig) {
      const a = p.geometry.attributes.position;
      for (let i = 0; i < a.count; i++) { m.getVertexPosition(i, _v); a.setXYZ(i, _v.x, _v.y, _v.z); }
      a.needsUpdate = true; p.geometry.computeBoundingSphere(); p.geometry.computeBoundingBox();
      if (!p.geometry.boundsTree) p.geometry.boundsTree = new MeshBVH(p.geometry); else p.geometry.boundsTree.refit();
      p.sig = sig;
    }
    p.matrixWorld.copy(m.matrixWorld);
    return p;
  }
}
