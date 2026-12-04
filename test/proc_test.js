// Automated full-procedure test, run inside the page: index.html?selftest=<case>
//   normal — training mode, normal anatomy: whole operation, expects 100 points and every step done
//   exam   — exam mode: manual CVS ticks must not count; then the whole operation, expects 100
//   v07    — variant 07 (double cystic artery): CVS needs 3 structures; the second artery must be clipped and cut
// The result is written as JSON into <pre id="selftest"> (read by test/headless_test.py) and to the console.
const wait = (ms) => new Promise(r => setTimeout(r, ms));
// knots tighten per rendered frame; headless runs draw no frames, so advance that simulation deterministically
const tick = (sim, seconds, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) sim.update(dt); };

// wait for real readiness (no fixed timeout: in headless runs timers advance in virtual time faster than loading)
async function ready(T) {
  const ok = () => T.rig?.bones?.GB_Fundus && T.flexTubes().length && T.surgery.bed?.length && T.phaseStats().anterior.tot > 0 &&
    [...T.structures.keys()].some(n => /^Fascia_Umbilical/.test(n));
  while (!ok()) await wait(250);
  await wait(300);
}

export async function run(which) {
  const out = { case: which, checks: [], ok: true };
  const check = (name, cond, info = '') => { out.checks.push({ name, ok: !!cond, info: String(info) }); if (!cond) out.ok = false; };
  try {
    while (!window.__trainer) await wait(100);
    const T = window.__trainer, THREE = T.THREE, A = T.anatomy, S = T.surgery;
    await ready(T);
    if (which === 'v07') {
      const idx = T.meta.variants.findIndex(v => /^0?7\b|double/i.test(v.id + ' ' + (v.path || '')));
      check('variant 07 exists', idx >= 0, idx);
      await T.setScenario('variant', idx); await wait(500); await ready(T);
      check('CVS needs 3 structures', T.cvsRequired().length === 3, T.cvsRequired().join(','));
    }
    if (which === 'exam') {
      T.toggleExam(); await wait(100);
      check('exam mode on', T.state.exam);
      T.state.cvsManual = [true, true, true]; T.updateProgress();
      check('manual ticks ignored in exam', !T.cvsCriteria().some(Boolean), JSON.stringify(T.cvsCriteria()));
      T.state.cvsManual = [false, false, false];
      T.toggleXray(); check('x-ray blocked in exam', !T.state.xray);
    }
    const St = T.structures;
    const meshOf = (n) => St.get(n)?.meshes.find(m => !m.userData.excluded && !m.userData.twin);
    const wc = (o) => new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
    const burn = (o) => { const p = wc(o); for (let i = 0; i < 60 && !o.userData.removed; i++) T.hookTick({ object: o, point: p }, A.worldToLocal(p.clone()), 0.25, 'right'); return o.userData.removed; };
    // traction: fundus cranially, Hartmann laterally
    const k = A.scale.x;
    const f = T.rig.bones.GB_Fundus.getWorldPosition(new THREE.Vector3());
    T.startRetract({ point: f }, f.clone()); T.updateRetract(f.clone().add(new THREE.Vector3(0, 0.02 * k, -0.025 * k))); T.endRetract();
    const h = T.rig.bones.GB_Neck.getWorldPosition(new THREE.Vector3());
    T.startRetract({ point: h }, h.clone()); T.updateRetract(h.clone().add(new THREE.Vector3(-0.02 * k, 0, 0.015 * k))); T.endRetract();
    // dissection of Calot's triangle
    const chunks = []; A.traverse(o => { if (o.isMesh && o.userData.dissectable && !o.userData.bed && !o.userData.excluded) chunks.push(o); });
    let removed = 0;
    for (const o of chunks) { T.hookTick(null, new THREE.Vector3(9, 9, 9), 0.01, 'right'); if (burn(o)) removed++; await wait(5); }
    await wait(800);
    check('Calot dissected', removed === chunks.length, `${removed}/${chunks.length}`);
    const cv12 = T.cvsCriteria(); check('CVS 1–2 from actions', cv12[0] && cv12[1], JSON.stringify(cv12));
    // identification of the structures entering the gallbladder
    const req = T.cvsRequired();
    if (which === 'v07') {                 // only duct + main artery identified: criterion 3 must still fail
      for (const n of ['Duct_Cystic', 'Artery_Cystic']) { const m = meshOf(n); T.act('select', { object: m, point: wc(m) }); }
      check('2 of 3 is not CVS', !T.cvsCriteria()[2]);
    }
    for (const n of req) { const m = meshOf(n); if (m) T.act('select', { object: m, point: wc(m) }); }
    check('CVS achieved', T.cvsCriteria().every(Boolean), JSON.stringify(T.cvsCriteria()));
    // clip ×3 and cut every structure that enters the gallbladder
    const along = (n, fr) => {
      const m = meshOf(n), F = T.flexTubes().find(x => x.mesh === m);
      if (F) return fr.map(q => A.localToWorld(F.x[Math.round(q * (F.N - 1))].clone()));
      const P = St.get(n).local, c = new THREE.Vector3(), v = new THREE.Vector3();
      for (let i = 0; i < P.length; i += 3) c.add(v.set(P[i], P[i + 1], P[i + 2])); c.divideScalar(P.length / 3);
      let ax = new THREE.Vector3(1, 0.2, 0.1).normalize();
      for (let it = 0; it < 10; it++) { const nx = new THREE.Vector3(); for (let i = 0; i < P.length; i += 3) { const d = v.set(P[i], P[i + 1], P[i + 2]).sub(c); nx.addScaledVector(d, d.dot(ax)); } ax = nx.normalize(); }
      let mn = 1e9, mx = -1e9; for (let i = 0; i < P.length; i += 3) { const t = v.set(P[i], P[i + 1], P[i + 2]).sub(c).dot(ax); mn = Math.min(mn, t); mx = Math.max(mx, t); }
      return fr.map(q => A.localToWorld(c.clone().addScaledVector(ax, mn + (mx - mn) * q)));
    };
    for (const n of req) {
      const m = meshOf(n), pts = along(n, [0.2, 0.32, 0.8, 0.6]);
      for (const p of pts.slice(0, 3)) T.act('clip', { object: m, point: p });
      if (which === 'v07' && n === 'Artery_Cystic_Second') check('artery step open until 2nd artery cut', !T.stepDone.cutArt);
      T.act('cut', { object: m, point: pts[3] });
    }
    check('clip/cut steps', T.stepDone.clipDuct && T.stepDone.clipArt && T.stepDone.cutDuct && T.stepDone.cutArt, JSON.stringify(T.stepDone));
    // gallbladder bed, extraction, fascia closure
    let bedN = 0; for (const a of S.bed) if (burn(a.mesh)) bedN++;
    await wait(500);
    const c = S.gbCenter(new THREE.Vector3()); S.startExtract(c.clone()); S.updateExtract(c.clone().add(S.bag.position.clone().sub(c))); const ex = S.endExtract();
    await wait(500);
    check('bed separated', bedN === S.bed.length, `${bedN}/${S.bed.length}`);
    check('extracted', ex);
    check('flex chains finite', !T.flexTubes().some(x => x.x.some(p => !isFinite(p.x + p.y + p.z))));
    let fas = null; for (const [kk, s] of St) if (/^Fascia_Umbilical/.test(kk)) fas = s.meshes[0];
    for (const x of [-0.012, -0.006, 0, 0.006, 0.012]) {
      for (const side of [-1, 1]) { const g = S.wound.gapAt(x); T.act('needle', { object: fas, point: S.wound.group.localToWorld(new THREE.Vector3(x, 0, side * (g + 0.003))) }); }
      tick(S.wound, 1.0); await wait(50);
    }
    tick(S.wound, 1.0);
    T.updateProgress();
    check('all steps done', Object.values(T.stepDone).every(Boolean), JSON.stringify(T.stepDone));
    check('finished', T.state.finished);
    check('score 100', T.state.score === 100, `${T.state.score} ${JSON.stringify(T.state.log)}`);
  } catch (e) { out.ok = false; out.error = String(e?.stack || e); }
  const pre = document.createElement('pre'); pre.id = 'selftest'; pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
  console.log('SELFTEST', JSON.stringify(out));
  return out;
}
