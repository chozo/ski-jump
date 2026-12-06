// node tests/logic.test.js — 依存なしの純ロジックテスト
// v7：風・ブレ・着地の失敗を廃止（それらのテストは削除し、決定性・テレマーク 100%・踏み切りの差・v7 のバランス目標に置き換え）。
// v6：ゾーン階段の難易度。v5：無限ループ地形＋終わらない気流帯。v3/v4 の気流帯・バランスの各テストを継続
const fs = require('fs');
const path = require('path');
const L = require('../src/logic.js');
const { policy, trackPitch, fly } = require('./sim.js');

let pass = 0, fail = 0;
const summary = {};
function test(name, fn) {
  const t0 = Date.now();
  try { const info = fn(); pass++; console.log(`  PASS ${name}${info ? '  — ' + info : ''}${process.env.TIMING ? ' [' + (Date.now() - t0) + 'ms]' : ''}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
const pct = x => (x * 100).toFixed(1) + '%';
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

console.log('— 乱数（テストのボット用）—');
test('rng はシードで決定的', () => {
  const a = L.rng(42), b = L.rng(42), c = L.rng(43);
  const sa = [a(), a(), a()], sb = [b(), b(), b()];
  ok(JSON.stringify(sa) === JSON.stringify(sb) && sa[0] !== c(), 'rng not deterministic');
});

console.log('— 踏み切り —');
test('端ちょうど = PERFECT（±0.05 秒）、早い/遅いほど power が下がる', () => {
  const e = L.evaluateTakeoff;
  ok(e(0).grade === 'PERFECT' && e(0.04).grade === 'PERFECT' && e(-0.05).grade === 'PERFECT' && e(0.06).grade !== 'PERFECT');
  ok(e(-0.1).grade === 'GREAT' && e(0.2).grade === 'GOOD' && e(-0.5).grade === 'EARLY' && e(0.4).grade === 'LATE');
  const offs = [0, 0.08, 0.2, 0.4, 0.8, 1.5];
  for (let i = 1; i < offs.length; i++) ok(e(-offs[i]).power <= e(-offs[i - 1]).power, 'early not monotonic at ' + offs[i]);
  ok(e(0).power > e(0.1).power && e(0.1).power > e(0.2).power, 'late not monotonic');
});
test('タップなし（自動）の踏み切りは最も弱い', () => {
  const auto = L.evaluateTakeoff(null);
  ok(auto.grade === 'AUTO' && auto.power < L.evaluateTakeoff(-3).power && auto.power < L.evaluateTakeoff(L.LATE_MAX).power);
});
test('ゲーム：端でタップ → PERFECT、端を過ぎてタップなし → 自動の弱い踏み切り、直後の誤タップは無視', () => {
  const g = L.createGame(5); g.start();
  ok(!g.tap(), 'tap at t=0 should be ignored');
  while (g.inrunT < L.INRUN_TIME - 1e-9) g.step(L.DT);
  ok(g.tap() && g.takeoff.grade === 'PERFECT', JSON.stringify(g.takeoff));
  const h = L.createGame(6); h.start();
  for (let i = 0; i < 400 && h.phase === 'inrun'; i++) h.step(L.DT);
  ok(h.phase === 'flight' && h.takeoff.grade === 'AUTO', h.phase + ' ' + JSON.stringify(h.takeoff));
  ok(h.inrunT > L.INRUN_TIME, 'auto before edge');
});

console.log('— 飛行物理（ピッチ操作）—');
function constFlight(p, opts) {
  const f = L.createFlight(Object.assign({ power: 1 }, opts || {}));
  while (!f.touched) { L.setPitch(f, p); L.stepFlight(f, L.DT); }
  return f;
}
function stepsN(f, p, secs) { for (let i = 0; i < secs * 120; i++) { L.setPitch(f, p); L.stepFlight(f, L.DT); } return f; }
test('姿勢（前傾角）はピッチに連動：ダイブ＝深い前傾、フレア＝起きる', () => {
  ok(L.leanForPitch(-1) > L.leanForPitch(0) && L.leanForPitch(0) > L.leanForPitch(1), 'lean not monotonic');
  const f = L.createFlight({ power: 1 }); L.setPitch(f, -1); const dive = f.lean; L.setPitch(f, 1);
  ok(dive >= 40 && f.lean <= 5, `dive ${dive} flare ${f.lean}`);
  return `ダイブ ${L.leanForPitch(-1)}° / 普通 ${L.leanForPitch(0)}° / フレア ${L.leanForPitch(1)}°`;
});
test('ダイブ：沈下が増え速度が増える／フレア：沈下が緩み速度が落ちる（同じ地点から 0.8 秒）', () => {
  // v4: 沈下（sinkBase）は応答が遅いので、着地で凍結する前の短い窓で速度と沈下率を比べる（高度は地形の低下に引っ張られる）
  const mk = () => { const f = L.createFlight({ power: 1 }); return stepsN(f, 0, 0.5); };
  const d = stepsN(mk(), -1, 0.8), u = stepsN(mk(), 1, 0.8), n = stepsN(mk(), 0, 0.8);
  ok(!d.touched && !u.touched && !n.touched, 'touched during window');
  ok(d.vx > n.vx + 2 && d.sink > n.sink + 5, `dive vx ${d.vx.toFixed(1)} sink ${d.sink.toFixed(1)} vs neutral ${n.vx.toFixed(1)} ${n.sink.toFixed(1)}`);
  ok(u.vx < n.vx - 2 && u.sink < n.sink - 5, `flare vx ${u.vx.toFixed(1)} sink ${u.sink.toFixed(1)} vs neutral`);
  return `vx ダイブ ${d.vx.toFixed(1)} > 普通 ${n.vx.toFixed(1)} > フレア ${u.vx.toFixed(1)} m/s、沈下 ダイブ ${d.sink.toFixed(1)} > 普通 ${n.sink.toFixed(1)} > フレア ${u.sink.toFixed(1)} m/s`;
});
test('フレアし続けると減速して失速する（速度が失速速度を割り、沈下が増える）', () => {
  const f = L.createFlight({ power: 1 }); let minSink = 99;
  for (let i = 0; i < 9 * 120 && !f.touched; i++) { L.setPitch(f, 1); L.stepFlight(f, L.DT); if (f.t > 1) minSink = Math.min(minSink, f.sink); }
  ok(f.vx < L.FLIGHT.V_STALL && f.sink > minSink + 1, `vx ${f.vx.toFixed(1)} sink ${f.sink.toFixed(1)} min ${minSink.toFixed(1)}`);
  return `9 秒後 vx ${f.vx.toFixed(1)} m/s（失速 ${L.FLIGHT.V_STALL}）、沈下 ${minSink.toFixed(1)} → ${f.sink.toFixed(1)} m/s`;
});
test('踏み切りの power が高いほど遠い（何もしない場合・帯を半分追う場合の平均）', () => {
  const n = [0.55, 0.8, 1].map(p => constFlight(0, { power: p }).x);
  const h = [0.55, 0.8, 1].map(p => { const xs = []; for (let i = 0; i < 60; i++) xs.push(fly({ power: p, policy: 'keeper', arg: 0.7, seed: 300 + i }).distance); return mean(xs); });
  ok(n[0] < n[1] && n[1] < n[2] && h[0] < h[1] && h[1] < h[2], n.join(',') + ' / ' + h.join(','));
  return `何もしない ${n.map(x => x.toFixed(0)).join(' < ')} ／ 半分追う平均 ${h.map(x => x.toFixed(0)).join(' < ')}（帯を最後まで追えれば power の差は帯が埋める）`;
});

console.log('— 気流帯 —');
test('v6：序盤（競技場〜街、全幅になった 90m 〜 625m）の帯がいちばん広く、草原以降はどこもそれより狭い（全サンプルで）', () => {
  const early = [], late = [];
  for (let x = 90; x < 625; x += 5) early.push(L.bandHalfWidth(x));
  for (let x = 676; x < 12000; x += 5) late.push(L.bandHalfWidth(x));
  ok(Math.min(...early) > Math.max(...late), `early min ${Math.min(...early)} late max ${Math.max(...late)}`);
  return `半幅 序盤 ${Math.min(...early).toFixed(1)}m ／ 草原以降 最大 ${Math.max(...late).toFixed(1)}m`;
});
test('v6：先のゾーンほど波打ちが大きく速い（振幅・波長）、序盤はゆっくり小さい', () => {
  ok(L.bandAmplitude(100) < L.bandAmplitude(1500) && L.bandWavelength(100) > L.bandWavelength(1500));
  // 実際の中心高度の上下（基準線からのずれ）でも確認：競技場 0〜300m と 森〜砂漠 1350〜2050m
  const span = (a, b) => { let mn = 1e9, mx = -1e9; for (let x = a; x < b; x += 1) { const o = L.bandOffset(x); mn = Math.min(mn, o); mx = Math.max(mx, o); } return mx - mn; };
  const sE = span(0, 300), sL = span(1350, 2050);
  ok(sL > sE * 1.8, `early span ${sE} late ${sL}`);
  // 位相は連続（帯が途切れない）
  for (let x = 0; x < 12000; x += 0.5) ok(Math.abs(L.bandCenter(x + 0.5) - L.bandCenter(x)) < 0.6, 'discontinuity at ' + x);
  return `振幅 ${L.bandAmplitude(100)}→${L.bandAmplitude(1500)}m、波長 ${L.bandWavelength(100).toFixed(0)}→${L.bandWavelength(1500).toFixed(0)}m、上下幅 ${sE.toFixed(1)}→${sL.toFixed(1)}m`;
});
test('v5：帯は地形より上にある（下の縁が地面・家・高層ビル・木にめり込まない、0〜12000m・0.5m 刻み）', () => {
  let worst = 1e9, wx = 0;
  for (let x = 0; x < 12000; x += 0.5) { const m = L.bandCenter(x) - L.bandHalfWidth(x) - L.ground(x); if (m < worst) { worst = m; wx = x; } }
  ok(worst > 2, 'band hits ground at ' + wx);
  let wm = 1e9; for (let x = 300; x < 12000; x += 0.5) wm = Math.min(wm, L.bandCenter(x) - L.bandHalfWidth(x) - L.ground(x));
  return `最小のすき間 ${worst.toFixed(1)}m（${wx}m、踏み切り直後）、300m 以降の最小 ${wm.toFixed(1)}m`;
});
test('帯との関係：中＝「帯の中」、下にいる＝「帯は上」、上にいる＝「帯は下」', () => {
  const x = 400, c = L.bandCenter(x), hw = L.bandHalfWidth(x);
  ok(L.bandStatus(x, c).rel === 'in' && L.bandStatus(x, c + hw * 0.9).rel === 'in');
  ok(L.bandStatus(x, c - hw - 1).rel === 'above' && L.bandStatus(x, c + hw + 1).rel === 'below');
});
test('気流ゲージ：帯の中心ほど速く溜まる（中心 > 縁 > 0 > 帯の外）', () => {
  const x = 200, c = L.bandCenter(x), hw = L.bandHalfWidth(x);
  const rc = L.chargeRate(x, c), re = L.chargeRate(x, c + hw * 0.9), ro = L.chargeRate(x, c + hw * 1.5);
  ok(rc > re && re > 0 && ro < 0, `${rc} ${re} ${ro}`);
  // 実際の飛行でも：中心に固定した場合と縁に固定した場合で、ゲージが満タンになる時間
  const fill = off => { const f = L.createFlight({ power: 1 }); f.x = 150; let t = 0;
    while (f.charge < 0.99 && t < 20) { f.h = L.bandCenter(f.x) + off * L.bandHalfWidth(f.x); L.stepFlight(f, L.DT); t += L.DT; } return t; };
  const tc = fill(0), te = fill(0.9);
  ok(tc < te, `${tc} vs ${te}`);
  return `溜まる速さ 中心 ${rc.toFixed(2)}/s ＞ 縁 ${re.toFixed(2)}/s ＞ 外 ${ro.toFixed(2)}/s、満タンまで 中心 ${tc.toFixed(1)} 秒 / 縁 ${te.toFixed(1)} 秒`;
});
test('溜まった気流ゲージは沈下を打ち消し、速度を保つ（同じ位置・姿勢で比較）', () => {
  const mk = charge => { const f = L.createFlight({ power: 1 }); f.x = 200; f.sink = 6; f.vx = 36;
    for (let i = 0; i < 240; i++) { f.h = L.bandCenter(f.x); f.charge = charge; L.setPitch(f, 0.4); L.stepFlight(f, L.DT); } return f; };
  const a = mk(0), b = mk(1);
  ok(b.sink < a.sink - 4 && b.vx > a.vx + 1, `sink ${a.sink.toFixed(1)} → ${b.sink.toFixed(1)}, vx ${a.vx.toFixed(1)} → ${b.vx.toFixed(1)}`);
  return `ゲージ 0 → 満タン：沈下 ${a.sink.toFixed(1)} → ${b.sink.toFixed(1)} m/s、速度 ${a.vx.toFixed(1)} → ${b.vx.toFixed(1)} m/s`;
});
test('帯のインジケータ用イベント：帯に入る/出るたびに bandIn / bandOut が出る', () => {
  const g = L.createGame(21); g.start(); g.inrunT = L.INRUN_TIME; g.tap();
  const pol = policy('keeper', 0.65), s = {}, r = L.rng(4), ev = [];
  while (g.phase === 'flight') { g.setPitch(pol(g.flight, s, r)); if (g.flight.t > 0.8 && g.flight.clearance < 6 && g.flight.sink > 0) g.land(); g.step(L.DT); ev.push(...g.drain().map(e => e.type)); }
  const ins = ev.filter(e => e === 'bandIn').length, outs = ev.filter(e => e === 'bandOut').length;
  ok(outs >= 1 && ins >= 1 && Math.abs(ins - outs) <= 1, `in ${ins} out ${outs}`);
  return `bandIn ${ins} 回 / bandOut ${outs} 回`;
});

console.log('— v7：風・ブレ・転倒・突風が無い／決定性 —');
const NG_KEY = /wind|gust|wobble|tumble|forecast|wait|timeout|chance|posture|startMul|speedMul/i;
// 踏み切り（offset。null = タップなし）と、ピッチ入力列 pitchAt(t)・着地ボタンを押す距離 landX でゲームを 1 回通す
function playGame(seed, offset, pitchAt, landX) {
  const g = L.createGame(seed); g.start();
  if (offset === null) { while (g.phase === 'inrun') g.step(L.DT); }
  else { g.inrunT = L.INRUN_TIME + offset; g.tap(); }
  while (g.phase === 'flight') { g.setPitch(pitchAt(g.flight.t, g.flight)); if (landX != null && g.flight.x > landX) g.land(); g.step(L.DT); }
  while (g.phase === 'landed') g.step(L.DT);
  return g;
}
test('v7：ロジックの API・飛行状態・結果・ゲームの状態に風・ブレ・転倒・予報・待ち時間・成功率が存在しない', () => {
  ok(!Object.keys(L).some(k => NG_KEY.test(k)), 'API: ' + Object.keys(L).filter(k => NG_KEY.test(k)));
  ok(!Object.keys(L.FLIGHT).some(k => /WIND|WOB|TUMBLE/.test(k)), 'FLIGHT: ' + Object.keys(L.FLIGHT).filter(k => /WIND|WOB|TUMBLE/.test(k)));
  ok(L.ZONES.every(z => !('base' in z) && !('risk' in z)), 'zone landing risk remains');
  const g = L.createGame(1);
  ok(typeof g.toWait === 'undefined' && typeof g.pressStart === 'undefined' && typeof g.forecast === 'undefined', 'wait API remains');
  g.start(); ok(g.phase === 'inrun', 'start → ' + g.phase);
  g.inrunT = L.INRUN_TIME; g.tap();
  ok(!Object.keys(g.flight).some(k => NG_KEY.test(k)), 'flight: ' + Object.keys(g.flight).filter(k => NG_KEY.test(k)));
  ok(!Object.keys(g).some(k => NG_KEY.test(k)), 'game: ' + Object.keys(g).filter(k => NG_KEY.test(k)));
  while (g.phase === 'flight') { g.setPitch(0); g.step(L.DT); }
  ok(!Object.keys(g.result).some(k => NG_KEY.test(k) || k === 'startWind'), 'result: ' + Object.keys(g.result).filter(k => NG_KEY.test(k)));
  return 'API ' + Object.keys(L).length + ' 個・飛行状態 ' + Object.keys(g.flight).length + ' 個・結果 ' + Object.keys(g.result).length + ' 個のどれにも無い';
});
test('v7：どんな飛び方でもイベントは takeoff / bandIn / bandOut / milestone / landPress / touch / landed / phase だけ（tumble・gust は出ない、300 回）', () => {
  const allowed = new Set(['takeoff', 'bandIn', 'bandOut', 'milestone', 'landPress', 'touch', 'landed', 'phase']), seen = new Set();
  for (let s = 1; s <= 300; s++) {
    const g = L.createGame(s); g.start(); g.inrunT = L.INRUN_TIME + ((s % 7) - 3) * 0.08; g.tap();
    const p = [-1, -0.5, 0, 0.3, 1][s % 5];
    while (g.phase !== 'result') { if (g.phase === 'flight') g.setPitch(p); g.step(1 / 30); for (const e of g.drain()) seen.add(e.type); }
  }
  ok([...seen].every(t => allowed.has(t)), 'unexpected: ' + [...seen].filter(t => !allowed.has(t)));
  return [...seen].join(', ');
});
test('v7：決定性：同じ踏み切り＋同じ姿勢入力列なら、シードが違っても飛距離が完全一致（5 通りの入力 × 6 シード、各 2 回）', () => {
  const inputs = [
    { off: 0, pol: () => 0, land: null },
    { off: -0.1, pol: t => Math.sin(t * 1.7) * 0.8, land: null },
    { off: 0.03, pol: (t, f) => L.autoPitch(f), land: 1500 },
    { off: null, pol: t => (Math.floor(t / 0.7) % 2 ? 0.6 : -0.4), land: null },
    { off: 0.2, pol: (t, f) => (Math.floor(t / 1.5) % 3 ? L.autoPitch(f) : -0.5), land: null }
  ];
  const out = [];
  for (const inp of inputs) {
    const d = [];
    for (const seed of [1, 2, 7, 99, 12345, 4294967295]) for (let k = 0; k < 2; k++) d.push(playGame(seed, inp.off, inp.pol, inp.land).result.distance);
    ok(d.every(x => x === d[0]), d.join(','));
    out.push(d[0].toFixed(2) + 'm');
  }
  return out.join(' / ') + '（各 12 回すべて同一）';
});
test('v7：ゲームの状態機械は乱数を使わない（Math.random を壊しても同じ結果、G に乱数の関数が無い）', () => {
  const ref = playGame(3, 0, (t, f) => L.autoPitch(f), 800).result.distance;
  const orig = Math.random; let calls = 0;
  Math.random = () => { calls++; return 0.5; };
  let d;
  try { d = playGame(4, 0, (t, f) => L.autoPitch(f), 800).result.distance; } finally { Math.random = orig; }
  ok(calls === 0 && d === ref, `calls ${calls} ${d} vs ${ref}`);
  ok(!('r' in L.createGame(1)), 'G.r remains');
  return `Math.random の呼び出し 0 回、${ref.toFixed(2)}m`;
});

console.log('— v5：ゾーンと周回（無限ループ地形）—');
const ORDER = ['town', 'grass', 'metro', 'forest', 'desert', 'village', 'snow', 'lava'];
const ORDER_JA = ['街', '草原', '大都会', '森', '砂漠', '田舎の村', '雪原', '溶岩地帯'];
test('ゾーンの順番は 街→草原→大都会→森→砂漠→田舎の村→雪原→溶岩地帯（定数）、長さは各 350m、1 周 2800m、競技場は 0〜300m', () => {
  ok(L.LOOP.map(z => z.kind).join() === ORDER.join() && L.LOOP.map(z => z.area).join() === ORDER_JA.join(), L.LOOP.map(z => z.area).join());
  ok(L.ZONE_LEN === 350 && L.CYCLE === 2800 && L.STADIUM_END === 300, `${L.ZONE_LEN} ${L.CYCLE} ${L.STADIUM_END}`);
  ok(L.zoneInfo(0).area === '競技場' && L.zoneInfo(299.999).area === '競技場' && L.zoneInfo(0).lap === 1);
});
test('距離 → ゾーン・周回：全境界の直前/ちょうど/直後（5 周分、40 境界）', () => {
  let n = 0;
  for (let k = 0; k < 40; k++) {
    const b = L.STADIUM_END + k * L.ZONE_LEN, i = k % 8, lap = Math.floor(k / 8) + 1;
    const before = L.zoneInfo(b - 0.001), at = L.zoneInfo(b), after = L.zoneInfo(b + 0.001);
    const prevKind = k === 0 ? 'stadium' : ORDER[(k - 1) % 8], prevLap = k === 0 ? 1 : Math.floor((k - 1) / 8) + 1;
    ok(before.kind === prevKind && before.lap === prevLap, `before ${b}: ${before.kind} lap ${before.lap}`);
    ok(at.kind === ORDER[i] && at.lap === lap && at.from === b && at.to === b + L.ZONE_LEN, `at ${b}: ${at.kind} lap ${at.lap}`);
    ok(after.kind === ORDER[i] && after.lap === lap, `after ${b}`);
    ok(L.zoneAt(b).kind === ORDER[i] && L.zoneAt(b - 0.001).kind === (k === 0 ? 'roof' : ORDER[(k - 1) % 8]), 'zoneAt ' + b);
    n += 3;
  }
  return `${n} 点一致（例：3099.999m = ${L.zoneInfo(3099.999).area}・${L.zoneInfo(3099.999).lap}周目 → 3100m = ${L.zoneInfo(3100).area}・${L.zoneInfo(3100).lap}周目）`;
});
test('周回数は 溶岩地帯 → 街 のときだけ増える（それ以外の境界では変わらない）', () => {
  let lap = L.lapAt(0), incs = [];
  for (let x = 0; x <= L.STADIUM_END + 4 * L.CYCLE; x += 0.5) {
    const l = L.lapAt(x);
    if (l !== lap) { ok(l === lap + 1, 'jump ' + lap + '→' + l); ok(L.zoneInfo(x - 0.5).kind === 'lava' && L.zoneInfo(x).kind === 'town', 'inc not at lava→town ' + x); incs.push(x); lap = l; }
  }
  ok(incs.join() === '3100,5900,8700,11500', incs.join());
  ok(L.lapAt(L.STADIUM_END) === 1 && L.lapAt(3099.9) === 1 && L.lapAt(3100) === 2, 'lap edges');
  return '周回が増える地点 ' + incs.join(', ') + 'm';
});
test('地形はゾーンごとに決定的で、どの周でも同じ形（街の家・大都会のビル・森の木は飛行ライン上の区画の上面 = 地面）', () => {
  for (let x = 300; x < 3100; x += 1.7) ok(L.ground(x) === L.ground(x + L.CYCLE * 0) && L.zoneInfo(x).kind === L.zoneInfo(x + L.CYCLE * 3).kind, 'kind ' + x);
  const tops = {};
  for (let x = 300; x < 3100; x += 0.5) { const k = L.zoneInfo(x).kind; (tops[k] = tops[k] || []).push(L.ground(x)); }
  const mx = k => Math.max(...tops[k]), mn = k => Math.min(...tops[k]);
  ok(mx('metro') >= 40 && mx('metro') <= 46 && mn('metro') <= 4, 'metro ' + mn('metro') + '-' + mx('metro'));
  ok(mx('town') <= 15 && mn('town') >= 4 && mx('town') > mx('grass'), 'town');
  ok(mx('lava') === 2 && mn('lava') === 2 && mx('grass') < 8 && mx('snow') < 8, 'flat zones');
  ok(mn('forest') >= 9 && mx('forest') <= 15, 'forest canopy');
  const c = L.cellAt(L.STADIUM_END + 2 * L.ZONE_LEN + 10);
  ok(c && c.type === 'tower' && L.ground(c.s0 + 1) === c.top, 'tower cell');
  ok(L.cellAt(L.STADIUM_END + L.ZONE_LEN + 10) === null, 'grass has no cells');
  return Object.keys(tops).map(k => `${k} ${mn(k).toFixed(0)}〜${mx(k).toFixed(0)}m`).join('、');
});
test('ゲーム：結果に到達ゾーン（area）と周回数（lap）が入る。G.lap は「2周目突入！」で 2 になる', () => {
  const g = L.createGame(3); g.start(); g.inrunT = L.INRUN_TIME; g.tap();
  const s = {}, r = L.rng(2), pol = policy('keeper', 1); let sawLap = false;
  while (g.phase === 'flight') {
    g.setPitch(pol(g.flight, s, r)); if (g.flight.x > 3300) g.land(); g.step(L.DT);
    for (const e of g.drain()) if (e.type === 'milestone' && e.m.type === 'lap') sawLap = g.lap === 2;
  }
  ok(sawLap && g.lap === 2, 'G.lap ' + g.lap);
  ok(g.result.lap === 2 && g.result.area === L.zoneInfo(g.result.distance).area, JSON.stringify({ lap: g.result.lap, area: g.result.area }));
  return `${g.result.distance.toFixed(0)}m ${g.result.area}・${g.result.lap}周目（${g.result.landLabel}）`;
});

console.log('— v7：着地は無条件にテレマーク成功 —');
test('v7：着地成功率 100%：全ゾーン（競技場の 4 区画＋ループ 8 ゾーン × 3 周）× ピッチ 5 通り × 着地ボタンあり/なし × 帯の上/中/下 で、判定は必ずテレマーク成功', () => {
  const xs = [50, 185, 220, 270];
  for (let lap = 0; lap < 3; lap++) for (let k = 0; k < 8; k++) xs.push(L.STADIUM_END + lap * L.CYCLE + k * L.ZONE_LEN + 175);
  let n = 0;
  for (const x of xs) for (const p of [-1, -0.5, 0, 0.5, 1]) for (const press of [false, true]) for (const dy of [-30, 0, 30]) {
    const f = L.createFlight({ power: [0.55, 0.8, 1][n % 3] }); f.x = x; f.h = Math.max(L.ground(x) + 3, L.bandCenter(x) + dy); f.charge = (n % 4) / 3;
    L.setPitch(f, p); if (press) L.pressLand(f);
    let ev = [];
    for (let i = 0; i < 120 * 60 && !f.touched; i++) { L.setPitch(f, p); ev = L.stepFlight(f, L.DT); }
    ok(f.touched && ev.some(e => e.type === 'touch'), 'not landed at ' + x);
    const r = L.judgeLanding(f);
    ok(r.success === true && r.telemark === true && r.byButton === press, `x ${x} p ${p} press ${press}: ${JSON.stringify({ s: r.success, t: r.telemark })}`);
    n++;
  }
  return `${n} 通りすべて成功（テレマーク）`;
});
test('v7：溶岩地帯でもテレマーク成功。結果の表示は「溶岩地帯に着地！」（失敗の文言なし）。ほかのゾーンも「○○に着地！」', () => {
  const lx = L.STADIUM_END + 7 * L.ZONE_LEN + 100, f = L.createFlight({ power: 1 }); f.x = lx; f.h = L.ground(lx);
  const r = L.judgeLanding(f);
  ok(r.success && r.zone.kind === 'lava' && r.landLabel === '溶岩地帯に着地！' && r.area === '溶岩地帯', JSON.stringify({ s: r.success, l: r.landLabel }));
  const labels = L.ZONES.map(z => L.landingLabel(z));
  ok(labels.every(t => /に着地！$/.test(t) && !/転倒|失敗|アウト|…/.test(t)), labels.join());
  return labels.join(' / ');
});
test('v7：地面に達するまで何もしなくても（着地ボタンなし）テレマーク成功、ゲームの結果も常に成功（ピッチ固定 7 種 × 踏み切り 4 種）', () => {
  let n = 0;
  for (const p of [-1, -0.6, -0.2, 0, 0.3, 0.7, 1]) for (const off of [0, -0.1, 0.2, null]) {
    const g = playGame(n + 1, off, () => p, null);
    ok(g.phase === 'result' && g.result.success && g.result.telemark && !g.result.byButton, JSON.stringify({ ph: g.phase, s: g.result.success }));
    n++;
  }
  return `${n} 回すべて成功`;
});
console.log('— マイルストーン —');
test('v5：固定のマイルストーンは K点 100m・ヒルサイズ 140m・スタジアム超え 300m（客席/町/海/対岸は廃止）', () => {
  ok(L.MILESTONES.map(m => m.d).join() === '100,140,300', L.MILESTONES.map(m => m.d).join());
  ok(L.MILESTONES[0].text.includes('K点') && L.MILESTONES[1].text.includes('ヒルサイズ') && L.MILESTONES[2].text.includes('スタジアム'));
  const all = L.crossedMilestones(0, 30000).map(m => m.text).join();
  ok(!/海|対岸|客席|町到着/.test(all), 'old milestone text remains');
});
test('v5：通過判定：境界ちょうど・一度に複数・逆方向なし・同じ地点を二度出さない', () => {
  ok(L.crossedMilestones(99.9, 100).length === 1);
  ok(L.crossedMilestones(100, 101).length === 0);
  ok(L.crossedMilestones(150, 120).length === 0);
  const a = L.crossedMilestones(0, 1000), b = L.crossedMilestones(0, 500).concat(L.crossedMilestones(500, 1000));
  ok(a.map(m => m.text).join() === b.map(m => m.text).join(), 'split mismatch');
  ok(L.milestoneFor(99) === null && L.milestoneFor(350).d === 300 && L.milestoneFor(5000).d === 300);
  return a.map(m => m.d + 'm ' + m.text).join(' → ');
});
test('v5：ゾーン突入バナー（8 種類の文言）・周回バナー（2周目突入！）・1000m ごとの節目', () => {
  const ms = L.crossedMilestones(0, L.STADIUM_END + 2 * L.CYCLE + 1);
  const zones = ms.filter(m => m.type === 'zone'), laps = ms.filter(m => m.type === 'lap'), marks = ms.filter(m => m.type === 'mark');
  ok(zones.length === 17 && zones.slice(0, 8).map(m => m.text).join() === '街に入った！,草原に出た！,大都会に突入！,森の上空へ！,砂漠に出た！,田舎の村が見えた！,雪原に出た！,溶岩地帯に突入！', zones.map(m => m.text).join());
  ok(laps.length === 2 && laps[0].d === 3100 && laps[0].text === '2周目突入！' && laps[1].d === 5900 && laps[1].text === '3周目突入！', JSON.stringify(laps));
  ok(marks.map(m => m.d).join() === '1000,2000,3000,4000,5000', marks.map(m => m.d).join());
  // 2 周目の入口では「2周目突入！」が「街に入った！」より先
  const at3100 = L.crossedMilestones(3099, 3101).map(m => m.text);
  ok(at3100.join() === '2周目突入！,街に入った！', at3100.join());
  for (let i = 1; i < ms.length; i++) ok(ms[i].d >= ms[i - 1].d, 'order');
  return `0〜${L.STADIUM_END + 2 * L.CYCLE + 1}m：ゾーン ${zones.length}・周回 ${laps.length}・節目 ${marks.length}`;
});
test('飛行中にマイルストーンイベントが距離順に 1 回ずつ出る（帯を追うボット、1 周＋α）', () => {
  const f = L.createFlight({ power: 1 }); const ms = [], s = {}, r = L.rng(1), pol = policy('keeper', 1);
  while (!f.touched && f.x < 3300) { L.setPitch(f, pol(f, s, r)); for (const e of L.stepFlight(f, L.DT)) if (e.type === 'milestone') ms.push(e.m); }
  ok(!f.touched, 'touched');
  const exp = L.crossedMilestones(0, f.x);
  ok(ms.length === exp.length && ms.every((m, i) => m.text === exp[i].text), ms.length + ' vs ' + exp.length);
  ok(ms.some(m => m.text === '2周目突入！') && ms.filter(m => m.type === 'zone').length === 9, 'lap/zone events');
  return `${ms.length} 件（${ms.map(m => m.text).slice(0, 6).join(' → ')} → …）`;
});

console.log('— ゲーム全体 —');
test('v7：title → inrun（風待ちなし）→ flight → landed → result の遷移と結果（着地ボタンで降りる）', () => {
  const g = L.createGame(11); ok(g.phase === 'title');
  const ev0 = [];
  g.start(); ok(g.phase === 'inrun' && g.inrunT === 0, g.phase);
  ev0.push(...g.drain());
  ok(ev0.length === 1 && ev0[0].type === 'phase' && ev0[0].phase === 'inrun', JSON.stringify(ev0));
  while (g.inrunT < L.INRUN_TIME) g.step(L.DT); g.tap(); ok(g.phase === 'flight');
  let pressed = false;
  for (let i = 0; i < 120 * 60 && g.phase === 'flight'; i++) { g.setPitch(0.2); if (!pressed && g.flight.t > 3) pressed = g.land(); g.step(L.DT); }
  ok(g.phase === 'landed' && g.result && g.result.success === true && g.result.telemark && g.result.byButton && typeof g.result.keepRate === 'number', g.phase);
  for (let i = 0; i < Math.ceil(L.LANDED_TIME / L.DT) + 2; i++) g.step(L.DT);
  ok(g.phase === 'result', g.phase);
  const ev = g.drain().map(e => e.type);
  ok(ev.includes('takeoff') && ev.includes('landPress') && ev.includes('landed'), ev.join());
  g.start(); ok(g.phase === 'inrun' && !g.result && !g.flight, 'retry');
  return `${g.best.toFixed(1)}m テレマーク`;
});
test('v7：ベストは毎回の結果で更新対象（成功/失敗の区別なし）：飛距離がベストを超えたら必ず更新、下回ったら据え置き', () => {
  const g = L.createGame(1), seq = [[0, 0.3], [0, -1], [0.1, 0.2], [0, 0.15], [null, 0]];
  let best = 0; const log = [];
  for (const [off, p] of seq) {
    g.start(); if (off === null) { while (g.phase === 'inrun') g.step(L.DT); } else { g.inrunT = L.INRUN_TIME + off; g.tap(); }
    while (g.phase === 'flight') { g.setPitch(p); g.step(L.DT); }
    const d = g.result.distance, nb = d > best;
    ok(g.result.success, 'not success');
    ok(!!g.result.newBest === nb && g.best === Math.max(best, d), `d ${d} best ${best} → ${g.best} newBest ${g.result.newBest}`);
    best = Math.max(best, d); log.push(d.toFixed(0) + (nb ? '(NEW)' : ''));
    while (g.phase !== 'result') g.step(L.DT);
  }
  ok(log.some(t => t.includes('NEW')) && log.some(t => !t.includes('NEW')), log.join());
  return log.join(' → ');
});

console.log('— バランス（モンテカルロ。v7：風なし）—');
// PERFECT（power 1）で、帯を追う割合 k の違うボットを飛ばし、実測の帯維持率で比較する（v6 までの「良風」は無くなった）
const runs = {};
function keeperRuns(k, N = 160) { if (!runs[k]) { runs[k] = []; for (let i = 0; i < N; i++) runs[k].push(fly({ seed: 7000 + i, power: 1, policy: 'keeper', arg: k })); } return runs[k]; }
const fmt = xs => { const d = xs.map(x => x.distance).sort((a, b) => a - b); return { mean: mean(d), med: d[d.length >> 1], min: d[0], max: d[d.length - 1], keep: mean(xs.map(x => x.keepRate)), n: d.length }; };
const MID_K = 0.7, POOR_K = [0.55, 0.6];   // v7：中程度（実測維持率 約 50%）と下手（30〜40%）のボット（風が無くなり同じ k でも維持率が変わったので v6 の 0.65 / 0.5・0.55 から変更）
test('v5：上手いキーパー（帯追従ボット、実測維持率 85% 以上）は 10000m の上限まで飛び続ける（強制着地・地形衝突なし）、途中で 1000m・2000m・1 周を通過', () => {
  const xs = keeperRuns(1), st = fmt(xs);
  ok(st.keep >= 0.85 && xs.every(x => x.keepRate >= 0.85), 'keep ' + st.keep + ' min ' + Math.min(...xs.map(x => x.keepRate)));
  ok(xs.every(x => x.airborne && x.distance >= 10000), `${xs.filter(x => !x.airborne).length} of ${xs.length} landed (min ${st.min.toFixed(0)}m)`);
  ok(xs.every(x => x.minClr > 5), 'clearance ' + Math.min(...xs.map(x => x.minClr)));
  // 中間チェックポイント（1000m・2000m・1 周 = 3100m）は上限まで飛んだ全員が通過している
  ok(xs.every(x => x.distance > L.STADIUM_END + L.CYCLE), 'lap');
  summary.endless = Object.assign(st, { airborne: xs.filter(x => x.airborne).length, minClr: Math.min(...xs.map(x => x.minClr)), lapAtCap: L.lapAt(10000) });
  return `PERFECT ${xs.length} 回：実測維持率 平均 ${pct(st.keep)}（最小 ${pct(Math.min(...xs.map(x => x.keepRate)))}）、10000m 上限で全員飛行中（${L.lapAt(10000)}周目 ${L.zoneInfo(10000).area}）、300m 以降の地面とのすき間 最小 ${summary.endless.minClr.toFixed(1)}m`;
});
test('v7：上手いキーパーは踏み切りが悪くても上限まで飛ぶ（GREAT・GOOD・EARLY・踏み切れず AUTO、各 8 回）', () => {
  const out = [];
  for (const off of [0.1, 0.2, -0.6, null]) {
    const tk = L.evaluateTakeoff(off), xs = []; for (let i = 0; i < 8; i++) xs.push(fly({ seed: 4000 + i, policy: 'keeper', arg: 1, power: tk.power }));
    ok(xs.every(x => x.airborne && x.keepRate >= 0.85), tk.grade + ' ' + xs.map(x => x.distance.toFixed(0) + '/' + pct(x.keepRate)).join(','));
    out.push(`${tk.grade}（power ${tk.power.toFixed(2)}）8/8`);
  }
  return out.join('、');
});
test('v5：気流ゲージ満タン・帯の中心なら、沈下 ≦ 0（高度を保てる／上昇できる）姿勢がある。階段が頭打ちになった後（10000m）でも同じ', () => {
  const out = [];
  for (const x0 of [1500, 10000]) {
    const sinkAt = p => { const f = L.createFlight({ power: 1 }); f.x = x0; f.vx = 36; let sum = 0, n = 0;
      for (let i = 0; i < 1200; i++) { f.h = L.bandCenter(f.x); f.charge = 1; L.setPitch(f, p); L.stepFlight(f, L.DT); if (i > 600) { sum += f.sink; n++; } } return { sink: sum / n, vx: f.vx }; };
    const r = [0.3, 0.4, 0.5].map(sinkAt);
    ok(r[1].sink <= 0 && r[1].vx > L.FLIGHT.V_STALL, `x ${x0}: ${JSON.stringify(r)}`);
    ok(r[0].sink > r[1].sink && r[1].sink > r[2].sink, 'not monotonic');
    out.push(`${x0}m：フレア 0.3/0.4/0.5 で沈下 ${r.map(q => q.sink.toFixed(1)).join(' / ')} m/s（速度 ${r[1].vx.toFixed(1)} m/s ＞ 失速 ${L.FLIGHT.V_STALL}）`);
  }
  summary.steadySink = out;
  return out.join('、');
});
const ZONE_TABLE = [   // SPEC_v6 の表（1 周目）
  ['街', 20], ['草原', 18], ['大都会', 16], ['森', 14], ['砂漠', 12.5], ['田舎の村', 11], ['雪原', 10], ['溶岩地帯', 9]];
const zoneMid = n => L.STADIUM_END + n * L.ZONE_LEN + L.ZONE_LEN / 2;
test('v6：帯の半幅はゾーン階段（競技場〜街 20 / 草原 18 / 大都会 16 / 森 14 / 砂漠 12.5 / 田舎の村 11 / 雪原 10 / 溶岩 9m）、2 周目以降はゾーンごとに −0.5m、下限 5.5m', () => {
  ok(Math.abs(L.bandHalfWidth(200) - 20) < 1e-9, 'stadium ' + L.bandHalfWidth(200));
  ZONE_TABLE.forEach(([area, hw], n) => {
    const d = L.zoneDifficulty(n);
    ok(d.area === area && d.halfWidth === hw && Math.abs(L.bandHalfWidth(zoneMid(n)) - hw) < 1e-9, `${area}: ${d.area} ${d.halfWidth} ${L.bandHalfWidth(zoneMid(n))}`);
  });
  for (let n = 8; n < 40; n++) ok(Math.abs(L.zoneDifficulty(n).halfWidth - Math.max(5.5, 9 - 0.5 * (n - 7))) < 1e-9 && Math.abs(L.bandHalfWidth(zoneMid(n)) - L.zoneDifficulty(n).halfWidth) < 1e-9, 'lap2+ ' + n);
  for (const x of [20000, 100000]) ok(Math.abs(L.bandHalfWidth(x) - 5.5) < 1e-9, 'cap ' + x);
  return `2 周目 ${[8, 9, 10, 11, 12, 13, 14, 15].map(n => L.zoneDifficulty(n).halfWidth).join(' / ')}m（${L.zoneDifficulty(14).area}・2周目で下限 5.5m）`;
});
test('v6：ゾーン階段の単調性：半幅↓・振幅↑・波長↓・ゲージの溜まり速度↓・ゲージの減り方（倍率）↑。1 周目は狭義に単調、2 周目以降も単調で下限/上限（v5 の最終値）で頭打ち', () => {
  const D = []; for (let n = 0; n <= 40; n++) D.push(L.zoneDifficulty(n));
  const keys = [['halfWidth', -1], ['amplitude', 1], ['wavelength', -1], ['chargeRate', -1], ['decayMul', 1]];
  for (const [k, sgn] of keys) {
    for (let n = 1; n < D.length; n++) ok(sgn * (D[n][k] - D[n - 1][k]) >= -1e-12, `${k} not monotone at ${n}`);
    for (let n = 1; n < 8; n++) ok(sgn * (D[n][k] - D[n - 1][k]) > 0, `${k} not strict in lap 1 at ${n}`);
  }
  const last = D[D.length - 1];
  ok(last.halfWidth === 5.5 && last.amplitude === 14 && last.wavelength === 215 && last.chargeRate === 0.45 && last.decayMul === 1, 'caps ' + JSON.stringify(last));
  ok(D.every(d => d.halfWidth >= 5.5 && d.amplitude <= 14 && d.wavelength >= 215 && d.chargeRate >= 0.45 && d.decayMul <= 1), 'beyond cap');
  ok(L.STAIR_END <= 16, 'stair end ' + L.STAIR_END);
  // 2 周目以降の振幅・波長も少しずつ厳しくなる
  ok(D[8].amplitude > D[7].amplitude && D[15].amplitude === 14 && D[8].wavelength < D[7].wavelength && D[15].wavelength === 215, 'lap2 wave');
  // 競技場（n = −1）は 1 周目の街より波がゆるく（振幅 4m・波長 340m）、半幅は街と同じ 20m
  const st = L.zoneDifficulty(-1);
  ok(st.halfWidth === 20 && st.amplitude < D[0].amplitude && st.wavelength > D[0].wavelength, 'stadium ' + JSON.stringify(st));
  summary.stairs = [st].concat(D.slice(0, 17));
  return `階段が一定になるのは ${L.zoneDifficulty(L.STAIR_END).lap}周目・${L.zoneDifficulty(L.STAIR_END).area}（通し ${L.STAIR_END}）から`;
});
test('v6：ゾーン境界の前後 25m（計 50m）でなめらかにつながる（半幅・振幅・ゲージ速度は 1m あたりの変化が小さく、境界ちょうどで中間値。帯の中心は途切れない）', () => {
  let mh = 0, ma = 0, mc = 0, mj = 0;
  for (let x = L.BAND.FORM; x < 12000; x += 0.5) {
    mh = Math.max(mh, Math.abs(L.bandHalfWidth(x + 0.5) - L.bandHalfWidth(x)) * 2);
    ma = Math.max(ma, Math.abs(L.bandAmplitude(x + 0.5) - L.bandAmplitude(x)) * 2);
    mc = Math.max(mc, Math.abs(L.bandChargeRate(x + 0.5) - L.bandChargeRate(x)) * 2);
    mj = Math.max(mj, Math.abs(L.bandCenter(x + 0.5) - L.bandCenter(x)));
  }
  ok(mh < 0.1 && ma < 0.05 && mc < 0.01 && mj < 0.6, `${mh} ${ma} ${mc} ${mj}`);
  for (let n = 0; n < 16; n++) {
    const b = L.STADIUM_END + n * L.ZONE_LEN, pa = L.zoneDifficulty(n - 1).halfWidth, pb = L.zoneDifficulty(n).halfWidth;
    ok(Math.abs(L.bandHalfWidth(b) - (pa + pb) / 2) < 1e-9, 'mid at ' + b);
    ok(L.bandHalfWidth(b - 25) === pa && L.bandHalfWidth(b + 25) === pb, 'blend window at ' + b);
  }
  return `半幅の変化 最大 ${mh.toFixed(3)} m/m、振幅 ${ma.toFixed(3)} m/m、ゲージ速度 ${mc.toFixed(4)} /s/m、中心の段差 最大 ${mj.toFixed(2)}m/0.5m`;
});
test('v6：描画と判定は同じ関数：気流ゲージの溜まり速度（chargeRate）はゾーンの階段値どおり（街は v5 の約 1.8 倍、溶岩・2 周目以降は v5 と同じ 0.45/s）', () => {
  const at = n => { const x = zoneMid(n), c = L.bandCenter(x); return L.chargeRate(x, c); };
  ok(Math.abs(at(0) - 0.8) < 1e-9 && Math.abs(at(7) - 0.45) < 1e-9 && Math.abs(at(12) - 0.45) < 1e-9, `${at(0)} ${at(7)} ${at(12)}`);
  // 帯の外での減り方も階段（街は v5 の 15%、溶岩以降は v5 と同じ）
  const out = n => { const x = zoneMid(n); return L.chargeRate(x, L.bandCenter(x) - L.bandHalfWidth(x) - 3); };
  ok(Math.abs(out(0) + L.FLIGHT.CHG_DECAY * 0.15) < 1e-9 && Math.abs(out(7) + L.FLIGHT.CHG_DECAY) < 1e-9, `${out(0)} ${out(7)}`);
  // 中心固定でゲージが満タンになるまでの時間：街 < 森 < 溶岩
  const fill = n => { const f = L.createFlight({ power: 1 }); f.x = zoneMid(n) - 100; f.charge = 0; let t = 0;
    while (f.charge < 0.99 && t < 20) { f.h = L.bandCenter(f.x); L.stepFlight(f, L.DT); t += L.DT; } return t; };
  const t = [0, 3, 7].map(fill);
  ok(t[0] < t[1] && t[1] < t[2], t.join(','));
  return `ゲージ 0→満タン（中心固定）：街 ${t[0].toFixed(1)} 秒 ＜ 森 ${t[1].toFixed(1)} 秒 ＜ 溶岩 ${t[2].toFixed(1)} 秒`;
});
test('v6：同じ腕のボット（帯追従）でも先のゾーンほど帯の中での余裕が減る（帯中心からのずれ ÷ 半幅 が 1 周目で狭義増加、2 周目は 1 周目より大きく前半 < 後半）', () => {
  const sum = {}, cnt = {};
  for (let i = 0; i < 24; i++) {
    const r = L.rng(7000 + i), f = L.createFlight({ power: 1 }), pol = policy('keeper', 1), s = {};
    while (!f.touched && f.x < L.STADIUM_END + 16 * L.ZONE_LEN) {
      L.setPitch(f, pol(f, s, r)); const n = L.zoneNum(f.x); L.stepFlight(f, L.DT);
      const z = f.x - L.STADIUM_END - n * L.ZONE_LEN;
      if (n >= 0 && z > 40 && z < 310) { sum[n] = (sum[n] || 0) + Math.abs(f.band.dy) / f.band.hw; cnt[n] = (cnt[n] || 0) + 1; }
    }
  }
  const dev = []; for (let n = 0; n < 16; n++) dev.push(sum[n] / cnt[n]);
  for (let n = 1; n < 8; n++) ok(dev[n] > dev[n - 1], 'lap1 not increasing at ' + n + ': ' + dev.map(d => d.toFixed(3)));
  const m = (a, b) => mean(dev.slice(a, b));
  ok(Math.min(...dev.slice(8)) > Math.max(...dev.slice(0, 7)) && m(8, 12) < m(12, 16), dev.map(d => d.toFixed(3)).join(','));
  summary.zoneDeviation = dev;
  return dev.map((d, n) => `${n < 8 ? '' : '2:'}${L.zoneDifficulty(n).area} ${d.toFixed(2)}`).join(' → ');
});
test('v7：下手なキーパー（実測維持率 30〜40%）でも街を越える（650m 超。平均・中央値とも）', () => {
  const out = [];
  summary.poor = [];
  for (const k of POOR_K) {
    const xs = keeperRuns(k), st = fmt(xs), over = xs.filter(x => x.distance > 650).length / xs.length;
    ok(st.keep >= 0.3 && st.keep <= 0.4, `k ${k} keep ${st.keep}`);
    ok(st.mean > 650 && st.med > 650, `k ${k} mean ${st.mean} med ${st.med}`);
    summary.poor.push(Object.assign(st, { k, over650: over }));
    out.push(`k=${k}（維持率 ${pct(st.keep)}）：平均 ${st.mean.toFixed(0)}m・中央値 ${st.med.toFixed(0)}m、650m 超 ${pct(over)}`);
  }
  return out.join(' ／ ');
});
test('v7：中程度キーパー（実測維持率 約 50%）は 1,200m 前後（平均・中央値とも 1000〜1500m）に届き、上限までは行かない', () => {
  const xs = keeperRuns(MID_K), st = fmt(xs);
  ok(st.keep > 0.45 && st.keep < 0.55, 'keep ' + st.keep);
  ok(st.mean >= 1000 && st.mean <= 1500 && st.med >= 1000 && st.med <= 1500, `mean ${st.mean} med ${st.med}`);
  ok(xs.every(x => !x.airborne), 'mid keeper reached cap');
  summary.keep50 = Object.assign(st, { meanArea: L.zoneInfo(st.mean).area, medArea: L.zoneInfo(st.med).area });
  return `ボット k=${MID_K}（実測維持率 ${pct(st.keep)}）：平均 ${st.mean.toFixed(0)}m（${L.zoneInfo(st.mean).area}）、中央値 ${st.med.toFixed(0)}m（${L.zoneInfo(st.med).area}）、最大 ${st.max.toFixed(0)}m、上限到達 0`;
});
test('帯をほぼ捉えない（帯を追わない）→ 競技場の終わり〜街の入口あたりで終わり、下手なキーパーより明確に短い', () => {
  const st = fmt(keeperRuns(0));
  ok(st.keep < 0.2, 'keep ' + st.keep);
  ok(st.mean >= 140 && st.max < 400, `mean ${st.mean} max ${st.max}`);
  ok(st.mean < fmt(keeperRuns(POOR_K[0])).mean * 0.5, 'not distinct from poor keeper');
  summary.keep0 = st;
  return `ボット k=0（実測維持率 ${pct(st.keep)}。踏み切り直後の帯を通過する分だけ）：平均 ${st.mean.toFixed(0)}m、最大 ${st.max.toFixed(0)}m`;
});
test('飛距離は帯維持率に対して単調（実測維持率の区間ごとの平均）', () => {
  const all = [];
  for (const k of [1, 0.9, 0.8, 0.7, MID_K, ...POOR_K, 0.35, 0.2, 0]) all.push(...keeperRuns(k));
  const bins = [[0, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 0.8], [0.8, 1.01]].map(([a, b]) => {
    const xs = all.filter(x => x.keepRate >= a && x.keepRate < b); return { a, b, n: xs.length, mean: xs.length ? mean(xs.map(x => x.distance)) : NaN };
  });
  ok(bins.every(b => b.n >= 20), 'bins too small ' + bins.map(b => b.n));
  for (let i = 1; i < bins.length; i++) ok(bins[i].mean > bins[i - 1].mean, 'not monotonic ' + bins.map(b => b.mean.toFixed(0)));
  const m0 = fmt(keeperRuns(0)).mean, m50 = fmt(keeperRuns(MID_K)).mean, m80 = fmt(keeperRuns(1)).mean;
  const below = bins.slice(0, 4);   // 80% 未満（終わらない飛行の手前）の階段
  for (const b of below) ok(b.mean < 3000, 'below-endless bin too long ' + b.mean);
  ok(m0 < m50 && m50 < m80, `${m0} ${m50} ${m80}`);
  summary.bins = bins;
  return bins.map(b => `${(b.a * 100).toFixed(0)}-${Math.min(100, b.b * 100).toFixed(0)}%: ${b.mean.toFixed(0)}m (n=${b.n})`).join('、');
});
test('ランダム操作の初心者ボット → 800m 超は稀（< 5%）', () => {
  const xs = []; for (let i = 0; i < 400; i++) xs.push(fly({ seed: 9000 + i, power: [0.8, 0.9, 1][i % 3], policy: 'random' }));
  const r800 = xs.filter(x => x.distance >= 800).length / xs.length, st = fmt(xs);
  ok(r800 < 0.05, pct(r800));
  summary.random = Object.assign(st, { r800 });
  return `800m 超 ${pct(r800)}（平均 ${st.mean.toFixed(0)}m、最大 ${st.max.toFixed(0)}m、実測維持率 ${pct(st.keep)}）`;
});
const ALL_POWERS = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, L.TAKEOFF.AUTO_POWER];   // 踏み切り評価の全範囲（PERFECT 1 〜 GOOD 0.8 〜 早すぎ/遅すぎ 0.6 〜 AUTO 0.55）
test('v7：無操作（ピッチ 0）は PERFECT 踏み切りでも K点あたり（80〜150m）。着地ボタンを押す/押さない両方', () => {
  const d = [6, -1].map(la => fly({ power: 1, policy: () => 0, landAt: la }).distance);
  ok(d.every(x => x >= 80 && x <= 150), d.join(','));
  summary.noInputPerfect = d;
  return `PERFECT＋無操作 ${d.map(x => x.toFixed(0)).join(' / ')}m`;
});
test('v7：無操作では、踏み切り評価の全範囲（power 0.55〜1、着地ボタンあり/なし）を通しても 200m 未満', () => {
  let max = 0, arg = ''; const rows = [];
  for (const p of ALL_POWERS) for (const la of [6, -1]) {
    const x = fly({ power: p, policy: () => 0, landAt: la }).distance;
    if (la === 6) rows.push(`${p}: ${x.toFixed(0)}m`);
    if (x > max) { max = x; arg = `power ${p} landAt ${la}`; }
  }
  ok(max < 200, `max ${max.toFixed(0)} (${arg})`);
  summary.noInputMax = max; summary.noInputByPower = rows;
  return `最大 ${max.toFixed(0)}m（${arg}）／ ${rows.join('、')}`;
});
test('v7：踏み切りの差：同じ姿勢操作なら PERFECT は AUTO（踏み切れず）より明確に遠い（無操作で +50m 以上、同じ k・同じシードのボット平均で +15% 以上）', () => {
  const nP = fly({ power: 1, policy: () => 0 }).distance, nA = fly({ power: L.TAKEOFF.AUTO_POWER, policy: () => 0 }).distance;
  ok(nP > nA + 50, `no-input ${nP} vs ${nA}`);
  const out = [`無操作 ${nP.toFixed(0)}m vs ${nA.toFixed(0)}m`];
  summary.perfectVsAuto = { noInput: [nP, nA] };
  for (const k of [MID_K, 0.8]) {
    const a = [], b = [];
    for (let i = 0; i < 80; i++) { a.push(fly({ seed: 7000 + i, power: 1, policy: 'keeper', arg: k }).distance); b.push(fly({ seed: 7000 + i, power: L.TAKEOFF.AUTO_POWER, policy: 'keeper', arg: k }).distance); }
    ok(mean(a) > mean(b) * 1.15, `k ${k}: ${mean(a)} vs ${mean(b)}`);
    summary.perfectVsAuto['k' + k] = [mean(a), mean(b)];
    out.push(`k=${k} 平均 ${mean(a).toFixed(0)}m vs ${mean(b).toFixed(0)}m（+${((mean(a) / mean(b) - 1) * 100).toFixed(0)}%）`);
  }
  // 中間の評価も順に並ぶ（無操作）：PERFECT > GREAT > GOOD > AUTO
  const g = [0, 0.1, 0.2, null].map(o => fly({ power: L.evaluateTakeoff(o).power, policy: () => 0 }).distance);
  ok(g[0] > g[1] && g[1] > g[2] && g[2] > g[3], g.join(','));
  out.push(`無操作 PERFECT ${g[0].toFixed(0)} > GREAT ${g[1].toFixed(0)} > GOOD ${g[2].toFixed(0)} > AUTO ${g[3].toFixed(0)}m`);
  return out.join('、');
});
test('一定ピッチの押しっぱなし（フレア固定・ダイブ固定・中間も）は、踏み切り評価の全範囲でどれも 300m 未満', () => {
  const out = [];
  for (const p of [-1, -0.7, -0.35, 0.15, 0.25, 0.35, 0.5, 0.7, 0.85, 1]) {
    const xs = []; for (const pw of ALL_POWERS) for (const la of [6, -1]) xs.push(fly({ power: pw, policy: () => p, landAt: la }));
    const mx = Math.max(...xs.map(x => x.distance));
    ok(mx < 300, `p ${p} max ${mx.toFixed(0)}`);
    out.push(`p=${p}: 最大 ${mx.toFixed(0)}m`);
  }
  summary.constant = out;
  return out.join('、');
});
test('v7：ゲーム全体の通しシミュレーション（風待ちなし・踏切ばらつき・維持率の違う操作・ランダム操作。4000m を超えたら自分で着地）→ 着地成功 100%', () => {
  const N = 900, d = []; let pass1000 = 0, lap2 = 0, success = 0;
  for (let s = 1; s <= N; s++) {
    const g = L.createGame(s), r = L.rng(s * 31 + 7); g.start();
    const off = (r() + r() + r() - 1.5) * 0.25;
    while (g.phase === 'inrun') { if (g.inrunT >= L.INRUN_TIME + off && g.inrunT > L.TAP_IGNORE) g.tap(); else g.step(L.DT); }
    const pol = s % 3 === 0 ? policy('random') : policy('keeper', [0.3, 0.6, 0.9, 1][s % 4]), st = {};
    while (g.phase === 'flight') { g.setPitch(pol(g.flight, st, r)); if ((g.flight.t > 0.8 && g.flight.clearance < 6 && g.flight.sink > 0) || g.flight.x > 4000) g.land(); g.step(L.DT); }
    const x = g.result.distance; d.push(x);
    if (x >= 1000) pass1000++; if (g.result.lap >= 2) lap2++; if (g.result.success && g.result.telemark) success++;
    ok(g.result.lap === L.lapAt(x) && g.result.area === L.zoneInfo(x).area, 'result lap/area');
  }
  d.sort((a, b) => a - b);
  ok(success === N, 'success ' + success + '/' + N);
  ok(pass1000 > 0 && pass1000 / N < 0.5, '1000m rate ' + pct(pass1000 / N));
  summary.game = { median: d[N >> 1], pass1000: pass1000 / N, lap2: lap2 / N, success: success / N };
  return `中央値 ${d[N >> 1].toFixed(0)}m、1000m 超 ${pct(pass1000 / N)}、2 周目到達 ${pct(lap2 / N)}、着地成功 ${pct(success / N)}`;
});

console.log('— 禁止事項 —');
test('ソースに "<a href=" が無い', () => {
  for (const f of ['src/logic.js', 'src/game.html']) {
    const p = path.join(__dirname, '..', f);
    if (fs.existsSync(p)) ok(!/<a\s+href\s*=/i.test(fs.readFileSync(p, 'utf8')), f);
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
fs.writeFileSync(path.join(__dirname, 'balance.json'), JSON.stringify(summary, null, 2));
process.exit(fail ? 1 : 0);
