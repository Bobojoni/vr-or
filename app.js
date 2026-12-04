// VR-тренажёр лапароскопической холецистэктомии — WebXR (Meta Quest) + десктоп.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Surgery, initAudio, setBuzz, beep } from './surgery.js';
import { setupFlex, setupFlexStatic } from './flex.js';
import { LiverSoft } from './liver_soft.js';
import { PickAccel } from './pick_accel.js';
import { tissueFor, setTissue, ensureTissue, cavityEnvironment } from './tissue.js';
import { LensFX } from './lens.js';
const lens = new LensFX();
const accel = new PickAccel();   // BVH picking (organs, liver / gallbladder proxies)
let frameDt = 0;                 // real frame time (≤0.1 s): coagulation progress must not depend on the frame rate
let liverSoft = null;
const LIVER_SLIP = 0.035;   // lifting the liver edge further than this (m) makes the blunt instrument slip off
let flexTubes = [], baseFlex = [];   // baseFlex: rigged model; flexTubes = baseFlex + current variant's
const FLEX_NAMES = ['Duct_Cystic', 'Artery_Cystic', 'Artery_Cystic_Deep', 'Artery_Cystic_Superficial'];
const FLEX_VARIANT = /^(Duct_Cystic|Artery_Cystic(_Deep|_Superficial|_Second)?)$/;

// ------------------------------------------------------------------ constants
const TABLE_TOP = 0.92;
const ANATOMY_Z = -0.45;
const DEG = THREE.MathUtils.DEG2RAD;

const LABELS = [
  [/^Liver/, 'Печень'],
  [/^Lig_Falciform/, 'Серповидная связка'],
  [/^Lig_Teres/, 'Круглая связка печени'],
  [/^Gallbladder|^GB_/, 'Жёлчный пузырь'],
  [/^Duodenum/, 'Двенадцатиперстная кишка'],
  [/^Duct_Cystic/, 'Пузырный проток'],
  [/^Duct_CommonHepatic/, 'Общий печёночный проток'],
  [/^Duct_CommonBile/, 'Общий жёлчный проток'],
  [/^Duct_RightPosteriorSectoral/, 'Аберрантный правый заднесекторальный проток'],
  [/^Duct_RightHepatic/, 'Правый печёночный проток'],
  [/^Duct_LeftHepatic/, 'Левый печёночный проток'],
  [/^Duct_Luschka|^Duct_Accessory/, 'Субвезикальный проток (Люшка)'],
  [/^Artery_Cystic_Superficial/, 'Пузырная артерия — поверхностная ветвь'],
  [/^Artery_Cystic_Deep/, 'Пузырная артерия — глубокая ветвь'],
  [/^Artery_Cystic_Second/, 'Вторая (добавочная) пузырная артерия'],
  [/^Artery_Cystic/, 'Пузырная артерия'],
  [/^Artery_RightHepatic_Replaced/, 'Замещённая правая печёночная артерия (из ВБА)'],
  [/^Artery_RightHepatic/, 'Правая печёночная артерия'],
  [/^Artery_LeftHepatic/, 'Левая печёночная артерия'],
  [/^Artery_ProperHepatic/, 'Собственная печёночная артерия'],
  [/^Artery_CommonHepatic/, 'Общая печёночная артерия'],
  [/^Artery_Gastroduodenal/, 'Гастродуоденальная артерия'],
  [/^Artery_SuperiorMesenteric/, 'Верхняя брыжеечная артерия'],
  [/^Vein_PortalRight/, 'Правая ветвь воротной вены'],
  [/^Vein_PortalLeft/, 'Левая ветвь воротной вены'],
  [/^Vein_Portal|^PortalVein/, 'Воротная вена'],
  [/^Vein_SMV/, 'Верхняя брыжеечная вена'],
  [/^Vein_Splenic/, 'Селезёночная вена'],
  [/^Vein_/, 'Вена'],
  [/^HDL_Sheath/, 'Печёночно-двенадцатиперстная связка'],
  [/^Fat_/, 'Жировая клетчатка треугольника Кало'],
  [/^Peritoneum_/, 'Брюшина (серозный листок)'],
  [/^Fibrous_|^CysticPlate/, 'Фиброзная ткань / пузырная пластинка'],
  [/^Stone_/, 'Конкремент'],
  [/^Adhesion_/, 'Спайка'],
  [/^BedAdhesion_/, 'Спайка ложа жёлчного пузыря'],
  [/^Fascia_Umbilical/, 'Апоневроз пупочного порта'],
  [/^Stomach/, 'Желудок'],
  [/^Colon_/, 'Поперечная ободочная кишка (печёночный изгиб)'],
  [/^GreaterOmentum|^Omentum/, 'Большой сальник'],
  [/^Diaphragm/, 'Диафрагма'],
  [/^AbdominalWall/, 'Передняя брюшная стенка'],
  [/^PosteriorPeritoneum_RightKidney/, 'Карман Моррисона / правая почка'],
];
const CRITICAL = /^(Duct_CommonBile|Duct_CommonHepatic|Duct_RightHepatic|Duct_LeftHepatic|Duct_RightPosteriorSectoral|Artery_RightHepatic|Artery_ProperHepatic|Artery_CommonHepatic|Artery_LeftHepatic|Artery_SuperiorMesenteric|Vein_)/;
const CLIPPABLE = /^(Duct_Cystic|Artery_Cystic)/;
const DISSECTABLE = /^(Fat_|Peritoneum_|Fibrous_|CysticPlate|Adhesion_|BedAdhesion_)/;
const NON_PICKABLE = /^(HDL_Sheath|AbdominalWall)/;
const VARIANT_REPLACES = /^(Duct_|Artery_)/;
const GB_NODE = /^Gallbladder$/;

const TOOLS = [
  { id: 'select', name: 'Указка', inst: 'maryland_dissector_5mm' },
  { id: 'grasp', name: 'Зажим', inst: 'grasper_atraumatic_5mm' },
  { id: 'hook', name: 'Крючок', inst: 'lhook_monopolar_5mm' },
  { id: 'clip', name: 'Клипатор', inst: 'clip_applier_10mm' },
  { id: 'cut', name: 'Ножницы', inst: 'scissors_metzenbaum_5mm' },
  { id: 'needle', name: 'Иглодержатель', inst: 'needle_driver' },
];
const TIP_LEN = 0.375;          // instrument root → jaw tip along local −Z (instruments.json)
const PATHOLOGY_FALLBACK = [
  { id: 'P1', file: 'pathology/P1_chronic_calculous_cholecystitis.meshopt.glb', name_ru: 'Хронический калькулёзный холецистит' },
  { id: 'P2', file: 'pathology/P2_acute_cholecystitis.meshopt.glb', name_ru: 'Острый (флегмонозный) калькулёзный холецистит' },
  { id: 'P3', file: 'pathology/P3_gangrenous_cholecystitis.meshopt.glb', name_ru: 'Гангренозный холецистит' },
  { id: 'P4', file: 'pathology/P4_scleroatrophic_cholecystitis.meshopt.glb', name_ru: 'Склероатрофический холецистит' },
  { id: 'P5', file: 'pathology/P5_hartmann_impacted_stone_mirizzi.meshopt.glb', name_ru: 'Вклиненный камень кармана Гартмана / синдром Мириззи' },
];

const labelOf = (name) => { for (const [re, l] of LABELS) if (re.test(name)) return l; return null; };

// ------------------------------------------------------------------ renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.localClippingEnabled = true;
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);
document.body.appendChild(VRButton.createButton(renderer, { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] }));

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a2029);
const pmrem = new THREE.PMREMGenerator(renderer);
const roomEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture, cavityEnv = cavityEnvironment(renderer);
scene.environment = roomEnv;
scene.environmentIntensity = 0.3;
const hemi = new THREE.HemisphereLight(0xdde6f0, 0x2a2622, 0.35); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(0.5, 2.5, 0.6); scene.add(sun);
const lamp = new THREE.SpotLight(0xfff6e8, 3.5, 0, Math.PI / 7, 0.5, 2); lamp.position.set(0, 2.3, ANATOMY_Z + 0.1);
lamp.target.position.set(0, TABLE_TOP, ANATOMY_Z); scene.add(lamp, lamp.target);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.01, 50);
camera.position.set(0.05, 1.28, -0.12);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, TABLE_TOP + 0.08, ANATOMY_Z);
orbit.enableDamping = true;
orbit.update();

const metal = new THREE.MeshStandardMaterial({ color: 0xb8bec5, metalness: 0.9, roughness: 0.25 });
const blackPlastic = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.6 });
const TRAY = new THREE.Vector3(-0.62, TABLE_TOP + 0.05, ANATOMY_Z + 0.1);
let tableTop = null, tableLeg = null; const legBoards = [];
const FIELD_TABLE_TOP = 0.70;          // table lowered for laparoscopy: the abdomen ends up at elbow height
// Operative field (models/operative_field.glb, built in Blender): patient body, drapes, trocars.
// Anatomy-local metres; the pelvis end of the torso is at local z = FIELD.pelvisZ.
const FIELD = { root: null, body: null, lid: [], all: [], backY: -0.21, pelvisZ: 0.55, headZ: -0.82, hipX: 0.125, woundZ: 0.443, legAngle: 32 * Math.PI / 180, legLen: 0.95 };
const FIELD_PELVIS_WORLD_Z = -0.22;   // surgeon stands between the legs, just caudal to this
const fieldOn = () => !!FIELD.root && !state.big;
// Laparoscopy: closed, insufflated abdomen; picture from the scope; instruments pivot in the trocars.
// Trocar skin entries in anatomy-local metres (from the Blender scene, glTF axes).
const LAP = {
  entry: {
    scope: new THREE.Vector3(0.0, 0.193, 0.245),     // umbilical 10 mm
    right: new THREE.Vector3(0.03, 0.18, -0.105),    // epigastric 10 mm — surgeon's right hand
    left: new THREE.Vector3(-0.13, 0.178, -0.03),    // right midclavicular 5 mm — surgeon's left hand
    assist: new THREE.Vector3(-0.215, 0.156, 0.10),  // right anterior axillary 5 mm
  },
  target: new THREE.Vector3(-0.03, -0.02, 0.035),    // Calot's triangle
  light: 0.11,                                        // scope light, candela
  insScale: 1.45,                                     // instruments sized to the 1.4× anatomy
};
const lapOn = () => state.lap && fieldOn();
{ // operating room
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshStandardMaterial({ color: 0x3b4a55, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2; scene.add(floor);
  const drape = new THREE.MeshStandardMaterial({ color: 0x2f6d8a, roughness: 0.95 });
  const top = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.04, 1.9), drape); top.position.set(0, TABLE_TOP - 0.02, ANATOMY_Z - 0.2); scene.add(top);
  tableTop = top;
  // leg boards for the French position (shown with the operative field)
  for (const side of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.04, 0.9), drape);
    b.visible = false; scene.add(b); legBoards.push({ mesh: b, side });
  }
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, TABLE_TOP - 0.04, 20), metal); leg.position.set(0, (TABLE_TOP - 0.04) / 2, ANATOMY_Z - 0.2); scene.add(leg); tableLeg = leg;
  const tray = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.02, 0.5), metal); tray.position.copy(TRAY); scene.add(tray);
  const trayLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, TRAY.y, 12), metal); trayLeg.position.set(TRAY.x, TRAY.y / 2, TRAY.z); scene.add(trayLeg);
}

// ------------------------------------------------------------------ state
const anatomy = new THREE.Group(); anatomy.name = 'AnatomyRoot'; scene.add(anatomy);
const structures = new Map();   // name -> { name, label, meshes[], clips[], cut, critical, local }
const instruments = [];         // instrument roots, userData.tool, userData.mixer, userData.jaw (AnimationAction)
let cuts = [];
let anatomyBox = new THREE.Box3();
let mixer = null; const retractActions = {};
const meta = { manifest: {}, warp: null, rig: null, instruments: null, calot: null, variants: [], pathology: [] };
const scenario = { variant: -1, pathology: -1, variantGroup: null, pathologyGroup: null };
const glbCache = new Map();
const state = {
  tool: 'select', xray: false, big: false, scopeView: false, wall: false, lap: false, optic: 30,
  exam: /[?&]mode=exam\b/.test(location.search),   // exam: no manual CVS ticks, no X-ray of the liver
  score: 100, start: performance.now(), log: [], identified: new Set(), cvsManual: [false, false, false], finished: false,
};
const STEPS = [
  { id: 'retract', label: 'Тракция дна ЖП краниально (зажим)' },
  { id: 'dissect', label: 'Диссекция треугольника Кало (крючок)' },
  { id: 'cvs', label: 'Достигнут CVS (3 критерия)' },
  { id: 'clipDuct', label: 'Клипирование пузырного протока (≥3 клипсы)' },
  { id: 'clipArt', label: 'Клипирование пузырной артерии (≥3 клипсы)' },
  { id: 'cutDuct', label: 'Пересечение пузырного протока между клипсами' },
  { id: 'cutArt', label: 'Пересечение пузырной артерии между клипсами' },
  { id: 'bed', label: 'Отделение ЖП от ложа печени (крючок)' },
  { id: 'extract', label: 'Извлечение ЖП в контейнер (зажим)' },
  { id: 'suture', label: 'Ушивание апоневроза пупочного порта (≥4 шва)' },
];
const stepDone = Object.fromEntries(STEPS.map(s => [s.id, false]));

// ------------------------------------------------------------------ loading
const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
async function getJSON(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }
async function loadGLB(path) {
  if (!glbCache.has(path)) glbCache.set(path, loader.loadAsync('models/' + path).then(g => {
    // v6: scenario models were authored on the v5 anatomy; bend them onto the BodyParts3D anatomy (same TPS as the core)
    if (meta.warp && /^(variants|pathology)\//.test(path)) warpScene(g.scene, meta.warp);
    return g;
  }));
  return glbCache.get(path);
}
function tpsPoint(W, p) {
  const s = W.src, w = W.w, a = W.affine; let x = a[0][0] + a[1][0] * p.x + a[2][0] * p.y + a[3][0] * p.z;
  let y = a[0][1] + a[1][1] * p.x + a[2][1] * p.y + a[3][1] * p.z, z = a[0][2] + a[1][2] * p.x + a[2][2] * p.y + a[3][2] * p.z;
  for (let i = 0; i < s.length; i++) {
    const r = Math.hypot(p.x - s[i][0], p.y - s[i][1], p.z - s[i][2]);
    x += w[i][0] * r; y += w[i][1] * r; z += w[i][2] * r;
  }
  return p.set(x, y, z);
}
function warpScene(root, W) {
  root.updateMatrixWorld(true);
  const done = new Set(), v = new THREE.Vector3(), inv = new THREE.Matrix4();
  root.traverse(o => {
    if (!o.isMesh || done.has(o.geometry)) return;
    done.add(o.geometry);
    const pos = o.geometry.attributes.position; inv.copy(o.matrixWorld).invert();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); tpsPoint(W, v).applyMatrix4(inv); pos.setXYZ(i, v.x, v.y, v.z);
    }
    pos.needsUpdate = true; o.geometry.computeVertexNormals(); o.geometry.computeBoundingBox(); o.geometry.computeBoundingSphere();
  });
}

