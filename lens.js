// Laparoscope image formation for the on-screen scope view (and the OR monitor):
// the HDR scene is rendered into a linear target, then one full-screen pass does what the optics + camera head do —
// barrel distortion of the wide-angle rod lens, lateral chromatic aberration growing to the rim, the circular field
// stop with a soft dark rim, light fall-off, a small bloom around wet specular highlights, white balance, sensor
// noise, then tone mapping and sRGB output.
import * as THREE from 'three';

export const LENS_FRAG = /* glsl */`
uniform sampler2D tScene; uniform vec2 res; uniform float aspect; uniform float time; uniform float fieldR;
varying vec2 vUv;
float h12(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 tap(vec2 uv) { return texture2D(tScene, clamp(uv, 0.0, 1.0)).rgb; }
void main() {
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);            // centred, height-normalised
  float r = length(p);
  // barrel distortion (sample outward the further from the centre we are)
  float k1 = 0.16, k2 = 0.06;
  vec2 pd = p * (1.0 + k1 * r * r + k2 * r * r * r * r) / (1.0 + k1 * 0.09 + k2 * 0.0081);
  vec2 uv = pd / vec2(aspect, 1.0) + 0.5;
  // lateral chromatic aberration
  vec2 ca = (uv - 0.5) * 0.006 * smoothstep(0.1, 0.5, r);
  vec3 c = vec3(tap(uv + ca).r, tap(uv).g, tap(uv - ca).b);
  // bloom: bright wet highlights bleed a little
  vec3 b = vec3(0.0); float px = 1.0 / res.y;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398; vec2 o = vec2(cos(a), sin(a)) * px * 6.0 / vec2(aspect, 1.0) * aspect;
    vec3 s = tap(uv + o) + tap(uv + o * 2.2);
    b += max(s - 1.2, 0.0);
  }
  c += b * 0.045;
  // white balance of the camera head (slightly warm, xenon/LED light through the light cable)
  c *= vec3(1.04, 1.0, 0.93);
  // light fall-off toward the rim and the circular field stop
  c *= mix(1.0, 0.55, smoothstep(0.18, fieldR, r));
  float edge = 1.0 - smoothstep(fieldR - 0.015, fieldR + 0.005, r);
  // sensor noise (stronger in the darks, like a gained-up endoscopic camera)
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  c += (h12(gl_FragCoord.xy + fract(time) * 91.7) - 0.5) * 0.022 * (1.0 - smoothstep(0.0, 0.6, l));
  gl_FragColor = vec4(max(c, 0.0) * edge, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class LensFX {
  constructor() {
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.mat = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: this.rt.texture }, res: { value: new THREE.Vector2(4, 4) }, aspect: { value: 1 }, time: { value: 0 }, fieldR: { value: 0.5 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: LENS_FRAG, depthTest: false, depthWrite: false, toneMapped: true,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.quad.frustumCulled = false;
    this.scene = new THREE.Scene(); this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.enabled = true;
  }
  /** render `scene` through `cam` into `target` (null = screen) with the scope optics */
  render(renderer, scene, cam, target = null) {
    const size = target ? new THREE.Vector2(target.width, target.height) : renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.rt.width !== size.x || this.rt.height !== size.y) this.rt.setSize(size.x, size.y);
    const u = this.mat.uniforms;
    u.res.value.copy(size); u.aspect.value = size.x / size.y; u.time.value = performance.now() / 1000;
    u.fieldR.value = Math.min(0.5 * u.aspect.value, 0.5) * 0.98;      // the optic's field fills the shorter side
    const old = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt); renderer.render(scene, cam);
    renderer.setRenderTarget(target); renderer.render(this.scene, this.cam);
    renderer.setRenderTarget(old);
  }
}
