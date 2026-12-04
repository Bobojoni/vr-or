// Biological tissue shading for the trainer (three.js r170, WebGL2 — also runs on Quest).
// Added on top of MeshStandard/PhysicalMaterial via onBeforeCompile, so the Blender textures and the other shader
// patches (soft liver) keep working:
//  • procedural micro-relief (object-space fbm → screen-space bump), so tissue is never "smooth plastic";
//  • serosal vessel network (ridged noise) and mottling — the fine red vessels seen on GB / bowel / diaphragm;
//  • lobulated fat (3-D cellular noise: lobules with thin septa, bump + colour) for omentum, Calot fat, sheaths;
//  • wet film instead of lacquer: a thin, rough-varying clearcoat, low dielectric specular, roughness map from noise;
//  • subsurface scattering approximation (wrapped diffuse tinted by the tissue's scatter colour) — light bleeds past
//    the terminator in red / yellow like real parenchyma and fat instead of the hard plastic falloff;
//  • cavity occlusion from the procedural relief (septa, vessel grooves) as an AO term;
//  • saturation control: Blender textures were painted for clarity (green GB, blue veins) — in the scope they are muted.
// The pattern lives in rest-pose object space (the `position` attribute), so it sticks to tissue that deforms.
import * as THREE from 'three';

const PATCHED = new WeakSet();

// Presets (colour multipliers apply over the Blender textures; `color` replaces the base colour of untextured parts).
// Units: freq — pattern cycles per metre (1000 = 1 mm features).
export const TISSUE = {
  liver:       { tint: 0xe8c4bc, sat: 0.85, rough: 0.52, coat: 0.38, coatRough: 0.24, spec: 0.35, micro: 0.06, freq: 1400, mottle: 0.18, veins: 0.0,  sss: [0.55, 0.10, 0.06], wrap: 0.55 },
  gallbladder: { tint: 0xf0e4e0, sat: 0.35, toward: 0x9fa89a, towardAmt: 0.55, rough: 0.48, coat: 0.40, coatRough: 0.20, spec: 0.35, micro: 0.05, freq: 1600, mottle: 0.22, veins: 0.45, veinColor: 0x9a3a30, veinFreq: 45, sss: [0.35, 0.30, 0.22], wrap: 0.45 },
  duct:        { color: 0xd4c6a6, sat: 0.70, rough: 0.55, coat: 0.30, coatRough: 0.22, spec: 0.30, micro: 0.05, freq: 2600, mottle: 0.12, veins: 0.30, veinColor: 0x9a4436, veinFreq: 260, sss: [0.45, 0.35, 0.22], wrap: 0.5 },
  artery:      { color: 0xb7695d, sat: 0.70, rough: 0.50, coat: 0.30, coatRough: 0.22, spec: 0.30, micro: 0.05, freq: 2600, mottle: 0.15, veins: 0.20, veinColor: 0x7d2a22, veinFreq: 300, sss: [0.55, 0.18, 0.12], wrap: 0.5 },
  vein:        { color: 0x6a5566, tint: 0x9a8a96, sat: 0.55, rough: 0.45, coat: 0.30, coatRough: 0.20, spec: 0.30, micro: 0.04, freq: 1800, mottle: 0.12, veins: 0.0, sss: [0.35, 0.12, 0.18], wrap: 0.45 },
  fat:         { color: 0xe2b461, tint: 0xf2dcb0, sat: 0.85, rough: 0.46, coat: 0.45, coatRough: 0.16, spec: 0.32, micro: 0.06, freq: 1100, mottle: 0.10, veins: 0.18, veinColor: 0xa23c2c, veinFreq: 70, lobules: 1, lobFreq: 190, lobH: 0.8, sss: [0.60, 0.42, 0.12], wrap: 0.85, opacity: 1 },
  peritoneum:  { color: 0xe6c98e, sat: 0.80, rough: 0.40, coat: 0.45, coatRough: 0.14, spec: 0.32, micro: 0.05, freq: 1500, mottle: 0.10, veins: 0.22, veinColor: 0xa8483a, veinFreq: 120, lobules: 0.55, lobFreq: 230, lobH: 0.4, sss: [0.55, 0.42, 0.18], wrap: 0.8, opacity: 0.93 },
  bowel:       { tint: 0xe2c8c0, sat: 0.58, toward: 0xcf9f92, towardAmt: 0.3, rough: 0.48, coat: 0.40, coatRough: 0.18, spec: 0.32, micro: 0.07, freq: 1300, mottle: 0.18, veins: 0.40, veinColor: 0x9c3a30, veinFreq: 40, sss: [0.50, 0.25, 0.18], wrap: 0.6 },
  omentum:     { tint: 0xf0d8a8, sat: 0.80, rough: 0.46, coat: 0.45, coatRough: 0.16, spec: 0.32, micro: 0.06, freq: 1100, mottle: 0.10, veins: 0.35, veinColor: 0xa23c2c, veinFreq: 55, lobules: 1, lobFreq: 160, lobH: 0.9, sss: [0.60, 0.42, 0.12], wrap: 0.85 },
  muscle:      { tint: 0xd8aaa0, sat: 0.65, rough: 0.50, coat: 0.38, coatRough: 0.20, spec: 0.32, micro: 0.07, freq: 1200, mottle: 0.15, veins: 0.35, veinColor: 0x8a2c24, veinFreq: 60, sss: [0.55, 0.15, 0.10], wrap: 0.55 },
  wall:        { tint: 0xe0bcb0, sat: 0.60, rough: 0.45, coat: 0.40, coatRough: 0.18, spec: 0.32, micro: 0.07, freq: 1000, mottle: 0.15, veins: 0.40, veinColor: 0x9a3a30, veinFreq: 45, sss: [0.50, 0.25, 0.18], wrap: 0.6 },
  adhesion:    { color: 0xeadbc8, sat: 0.6, rough: 0.5, coat: 0.3, coatRough: 0.2, spec: 0.3, micro: 0.05, freq: 2000, mottle: 0.1, veins: 0.0, sss: [0.4, 0.35, 0.3], wrap: 0.6 },
};