async function loadAll() {
  try { meta.manifest = await getJSON('models/manifest.json'); } catch { meta.manifest = { main: 'lapchole_rigged.meshopt.glb', models: [], json: [], variants: [], pathology: [] }; }
  const M = meta.manifest, has = (j) => (M.json || []).includes(j);
  const tryJ = async (j) => { if (!has(j)) return null; try { return await getJSON('models/' + j); } catch (e) { console.warn(e); return null; } };
  [meta.rig, meta.instruments, meta.calot, meta.warp] = await Promise.all([tryJ('rig.json'), tryJ('instruments.json'), tryJ('calot_dissection_manifest.json'), tryJ('warp_v6.json')]);
  const vj = await tryJ('variants/variants.json');
  const pj = await tryJ('pathology/pathology.json');
  const vfiles = M.variants || [], pfiles = M.pathology || [];
  const fileFor = (f) => f.replace(/^glb\//, '').replace(/\.glb$/, '.meshopt.glb');
  meta.variants = (vj?.variants || []).map(v => {
    const f = vfiles.find(x => x.endsWith('/' + fileFor(v.file))) || vfiles.find(x => x.includes('variant_' + v.id + '_'));
    return { ...v, path: f || null };
  });
  const plist = pj?.scenarios || PATHOLOGY_FALLBACK;
  meta.pathology = plist.map(p => {
    const f = pfiles.find(x => x.endsWith('/' + fileFor(p.file).split('/').pop())) || pfiles.find(x => x.split('/').pop().startsWith(p.id + '_'));
    return { ...p, path: f || null };
  });

  const main = await loadGLB(M.main || 'lapchole_rigged.meshopt.glb');
  anatomy.add(main.scene);
  main.scene.traverse(o => { o.userData.base = true; });
  setupRig(main);
  if (rig.liver) try {
    // soft caudal liver (right lobe, segment IV and the free edge); anatomy-local: cranial = −Z, anterior = +Y
    liverSoft = new LiverSoft(rig.liver, {
      morph: rig.morph, nodes: 128,
      region: (x, y, z) => z > 0 && x < 0.08,
      influence: (x, y, z) => THREE.MathUtils.smoothstep(z, -0.025, 0) * (1 - THREE.MathUtils.smoothstep(x, 0.08, 0.11)),
      softness: (r, m) => Math.max(Math.min(1, m.length() / 0.02), THREE.MathUtils.smoothstep(r.z, 0.03, 0.09)),
    });
  } catch (e) { console.warn('liver soft', e); liverSoft = null; }
  // cystic duct and artery become flexible chains driven by the rig (traction stretches them, clips ride on them)
  try { baseFlex = flexTubes = setupFlex(main.scene, anatomy, FLEX_NAMES); } catch (e) { console.warn('flex', e); baseFlex = flexTubes = []; }
  for (const name of M.models || []) {
    try {
      const g = await loadGLB(name);
      if (/^instruments_(all|v7)/.test(name)) addInstruments(g);
      else if (/^operative_field/.test(name)) setupField(g.scene);
      else anatomy.add(g.scene);
    } catch (e) { console.warn('Не удалось загрузить', name, e); }
  }
  if (!instruments.length) makeProceduralInstruments();
  makeScopeBody();
  anatomy.updateMatrixWorld(true);
  anatomyBox = new THREE.Box3();
  main.scene.traverse(o => { if (o.isMesh && /^(Liver|Duodenum|Gallbladder|Duct_|Artery_)/.test(o.name)) anatomyBox.expandByObject(o); });
  anatomyBox.applyMatrix4(new THREE.Matrix4().copy(anatomy.matrixWorld).invert());
  makeNeedleDriver();
  reindex();
  surgery.setFloor(anatomyBox.min.y + 0.004);
  placeAnatomy();
  buildUI();
  if (FIELD.root) toggleLap();
  document.getElementById('loading').style.display = 'none';
  showMsg('Модель загружена. ПК: инструмент ведётся мышью, крючок жжёт, пока зажата кнопка; клавиши 1–6 — инструменты. VR: в правой руке выбранный инструмент (A/B — смена), в левой — зажим; курок — действие кончиком инструмента; X/Y — анатомия/патология.');
}

// ------------------------------------------------------------------ rig (live retraction)
const rig = { ok: false, bones: {}, rest: {}, liver: null, morph: -1, bodyAngle: 0, hartT: new THREE.Vector3(), hartRot: 0, drag: null };
function setupRig(gltf) {
  if (gltf.animations.length) {
    mixer = new THREE.AnimationMixer(gltf.scene);
    for (const clip of gltf.animations) {
      const a = mixer.clipAction(clip); a.setLoop(THREE.LoopOnce); a.clampWhenFinished = true; retractActions[clip.name] = a;
    }
  }
  for (const n of ['GB_Root', 'GB_Body', 'GB_Fundus', 'GB_Hartmann', 'GB_Neck']) {
    const b = gltf.scene.getObjectByName(n); if (b) { rig.bones[n] = b; rig.rest[n] = { q: b.quaternion.clone(), p: b.position.clone() }; }
  }
  gltf.scene.traverse(o => { if (o.isMesh && o.name === 'Liver' && o.morphTargetDictionary) { rig.liver = o; rig.morph = o.morphTargetDictionary['Retract_Edge'] ?? -1; } });
  rig.ok = !!(rig.bones.GB_Body && rig.bones.GB_Hartmann);
  const lim = meta.rig?.bones || {};
  rig.bodyLim = (lim.GB_Body?.recommended_limit_deg || [-55, 10]).map(d => d * DEG);
  rig.hartLim = lim.GB_Hartmann?.recommended_limit_translation_m ?? 0.03;
  rig.hartRotLim = (lim.GB_Hartmann?.recommended_limit_rotation_deg ?? 35) * DEG;
  rig.demoAngle = Math.abs(lim.GB_Body?.demo_value_deg ?? 36) * DEG;
}
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
function rotateBoneWorld(bone, rest, axisWorld, angle) {
  // local = parentWorld^-1 * R(axis, angle) * parentWorld * qRest
  bone.parent.getWorldQuaternion(_q);
  _q2.setFromAxisAngle(axisWorld, angle);
  bone.quaternion.copy(_q).invert().multiply(_q2).multiply(_q).multiply(rest.q);
}
function applyRig() {
  if (!rig.ok) return;
  if (mixer) mixer.stopAllAction();
  const B = rig.bones;
  rotateBoneWorld(B.GB_Body, rig.rest.GB_Body, new THREE.Vector3(1, 0, 0), rig.bodyAngle);
  // Hartmann: world translation (anatomy-local metres) + rotation about anatomical anterior axis (glTF +Y)
  const H = B.GB_Hartmann, rest = rig.rest.GB_Hartmann;
  H.position.copy(rest.p); H.quaternion.copy(rest.q); H.updateMatrixWorld(true);
  const restW = H.getWorldPosition(new THREE.Vector3());
  const k = anatomy.scale.x;
  H.position.copy(H.parent.worldToLocal(restW.addScaledVector(rig.hartT, k)));
  rotateBoneWorld(H, rest, new THREE.Vector3(0, 1, 0), rig.hartRot);
  if (rig.liver && rig.morph >= 0) rig.liver.morphTargetInfluences[rig.morph] = THREE.MathUtils.clamp(-rig.bodyAngle / rig.demoAngle, 0, 1);
}
function resetRig() {
  rig.bodyAngle = 0; rig.hartT.set(0, 0, 0); rig.hartRot = 0; rig.drag = null;
  if (mixer) mixer.stopAllAction();
  for (const [n, b] of Object.entries(rig.bones)) { b.quaternion.copy(rig.rest[n].q); b.position.copy(rig.rest[n].p); }
  if (rig.liver && rig.morph >= 0) rig.liver.morphTargetInfluences[rig.morph] = 0;
}
function startRetract(hit, origin) {
  // decide fundus (rotation) vs Hartmann (translation) by the nearer bone
  const pf = (rig.bones.GB_Fundus || rig.bones.GB_Body).getWorldPosition(new THREE.Vector3());
  const ph = (rig.bones.GB_Neck || rig.bones.GB_Hartmann).getWorldPosition(new THREE.Vector3());
  const kind = hit.point.distanceTo(pf) < hit.point.distanceTo(ph) ? 'fundus' : 'hartmann';
  rig.drag = { kind, origin: origin.clone(), body0: rig.bodyAngle, t0: rig.hartT.clone(), r0: rig.hartRot };
  showMsg(kind === 'fundus' ? 'Захват дна ЖП: ведите инструмент краниально и вверх (к голове пациента).' : 'Захват кармана Гартмана: ведите латерально (вправо) и каудально, чтобы раскрыть треугольник Кало.');
  return kind;
}
function updateRetract(current) {
  const d = rig.drag; if (!d) return;
  const disp = current.clone().sub(d.origin).divideScalar(anatomy.scale.x);  // anatomy-local metres
  if (d.kind === 'fundus') {
    // cranial = -Z, anterior = +Y in glTF. 1 cm of movement ≈ 15°
    const a = d.body0 - ((-disp.z) + disp.y) * 15 / 0.01 * DEG;
    rig.bodyAngle = THREE.MathUtils.clamp(a, rig.bodyLim[0], rig.bodyLim[1]);
  } else {
    const t = d.t0.clone().add(disp);
    if (t.length() > rig.hartLim) t.setLength(rig.hartLim);
    rig.hartT.copy(t);
    rig.hartRot = THREE.MathUtils.clamp(d.r0 + (disp.x / 0.022) * 20 * DEG, -rig.hartRotLim, rig.hartRotLim);
  }
  applyRig();
  if (!stepDone.retract && rig.bodyAngle <= -20 * DEG) { stepDone.retract = true; showMsg('Дно ЖП отведено краниально — печень приподнята.', 'good'); updateProgress(); }
  if (!state.hartmann && rig.hartT.length() >= 0.01) { state.hartmann = true; showMsg('Карман Гартмана отведён латерально — треугольник Кало раскрыт.', 'good'); }
}
function endRetract() { rig.drag = null; }

// ------------------------------------------------------------------ surgical layer (bleeding, bed, extraction, closure)
const surgery = new Surgery({
  anatomy, structures, rig,
  ui: { msg: (t, c) => showMsg(t, c), penalty: (n, t) => penalty(n, t), critical: (t) => critical(t) },
});
function reindex() {
  rebuildIndex();
  for (const f of flexTubes) { const s = structures.get(f.name); if (s && s.meshes.includes(f.mesh)) s.flex = f; }
  surgery.buildBed();
}
const cutsDone = () => stepDone.cutDuct && stepDone.cutArt;
function pathAdhesionsLeft() {
  let n = 0;
  for (const [k, s] of structures) if (/^Adhesion_/.test(k)) for (const m of s.meshes) if (!m.userData.excluded && !m.userData.removed) n++;
  return n;
}
const gbFree = () => cutsDone() && surgery.bedLeft() === 0 && pathAdhesionsLeft() === 0 && !surgery.extract.removed;
const toLocal = (w) => anatomy.worldToLocal(w.clone());

// unified drag (traction or extraction) for mouse and controllers
let dragMode = null;   // 'retract' | 'extract'
function dragStart(hit, originWorld) {
  if (/^Liver$/.test(hit.object.userData.struct || '')) {
    if (liverSoft?.grab(rig.liver.worldToLocal(hit.point.clone()))) dragMode = 'liver';
    return;
  }
  if (gbFree()) { dragMode = 'extract'; surgery.startExtract(toLocal(originWorld)); }
  else { dragMode = 'retract'; startRetract(hit, originWorld); }
}
function dragUpdate(world) {
  if (dragMode === 'extract') surgery.updateExtract(toLocal(world));
  else if (dragMode === 'retract') updateRetract(world);
  else if (dragMode === 'liver') {
    const stretch = liverSoft.drag(rig.liver.worldToLocal(world.clone()));
    if (stretch > LIVER_SLIP) { liverSoft.release(); dragMode = null; showMsg('Инструмент соскользнул с края печени: слишком сильная тракция.', 'warn'); }
  }
}
function dragEnd() {
  if (dragMode === 'extract') { surgery.endExtract(); updateProgress(); }
  else if (dragMode === 'retract') endRetract();
  else if (dragMode === 'liver') liverSoft.release();
  dragMode = null;
}

// ---- electrocautery: continuous action while the trigger / mouse button is held
const contactT = {}, contactCool = {};
let burningNow = false, burnGrace = 0;
function burnFx(p, strong) {
  surgery.spray('smoke', p, strong ? 3 : 1, 0.02, 1.2, 0.8);
  if (Math.random() < 0.6) surgery.spray('spark', p, 2, 0.06, 0.2, 0.5);
}
function burnNeed(obj) {
  if (obj.userData.bed) return 0.3;
  if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
  const r = obj.geometry.boundingSphere.radius;
  return THREE.MathUtils.clamp(r / 0.008, 0.5, 2.5) * 0.6;   // ≈0.3–1.5 s of contact
}
/** One frame of hook coagulation. hit may be null (VR tip in the air); pLocal = tip / hit point in anatomy space. */
function hookTick(hit, pLocal, dt, hand) {
  if (state.finished) return;
  burningNow = true;
  if (surgery.coagulateAt(pLocal, dt)) { burnFx(pLocal, true); pulse(hand, 0.3, 20); return; }
  let obj = hit?.object || null;
  const bed = surgery.bedNear(pLocal, 0.003 * Math.max(1, 1 / anatomy.scale.x));
  if (bed) obj = bed.mesh;
  if (!obj) return;
  const key = obj.userData.struct, s = structures.get(key);
  if (!s) return;
  burnFx(pLocal, false);
  if (obj.userData.dissectable && !obj.userData.removed) {
    const u = obj.userData;
    if (!u.burnStarted) {
      u.burnStarted = true; u.burn = 0; u.need = burnNeed(obj);
      u.baseColor = obj.material.color.clone();
      const chunk = calotChunk(key);
      if (chunk?.phase === 'posterior' && !state.hartmann && rig.ok && scenario.pathology < 0)
        showMsg('Подсказка: для заднего окна отведите карман Гартмана латерально (зажим), затем рассекайте задний листок.', 'warn');
      if (!stepDone.retract && !u.bed) penalty(3, 'Диссекция без тракции жёлчного пузыря затрудняет экспозицию.');
      if (u.bed && !cutsDone()) showMsg('Обычно ложе отделяют после пересечения протока и артерии.', 'warn');
    }
    u.burn += Math.max(dt, frameDt);
    const t = Math.min(1, u.burn / u.need);
    obj.material.color.copy(u.baseColor).lerp(CHAR, t * 0.75);
    obj.material.transparent = true; obj.material.opacity = 1 - 0.45 * t;
    if (obj.material.emissive) obj.material.emissive.setRGB(0.5 * Math.random(), 0.12 * Math.random(), 0);
    pulse(hand, 0.15, 15);
    if (t >= 1) {
      u.removed = true; u.fade = 1;
      burnGrace = performance.now() + 700;   // give the hand time to stop before the tissue underneath counts
      if (obj.material.emissive) obj.material.emissive.setRGB(0, 0, 0);
      burnFx(pLocal, true);
      if (/^Adhesion_|^BedAdhesion_/.test(key)) showMsg(u.bed ? `Спайка ложа рассечена (осталось ${surgery.bedLeft()}).` : 'Спайка рассечена.', 'good');
      updateProgress();
    }
    return;
  }
  // contact with something that must not be burned
  const now = performance.now();
  if (now < burnGrace) return;
  contactT[key] = (contactT[key] || 0) + dt;
  if (contactCool[key] && now < contactCool[key]) return;
  const fire = (lim) => { if (contactT[key] < lim) return false; contactT[key] = 0; contactCool[key] = now + 3000; pulse(hand, 1, 200); return true; };
  if (s.critical) {
    if (!fire(0.5)) return;
    if (/^(Artery|Vein)/.test(key)) surgery.addSource({ type: 'blood', rate: /^Vein/.test(key) ? 8 : 5, pos: pLocal, struct: key });
    else surgery.addSource({ type: 'bile', rate: 1.2, pos: pLocal, struct: key });
    return critical(`Электрокоагуляция: ${s.label} — термическое повреждение!`);
  }
  if (/^(Duodenum|Colon_|Stomach)/.test(key)) { if (fire(0.3)) critical(`Термическое повреждение: ${s.label}!`); return; }
  if (/^Liver/.test(key)) { if (fire(1.2)) { surgery.addSource({ type: 'blood', rate: 0.4, pos: pLocal, hook: 0.8, struct: key }); penalty(5, 'Ожог капсулы печени — кровотечение из ложа. Остановите коагуляцией.'); } return; }
  if (/^Gallbladder|^GB_/.test(key)) { if (fire(0.8)) { surgery.addSource({ type: 'bile', rate: 0.7, pos: pLocal, struct: 'Gallbladder', ttl: 6 }); penalty(5, 'Перфорация стенки жёлчного пузыря — желчеистечение.'); } return; }
  if (/^(Duct_Cystic|Artery_Cystic)/.test(key)) {
    if (fire(0.5)) {
      if (/^Artery/.test(key)) srcOn(s, { type: 'blood', rate: 0.8, pos: pLocal, hook: 1.0, struct: key });
      penalty(8, 'Коагуляция крючком по трубчатой структуре недопустима — используйте клипсы.');
    }
  }
}
const CHAR = new THREE.Color(0x2e2018);

// ---- haptics (VR)
function pulse(hand, v, ms) {
  const h = hand && hands[hand];
  h?.source?.gamepad?.hapticActuators?.[0]?.pulse?.(v, ms);
}

// ------------------------------------------------------------------ structures index
function rebuildIndex() {
  structures.clear();
  anatomy.updateMatrixWorld(true);
  const tmp = new THREE.Vector3();
  const inv = new THREE.Matrix4().copy(anatomy.matrixWorld).invert();
  anatomy.traverse(o => {
    if (!o.isMesh || o.userData.excluded || o.userData.isClip) return;
    let n = o, key = null;
    while (n && n !== anatomy) { if (labelOf(n.name)) { key = n.name; break; } n = n.parent; }
    if (!key) return;
    { const base = key.replace(/_\d+$/, ''); if (base !== key && structures.has(base) && !DISSECTABLE.test(key) && !/^Stone_/.test(key)) key = base; }
    o.userData.struct = key;
    if (!o.userData.origMaterial) {
      o.material = Array.isArray(o.material) ? o.material.map(m => m.clone()) : o.material.clone();
      o.userData.origMaterial = o.material;
    }
    let s = structures.get(key);
    if (!s) { s = { name: key, label: labelOf(key), meshes: [], clips: [], cut: false, critical: CRITICAL.test(key), pts: [] }; structures.set(key, s); }
    s.meshes.push(o);
    if (o.userData.twin) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 4000));
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    for (let i = 0; i < pos.count; i += step) {
      tmp.fromBufferAttribute(pos, i);
      if (o.isSkinnedMesh) o.applyBoneTransform(i, tmp);
      tmp.applyMatrix4(m); s.pts.push(tmp.x, tmp.y, tmp.z);
    }
    if (DISSECTABLE.test(key)) o.userData.dissectable = true;
    if (/^(AbdominalWall|GreaterOmentum)/.test(key)) o.visible = state.wall;
  });
  for (const s of structures.values()) { s.local = new Float32Array(s.pts); delete s.pts; }
}
function setupField(root) {
  FIELD.root = root; anatomy.add(root);
  root.traverse(o => {
    if (!o.isMesh) return;
    FIELD.all.push(o);
    o.userData.field = true;
    const n = o.name + ' ' + (o.parent?.name || '');
    if (/Field_Lid/.test(n)) FIELD.lid.push(o);
    // the cavity lining is seen from inside: render both sides of every field surface
    for (const m of [].concat(o.material)) m.side = THREE.DoubleSide;
  });
  FIELD.body = root.getObjectByName('Field_Body');   // a group when the mesh has several materials
  // patient positioning: reverse Trendelenburg + left tilt — bowel, omentum and stomach fall away from the hilum
  const shift = { GreaterOmentum: [0.01, -0.03, 0.09], Colon_HepaticFlexure_Transverse: [0.015, -0.025, 0.05], Stomach: [0.04, -0.025, 0.04], Duodenum: [0.004, -0.012, 0.022] };
  for (const [n, d] of Object.entries(shift)) { const o = anatomy.getObjectByName(n); if (o) o.position.add(new THREE.Vector3(...d)); }
  // the parietal peritoneum of the anterior wall is seen from inside the insufflated cavity
  const aw = anatomy.getObjectByName('AbdominalWall');
  aw?.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) m.side = THREE.DoubleSide; });
  if (FIELD.body) { const bb = new THREE.Box3().setFromObject(FIELD.body); FIELD.backY = bb.min.y; FIELD.pelvisZ = bb.max.z; }
}
function updateField() {
  const on = fieldOn();
  for (const o of FIELD.all) o.visible = on && (!FIELD.lid.includes(o) || state.wall);
  const k = anatomy.scale.x;
  // table: from the head end to the pelvis when the patient is on it, the original slab otherwise
  const top = on ? FIELD_TABLE_TOP : TABLE_TOP;
  if (on) {
    const zHead = anatomy.position.z + FIELD.headZ * k - 0.05, zPel = anatomy.position.z + FIELD.pelvisZ * k;
    tableTop.scale.z = (zPel - zHead) / 1.9; tableTop.position.z = (zPel + zHead) / 2;
  } else { tableTop.scale.z = 1; tableTop.position.z = ANATOMY_Z - 0.2; }
  tableTop.position.y = top - 0.02;
  tableLeg.scale.y = (top - 0.04) / (TABLE_TOP - 0.04); tableLeg.position.y = (top - 0.04) / 2; tableLeg.position.z = tableTop.position.z;
  // laparoscopy: big monitor straight ahead, beyond the patient's head (surgeon between the legs)
  if (!monitor.userData.home) monitor.userData.home = { p: monitor.position.clone(), r: monitor.rotation.y };
  if (lapOn()) {
    monitor.position.set(anatomy.position.x, 1.62, anatomy.position.z + FIELD.headZ * k - 0.45);
    monitor.rotation.y = 0; monitor.scale.setScalar(1.75);
  } else { monitor.position.copy(monitor.userData.home.p); monitor.rotation.y = monitor.userData.home.r; monitor.scale.setScalar(1); }
  // umbilical-port fascia: on the skin just caudal to the opening when the patient is shown
  const wg = surgery.wound.group;
  if (!wg.userData.home) wg.userData.home = wg.position.clone();
  wg.position.copy(wg.userData.home);
  if (on && FIELD.body) {
    anatomy.updateMatrixWorld(true);
    const from = anatomy.localToWorld(new THREE.Vector3(0, 1, FIELD.woundZ));
    const rc = new THREE.Raycaster(from, new THREE.Vector3(0, -1, 0));
    const h = rc.intersectObject(FIELD.body, true)[0];
    if (h) { const p = anatomy.worldToLocal(h.point.clone()); wg.position.set(0, p.y + 0.0025, FIELD.woundZ); }
  }
  for (const { mesh, side } of legBoards) {
    mesh.visible = on; if (!on) continue;
    const a = side * FIELD.legAngle, L = FIELD.legLen * 0.9;
    const hx = anatomy.position.x + side * FIELD.hipX, hz = anatomy.position.z + (FIELD.pelvisZ - 0.05) * k;
    mesh.position.set(hx + Math.sin(a) * L / 2, top - 0.02, hz + Math.cos(a) * L / 2);
    mesh.rotation.y = a;
  }
}
function placeAnatomy() {
  const k = state.big ? 3 : 1;
  anatomy.scale.setScalar(k);
  const c = anatomyBox.getCenter(new THREE.Vector3());
  if (fieldOn()) {   // patient lies on the table: back on the table top, pelvis end towards the surgeon
    anatomy.position.set(-c.x * k, FIELD_TABLE_TOP - FIELD.backY * k, FIELD_PELVIS_WORLD_Z - FIELD.pelvisZ * k);
  } else {
    anatomy.position.set(-c.x * k, TABLE_TOP + 0.005 - anatomyBox.min.y * k, ANATOMY_Z - c.z * k);
  }
  anatomy.updateMatrixWorld(true);
  const cw = anatomy.localToWorld(c.clone());
  orbit.target.copy(cw);
  // desktop eye: surgeon's view from between the legs, looking up the abdomen
  camera.position.set(cw.x + 0.05, cw.y + 0.42 * k, cw.z + 0.55 * k);
  orbit.update();
  lamp.target.position.copy(cw); lamp.position.set(cw.x, 2.3, cw.z + 0.1);
  updateField();
  if (rig.ok) applyRig();
}

