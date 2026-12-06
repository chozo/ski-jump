// シミュレーション用ボット（logic.test.js と調整で共用）。DOM なし。ピッチ操作で気流帯を追う。
// v5：地形と帯は無限に続くので、fly() は距離上限 capX（既定 10000m）で打ち切り、そのとき airborne = true を返す。
// v7：風の引数は無くなった（条件は踏み切りの power だけ）。着地は常にテレマーク成功。ブレ・転倒は無い。
const L = require('../src/logic.js');

// 帯の中心へ向けてピッチを決める（logic.js の autoPitch。画面テストのデバッグ自動操縦と同じ制御）
const trackPitch = (f, aim, minP, noGuard) => L.autoPitch(f, aim, minP, noGuard);

// ピッチ方策: (f, s, r) → p。s はボットの状態
const POLICIES = {
  neutral: () => 0,
  // 維持率 k のボット：1.5 秒ごとに確率 k で帯を追い、それ以外は帯の下へ外れた高さを狙う（帯を見失った状態）
  // 中身は logic.js の keeperPitch（画面テストのデバッグ自動操縦 autopilot({ keep }) と同じ定義。v6 で logic.js へ移した。動作は v5 と同じ）
  keeper: k => (f, s, r) => L.keeperPitch(f, s, r, k),
  // ランダム操作の初心者：0.4〜1 秒ごとにでたらめなピッチ入力（ボタン連打・ドラッグの迷い）
  random: () => (f, s, r) => {
    if (s.until == null || f.t >= s.until) { s.until = f.t + 0.4 + r() * 0.6; s.p = r() * 2 - 1; }
    return s.p;
  }
};
function policy(name, arg) { const p = POLICIES[name]; return name === 'keeper' || name === 'random' ? p(arg) : p; }

// 1 回のフライト。opts: { power, policy, arg, landAt: clearance しきい値（負なら着地ボタンを押さない）, seed, capX: 距離上限 }
function fly(opts) {
  const r = L.rng(opts.seed || 1);
  const f = L.createFlight({ power: opts.power == null ? 1 : opts.power });
  const pol = typeof opts.policy === 'function' ? opts.policy : policy(opts.policy || 'neutral', opts.arg), s = {};
  const landAt = opts.landAt == null ? 6 : opts.landAt;
  const capX = opts.capX == null ? 10000 : opts.capX;
  let minClr = 1e9;
  while (!f.touched && f.x < capX) {
    L.setPitch(f, pol(f, s, r));
    if (f.mode === 'fly' && f.t > 0.8 && f.clearance < landAt && f.sink > 0) L.pressLand(f);
    L.stepFlight(f, L.DT);
    if (f.x > 300 && f.clearance < minClr) minClr = f.clearance;
  }
  const airborne = !f.touched;
  const res = airborne ? { distance: f.x, keepRate: L.keepRate(f), success: null, zone: L.zoneAt(f.x), lap: L.lapAt(f.x) } : L.judgeLanding(f);
  res.airborne = airborne; res.t = f.t; res.mode = f.mode; res.minClr = minClr; res.charge = f.charge;
  return res;
}

module.exports = { POLICIES, policy, trackPitch, fly };

if (require.main === module) {
  const stat = (label, mk, N = 200) => {
    const xs = []; for (let i = 0; i < N; i++) xs.push(fly(Object.assign({ seed: 7000 + i }, mk(i))));
    const d = xs.map(x => x.distance).sort((a, b) => a - b), keep = xs.reduce((a, x) => a + x.keepRate, 0) / N;
    const mean = d.reduce((a, b) => a + b, 0) / N, air = xs.filter(x => x.airborne).length;
    console.log(`${label.padEnd(26)} keep ${(keep * 100).toFixed(0).padStart(3)}%  mean ${mean.toFixed(0).padStart(5)}  p10 ${d[N / 10 | 0].toFixed(0).padStart(5)} med ${d[N >> 1].toFixed(0).padStart(5)} p90 ${d[N * 0.9 | 0].toFixed(0).padStart(5)}  max ${d[N - 1].toFixed(0).padStart(5)}  650+ ${(xs.filter(x => x.distance > 650).length / N * 100).toFixed(0)}%  1000+ ${(xs.filter(x => x.distance >= 1000).length / N * 100).toFixed(0)}%  air@cap ${air}/${N}`);
  };
  for (const k of [1, 0.9, 0.8, 0.65, 0.55, 0.5, 0.35, 0.2, 0])
    stat(`keeper ${k} PERFECT`, () => ({ power: 1, policy: 'keeper', arg: k }));
  for (const k of [0.8, 0.65, 0.5]) stat(`keeper ${k} AUTO`, () => ({ power: L.TAKEOFF.AUTO_POWER, policy: 'keeper', arg: k }));
  stat('neutral PERFECT', () => ({ power: 1, policy: 'neutral' }), 1);
  stat('neutral AUTO', () => ({ power: L.TAKEOFF.AUTO_POWER, policy: 'neutral' }), 1);
  stat('random PERFECT', () => ({ power: 1, policy: 'random' }));
  stat('keeper 1 AUTO', () => ({ power: L.TAKEOFF.AUTO_POWER, policy: 'keeper', arg: 1 }), 40);
}