/** which preset a structure gets (by its struct / mesh name); null = leave the material alone */
export function tissueFor(name) {
  if (!name) return null;
  if (/^Liver/.test(name)) return 'liver';
  if (/^Gallbladder|^GB_/.test(name)) return 'gallbladder';
  if (/^Duct_/.test(name)) return 'duct';
  if (/^Artery_/.test(name)) return 'artery';
  if (/^Vein_/.test(name)) return 'vein';
  if (/^Fat_|^HDL_Sheath/.test(name)) return 'fat';
  if (/^Peritoneum_/.test(name)) return 'peritoneum';
  if (/^GreaterOmentum|^LesserOmentum/.test(name)) return 'omentum';
  if (/^Duodenum|^Stomach|^Colon_|^SmallBowel|^Jejunum|^Ileum/.test(name)) return 'bowel';
  if (/^Diaphragm|^PosteriorPeritoneum/.test(name)) return 'muscle';
  if (/^AbdominalWall|^Lig_|^Fascia_|^Field_Body\d+_1$/.test(name)) return 'wall';
  if (/^BedAdhesion/.test(name)) return 'adhesion';
  return null;
}

const GLSL_COMMON = /* glsl */`
varying vec3 vTisPos; varying vec3 vTisM0, vTisM1, vTisM2;
uniform vec4 tisA;      // freq, micro, mottle, sat
uniform vec4 tisB;      // veins, veinFreq, lobules, lobFreq
uniform vec3 tisVein;   // vessel colour (linear)
uniform vec4 tisSSS;    // scatter colour (rgb), wrap
uniform vec4 tisC;      // lobule height (m), micro height (m)
uniform vec4 tisT;      // target colour (linear rgb), amount
float tisHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float tisNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tisHash(i), tisHash(i + vec3(1,0,0)), f.x), mix(tisHash(i + vec3(0,1,0)), tisHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(tisHash(i + vec3(0,0,1)), tisHash(i + vec3(1,0,1)), f.x), mix(tisHash(i + vec3(0,1,1)), tisHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float tisFbm(vec3 p) { float a = 0.5, s = 0.0; for (int k = 0; k < 4; k++) { s += a * tisNoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float tisFbm3(vec3 p) { float a = 0.5, s = 0.0; for (int k = 0; k < 3; k++) { s += a * tisNoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
// cellular: returns F1, F2; d = vector from the nearest cell centre to p (for the analytic lobule gradient)
vec2 tisCells(vec3 p, out vec3 d) {
  vec3 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0; d = vec3(0.0);
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = vec3(tisHash(i + g), tisHash(i + g + 31.7), tisHash(i + g + 63.1));
    vec3 r = f - g - o; float dd = length(r);
    if (dd < d1) { d2 = d1; d1 = dd; d = r; } else if (dd < d2) d2 = dd;
  }
  return vec2(d1, d2);
}
// serosal vessels: thin tortuous lines (ridges of a domain-warped noise), broken into segments by a mask and
// tapered — sparse and faint like the subserosal vessels seen through the scope; two calibres
float tisVessels(vec3 p, float aaFine) {
  vec3 w = p + 1.2 * vec3(tisNoise(p * 0.45), tisNoise(p * 0.45 + 9.3), tisNoise(p * 0.45 + 21.7));
  float r1 = 1.0 - abs(2.0 * tisNoise(w) - 1.0);
  float big = smoothstep(0.955, 0.992, r1) * smoothstep(0.50, 0.72, tisNoise(p * 0.35 + 3.0));
  vec3 w2 = w * 2.6 + 5.0;
  float r2 = 1.0 - abs(2.0 * tisNoise(w2) - 1.0);
  float fine = smoothstep(0.965, 0.995, r2) * smoothstep(0.55, 0.80, tisNoise(p * 0.8 + 7.0)) * aaFine;
  return max(big, 0.6 * fine);
}
`;