// ------------------------------------------------------------------ scenarios (variants / pathology)
async function setScenario(kind, idx) {
  if (kind === 'variant') {
    const v = meta.variants[idx];
    if (idx >= 0 && !v?.path) return showMsg('Файл варианта отсутствует.', 'warn');
    scenario.variant = idx;
    if (scenario.variantGroup) { anatomy.remove(scenario.variantGroup); scenario.variantGroup = null; }
    if (idx >= 0) { const g = await loadGLB(v.path); scenario.variantGroup = g.scene.clone(true); scenario.variantGroup.userData.variant = true; anatomy.add(scenario.variantGroup); }
    flexTubes = baseFlex;
  } else {
    const p = meta.pathology[idx];
    if (idx >= 0 && !p?.path) return showMsg('Файл патологии ещё не готов.', 'warn');
    scenario.pathology = idx;
    if (scenario.pathologyGroup) { anatomy.remove(scenario.pathologyGroup); scenario.pathologyGroup = null; }
    if (idx >= 0) { const g = await loadGLB(p.path); scenario.pathologyGroup = g.scene.clone(true); anatomy.add(scenario.pathologyGroup); }
  }
  applyExclusions();
  resetProcedure();
  if (kind === 'variant' && scenario.variantGroup && baseFlex.length) {
    // the variant's cystic duct / arteries become flexible too, each driven by the same-named base tube
    // (the rig is back at rest here, so the rest shapes match)
    const byName = (n) => baseFlex.find(f => f.name === n) || null;
    const driverFor = (n) => FLEX_VARIANT.test(n) ? (byName(n) || byName(/^Duct/.test(n) ? 'Duct_Cystic' : 'Artery_Cystic')) : null;
    let gb = null; anatomy.traverse(o => { if (!gb && o.isSkinnedMesh && GB_NODE.test(o.name)) gb = o; });
    try { flexTubes = baseFlex.concat(setupFlexStatic(scenario.variantGroup, anatomy, driverFor, gb)); } catch (e) { console.warn('flex variant', e); }
    applyExclusions();
  }
  reindex();
  buildStructList();
  renderScenarioInfo();
  const name = kind === 'variant' ? (idx >= 0 ? meta.variants[idx].name_ru : 'Норма') : (idx >= 0 ? meta.pathology[idx].name_ru : 'Норма');
  showMsg(`${kind === 'variant' ? 'Анатомия' : 'Патология'}: ${name}. Процедура начата заново.`);
}
function applyExclusions() {
  const pGroupHasCystic = !!scenario.pathologyGroup?.getObjectByName('Duct_Cystic');
  const mark = (root, fn) => root && root.traverse(o => { if (!o.isMesh) return; const n = ownerName(o, root); const ex = fn(n); o.userData.excluded = ex; o.visible = !ex && !(/^(AbdominalWall|GreaterOmentum)/.test(n) && !state.wall); });
  for (const child of anatomy.children) {
    if (child === scenario.variantGroup || child === scenario.pathologyGroup || child.name === 'Clip') continue;
    mark(child, (n) => (scenario.variantGroup && VARIANT_REPLACES.test(n)) || (scenario.pathologyGroup && GB_NODE.test(n)) || (pGroupHasCystic && /^Duct_Cystic$/.test(n)));
  }
  mark(scenario.variantGroup, (n) => pGroupHasCystic && /^Duct_Cystic$/.test(n));
  mark(scenario.pathologyGroup, () => false);
}
function ownerName(o, root) { let n = o; while (n && n !== root.parent) { if (labelOf(n.name)) return n.name; n = n.parent; } return o.name; }
function renderScenarioInfo() {
  const el = document.getElementById('scenarioInfo'); let h = '';
  const v = meta.variants[scenario.variant];
  if (v) h += `<div class="box"><b>${v.name_ru}.</b> ${v.description_ru || ''}</div>` +
    (v.danger_ru ? `<div class="box danger"><b>Опасность:</b> ${v.danger_ru}</div>` : '') +
    (v.safe_action_ru ? `<div class="box safe"><b>Безопасная тактика:</b> ${v.safe_action_ru}</div>` : '') +
    `<div class="box">Пузырный проток и пузырные артерии варианта гибкие и следуют за тракцией; остальные протоки и артерии статичны.</div>`;
  const p = meta.pathology[scenario.pathology];
  if (p) h += `<div class="box"><b>${p.name_ru}.</b> ${p.description_ru || ''}</div>` +
    (p.teaching_point_ru ? `<div class="box safe"><b>Учебный момент:</b> ${p.teaching_point_ru}</div>` : '') +
    `<div class="box">Пузырь в этом сценарии статичен: тракция зажимом засчитывается, но не деформирует его.</div>`;
  el.innerHTML = h;
}
function resetProcedure() {
  for (const s of structures.values()) for (const c of s.clips) c.obj.parent?.remove(c.obj);
  anatomy.traverse(o => {
    if (o.userData.twin) o.userData.removeMe = true;
    if (o.isMesh && o.userData.origMaterial) { o.material = o.userData.origMaterial; o.material.opacity = 1; o.material.transparent = false; }
    if (o.userData.baseColor) { o.material.color.copy(o.userData.baseColor); o.material.emissive?.setRGB(0, 0, 0); }
    o.userData.burnStarted = false; o.userData.burn = 0;
    if (o.userData.removed || o.userData.fade !== undefined) { o.userData.removed = false; o.userData.fade = undefined; if (!o.userData.excluded) o.visible = true; }
  });
  const rm = []; anatomy.traverse(o => o.userData.removeMe && rm.push(o)); rm.forEach(o => o.parent.remove(o));
  cuts = [];
  resetRig();
  for (const f of flexTubes) f.reset();
  liverSoft?.reset();
  surgery.reset();
  dragMode = null;
  for (const k in contactT) delete contactT[k];
  Object.keys(stepDone).forEach(k => (stepDone[k] = false));
  Object.assign(state, { score: 100, start: performance.now(), log: [], identified: new Set(), cvsManual: [false, false, false], finished: false, hartmann: false });
  document.getElementById('result').style.display = 'none';
  if (state.xray) { state.xray = false; toggleXray(); }
}

// ------------------------------------------------------------------ instruments
function addInstruments(gltf) {
  const spec = meta.instruments?.instruments || {};
  const roots = [...gltf.scene.children];
  const toolByRoot = Object.fromEntries(TOOLS.map(t => [t.inst, t.id]));
  let i = 0, j = 0;
  for (const r of roots) {
    const tool = toolByRoot[r.name];
    if (r.name === 'titanium_clips') { clipTemplate = r.getObjectByName('Clip_Closed'); continue; }
    if (r.name === 'laparoscope_10mm_30deg') { scopeTemplate = r; continue; }
    // lay instruments on the tray: shaft along -Z (toward the patient's head)
    r.rotation.set(0, 0, 0);
    if (tool) {
      r.position.set(TRAY.x - 0.16 + i * 0.075, TRAY.y + 0.02, TRAY.z + 0.2); i++;
      r.userData.tool = tool;
      const anim = gltf.animations.find(a => a.name.startsWith(r.name + '__'));
      if (anim) {
        r.userData.jawClip = anim;
        r.userData.mixer = new THREE.AnimationMixer(r);
        const a = r.userData.mixer.clipAction(anim); a.setLoop(THREE.LoopOnce); a.clampWhenFinished = false; r.userData.jaw = a;
      }
      r.userData.home = r.position.clone();
      scene.add(r); instruments.push(r);
    } else if (/trocar|suction/.test(r.name)) {
      r.position.set(TRAY.x + 0.17, TRAY.y + 0.02 + j * 0.0, TRAY.z - 0.18 + j * 0.06); r.rotation.y = Math.PI / 2; j++;
      scene.add(r);
    }
  }
}
let clipTemplate = null, scopeTemplate = null;
function cloneInstrument(src, tool) {
  const ud = src.userData; src.userData = {};          // userData holds a mixer (not JSON-clonable)
  const c = src.clone(true);
  src.userData = ud;
  c.userData = { tool, home: ud.home?.clone() };
  if (src.userData.jawClip) {
    c.userData.mixer = new THREE.AnimationMixer(c);
    const a = c.userData.mixer.clipAction(src.userData.jawClip); a.setLoop(THREE.LoopOnce); a.clampWhenFinished = false; c.userData.jaw = a;
  }
  return c;
}
/** Needle driver = Maryland body + curved needle and thread at the jaws. */
function makeNeedleDriver() {
  const src = instruments.find(i => i.userData.tool === 'select');
  if (!src) return;
  const nd = cloneInstrument(src, 'needle');
  const needleMat = new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 1, roughness: 0.25 });
  const needle = new THREE.Mesh(new THREE.TorusGeometry(0.0045, 0.0003, 6, 20, Math.PI), needleMat);
  needle.rotation.set(0, Math.PI / 2, 0); needle.position.set(0, 0, -TIP_LEN + 0.002);
  const thread = new THREE.Mesh(new THREE.CylinderGeometry(0.00025, 0.00025, 0.03, 5), new THREE.MeshStandardMaterial({ color: 0x6a3fb5 }));
  thread.position.set(0, -0.0045, -TIP_LEN + 0.016); thread.rotation.x = Math.PI / 2.3;
  nd.add(needle, thread);
  nd.position.set(TRAY.x - 0.16 + 5 * 0.075, src.position.y, src.position.z);
  nd.userData.home = nd.position.clone();
  scene.add(nd); instruments.push(nd);
  // second grasper for the left hand in VR
  const g = instruments.find(i => i.userData.tool === 'grasp');
  if (g) { leftGrasper = cloneInstrument(g, 'grasp'); leftGrasper.userData.left = true; leftGrasper.visible = false; scene.add(leftGrasper); }
}
let leftGrasper = null;
function instrumentFor(tool, color) {
  const g = new THREE.Group(); g.name = 'Instrument_' + tool;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0025, 0.0025, 0.33, 12), blackPlastic);
  shaft.rotation.x = Math.PI / 2; shaft.position.z = -0.165; g.add(shaft);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.09, 0.03), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
  handle.position.set(0, -0.04, 0.01); g.add(handle);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.003), metal); tip.position.z = -0.335; g.add(tip);
  g.userData.tool = tool; return g;
}
function makeProceduralInstruments() {
  const colors = { select: 0x805ad5, grasp: 0x2b6cb0, hook: 0xd69e2e, clip: 0x718096, cut: 0x38a169 };
  TOOLS.forEach((t, i) => {
    const ins = instrumentFor(t.id, colors[t.id]);
    ins.position.set(TRAY.x - 0.16 + i * 0.075, TRAY.y + 0.02, TRAY.z + 0.2); ins.userData.home = ins.position.clone();
    scene.add(ins); instruments.push(ins);
  });
}
function animateJaw(tool) {
  const held = Object.values(hands).find(h => h.held)?.held;
  const ins = held && held.userData.tool === tool ? held : instruments.find(x => x.userData.tool === tool);
  if (ins?.userData.jaw) ins.userData.jaw.reset().play();
}