function makeUniforms(p) {
  const lin = new THREE.Color(p.veinColor ?? 0x8c3328);   // Color() converts sRGB hex → linear working space
  return {
    tisA: { value: new THREE.Vector4(p.freq ?? 1200, p.micro ?? 0.2, p.mottle ?? 0.1, p.sat ?? 1) },
    tisB: { value: new THREE.Vector4(p.veins ?? 0, p.veinFreq ?? 80, p.lobules ?? 0, p.lobFreq ?? 180) },
    tisVein: { value: new THREE.Vector3(lin.r, lin.g, lin.b) },
    tisSSS: { value: new THREE.Vector4(...(p.sss ?? [0.4, 0.2, 0.15]), p.wrap ?? 0.5) },
    tisT: { value: (() => { const c = new THREE.Color(p.toward ?? 0xffffff); return new THREE.Vector4(c.r, c.g, c.b, p.towardAmt ?? 0); })() },
    tisC: { value: new THREE.Vector4((p.lobH ?? 0.6) * 1e-3, (p.micro ?? 0.05) * 1e-3, 0, 0) },
  };
}

const LIGHTS = () => THREE.ShaderChunk.lights_physical_pars_fragment.replace(
  'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );\n}',
  `reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
  { // subsurface scattering (wrapped diffuse past the terminator, tinted by the scatter colour)
    float nl = dot( geometryNormal, directLight.direction );
    float wrapNL = max( ( nl + tisSSS.w ) / ( 1.0 + tisSSS.w ), 0.0 ) - max( nl, 0.0 );
    reflectedLight.directDiffuse += directLight.color * wrapNL * tisSSS.rgb * BRDF_Lambert( material.diffuseColor ) * 1.6;
  }
}`);

/** set the preset on a material (stored in userData, which survives material.clone()) */
export function setTissue(mat, kind) {
  const p = TISSUE[kind]; if (!mat || !p) return;
  mat.userData.tissue = kind;
  if (p.color !== undefined && !mat.map) mat.color.set(p.color);
  else if (p.tint !== undefined) mat.color.set(p.tint);
  mat.roughness = p.rough;
  mat.metalness = 0;
  if ('clearcoat' in mat) { mat.clearcoat = p.coat; mat.clearcoatRoughness = p.coatRough; }
  if ('specularIntensity' in mat) mat.specularIntensity = p.spec;
  if ('sheen' in mat) mat.sheen = 0;
  mat.envMapIntensity = 0.6;
  if (p.opacity !== undefined) { mat.opacity = p.opacity; mat.transparent = p.opacity < 1; mat.depthWrite = true; }
  if (mat.normalScale) mat.normalScale.multiplyScalar(0.6);   // Blender normal maps were strong ("rubber")
}

/** install the shader patch (idempotent; call every frame for materials that may be cloned / swapped) */
export function ensureTissue(mat, scale = 1) {
  if (!mat || PATCHED.has(mat) || !mat.userData.tissue) return;
  const p = TISSUE[mat.userData.tissue]; if (!p) return;
  PATCHED.add(mat);
  const U = makeUniforms(p), prev = mat.onBeforeCompile;
  U.tisS = { value: scale };   // geometry units -> metres (many meshes are stored normalised and scaled by their node)
  mat.onBeforeCompile = (shader, r) => {
    prev?.call(mat, shader, r);
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTisPos; varying vec3 vTisM0, vTisM1, vTisM2; uniform float tisS;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTisPos = position * tisS; vTisM0 = normalMatrix[0]; vTisM1 = normalMatrix[1]; vTisM2 = normalMatrix[2];');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL_COMMON)
      .replace('#include <lights_physical_pars_fragment>', LIGHTS())
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 tP = vTisPos * tisA.x;                                 // micro scale
  float tMot = tisFbm(vTisPos * tisA.x * 0.035);              // cm-scale mottling
  // anti-aliasing: detail finer than ~a pixel fades out instead of sparkling
  float tAA = 1.0 - smoothstep(0.15, 0.6, length(fwidth(tP)));
  // object-space height gradient (metres of height per metre) — finite differences, not screen-space derivatives
  vec3 tGrad = vec3(0.0);
  if (tAA > 0.0) {
    float e = 0.35, h0 = tisFbm3(tP);
    tGrad = vec3(tisFbm3(tP + vec3(e,0,0)) - h0, tisFbm3(tP + vec3(0,e,0)) - h0, tisFbm3(tP + vec3(0,0,e)) - h0) / e * tisA.x * tisC.y * tAA;
  }
  float tCav = 0.0;
  { float l = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)); diffuseColor.rgb = mix(vec3(l), diffuseColor.rgb, tisA.w); }
  diffuseColor.rgb = mix(diffuseColor.rgb, tisT.rgb * (0.85 + 0.3 * dot(diffuseColor.rgb, vec3(0.6))), tisT.w);
  diffuseColor.rgb *= 1.0 + tisA.z * (tMot - 0.5) * 1.6;
  if (tisB.z > 0.0) {                                         // fat lobules (domes) + septa
    vec3 lp = vTisPos * tisB.w; float lAA = 1.0 - smoothstep(0.08, 0.35, length(fwidth(lp)));
    vec3 dc; vec2 c = tisCells(lp, dc);
    float septum = (1.0 - smoothstep(0.015, 0.06, c.y - c.x)) * lAA * (0.5 + 0.5 * tisNoise(lp * 0.7));
    float dome = 1.0 - smoothstep(0.0, 0.9, c.x);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * (0.94 + 0.10 * dome + 0.08 * (tisHash(floor(lp) + 0.5) - 0.5)), tisB.z);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, vec3(0.75, 0.55, 0.45), 0.35), septum * 0.5 * tisB.z);
    // d(dome)/dp = -smoothstep'(F1) * dF1/dp ; dF1/dp = dc / |dc| (in lobule units) → × lobFreq for metres
    float t = clamp(c.x / 0.9, 0.0, 1.0); float ds = 6.0 * t * (1.0 - t) / 0.9;
    tGrad += -ds * normalize(dc + 1e-6) * tisB.w * tisC.x * lAA * tisB.z;
    tCav = max(tCav, 0.5 * septum * tisB.z);
  }
  if (tisB.x > 0.0) {                                         // serosal vessels
    vec3 vp = vTisPos * tisB.y; float vAA = 1.0 - smoothstep(0.02, 0.06, length(fwidth(vp)));
    float vFine = 1.0 - smoothstep(0.008, 0.025, length(fwidth(vp)));
    float v = vAA > 0.0 ? tisVessels(vp, vFine) * vAA : 0.0;
    vec3 vc = tisVein * (0.75 + 0.5 * tMot);
    diffuseColor.rgb = mix(diffuseColor.rgb, vc, v * tisB.x);
  }
  diffuseColor.rgb *= 1.0 - 0.28 * tCav;                      // cavity occlusion`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor * (0.75 + 0.5 * tisFbm(vTisPos * tisA.x * 0.12)), 0.18, 0.95);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  { // procedural relief: perturb the normal by the tangential part of the height gradient
    vec3 g = normalize(mat3(vTisM0, vTisM1, vTisM2) * (tGrad + vec3(1e-9))) * length(tGrad);
    normal = normalize(normal - (g - dot(g, normal) * normal));
  }`)
      .replace('#include <clearcoat_normal_fragment_begin>', `#include <clearcoat_normal_fragment_begin>
  #ifdef USE_CLEARCOAT
    clearcoatNormal = normalize(mix(nonPerturbedNormal, normal, 0.35));   // the wet film smooths the relief
  #endif`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
  reflectedLight.indirectDiffuse *= 1.0 - 0.35 * tCav;`);
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => (key ? key() : '') + '|tissue';
  mat.needsUpdate = true;
}

/** a dark, warm environment for the inside of the abdomen (wet tissue reflects tissue, not a studio) */
export function cavityEnvironment(renderer) {
  const s = new THREE.Scene();
  const g = new THREE.SphereGeometry(1, 32, 16), cols = [];
  const P = g.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const y = P.getY(i), n = 0.5 + 0.5 * Math.sin(P.getX(i) * 9.0) * Math.cos(P.getZ(i) * 7.0);
    const c = new THREE.Color().setRGB(0.20 + 0.10 * y + 0.05 * n, 0.07 + 0.03 * y, 0.05 + 0.02 * y);
    cols.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const pm = new THREE.PMREMGenerator(renderer);
  const t = pm.fromScene(s, 0.02).texture; pm.dispose(); return t;
}