// ------------------------------------------------------------------ laparoscope (0° / 30° optic)
// scope (shaft: yaw/pitch, advance) → opticRoll (light-post rotation about the shaft, Q/E) → optic (0°/30° tilt).
// The camera head is held level, so turning the light post swings the view direction but keeps the horizon.
const scope = new THREE.Group(); scope.name = 'Laparoscope';
const scopeCam = new THREE.PerspectiveCamera(70, 4 / 3, 0.002, 5);
const opticRoll = new THREE.Group();
let scopeLight; const optic = new THREE.Group(); optic.rotation.x = -30 * DEG; opticRoll.add(optic); scope.add(opticRoll);
const _sf = new THREE.Vector3(), _su = new THREE.Vector3(), _sq = new THREE.Quaternion();
{
  scopeLight = new THREE.SpotLight(0xfff4e6, 0.015, 0, 50 * DEG, 0.6, 2);
  scopeLight.position.set(0, 0.004, 0); scopeLight.target.position.set(0, 0, -1);
  optic.add(scopeLight, scopeLight.target);
}
scene.add(scope, scopeCam);
function makeScopeBody() {
  let body;
  if (scopeTemplate) {
    body = scopeTemplate; body.position.set(0, 0, 0); body.rotation.set(0, 0, 0); body.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(body); body.position.z = -bb.min.z;   // lens tip at scope origin
  } else {
    body = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.32, 16), metal); body.rotation.x = Math.PI / 2; body.position.z = 0.16;
  }
  scope.add(body); scope.userData.shaft = body;
}
const scopePose = { pos: new THREE.Vector3(), yaw: 0, pitch: 0, roll: 0 };
function resetScope() {
  let port = new THREE.Vector3(-0.01, 0.06, 0.17), target = new THREE.Vector3(-0.02, -0.04, 0.02);
  if (typeof state !== 'undefined' && lapOn()) {   // through the umbilical trocar, ~12 cm into the cavity
    target = LAP.target.clone();
    const d = target.clone().sub(LAP.entry.scope).normalize();
    port = LAP.entry.scope.clone().addScaledVector(d, 0.15);
  }
  const dir = target.clone().sub(port).normalize();
  scopePose.pos.copy(port); scopePose.yaw = Math.atan2(-dir.x, -dir.z);
  scopePose.pitch = Math.asin(dir.y) + (state?.optic ?? 30) * DEG; scopePose.roll = 0;   // the angled optic looks down: net view axis = port→target
}
function updateScope() {
  const k = anatomy.scale.x;
  scope.position.copy(scopePose.pos).multiplyScalar(k).add(anatomy.position);
  scope.rotation.set(0, 0, 0); scope.rotateY(scopePose.yaw); scope.rotateX(scopePose.pitch);
  scope.scale.setScalar(k);
  opticRoll.rotation.z = scopePose.roll; optic.rotation.x = -state.optic * DEG;
  scope.updateMatrixWorld(true);
  optic.getWorldPosition(scopeCam.position);
  optic.getWorldQuaternion(_sq); _sf.set(0, 0, -1).applyQuaternion(_sq);
  scope.getWorldQuaternion(_sq); _su.set(0, 1, 0).applyQuaternion(_sq);            // camera head stays level with the shaft
  scopeCam.up.copy(_su); scopeCam.lookAt(_sf.add(scopeCam.position)); scopeCam.updateMatrixWorld(true);
}
function toggleOptic() {
  const old = state.optic; state.optic = old === 30 ? 0 : 30;
  scopePose.pitch += (state.optic - old) * DEG * Math.cos(scopePose.roll);   // keep looking at the same place
  showMsg(`Оптика ${state.optic}°` + (state.optic ? ': Q/E поворачивают направление обзора вокруг оси лапароскопа' : ': прямой обзор'), 'ok');
  renderUI();
}
function moveScope(adv, yaw, pitch, roll) {
  const fwd = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(scopePose.pitch, scopePose.yaw, 0, 'YXZ'));
  scopePose.pos.addScaledVector(fwd, adv);
  scopePose.yaw += yaw; scopePose.pitch = THREE.MathUtils.clamp(scopePose.pitch + pitch, -1.4, 1.4); scopePose.roll += roll;
}
resetScope();
const scopeRT = new THREE.WebGLRenderTarget(1280, 960, { colorSpace: THREE.SRGBColorSpace, samples: 4 });
// endoscope look on the monitor: round optic field with a dark rim
const scopeScreenMat = new THREE.ShaderMaterial({
  uniforms: { map: { value: scopeRT.texture } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D map; varying vec2 vUv;
    void main(){
      vec2 p = (vUv - 0.5) * vec2(4.0/3.0, 1.0);
      float r = length(p);
      vec3 c = texture2D(map, vUv).rgb;
      float edge = 1.0 - smoothstep(0.50, 0.56, r);
      float vign = mix(1.0, 0.55, smoothstep(0.25, 0.55, r));
      gl_FragColor = vec4(c * vign * edge, 1.0);
      #include <colorspace_fragment>
    }`,
});
const monitor = new THREE.Group();
{
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.6), scopeScreenMat);
  const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.64, 0.03), blackPlastic); bezel.position.z = -0.02;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.5, 12), metal); pole.position.y = -1.0;
  monitor.add(screen, bezel, pole); monitor.position.set(0.55, 1.55, ANATOMY_Z - 0.55); monitor.rotation.y = -0.45;
}
scene.add(monitor);

// ------------------------------------------------------------------ geometry helpers
function localFrame(s, p) {
  if (s.flex) return s.flex.frameAt(p);
  const pts = s.local; let R = 0.005, idx = [];
  for (let tries = 0; tries < 3 && idx.length < 8; tries++, R *= 2) {
    idx = [];
    for (let i = 0; i < pts.length; i += 3) { const dx = pts[i] - p.x, dy = pts[i + 1] - p.y, dz = pts[i + 2] - p.z; if (dx * dx + dy * dy + dz * dz < R * R) idx.push(i); }
  }
  const c = new THREE.Vector3();
  if (!idx.length) return { center: p.clone(), tangent: new THREE.Vector3(1, 0, 0) };
  for (const i of idx) c.x += pts[i], c.y += pts[i + 1], c.z += pts[i + 2];
  c.divideScalar(idx.length);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const i of idx) { const d = [pts[i] - c.x, pts[i + 1] - c.y, pts[i + 2] - c.z]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a * 3 + b] += d[a] * d[b]; }
  let t = new THREE.Vector3(1, 0.3, 0.2).normalize();
  for (let it = 0; it < 30; it++) {
    t.set(C[0] * t.x + C[1] * t.y + C[2] * t.z, C[3] * t.x + C[4] * t.y + C[5] * t.z, C[6] * t.x + C[7] * t.y + C[8] * t.z);
    if (t.lengthSq() < 1e-20) { t.set(1, 0, 0); break; } t.normalize();
  }
  return { center: c, tangent: t };
}
function hitLocal(hit) {
  const p = anatomy.worldToLocal(hit.point.clone());
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
  return { p, n };
}

// ------------------------------------------------------------------ actions
const clipMat = new THREE.MeshStandardMaterial({ color: 0xd4d8dc, metalness: 1, roughness: 0.2 });
function makeClip() {
  const g = new THREE.Group(); g.name = 'Clip'; g.userData.isClip = true;
  if (clipTemplate) {
    // titanium clip: origin at crown, legs along local -Z, legs separate along local Y
    const m = clipTemplate.clone(); m.position.set(0, 0, clipTemplate.position.z); m.userData.isClip = true; g.add(m);
    g.userData.crown = true;
  } else {
    const jawA = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.0009, 0.009), clipMat); jawA.position.set(0, 0.0014, -0.0045);
    const jawB = jawA.clone(); jawB.position.y = -0.0014;
    const apex = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.0037, 0.0009), clipMat);
    g.add(jawA, jawB, apex); g.userData.crown = true;
  }
  g.traverse(o => (o.userData.isClip = true));
  return g;
}
function act(tool, hit) {
  if (state.finished) return;
  const key = hit.object.userData.struct; if (!key) return;
  const s = structures.get(key); if (!s) return;
  animateJaw(tool);
  switch (tool) {
    case 'select': return doSelect(s, hit);
    case 'hook': return 'burn';                 // continuous: see hookTick()
    case 'grasp': return doGrasp(s, hit);
    case 'clip': return doClip(s, hit);
    case 'cut': return doCut(s, hit);
    case 'needle': return doNeedle(s, hit);
  }
}
function doNeedle(s, hit) {
  if (!/^Fascia_Umbilical/.test(s.name)) return showMsg('Иглодержатель: швы накладываются на апоневроз пупочного порта.', 'warn');
  if (!surgery.extract.removed) showMsg('Обычно апоневроз ушивают после извлечения жёлчного пузыря.', 'warn');
  const r = surgery.wound.bite(hit.point);
  if (r.kind === 'miss') return showMsg('Вкол делается у края апоневроза (голубые точки — ориентиры).', 'warn');
  beep('click');
  if (r.warn) penalty(2, r.warn);
  if (r.kind === 'first' && !r.warn) showMsg('Вкол выполнен — теперь выкол на противоположном краю.');
  if (r.kind === 'stitch') { showMsg(`Узловой шов завязан (${r.count}).`, 'good'); beep('ok'); }
  updateProgress();
}
function doSelect(s, hit) {
  showLabel(s.label, hit.point);
  if (/^Liver$/.test(s.name) && liverSoft) {
    if (!state.liverHint) { state.liverHint = true; showMsg('Тупым инструментом можно приподнять или отодвинуть край печени — тяните, не отпуская.'); }
    return 'drag';
  }
  if (/^(Duct_Cystic|Artery_Cystic(_Deep|_Superficial|_Second)?)$/.test(s.name)) {
    const cv = cvsCriteria();
    if ((cv[0] && cv[1]) || !hasCalotLayer()) {
      state.identified.add(s.name.replace(/_(Deep|Superficial)$/, ''));
      const req = cvsRequired(), got = req.filter(n => state.identified.has(n)).length;
      if (got === req.length) showMsg(req.length === 2 ? 'Идентифицированы обе структуры, входящие в жёлчный пузырь.' : `Идентифицированы все ${req.length} структуры, входящие в жёлчный пузырь (вариант: две пузырные артерии).`, 'good');
    } else showMsg('Сначала откройте переднее и заднее окна треугольника Кало — идентификация пока не засчитана.', 'warn');
  }
  updateProgress();
}
function doHook(s, obj) {
  if (obj.userData.dissectable && !obj.userData.removed) {
    const chunk = calotChunk(obj.userData.struct);
    if (chunk?.phase === 'posterior' && !state.hartmann && rig.ok && scenario.pathology < 0)
      showMsg('Подсказка: для заднего окна отведите карман Гартмана латерально (зажим), затем рассекайте задний листок.', 'warn');
    if (!stepDone.retract) penalty(3, 'Диссекция без тракции жёлчного пузыря затрудняет экспозицию.');
    obj.userData.removed = true; obj.userData.fade = 1;
    if (/^Adhesion_/.test(obj.userData.struct)) showMsg('Спайка рассечена.', 'good');
    updateProgress(); return;
  }
  if (s.critical) return critical(`Электрокоагуляция: ${s.label} — термическое повреждение!`);
  if (/^Liver/.test(s.name)) return penalty(5, 'Повреждение капсулы печени крючком — кровотечение из ложа.');
  if (/^(Duodenum|Colon_|Stomach)/.test(s.name)) return critical(`Термическое повреждение: ${s.label}!`);
  if (/^Gallbladder|^GB_/.test(s.name)) return penalty(5, 'Перфорация стенки жёлчного пузыря — желчеистечение.');
  if (/^(Duct_Cystic|Artery_Cystic)/.test(s.name)) return penalty(8, 'Коагуляция крючком по трубчатой структуре недопустима — используйте клипсы.');
  showLabel(s.label, null);
}
function doGrasp(s, hit) {
  if (/^Gallbladder|^GB_|^Stone_/.test(s.name) && gbFree()) return 'drag';
  if (/^Gallbladder|^GB_/.test(s.name)) {
    if (scenario.pathology >= 0) {
      stepDone.retract = true; state.hartmann = true;
      showMsg('Тракция засчитана. В сценарии патологии пузырь статичен — анимация тракции не применяется.', 'warn');
      return updateProgress();
    }
    if (!rig.ok) { // fallback: canned animations
      const f = retractActions['Fundus_Retraction'], h = retractActions['Hartmann_Lateral_Traction'];
      if (!stepDone.retract) { stepDone.retract = true; f?.reset().play(); showMsg('Дно ЖП отведено краниально.', 'good'); }
      else { h?.reset().play(); state.hartmann = true; showMsg('Тракция кармана Гартмана латерально.', 'good'); }
      return updateProgress();
    }
    return 'drag';
  }
  if (s.critical) return penalty(10, `Захват зажимом: ${s.label} — травма стенки.`);
  if (/^Liver/.test(s.name)) return penalty(5, 'Захват печени зажимом — надрыв капсулы.');
  showLabel(s.label, hit.point);
}
function doClip(s, hit) {
  if (/^(Liver|Duodenum|Gallbladder|GB_|Stomach|Colon_|Diaphragm|GreaterOmentum|Lig_|Stone_)/.test(s.name) || DISSECTABLE.test(s.name)) return showMsg('Клипса накладывается только на трубчатые структуры.', 'warn');
  const { p, n } = hitLocal(hit);
  const { center, tangent } = localFrame(s, p);
  surgery.clipAt(center, s.name);
  pulse('right', 0.6, 60);
  if (s.critical) { placeClip(s, center, tangent, n); return critical(`КРИТИЧЕСКАЯ ОШИБКА: клипирование — ${s.label}! Риск повреждения желчных путей / ишемии печени.`); }
  if (!CLIPPABLE.test(s.name)) { placeClip(s, center, tangent, n); return penalty(15, `Клипирование нецелевой структуры: ${s.label}.`); }
  if (s.cut) return showMsg('Структура уже пересечена.', 'warn');
  if (!cvsAchieved()) penalty(15, 'Клипирование до достижения критического взгляда безопасности (CVS)!');
  placeClip(s, center, tangent, n);
  const isDuct = s.name.startsWith('Duct');
  if (isDuct) { if (countClips(/^Duct_Cystic$/) >= 3) stepDone.clipDuct = true; }
  else stepDone.clipArt = arteriesRequired().every(n => countClips(new RegExp('^' + n + '$')) >= 3);
  showMsg(`Клипса на «${s.label}»: ${s.clips.length}.`, 'good');
  updateProgress();
}
function countClips(re) { let n = 0; for (const s of structures.values()) if (re.test(s.name)) n += s.clips.length; return n; }
function placeClip(s, center, tangent, n) {
  let N = n.clone().addScaledVector(tangent, -n.dot(tangent));
  if (N.lengthSq() < 1e-8) N = new THREE.Vector3(0, 1, 0).cross(tangent);
  N.normalize();
  const X = tangent.clone().normalize(), Z = N, Y = new THREE.Vector3().crossVectors(Z, X).normalize();
  const clip = makeClip();
  const crown = center.clone().addScaledVector(N, 0.005);       // duct sits mid-way along the 10 mm legs
  const m = new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(crown);
  m.decompose(clip.position, clip.quaternion, clip.scale);
  anatomy.add(clip);
  s.clips.push({ obj: clip, pos: center.clone() });
  if (s.flex) s.flex.attachClip(s.clips[s.clips.length - 1]);
}
function doCut(s, hit) {
  pulse('right', 0.7, 60);
  if (/^(Liver|Duodenum|Gallbladder|GB_|Stomach|Colon_)/.test(s.name)) {
    const pl = hitLocal(hit).p;
    if (/^Liver/.test(s.name)) surgery.addSource({ type: 'blood', rate: 0.5, pos: pl, hook: 0.8, struct: s.name });
    if (/^Gallbladder|^GB_/.test(s.name)) surgery.addSource({ type: 'bile', rate: 1, pos: pl, struct: 'Gallbladder', ttl: 6 });
    return penalty(10, `Повреждение ножницами: ${s.label}.`);
  }
  if (/^Adhesion_/.test(s.name) && !hit.object.userData.removed) { hit.object.userData.removed = true; hit.object.userData.fade = 1; showMsg('Спайка пересечена ножницами (холодная диссекция).', 'good'); return updateProgress(); }
  if (DISSECTABLE.test(s.name)) return showMsg('Для диссекции используйте крючок.', 'warn');
  if (s.cut) return showMsg('Структура уже пересечена.', 'warn');
  const { p } = hitLocal(hit);
  const { center, tangent } = localFrame(s, p);
  if (s.critical) {
    makeCut(s, center, tangent);
    if (/^(Artery|Vein)/.test(s.name)) srcOn(s, { type: 'blood', rate: /^Vein/.test(s.name) ? 10 : 7, pos: center, struct: s.name });
    else srcOn(s, { type: 'bile', rate: 2, pos: center, struct: s.name });
    return critical(`КРИТИЧЕСКАЯ ОШИБКА: пересечение — ${s.label}!`);
  }
  let before = 0, after = 0;
  // flexible tube: compare positions along the (curved) chain, not along one straight tangent
  const sCut = s.flex ? s.flex.paramAt(center) : 0;
  const side = (q) => s.flex ? s.flex.paramAt(q) - sCut : q.clone().sub(center).dot(tangent);
  for (const c of s.clips) (side(c.pos) > 0 ? after++ : before++);
  makeCut(s, center, tangent);
  if (!CLIPPABLE.test(s.name)) return penalty(20, `Пересечение нецелевой структуры: ${s.label}.`);
  const isDuct = s.name.startsWith('Duct');
  { // leaking stumps: the side facing the gallbladder neck is "distal"
    const neckB = rig.bones.GB_Neck || rig.bones.GB_Hartmann;
    const neck = neckB ? toLocal(neckB.getWorldPosition(new THREE.Vector3())) : null;
    const gbSign = neck ? Math.sign(side(neck)) || 1 : 1;
    const distal = gbSign > 0 ? after : before, proximal = gbSign > 0 ? before : after;
    const off = (sg) => center.clone().addScaledVector(tangent, sg * 0.0015);
    const type = isDuct ? 'bile' : 'blood';
    surgery.spray(type, center, 10, 0.05, 1);
    if (proximal === 0) srcOn(s, { type, rate: isDuct ? 1.2 : 2.5, pos: off(-gbSign), struct: s.name, hook: isDuct ? 0 : 1.5 });
    if (distal === 0) { const e = srcOn(s, { type, rate: isDuct ? 0.6 : 0.5, pos: off(gbSign), struct: s.name, hook: isDuct ? 0 : 0.6 }); e.gbSide = true; }
    if (proximal === 0 || distal === 0) showMsg(isDuct ? 'Подтекание желчи из культи — наложите клипсу.' : 'Кровотечение из культи артерии — клипса или коагуляция.', 'warn');
  }
  if (before === 0 || after === 0) penalty(25, isDuct ? 'Пересечение протока не между клипсами — желчеистечение!' : 'Пересечение артерии не между клипсами — кровотечение!');
  else if (before + after < 3) penalty(10, 'Наложено меньше 3 клипс — риск соскальзывания культи.');
  else showMsg(`${s.label}: пересечение между клипсами.`, 'good');
  if (!cvsAchieved()) penalty(10, 'Пересечение до достижения CVS.');
  if (s.name === 'Duct_Cystic') stepDone.cutDuct = true;
  if (/^Artery_Cystic(_Second)?$/.test(s.name)) stepDone.cutArt = arteriesRequired().every(n => structures.get(n)?.cut);
  updateProgress();
  if (cutsDone()) showMsg('Проток и артерия пересечены. Теперь отделите пузырь от ложа печени крючком.', 'good');
}
/** bleeding / bile source that follows a flexible structure (stump recoil, traction, extraction) */
function srcOn(s, o) { const e = surgery.addSource(o); if (s?.flex) s.flex.track(e); return e; }
function makeCut(s, center, tangent) {
  s.cut = true;
  if (s.flex) { s.flex.cut(center); return; }   // the chain splits into two stumps
  const gap = 0.0012;
  const pA = new THREE.Plane(tangent.clone(), -tangent.dot(center) - gap);
  const pB = new THREE.Plane(tangent.clone().negate(), tangent.dot(center) - gap);
  for (const m of [...s.meshes]) {
    const wA = new THREE.Plane(), wB = new THREE.Plane();
    const mA = m.material.clone(); mA.clippingPlanes = [wA]; mA.side = THREE.DoubleSide;
    const mB = m.material.clone(); mB.clippingPlanes = [wB]; mB.side = THREE.DoubleSide;
    m.material = mA;
    if (!m.isSkinnedMesh) {
      const twin = new THREE.Mesh(m.geometry, mB);
      twin.position.copy(m.position); twin.quaternion.copy(m.quaternion); twin.scale.copy(m.scale);
      twin.userData.struct = s.name; twin.userData.twin = true; twin.userData.origMaterial = mB;
      m.parent.add(twin); s.meshes.push(twin);
    } else {
      const twin = new THREE.SkinnedMesh(m.geometry, mB); twin.bind(m.skeleton, m.bindMatrix);
      twin.position.copy(m.position); twin.quaternion.copy(m.quaternion); twin.scale.copy(m.scale);
      twin.userData.struct = s.name; twin.userData.twin = true; twin.userData.origMaterial = mB;
      m.parent.add(twin); s.meshes.push(twin);
    }
    cuts.push({ pA, pB, wA, wB });
  }
}
function updateCutPlanes() { for (const c of cuts) { c.wA.copy(c.pA).applyMatrix4(anatomy.matrixWorld); c.wB.copy(c.pB).applyMatrix4(anatomy.matrixWorld); } }

// ------------------------------------------------------------------ CVS / scoring
function calotChunk(name) { return meta.calot?.chunks?.find(c => c.name === name) || null; }
function chunkMeshes() { const r = []; for (const s of structures.values()) if (/^(Fat_|Peritoneum_|Fibrous_|CysticPlate)/.test(s.name)) for (const m of s.meshes) if (!m.userData.twin) r.push({ name: s.name, m }); return r; }
const hasCalotLayer = () => chunkMeshes().length > 0;
function phaseStats() {
  // per phase: fraction removed, and whether all chunks hiding cystic structures are removed
  const st = { anterior: { tot: 0, rem: 0, keyTot: 0, keyRem: 0 }, posterior: { tot: 0, rem: 0, keyTot: 0, keyRem: 0 } };
  for (const { name, m } of chunkMeshes()) {
    const c = calotChunk(name);
    const phase = c?.phase || (/(Post|Posterior|Plate|Bed|Fibrous)/i.test(name) ? 'posterior' : 'anterior');
    const key = c ? c.hides.some(h => /^(Duct_Cystic|Artery_Cystic)/.test(h)) : true;
    const p = st[phase]; p.tot++; if (m.userData.removed) p.rem++;
    if (key) { p.keyTot++; if (m.userData.removed) p.keyRem++; }
  }
  return st;
}
/** structures that enter the gallbladder in the current anatomy (CVS criterion 3); variant 07 has a second cystic artery */
const present = (n) => { const s = structures.get(n); return !!s && s.meshes.some(m => !m.userData.excluded); };
const arteriesRequired = () => ['Artery_Cystic', 'Artery_Cystic_Second'].filter(present);
const cvsRequired = () => ['Duct_Cystic', ...arteriesRequired()];
const manual = (i) => !state.exam && state.cvsManual[i];      // exam mode: no manual ticks
function cvsCriteria() {
  const req = cvsRequired(), c3 = req.every(n => state.identified.has(n)) || manual(2);
  if (!hasCalotLayer()) return [manual(0), manual(1), c3];
  const st = phaseStats();
  const ok = (p) => p.tot === 0 || (p.keyRem === p.keyTot && p.rem / p.tot >= 0.8);
  const c1 = ok(st.anterior) || manual(0);
  const c2 = (ok(st.posterior) && (stepDone.retract || !rig.ok)) || manual(1);
  return [c1, c2, c3];
}
const cvsAchieved = () => cvsCriteria().every(Boolean);
function dissectPct() { const all = chunkMeshes(); return all.length ? all.filter(x => x.m.userData.removed).length / all.length : 0; }
function updateProgress() {
  const cv = cvsCriteria();
  if (cv[0]) stepDone.dissect = true;
  stepDone.cvs = cv.every(Boolean);
  stepDone.bed = cutsDone() && surgery.bedLeft() === 0 && pathAdhesionsLeft() === 0;
  stepDone.extract = surgery.extract.removed;
  stepDone.suture = surgery.wound.isClosed();
  renderUI();
  if (!state.finished && STEPS.every(s => stepDone[s.id])) finish();
}
function penalty(n, text) { state.score = Math.max(0, state.score - n); state.log.push(`−${n}: ${text}`); showMsg(`${text} (−${n})`, 'warn'); renderUI(); }
function critical(text) {
  state.score = Math.max(0, state.score - 50); state.log.push(`−50: ${text}`);
  document.getElementById('criticalText').textContent = text;
  document.getElementById('critical').classList.add('show');
  flashRed = 1.0; vrMessage = '⚠ ' + text; renderUI();
}
function finish() {
  state.finished = true;
  const t = Math.round((performance.now() - state.start) / 1000);
  const done = STEPS.filter(s => stepDone[s.id]).length;
  const el = document.getElementById('result');
  el.innerHTML = `<h2 style="margin-top:0">Операция завершена · ${state.exam ? 'экзамен' : 'обучение'}</h2>
    <p>Баллы: <b>${state.score}</b> / 100 · Время: <b>${Math.floor(t / 60)} мин ${t % 60} с</b> · Этапы: ${done}/${STEPS.length} · Кровопотеря: <b>${Math.round(surgery.bloodLoss)} мл</b></p>
    <p>${state.log.length ? 'Замечания:<br>' + state.log.map(x => '• ' + x).join('<br>') : 'Ошибок нет.'}</p>
    <button onclick="location.reload()">Начать заново</button>`;
  el.style.display = 'block';
  vrMessage = `Готово. Баллы ${state.score}, время ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}, кровопотеря ${Math.round(surgery.bloodLoss)} мл`;
  beep('ok');
  renderUI();
}

// ------------------------------------------------------------------ UI (HTML)
let msgTimer = 0, vrMessage = '', flashRed = 0;
function showMsg(t, cls = '') {
  const el = document.getElementById('msg'); el.textContent = t; el.className = cls; el.style.display = 'block';
  clearTimeout(msgTimer); msgTimer = setTimeout(() => (el.style.display = 'none'), 6000);
  vrMessage = t; drawHUD();
}
const labelEl = document.getElementById('label');
const scopeMask = document.getElementById('scopeMask');
let labelWorld = null, labelTimer = 0, vrLabel = 0;
function showLabel(text, worldPoint) {
  labelEl.textContent = text; labelEl.style.display = 'block';
  labelWorld = worldPoint ? worldPoint.clone() : null;
  if (!labelWorld) { labelEl.style.left = '50%'; labelEl.style.top = '60px'; }
  clearTimeout(labelTimer); labelTimer = setTimeout(() => { labelEl.style.display = 'none'; labelWorld = null; }, 3500);
  if (renderer.xr.isPresenting && worldPoint) showVRLabel(text, worldPoint);
  else if (renderer.xr.isPresenting) { vrMessage = text; drawHUD(); }
}
function buildUI() {
  const tools = document.getElementById('tools');
  for (const t of TOOLS) { const b = document.createElement('button'); b.textContent = t.name; b.dataset.tool = t.id; b.onclick = () => setTool(t.id); tools.appendChild(b); }
  document.getElementById('btnXray').onclick = toggleXray;
  document.getElementById('btnScale').onclick = toggleScale;
  document.getElementById('btnScope').onclick = toggleScopeView;
  document.getElementById('btnOptic').onclick = toggleOptic;
  document.getElementById('btnLap').onclick = toggleLap;
  document.getElementById('btnWall').onclick = toggleWall;
  document.getElementById('btnMode').onclick = toggleExam;
  document.getElementById('btnReset').onclick = () => { resetProcedure(); reindex(); buildStructList(); renderUI(); showMsg('Процедура начата заново.'); };
  document.getElementById('criticalOk').onclick = () => document.getElementById('critical').classList.remove('show');
  const sv = document.getElementById('selVariant'), sp = document.getElementById('selPathology');
  sv.innerHTML = '<option value="-1">Норма</option>' + meta.variants.map((v, i) => `<option value="${i}" ${v.path ? '' : 'disabled'}>${v.id}. ${v.name_ru}${v.path ? '' : ' (нет файла)'}</option>`).join('');
  sp.innerHTML = '<option value="-1">Норма</option>' + meta.pathology.map((p, i) => `<option value="${i}" ${p.path ? '' : 'disabled'}>${p.id}. ${p.name_ru}${p.path ? '' : ' (готовится)'}</option>`).join('');
  sv.onchange = () => setScenario('variant', +sv.value);
  sp.onchange = () => setScenario('pathology', +sp.value);
  buildStructList();
  renderUI();
}
function buildStructList() {
  const list = document.getElementById('structList'); list.innerHTML = '';
  const groups = new Map();
  for (const s of structures.values()) { if (!groups.has(s.label)) groups.set(s.label, []); groups.get(s.label).push(s); }
  for (const [label, arr] of groups) {
    const l = document.createElement('label'); const c = document.createElement('input');
    c.type = 'checkbox'; c.checked = arr.some(s => s.meshes.some(m => m.visible || m.userData.removed));
    if (/^(AbdominalWall|GreaterOmentum)/.test(arr[0].name)) { c.checked = state.wall; c.dataset.wall = '1'; }
    c.onchange = () => {
      if (c.dataset.wall) { state.wall = c.checked; }
      for (const s of arr) s.meshes.forEach(m => (m.visible = c.checked && !m.userData.removed && !m.userData.excluded));
      renderUI();
    };
    l.append(c, ' ' + label); list.appendChild(l);
  }
}
function renderUI() {
  const bm = document.getElementById('btnMode'); if (bm) { bm.textContent = state.exam ? 'Режим: экзамен' : 'Режим: обучение'; bm.classList.toggle('active', state.exam); }
  document.querySelectorAll('#tools button').forEach(b => b.classList.toggle('active', b.dataset.tool === state.tool));
  document.getElementById('btnXray').classList.toggle('active', state.xray);
  document.getElementById('btnScale').classList.toggle('active', state.big);
  document.getElementById('btnScope').classList.toggle('active', state.scopeView);
  document.getElementById('btnOptic').textContent = `Оптика ${state.optic}°`;
  document.getElementById('btnLap').classList.toggle('active', state.lap);
  document.getElementById('btnWall').classList.toggle('active', state.wall);
  document.getElementById('scopeHint').classList.toggle('show', state.scopeView);
  const sv = document.getElementById('selVariant'), sp = document.getElementById('selPathology');
  if (sv && +sv.value !== scenario.variant) sv.value = String(scenario.variant);
  if (sp && +sp.value !== scenario.pathology) sp.value = String(scenario.pathology);
  const cv = cvsCriteria(), layer = hasCalotLayer();
  const st = layer ? phaseStats() : null;
  const pct = (p) => p.tot ? ` <small>(${Math.round(p.rem / p.tot * 100)}%)</small>` : '';
  const names = [
    'Треугольник Кало очищен от жира и фиброзной ткани (переднее окно)' + (st ? pct(st.anterior) : ' <small>(отметьте вручную)</small>'),
    'Нижняя треть ЖП отделена от ложа печени (заднее окно)' + (st ? pct(st.posterior) : ' <small>(отметьте вручную)</small>'),
    (() => { const req = cvsRequired(), got = req.filter(n => state.identified.has(n)).length;
      return (req.length === 2 ? 'В ЖП входят две и только две структуры' : `В ЖП входят только идентифицированные структуры (проток + ${req.length - 1} артерии)`) + ` <small>(${got}/${req.length} — укажите указкой)</small>`; })()];
  const cvs = document.getElementById('cvs'); cvs.innerHTML = '';
  names.forEach((n, i) => {
    const li = document.createElement('li'); li.className = cv[i] ? 'ok' : ''; li.innerHTML = n;
    if (state.exam) li.title = 'Экзамен: критерий засчитывается только по фактическим действиям';
    else { li.title = 'Обучение: щелчок — отметить вручную'; li.onclick = () => { state.cvsManual[i] = !state.cvsManual[i]; updateProgress(); }; }
    cvs.appendChild(li);
  });
  const steps = document.getElementById('steps'); steps.innerHTML = '';
  for (const s of STEPS) { const li = document.createElement('li'); li.textContent = s.label; li.className = stepDone[s.id] ? 'ok' : ''; steps.appendChild(li); }
  document.getElementById('score').textContent = `Баллы: ${state.score} · Кровопотеря: ${Math.round(surgery.bloodLoss)} мл`;
  drawHUD();
}
function setTool(t) {
  if (dragMode) dragEnd();
  mouseHook = false;
  state.tool = t; showMsg('Инструмент: ' + TOOLS.find(x => x.id === t).name);
  parkDeskInstrument();
  equipVR();
  renderUI();
}
function toggleExam() {
  state.exam = !state.exam;
  if (state.exam && state.xray) { state.exam = false; toggleXray(); state.exam = true; }
  resetProcedure(); reindex(); buildStructList(); renderUI();
  showMsg(state.exam ? 'Режим экзамена: критерии CVS засчитываются только по выполненным действиям, просвечивание отключено. Процедура начата заново.'
                     : 'Режим обучения: критерии CVS можно отметить вручную, подсказки включены. Процедура начата заново.', state.exam ? 'warn' : '');
}
function toggleXray() {
  if (state.exam && !state.xray) return showMsg('Экзамен: просвечивание печени недоступно.', 'warn');
  state.xray = !state.xray;
  for (const [k, s] of structures) if (/^Liver$/.test(k)) for (const m of s.meshes) {
    m.material.transparent = state.xray; m.material.opacity = state.xray ? 0.22 : 1; m.material.depthWrite = !state.xray; m.material.needsUpdate = true;
  }
  renderUI();
}
function toggleScale() { state.big = !state.big; placeAnatomy(); renderUI(); }
function toggleScopeView() { state.scopeView = !state.scopeView; orbit.enabled = !state.scopeView; renderUI(); }
function toggleWall() { setWall(!state.wall); }
function toggleLap() {
  state.lap = !state.lap;
  state.scopeView = state.lap && !renderer.xr.isPresenting; orbit.enabled = !state.scopeView;
  setWall(state.lap);
  resetScope(); updateField(); equipVR();
  showMsg(state.lap
    ? 'Лапароскопия: живот раздут газом, смотрите на монитор. Инструменты входят через троакары — двигайте рукоятку, кончик внутри движется зеркально.'
    : 'Открытый вид: передняя стенка снята, органы видны напрямую.');
}
function setWall(v) {
  state.wall = v;
  for (const [k, s] of structures) if (/^(AbdominalWall|GreaterOmentum)/.test(k)) s.meshes.forEach(m => (m.visible = state.wall));
  updateField();
  const c = document.querySelector('#structList input[data-wall]'); if (c) c.checked = state.wall;
  renderUI();
}
function cycleScenario(kind) {
  const list = kind === 'variant' ? meta.variants : meta.pathology;
  let i = kind === 'variant' ? scenario.variant : scenario.pathology;
  for (let n = 0; n <= list.length; n++) { i = i + 1 >= list.length ? -1 : i + 1; if (i === -1 || list[i].path) break; }
  return setScenario(kind, i);
}

// ------------------------------------------------------------------ desktop input
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let drag = null;
function pickables() {
  const arr = [];
  for (const [k, s] of structures) {
    if (NON_PICKABLE.test(k)) continue;
    if (state.xray && /^Liver$/.test(k) && state.tool !== 'select') continue;
    for (const m of s.meshes) if (m.visible && !m.userData.removed && !m.userData.excluded) arr.push(accel.forMesh(m));
  }
  return arr;
}
function firstHit(ray) {
  raycaster.ray.copy(ray);
  const hits = raycaster.intersectObjects(pickables(), false);
  return hits.find(h => !(h.object.material.clippingPlanes || []).some(pl => pl.distanceToPoint(h.point) < 0)) || null;
}
function beginAction(tool, hit, originWorld) {
  const r = act(tool, hit);
  if (r === 'drag') dragStart(hit, originWorld);
  return r;
}
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (renderer.xr.isPresenting || e.button !== 0) return;
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  const cam = state.scopeView ? scopeCam : camera;
  raycaster.setFromCamera(pointer, cam);
  initAudio();
  const ih = raycaster.intersectObjects(instruments.filter(i => i !== deskInst), true)[0];
  if (ih) {
    let o = ih.object; while (!o.userData.tool) o = o.parent;
    setTool(o.userData.tool);
    return;
  }
  const hit = firstHit(raycaster.ray);
  if (!hit) return;
  if (deskBlock) {
    const lbl = structures.get(deskBlock.struct)?.label || deskBlock.struct;
    return showMsg(lapOn()
      ? `Кончик инструмента упирается: ${lbl} — орган лежит перед целью. Отведите его (тракция, указка) или подойдите под другим углом.`
      : `Инструмент упирается: ${lbl}.`, 'warn');
  }
  const r = beginAction(state.tool, hit, hit.point);
  if (r === 'drag') {
    const n = cam.getWorldDirection(new THREE.Vector3()).negate();
    drag = { retract: true, cam, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point) };
    dragPoint = hit.point.clone();
    orbit.enabled = false;
  } else if (r === 'burn') { mouseHook = true; orbit.enabled = false; }
});
renderer.domElement.addEventListener('pointermove', (e) => {
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (!drag) return;
  if (drag.retract) {
    raycaster.setFromCamera(pointer, drag.cam);
    const p = new THREE.Vector3(); if (raycaster.ray.intersectPlane(drag.plane, p)) { dragUpdate(p); dragPoint = p; }
  }
});
addEventListener('pointerup', () => {
  if (drag) { if (drag.retract) dragEnd(); drag = null; }
  dragPoint = null;
  if (mouseHook) mouseHook = false;
  orbit.enabled = !state.scopeView;
});

// ---- desktop: the selected instrument follows the mouse with its tip on the tissue
let deskInst = null, mouseHook = false, dragPoint = null;
const DESK_PORTS = { // anatomy-local trocar positions
  left: new THREE.Vector3(-0.13, 0.11, 0.06),       // right subcostal (assistant / left hand)
  right: new THREE.Vector3(0.03, 0.13, -0.11),      // epigastric (surgeon's right hand)
};
function parkDeskInstrument() {
  if (deskInst && deskInst.userData.home && !Object.values(hands).some(h => h.held === deskInst)) {
    deskInst.position.copy(deskInst.userData.home); deskInst.rotation.set(0, 0, 0);
  }
  deskInst = null;
}
function poseInstrument(ins, tipW, portW) {
  const fwd = tipW.clone().sub(portW).normalize();
  const rootW = tipW.clone().addScaledVector(fwd, -TIP_LEN);
  ins.position.copy(ins.parent ? ins.parent.worldToLocal(rootW.clone()) : rootW);
  ins.lookAt(rootW.sub(fwd));             // lookAt takes a world-space target: −Z ends up along fwd
}
function deskTick(dt) {
  if (renderer.xr.isPresenting) return;
  const want = instruments.find(i => i.userData.tool === state.tool);
  if (deskInst !== want) { parkDeskInstrument(); deskInst = want; }
  if (!deskInst) return;
  const cam = state.scopeView ? scopeCam : camera;
  raycaster.setFromCamera(pointer, cam);
  const hit = dragPoint ? null : firstHit(raycaster.ray);
  const tip = dragPoint || hit?.point;
  deskBlock = null;
  if (tip) {
    const port = toWorldPort(state.tool === 'grasp' ? 'left' : 'right');
    const tipW = tip.clone().addScaledVector(raycaster.ray.direction, -0.0015 * anatomy.scale.x);
    // open abdomen: the hand chooses a free path to the tissue; laparoscopy: the shaft must pass through the trocar
    const from = lapOn() ? port : approachPort(tipW, port, raycaster.ray.direction, !!dragPoint);
    poseInstrument(deskInst, tipW, from); deskInst.updateMatrixWorld(true);
    if (!dragPoint) deskBlock = settleInstrument(deskInst, hit?.object.userData.struct, lapOn() ? port : null);
  }
  if (mouseHook && hit && !deskBlock) hookTick(hit, toLocal(hit.point), dt, null);
}

// ---- instruments do not pass through organs
const OBSTACLE = /^(Liver|Gallbladder|Stomach|Duodenum|Colon_|GreaterOmentum|Diaphragm|PosteriorPeritoneum)/;
let deskBlock = null, liverContacts = [];
const deskApproach = { tip: new THREE.Vector3(1e9, 0, 0), dir: null };
const _sr = new THREE.Raycaster();
function obstacles() { return pickables().filter(m => OBSTACLE.test(m.userData.struct || '')); }
/** the first organ that the straight segment from → tip runs into before the tip (null if the path is free) */
function shaftBlock(fromW, tipW, list = obstacles()) {
  const dir = tipW.clone().sub(fromW), len = dir.length(); if (len < 1e-6) return null; dir.divideScalar(len);
  _sr.ray.set(fromW, dir); _sr.near = 0; _sr.far = Math.max(0, len - 0.002 * Math.max(1, anatomy.scale.x));
  const h = _sr.intersectObjects(list, false).find(x => !(x.object.material.clippingPlanes || []).some(pl => pl.distanceToPoint(x.point) < 0));
  return h ? { hit: h, struct: h.object.userData.struct, depth: len - h.distance, dir } : null;
}
/** where the liver is soft (free edge) it gives way to a shaft by up to 2 cm */
function liverYields(b) {
  if (!liverSoft || b.struct !== 'Liver' || b.depth > 0.02 * anatomy.scale.x) return false;
  return liverSoft.softAt(rig.liver.worldToLocal(b.hit.point.clone())) > 0.3;
}
/** slide the instrument back along its axis so its tip rests on the organ in the way; returns that organ, or null
 *  when the path is free / the organ is the target itself / the soft liver edge yields (it is pushed instead) */
// Laparoscopy: the model has no pneumoperitoneum (the liver lies right under the trocars), so only the distal part of
// the shaft is checked — the tip cannot be pushed through an organ to reach what lies behind it.
const LAP_TIP_WINDOW = 0.015;
function settleInstrument(ins, targetStruct, fromW) {
  const root = ins.localToWorld(new THREE.Vector3()), tip = tipOf(ins);
  let from = fromW || root;
  if (fromW) { const w = LAP_TIP_WINDOW * Math.max(1, anatomy.scale.x), L = tip.distanceTo(fromW); if (L > w) from = tip.clone().lerp(fromW, w / L); }
  const b = shaftBlock(from, tip); if (!b) return null;
  if (liverYields(b)) { liverContacts.push({ p: rig.liver.worldToLocal(tip.clone()), r: 0.003 }); return null; }
  const newRoot = root.addScaledVector(b.dir, -(b.depth + 0.001 * Math.max(1, anatomy.scale.x)));
  ins.position.copy(ins.parent ? ins.parent.worldToLocal(newRoot) : newRoot); ins.updateMatrixWorld(true);
  return b.struct === targetStruct ? null : b;
}
/** open abdomen: shaft direction from the preferred side (trocar / hand) toward the viewer until the path is free */
function approachPort(tipW, portW, viewDir, keep) {
  const L = tipW.distanceTo(portW), k = Math.max(1, anatomy.scale.x);
  if (deskApproach.dir && (keep || deskApproach.tip.distanceTo(tipW) < 0.003 * k)) return tipW.clone().addScaledVector(deskApproach.dir, L);
  const pref = portW.clone().sub(tipW).normalize(), toCam = viewDir.clone().negate(), list = obstacles();
  let best = toCam;
  for (const t of [0, 0.2, 0.4, 0.6, 0.8]) {
    const d = pref.clone().lerp(toCam, t).normalize();
    if (!shaftBlock(tipW.clone().addScaledVector(d, L), tipW, list)) { best = d; break; }
  }
  deskApproach.tip.copy(tipW); deskApproach.dir = best;
  return tipW.clone().addScaledVector(best, L);
}
/** instrument tips that can press on the liver (VR: both hands; the hand lifting the liver is pinned instead) */
function liverTips() {
  const out = liverContacts; liverContacts = [];
  if (!renderer.xr.isPresenting || !rig.liver) return out;
  for (const h of Object.values(hands)) {
    if (!h.held || !h.held.visible || h.dragging && dragMode === 'liver' || lapOn() && !h.inside) continue;
    out.push({ p: rig.liver.worldToLocal(tipOf(h.held)), r: 0.003 });
  }
  return out;
}
function toWorldPort(side) { return anatomy.localToWorld((lapOn() ? LAP.entry[side] : DESK_PORTS[side]).clone()); }
const keys = new Set();
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT') return;
  keys.add(e.code);
  const n = { Digit1: 'select', Digit2: 'grasp', Digit3: 'hook', Digit4: 'clip', Digit5: 'cut', Digit6: 'needle' }[e.code];
  if (n) setTool(n);
  if (e.code === 'KeyX') toggleXray();
  if (e.code === 'KeyL') toggleScopeView();
  if (e.code === 'KeyO') toggleOptic();
  if (e.code === 'KeyB') toggleWall();
  if (e.code === 'KeyV') cycleScenario('variant');
  if (e.code === 'KeyP') cycleScenario('pathology');
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

// ------------------------------------------------------------------ XR: controllers, HUD
const modelFactory = new XRControllerModelFactory();
const hands = {};
const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
const hudCanvas = document.createElement('canvas'); hudCanvas.width = 1024; hudCanvas.height = 1024;
const hudCtx = hudCanvas.getContext('2d');
const hudTex = new THREE.CanvasTexture(hudCanvas); hudTex.colorSpace = THREE.SRGBColorSpace;
const hudPanel = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, toneMapped: false }));
hudPanel.position.set(0, 0.06, -0.08); hudPanel.rotation.x = -0.9;
for (let i = 0; i < 2; i++) {
  const ctrl = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i);
  grip.add(modelFactory.createControllerModel(grip));
  const line = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0x7fd3ff })); line.scale.z = 1.5; ctrl.add(line);
  scene.add(ctrl, grip);
  const h = { ctrl, grip, held: null, line, buttons: [] };
  ctrl.addEventListener('connected', (e) => { h.handedness = e.data.handedness; h.source = e.data; hands[e.data.handedness] = h; if (e.data.handedness === 'left') grip.add(hudPanel); equipVR(); });
  ctrl.addEventListener('disconnected', () => { if (h.handedness) delete hands[h.handedness]; });
  ctrl.addEventListener('selectstart', () => onTrigger(h));
  ctrl.addEventListener('selectend', () => { h.burning = false; if (h.dragging) { dragEnd(); h.dragging = false; } });
  ctrl.addEventListener('squeezestart', () => onSqueeze(h, true));
  ctrl.addEventListener('squeezeend', () => onSqueeze(h, false));
}
const _m = new THREE.Matrix4();
function ctrlRay(h) {
  _m.identity().extractRotation(h.ctrl.matrixWorld);
  return new THREE.Ray(new THREE.Vector3().setFromMatrixPosition(h.ctrl.matrixWorld), new THREE.Vector3(0, 0, -1).applyMatrix4(_m));
}
// VR: the right hand always holds the selected instrument, the left hand holds a grasper for traction.
// Actions happen at the instrument tip (short ray along the jaws), not along a laser pointer.
function holdIn(h, ins) {
  if (h.held === ins) return;
  if (h.held) { const old = h.held; scene.attach(old); old.scale.setScalar(1); if (old.userData.home) { old.position.copy(old.userData.home); old.rotation.set(0, 0, 0); } if (old === leftGrasper) old.visible = false; }
  h.held = ins;
  if (!ins) return;
  ins.visible = true;
  if (lapOn()) { scene.attach(ins); ins.scale.setScalar(LAP.insScale); return; }   // posed every frame in vrTick
  ins.scale.setScalar(1);
  h.grip.attach(ins); ins.position.set(0, 0, 0.02); ins.quaternion.identity(); ins.rotateX(-0.6);
  ins.userData.gripPose = { p: ins.position.clone(), q: ins.quaternion.clone() };
}
function equipVR() {
  if (!renderer.xr.isPresenting) return;
  for (const h of Object.values(hands)) { const ins = h.held; if (ins) { h.held = null; holdIn(h, ins); } }   // re-seat after a mode change
  if (hands.right) holdIn(hands.right, instruments.find(i => i.userData.tool === state.tool) || null);
  if (hands.left && leftGrasper) holdIn(hands.left, leftGrasper);
}
const _tipFwd = new THREE.Vector3();
function tipOf(ins, out = new THREE.Vector3()) { return ins.localToWorld(out.set(0, 0, -TIP_LEN)); }
function tipHit(ins) {
  const tip = tipOf(ins);
  _tipFwd.set(0, 0, -1).transformDirection(ins.matrixWorld);
  const back = 0.02 * Math.max(1, anatomy.scale.x);
  raycaster.far = back + 0.006 * Math.max(1, anatomy.scale.x);
  raycaster.ray.set(tip.clone().addScaledVector(_tipFwd, -back), _tipFwd.clone());
  // the surface nearest to the tip wins (the shaft may pass through other tissue behind it)
  const hits = raycaster.intersectObjects(pickables(), false)
    .filter(h => !(h.object.material.clippingPlanes || []).some(pl => pl.distanceToPoint(h.point) < 0));
  raycaster.far = Infinity;
  let hit = null;
  for (const h of hits) if (!hit || Math.abs(h.distance - back) < Math.abs(hit.distance - back)) hit = h;
  return { hit, tip };
}
function onTrigger(h) {
  initAudio();
  if (h.handedness === 'right') {
    raycaster.ray.copy(ctrlRay(h));
    const hh = raycaster.intersectObject(hudPanel, false)[0];
    if (hh) return hudClick(hh.uv);
  }
  if (!h.held) return;
  const tool = h.held.userData.tool;
  const { hit, tip } = tipHit(h.held);
  animateJaw(tool);
  if (tool === 'hook') { h.burning = true; return; }
  if (!hit) return showMsg('Подведите кончик инструмента к ткани.', 'warn');
  if (beginAction(tool, hit, tip) === 'drag') h.dragging = true;
}
function onSqueeze(h, down) {
  // squeeze near the tray picks up an instrument (right hand) — makes it the current tool
  if (!down || h.handedness !== 'right') return;
  const pos = new THREE.Vector3().setFromMatrixPosition(h.grip.matrixWorld);
  let best = null, bd = 0.15;
  for (const ins of instruments) { if (ins === h.held) continue; const d = ins.getWorldPosition(_v).distanceTo(pos); if (d < bd) { bd = d; best = ins; } }
  if (best) setTool(best.userData.tool);
}
renderer.xr.addEventListener('sessionstart', () => { initAudio(); parkDeskInstrument(); setTimeout(equipVR, 300); });
renderer.xr.addEventListener('sessionend', () => { for (const h of Object.values(hands)) holdIn(h, null); });
function vrTick(dt) {
  if ((hands.right && !hands.right.held) || (hands.left && !hands.left.held && leftGrasper)) equipVR();
  for (const h of Object.values(hands)) {
    if (!h.held) continue;
    if (lapOn()) {   // handle = controller; the shaft passes through the trocar (fulcrum: the tip moves opposite to the hand)
      const handle = new THREE.Vector3().setFromMatrixPosition(h.grip.matrixWorld);
      const port = toWorldPort(h.handedness === 'left' ? 'left' : 'right');
      const fwd = port.clone().sub(handle).normalize();
      h.held.position.copy(handle); h.held.lookAt(handle.clone().sub(fwd)); h.held.updateMatrixWorld(true);
      h.inside = tipOf(h.held).distanceTo(handle) > handle.distanceTo(port);
      if (h.inside && !h.dragging) h.blocked = settleInstrument(h.held, null, port);     // the tip stops on the organ in the way
    } else if (h.held.parent === h.grip && h.held.userData.gripPose) {      // open abdomen: hand-held, same rule
      h.held.position.copy(h.held.userData.gripPose.p); h.held.quaternion.copy(h.held.userData.gripPose.q); h.held.updateMatrixWorld(true);
      if (!h.dragging) h.blocked = settleInstrument(h.held, null, null);
    }
    if (h.dragging) dragUpdate(tipOf(h.held));
    if (h.burning) { const { hit, tip } = tipHit(h.held); hookTick(hit, toLocal(hit ? hit.point : tip), dt, h.handedness); }
  }
}
const hudButtons = [];
function hudButton(x, y, w, hh, text, active, fn) {
  const c = hudCtx;
  c.fillStyle = active ? '#2b6cb0' : '#252c36'; c.strokeStyle = '#4a5563'; c.lineWidth = 3;
  c.beginPath(); c.roundRect(x, y, w, hh, 14); c.fill(); c.stroke();
  c.fillStyle = '#fff'; c.font = 'bold 28px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(text, x + w / 2, y + hh / 2); hudButtons.push({ x, y, w, h: hh, fn });
}
function wrap(text, x, y, maxW, lh, maxLines = 3) {
  const words = String(text).split(' '); let line = '', n = 0;
  for (const w of words) {
    const t = line + w + ' ';
    if (hudCtx.measureText(t).width > maxW && line) { hudCtx.fillText(line, x, y + n * lh); line = w + ' '; if (++n >= maxLines) return; } else line = t;
  }
  hudCtx.fillText(line, x, y + n * lh);
}
function drawHUD() {
  const c = hudCtx; hudButtons.length = 0;
  c.clearRect(0, 0, 1024, 1024);
  c.fillStyle = 'rgba(14,18,24,0.92)'; c.beginPath(); c.roundRect(0, 0, 1024, 1024, 30); c.fill();
  c.fillStyle = '#9aa4b1'; c.font = 'bold 30px sans-serif'; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  c.fillText('ЛХЭ · инструмент:', 30, 45);
  TOOLS.forEach((t, i) => hudButton(20 + i * 165, 60, 157, 70, t.name.length > 9 ? t.name.slice(0, 8) + '.' : t.name, state.tool === t.id, () => setTool(t.id)));
  hudButton(20, 140, 240, 66, 'Рентген', state.xray, toggleXray);
  hudButton(270, 140, 240, 66, 'Масштаб ×3', state.big, toggleScale);
  hudButton(520, 140, 240, 66, 'Лапароскопия', state.lap, toggleLap);
  hudButton(770, 140, 234, 66, 'Стенка', state.wall, toggleWall);
  const vName = scenario.variant >= 0 ? meta.variants[scenario.variant].id : 'Норма';
  const pName = scenario.pathology >= 0 ? meta.pathology[scenario.pathology].id : 'Норма';
  hudButton(20, 216, 400, 66, 'Анатомия ▶ ' + vName, scenario.variant >= 0, () => cycleScenario('variant'));
  hudButton(430, 216, 360, 66, 'Патология ▶ ' + pName, scenario.pathology >= 0, () => cycleScenario('pathology'));
  hudButton(800, 216, 204, 66, 'Сброс', false, () => { resetProcedure(); reindex(); renderUI(); });
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  c.fillStyle = '#9aa4b1'; c.font = 'bold 30px sans-serif'; c.fillText('CVS', 30, 330);
  const cv = cvsCriteria();
  const st = hasCalotLayer() ? phaseStats() : null;
  const pc = (p) => (p && p.tot ? ` (${Math.round(p.rem / p.tot * 100)}%)` : '');
  const rq = cvsRequired(), nm = ['Переднее окно Кало' + pc(st?.anterior), 'Заднее окно / нижняя треть ЖП' + pc(st?.posterior), `Структуры в ЖП (${rq.filter(n => state.identified.has(n)).length}/${rq.length})`];
  nm.forEach((n, i) => { c.fillStyle = cv[i] ? '#4cc38a' : '#e8eaed'; c.font = '30px sans-serif'; c.fillText((cv[i] ? '☑ ' : '☐ ') + n, 40, 372 + i * 40); });
  c.fillStyle = '#9aa4b1'; c.font = 'bold 30px sans-serif'; c.fillText(`Этапы · баллы: ${state.score} · кровопотеря: ${Math.round(surgery.bloodLoss)} мл`, 30, 515);
  STEPS.forEach((s, i) => { c.fillStyle = stepDone[s.id] ? '#4cc38a' : '#c8ced6'; c.font = '24px sans-serif'; c.fillText((stepDone[s.id] ? '✓ ' : (i + 1) + '. ') + s.label, 40, 550 + i * 30); });
  c.fillStyle = vrMessage.startsWith('⚠') ? '#ff6b6b' : '#fbd38d'; c.font = '28px sans-serif';
  wrap(vrMessage, 30, 870, 960, 34, 4);
  hudTex.needsUpdate = true;
}
function hudClick(uv) {
  const x = uv.x * 1024, y = (1 - uv.y) * 1024;
  const b = hudButtons.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  if (b) b.fn();
}
let vrLabelSprite = null;
function showVRLabel(text, p) {
  if (vrLabelSprite) { scene.remove(vrLabelSprite); vrLabelSprite.material.map.dispose(); }
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 128; const x = cv.getContext('2d');
  x.fillStyle = 'rgba(0,0,0,0.75)'; x.beginPath(); x.roundRect(0, 0, 1024, 128, 30); x.fill();
  x.fillStyle = '#fff'; x.font = 'bold 56px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 512, 64);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  vrLabelSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, toneMapped: false }));
  vrLabelSprite.scale.set(0.24, 0.03, 1); vrLabelSprite.position.copy(p).add(new THREE.Vector3(0, 0.05, 0)); vrLabelSprite.renderOrder = 999;
  scene.add(vrLabelSprite); vrLabel = performance.now();
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
let frame = 0;
const prevButtons = {};
function pollGamepads(dt) {
  const session = renderer.xr.getSession(); if (!session) return;
  for (const src of session.inputSources) {
    const gp = src.gamepad; if (!gp) continue;
    // left X (button 4) → anatomy variant, left Y (button 5) → pathology
    const pb = prevButtons[src.handedness] || [];
    gp.buttons.forEach((b, i) => {
      if (b.pressed && !pb[i] && src.handedness === 'left') { if (i === 4) cycleScenario('variant'); if (i === 5) cycleScenario('pathology'); }
      if (b.pressed && !pb[i] && src.handedness === 'right' && (i === 4 || i === 5)) {
        const t = TOOLS.findIndex(x => x.id === state.tool);
        setTool(TOOLS[(t + (i === 4 ? 1 : TOOLS.length - 1)) % TOOLS.length].id);
      }
    });
    prevButtons[src.handedness] = gp.buttons.map(b => b.pressed);
    if (gp.axes.length < 4) continue;
    const ax = Math.abs(gp.axes[2]) > 0.15 ? gp.axes[2] : 0, ay = Math.abs(gp.axes[3]) > 0.15 ? gp.axes[3] : 0;
    if (!ax && !ay) continue;
    if (src.handedness === 'left') moveScope(-ay * 0.05 * dt, 0, 0, ax * 1.2 * dt);
    else moveScope(0, -ax * 0.8 * dt, -ay * 0.6 * dt, 0);
  }
}
// ---- biological tissue shading (tissue.js): presets by structure, shader patch re-applied to cloned materials
let tissueMeshes = [];
function tissueTick() {
  if (frame % 60 === 1) {
    tissueMeshes = [];
    scene.traverse(o => {
      if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
      const m = o.material;
      if (!m.userData.tissueChecked) {
        m.userData.tissueChecked = true;
        const k = tissueFor(o.userData.struct || o.name);
        if (k && !(m.transparent && m.opacity < 0.6)) setTissue(m, k);
      }
      if (m.userData.tissue) tissueMeshes.push(o);
    });
  }
  for (const o of tissueMeshes) {
    if (o.userData.tisScale === undefined) { const w = o.getWorldScale(new THREE.Vector3()), a = anatomy.getWorldScale(new THREE.Vector3()); o.userData.tisScale = (w.x + w.y + w.z) / (a.x + a.y + a.z); }
    ensureTissue(o.material, o.userData.tisScale);
  }
}
function scopeLighting(on) {
  // inside the abdomen the only light is the one in the scope; the OR lamps do not reach it
  const inside = on && state.wall;
  hemi.visible = sun.visible = lamp.visible = !inside;
  scene.environment = inside ? cavityEnv : roomEnv;
  scene.environmentIntensity = inside ? 0.5 : 0.3;
  scopeLight.intensity = (inside ? LAP.light : 0.015) * anatomy.scale.x * anatomy.scale.x;
  scopeLight.angle = inside ? 62 * DEG : 50 * DEG;
}
function render() {
  const rawDt = clock.getDelta(), dt = Math.min(rawDt, 0.05);
  frameDt = Math.min(rawDt, 0.1);
  frame++;
  if (mixer && !rig.drag) mixer.update(dt);
  for (const ins of instruments) ins.userData.mixer?.update(dt);
  if (state.scopeView && !renderer.xr.isPresenting) {
    const a = 0.05 * dt;
    moveScope((keys.has('KeyW') ? a : 0) - (keys.has('KeyS') ? a : 0),
      ((keys.has('KeyA') ? 1 : 0) - (keys.has('KeyD') ? 1 : 0)) * 0.8 * dt,
      ((keys.has('KeyR') ? 1 : 0) - (keys.has('KeyF') ? 1 : 0)) * 0.6 * dt,
      ((keys.has('KeyQ') ? 1 : 0) - (keys.has('KeyE') ? 1 : 0)) * 1.2 * dt);
  }
  pollGamepads(dt);
  leftGrasper?.userData.mixer?.update(dt);
  burningNow = false;
  if (renderer.xr.isPresenting) vrTick(dt); else deskTick(dt);
  setBuzz(burningNow);
  surgery.update(dt, gbFree());
  if (frame % 30 === 0 && (surgery.activeSources().length || burningNow)) renderUI();
  updateScope();
  if (scope.userData.shaft) scope.userData.shaft.visible = renderer.xr.isPresenting;
  { const loose = flexTubes.length ? dissectPct() : 0; for (const f of flexTubes) f.update(dt, loose); }
  if (liverSoft) liverSoft.update(dt, liverTips());
  updateCutPlanes();
  tissueTick();
  for (const s of structures.values()) for (const m of s.meshes) if (m.userData.fade > 0) {
    m.userData.fade -= dt * 3; m.material.transparent = true; m.material.opacity = Math.max(0, m.userData.fade);
    if (m.userData.fade <= 0) m.visible = false;
  }
  if (vrLabelSprite && performance.now() - vrLabel > 3500) { scene.remove(vrLabelSprite); vrLabelSprite = null; }
  if (flashRed > 0) { flashRed -= dt; scene.background.setRGB(0.1 + 0.5 * Math.max(flashRed, 0), 0.125, 0.16); }
  if (orbit.enabled && !renderer.xr.isPresenting) orbit.update();
  for (const h of Object.values(hands)) {
    if (h.handedness !== 'right') { h.line.visible = false; continue; }
    raycaster.ray.copy(ctrlRay(h));
    const hh = raycaster.intersectObject(hudPanel, false)[0];   // laser only for the wrist menu
    h.line.visible = !!hh; if (hh) h.line.scale.z = hh.distance;
  }
  if (renderer.xr.isPresenting || (frame % 2 === 0 && !state.scopeView)) {
    const xrOn = renderer.xr.enabled; renderer.xr.enabled = false;
    const old = renderer.getRenderTarget();
    monitor.visible = false; hudPanel.visible = false;
    scopeCam.aspect = 4 / 3; scopeCam.updateProjectionMatrix();
    scopeLighting(true);
    renderer.setRenderTarget(scopeRT); renderer.render(scene, scopeCam);
    scopeLighting(false);
    renderer.setRenderTarget(old); renderer.xr.enabled = xrOn;
    hudPanel.visible = true;
  }
  monitor.visible = renderer.xr.isPresenting || !state.scopeView;
  if (!renderer.xr.isPresenting && state.scopeView) {
    scopeCam.aspect = innerWidth / innerHeight; scopeCam.updateProjectionMatrix();
    scopeLighting(true);
    if (lens.enabled) lens.render(renderer, scene, scopeCam); else renderer.render(scene, scopeCam);
    scopeLighting(false);
  } else renderer.render(scene, camera);
  scopeMask.style.display = (!renderer.xr.isPresenting && state.scopeView && !lens.enabled) ? 'block' : 'none';
  if (labelWorld && !renderer.xr.isPresenting) {
    const p = labelWorld.clone().project(state.scopeView ? scopeCam : camera);
    labelEl.style.left = ((p.x + 1) / 2 * innerWidth + 12) + 'px'; labelEl.style.top = ((1 - p.y) / 2 * innerHeight - 12) + 'px';
  }
}
renderer.setAnimationLoop(render);
drawHUD();
loadAll().catch(e => { console.error(e); document.getElementById('loading').textContent = 'Ошибка загрузки модели: ' + e.message; });

// exposed for automated tests
window.__trainer = { toggleLap, LAP, lapOn, hands, THREE, resetScope, scopePose, state, structures, stepDone, scenario, meta, rig, act, setTool, toggleXray, toggleScale, toggleScopeView, toggleWall, toggleOptic, lens, scopeCam_: () => scopeCam,
  flexTubes: () => flexTubes, toggleExam, cvsRequired, liverSoft: () => liverSoft, liverTips, setScenario, cycleScenario, startRetract, updateRetract, endRetract, anatomy, camera, firstHit, scopeCam, cvsCriteria, phaseStats, pickables,
  surgery, gbFree, hookTick, dragStart, dragUpdate, dragEnd, updateProgress, resetProcedure, reindex, instruments, raycaster,
  tipHit, tipOf, holdIn, poseInstrument, onTrigger, vrTick, hands, applyRig, resetRig, shaftBlock, obstacles, settleInstrument, deskInstrument: () => deskInst, deskBlock: () => deskBlock, toWorldPort };

// automated self-test: index.html?selftest=normal|exam|v07  (see test/proc_test.js, test/headless_test.py)
{ const m = /[?&]selftest=(\w+)/.exec(location.search); if (m) import('./test/proc_test.js').then(t => t.run(m[1])); }
