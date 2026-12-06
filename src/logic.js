// スキージャンプ（ski_jump）v7 — 純ロジック（ブラウザでは window.SkiLogic、Node では module.exports）
// v7：「気流に乗って遠くまで飛ぶゲーム」。判断は ①踏み切りのタイミング ②飛行中の姿勢（ピッチ）で気流の帯に乗り続ける、の 2 つだけ。
//   風（風待ち・予報・スタート風・飛行中の風）、ブレ（wobble）、転倒（tumble）、着地の失敗はすべて廃止。着地は必ずテレマークで成功する。
//   飛行は決定的：同じ踏み切り評価＋同じピッチ入力列なら、シードによらず同じ飛距離になる（ゲームの状態機械は乱数を一切使わない）。
// v5：地形は 競技場 → [街 → 草原 → 大都会 → 森 → 砂漠 → 田舎の村 → 雪原 → 溶岩地帯] の無限ループ。気流帯も終わらない。
// v6：気流帯の難易度はゾーンごとの階段（序盤ほど易しく、ゾーンを進むごとに少しずつ難しくなる）。
// DOM / Canvas に依存しない。描画側は game.state を読み、入力を game.* に渡すだけ。
// 座標: x = 踏切台の端からの水平距離（m、ゲーム用に誇張）、h = 高度（m、基準面 0）。
// rng() はテストのボット（tests/sim.js の維持率 k のボット）と画面テストの自動操縦のためだけに残している。ゲーム本体は使わない。
var SkiLogic = (function () {
  'use strict';

  // ---------- 乱数（シード付き mulberry32）----------
  function rng(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // ---------- 踏み切り ----------
  var INRUN_TIME = 2.6;             // 滑走開始から踏切台の端までの秒数
  var LATE_MAX = 0.18;              // 端を過ぎてもこの秒数までは自分で踏み切れる。過ぎたら自動の弱い踏み切り
  var TAP_IGNORE = 0.35;            // スタート直後の誤タップ無視
  var TAKEOFF = { PERFECT: 0.05, GREAT: 0.12, GOOD: 0.25, AUTO_POWER: 0.55 };
  // offset = 踏み切った時刻 - 端の時刻（秒、負 = 早い）。null = タップなし（自動）
  function evaluateTakeoff(offset) {
    if (offset == null) return { grade: 'AUTO', label: '踏み切れず…', power: TAKEOFF.AUTO_POWER, offset: null };
    var a = Math.abs(offset), side = offset < 0 ? 'early' : 'late';
    if (a <= TAKEOFF.PERFECT) return { grade: 'PERFECT', label: 'PERFECT!', power: 1.0, offset: offset };
    if (a <= TAKEOFF.GREAT) return { grade: 'GREAT', label: side === 'early' ? 'GREAT（少し早い）' : 'GREAT（少し遅い）', power: 0.9, offset: offset };
    if (a <= TAKEOFF.GOOD) return { grade: 'GOOD', label: side === 'early' ? 'GOOD（早い）' : 'GOOD（遅い）', power: 0.8, offset: offset };
    return { grade: side === 'early' ? 'EARLY' : 'LATE', label: side === 'early' ? '早すぎ！' : '遅すぎ！',
      power: Math.max(0.6, 0.8 - (a - TAKEOFF.GOOD) * 0.5), offset: offset };
  }
  // 助走位置 0（スタート）〜 1（端）。加速するので二次。
  function inrunPos(t) { return clamp(Math.pow(t / INRUN_TIME, 1.7), 0, 1.2); }

  // ---------- 地形（v5：競技場 → 8 ゾーンの無限ループ）----------
  var TABLE_H = 120;                // 踏切台の端の高度
  var HILL_END = 170, HILL_BOTTOM = 18;
  // 競技場ゾーン（0〜300m）の中の着地面（v7：着地の成否には関係しない。結果の「○○に着地！」の表示名）
  var STADIUM_END = 300;
  var STADIUM_PARTS = [
    { kind: 'hill',   from: 0,   to: 170, name: 'ランディングバーン', area: '競技場' },
    { kind: 'outrun', from: 170, to: 200, name: 'ブレーキングトラック', area: '競技場' },
    { kind: 'stands', from: 200, to: 245, name: '客席', area: '競技場' },
    { kind: 'roof',   from: 245, to: 300, name: 'スタジアムの屋根', area: '競技場' }
  ];
  // ループするゾーン（この順で 1 周。溶岩地帯の次は街に戻り、周回数が 1 増える）
  var ZONE_LEN = 350;
  var LOOP = [
    { kind: 'town',    area: '街',       name: '街の屋根',       enter: '街に入った！' },
    { kind: 'grass',   area: '草原',     name: '草原',           enter: '草原に出た！' },
    { kind: 'metro',   area: '大都会',   name: '高層ビルの屋上', enter: '大都会に突入！' },
    { kind: 'forest',  area: '森',       name: '森の木の上',     enter: '森の上空へ！' },
    { kind: 'desert',  area: '砂漠',     name: '砂漠',           enter: '砂漠に出た！' },
    { kind: 'village', area: '田舎の村', name: '田舎の村',       enter: '田舎の村が見えた！' },
    { kind: 'snow',    area: '雪原',     name: '雪原',           enter: '雪原に出た！' },
    { kind: 'lava',    area: '溶岩地帯', name: '溶岩地帯',       enter: '溶岩地帯に突入！' }
  ];
  var CYCLE = ZONE_LEN * LOOP.length;   // 2800m で 1 周
  var ZONES = STADIUM_PARTS.concat(LOOP);
  // 距離 → ゾーン（周回数 lap は 1 始まり。競技場は 1 周目に含める）
  function zoneInfo(x) {
    if (x < STADIUM_END) return { kind: 'stadium', area: '競技場', index: -1, n: -1, lap: 1, from: 0, to: STADIUM_END };
    var n = Math.floor((x - STADIUM_END) / ZONE_LEN), i = n % LOOP.length, from = STADIUM_END + n * ZONE_LEN;
    return { kind: LOOP[i].kind, area: LOOP[i].area, index: i, n: n, lap: Math.floor(n / LOOP.length) + 1, from: from, to: from + ZONE_LEN };
  }
  function lapAt(x) { return zoneInfo(x).lap; }
  // 着地面（結果の表示名に使う）。競技場の中は v4 と同じ細分、その先はループのゾーン
  function zoneAt(x) {
    if (x < STADIUM_END) { for (var i = 0; i < STADIUM_PARTS.length; i++) if (x < STADIUM_PARTS[i].to) return STADIUM_PARTS[i]; }
    return LOOP[zoneInfo(x).index];
  }
  function hash(n) { var s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
  // 飛行ライン上の建物・木（区画）。描画側も同じ関数で家・ビル・木を置くので、上面 = ground() になる
  var CELL = { town: 22, metro: 34, forest: 9, village: 40 };
  var CELL_BASE = { town: 4, metro: 3, forest: 4, village: 3 };
  function cellAt(x) {
    var z = zoneInfo(x), w = CELL[z.kind];
    if (!w) return null;
    var i = Math.floor((x - z.from) / w), x0 = z.from + i * w, x1 = Math.min(z.to, x0 + w), sd = z.n * 131 + i, base = CELL_BASE[z.kind];
    var c = { kind: z.kind, i: i, x0: x0, x1: x1, s0: x0, s1: x1, base: base, top: base, type: 'none' };
    if (z.kind === 'town') { c.type = 'house'; c.top = 6 + Math.floor(hash(sd) * 4) * 3; }
    else if (z.kind === 'metro') { c.type = 'tower'; c.s1 = Math.min(x1, x0 + 28); c.top = 22 + Math.floor(hash(sd) * 5) * 6; }
    else if (z.kind === 'forest') { c.type = 'tree'; c.top = 9 + Math.floor(hash(sd) * 4) * 2; }
    else if (z.kind === 'village' && hash(sd) < 0.45) { c.type = 'house'; c.s0 = x0 + 8; c.s1 = Math.min(x1, x0 + 22); c.top = 8; }
    return c;
  }
  // ゾーンの地面（建物の無いところ）の高さ
  function zoneFloor(x, kind) {
    switch (kind) {
      case 'grass': return 6 + 1.2 * Math.sin(x * 0.021);
      case 'desert': return 4 + 2.5 * Math.sin(x * 0.017) + 0.8 * Math.sin(x * 0.053);
      case 'snow': return 6 + 1.0 * Math.sin(x * 0.012);
      case 'lava': return 2;
      default: return CELL_BASE[kind] || 4;
    }
  }
  function ground(x) {
    if (x < 0) return TABLE_H - 4;
    if (x < HILL_END) {             // 上は緩く（ノール）、中央が急、下で緩む
      var u = x / HILL_END, s = 0.5 - 0.5 * Math.cos(Math.PI * u);
      return HILL_BOTTOM + (TABLE_H - 6 - HILL_BOTTOM) * (1 - s);
    }
    if (x < 200) return HILL_BOTTOM;
    if (x < 245) return HILL_BOTTOM + (x - 200) / 45 * 18;   // 客席はせり上がる
    if (x < STADIUM_END) return 40;                           // スタジアム屋根
    var c = cellAt(x);
    if (c) return x >= c.s0 && x < c.s1 ? c.top : c.base;
    return zoneFloor(x, zoneInfo(x).kind);
  }

  // ---------- マイルストーン・バナー（v5：K点/ヒルサイズ/スタジアム超え ＋ ゾーン突入・周回・1000m ごと）----------
  var MILESTONES = [
    { d: 100, text: 'K点超え！', type: 'fixed' },
    { d: 140, text: 'ヒルサイズ超え！', type: 'fixed' },
    { d: 300, text: 'スタジアム超え！', type: 'fixed' }
  ];
  var MARK_EVERY = 1000;
  // prevX < d <= x で通過したもの（距離順。同じ距離では 固定 → 周回 → ゾーン → 距離の節目 の順）
  function crossedMilestones(prevX, x) {
    var out = [], i;
    if (!(x > prevX)) return out;
    for (i = 0; i < MILESTONES.length; i++) if (prevX < MILESTONES[i].d && x >= MILESTONES[i].d) out.push(MILESTONES[i]);
    var n0 = Math.max(0, Math.floor((prevX - STADIUM_END) / ZONE_LEN) + 1), n1 = Math.floor((x - STADIUM_END) / ZONE_LEN);
    for (var n = n0; n <= n1; n++) {
      var d = STADIUM_END + n * ZONE_LEN, k = n % LOOP.length, lap = Math.floor(n / LOOP.length) + 1;
      if (d <= prevX) continue;
      if (k === 0 && lap >= 2) out.push({ d: d, text: lap + '周目突入！', type: 'lap', lap: lap });
      out.push({ d: d, text: LOOP[k].enter, type: 'zone', zone: LOOP[k].kind, area: LOOP[k].area, lap: lap });
    }
    for (var m = Math.floor(prevX / MARK_EVERY) + 1; m * MARK_EVERY <= x; m++) out.push({ d: m * MARK_EVERY, text: (m * MARK_EVERY) + 'm 突破！', type: 'mark' });
    var ord = { fixed: 0, lap: 1, zone: 2, mark: 3 };
    out.sort(function (a, b) { return a.d - b.d || ord[a.type] - ord[b.type]; });
    return out;
  }
  function milestoneFor(x) {        // 到達済みで最大の固定マイルストーン（なければ null）
    var m = null;
    for (var i = 0; i < MILESTONES.length; i++) if (x >= MILESTONES[i].d) m = MILESTONES[i];
    return m;
  }

  // ---------- 上昇気流の帯（気流帯）----------
  // 帯の中心高度 = 基準線 + 正弦の波打ち。基準線は 0〜300m で 122→90m、450m で 78m になり以後一定。
  // v6：難易度（半幅・波打ちの振幅と波長・気流ゲージの溜まり速さと減り方）は距離の連続ランプではなく「いまのゾーン」で決まる階段。
  //   ゾーン通し番号 n（0 = 1 周目の街、8 = 2 周目の街 …。競技場は −1）ごとの値。
  //   1 周目は表の値、2 周目以降はゾーンごとに STEP ずつ難しくなり、CAP（v5 の最終値）で頭打ち。
  //   ゾーン境界の前後 BLEND m で前後の値をなめらかにつなぐ（急に跳ねない）。
  var BAND = {
    H0: 122, KNEE: 300, H_KNEE: 90, SLOPE2: 0.08, BASE_FLOOR: 78,
    HW_START: 4, FORM: 90,          // 踏み切り直後は細く（半幅 4m）、90m で全幅になる（v6：全幅が 20m になったので v5 の 60m から延ばし、斜面との間隔を保つ）
    BLEND: 25,                      // 境界の前後 25m（計 50m）でブレンド
    KEYS: ['HW', 'AMP', 'WL', 'CHG', 'DEC'],
    STADIUM: { HW: 20, AMP: 4, WL: 340, CHG: 0.6, DEC: 0.5 },       // 競技場（0〜300m）。v5 の序盤の波（振幅 4m・波長 340m）
    //            街     草原   大都会  森     砂漠   村     雪原   溶岩
    HW:   [20,   18,    16,    14,    12.5,  11,    10,    9],     // 帯の半幅（m）
    AMP:  [5,    6,     7,     8,     9,     10,    11,    12],    // 波の振幅（m）
    WL:   [330,  315,   300,   285,   270,   258,   246,   235],   // 波長（m）
    CHG:  [0.8,  0.72,  0.65,  0.59,  0.54,  0.5,   0.47,  0.45],  // 気流ゲージの溜まり速度（/s。v5 は一律 0.45）
    DEC:  [0.15, 0.22,  0.3,   0.4,   0.52,  0.66,  0.82,  1],     // 帯の下・横でのゲージの減り方（v5 の CHG_DECAY に掛ける倍率）
    STEP: { HW: -0.5, AMP: 0.25, WL: -2.5, CHG: 0, DEC: 0 },        // 2 周目以降、ゾーンごとの変化
    CAP:  { HW: 5.5,  AMP: 14,   WL: 215,  CHG: 0.45, DEC: 1 }      // 下限 / 上限（v5 の最終値）
  };
  // ゾーン通し番号 n の値（階段の 1 段）。n < 0 は競技場
  function stairAt(key, n) {
    var t = BAND[key], last = t.length - 1;
    if (n < 0) return BAND.STADIUM[key];
    if (n <= last) return t[n];
    var v = t[last] + BAND.STEP[key] * (n - last), cap = BAND.CAP[key];
    return BAND.STEP[key] < 0 ? Math.max(cap, v) : Math.min(cap, v);
  }
  // 階段がこれ以上変わらなくなるゾーン番号（以後は一定）
  var STAIR_END = (function () {
    var n = BAND.HW.length - 1;
    while (n < 1000 && BAND.KEYS.some(function (k) { return stairAt(k, n) !== stairAt(k, n + 1); })) n++;
    return n;
  })();
  function zoneNum(x) { return x < STADIUM_END ? -1 : Math.floor((x - STADIUM_END) / ZONE_LEN); }
  // 距離 x の値（境界 b の前後 BLEND m は smoothstep で前後の段をつなぐ。b ちょうどで中間値）
  function stairValue(key, x) {
    var n = zoneNum(x), v = stairAt(key, n), B = BAND.BLEND;
    var bPrev = n < 0 ? -1e9 : STADIUM_END + n * ZONE_LEN, bNext = STADIUM_END + (n + 1) * ZONE_LEN;
    if (x > bNext - B) return v + (stairAt(key, n + 1) - v) * smoothstep(bNext - B, bNext + B, x);
    if (x < bPrev + B) { var p = stairAt(key, n - 1); return p + (v - p) * smoothstep(bPrev - B, bPrev + B, x); }
    return v;
  }
  // ゾーン（通し番号 n。−1 = 競技場）の難しさ。表示・テスト用
  function zoneDifficulty(n) {
    var k = ((n % LOOP.length) + LOOP.length) % LOOP.length;
    return { n: n, lap: n < 0 ? 1 : Math.floor(n / LOOP.length) + 1, area: n < 0 ? '競技場' : LOOP[k].area, from: n < 0 ? 0 : STADIUM_END + n * ZONE_LEN,
      halfWidth: stairAt('HW', n), amplitude: stairAt('AMP', n), wavelength: stairAt('WL', n), chargeRate: stairAt('CHG', n), decayMul: stairAt('DEC', n) };
  }
  function bandHalfWidth(x) {
    var hw = stairValue('HW', x);
    return x < BAND.FORM ? BAND.HW_START + (hw - BAND.HW_START) * clamp(x / BAND.FORM, 0, 1) : hw;
  }
  function bandAmplitude(x) { return stairValue('AMP', x); }
  function bandChargeRate(x) { return stairValue('CHG', x); }
  function bandDecayMul(x) { return stairValue('DEC', x); }
  // 波の周波数（1/m）は区分線形（境界の前後 BLEND m で前後の値を線形につなぐ）。位相 = 2π ∫ 周波数 dx（台形の閉形式。位相は連続）
  var FREQ_KNOTS = (function () {
    var K = [[0, 1 / stairAt('WL', -1)]];
    for (var n = 0; n <= STAIR_END; n++) {
      var b = STADIUM_END + n * ZONE_LEN;
      K.push([b - BAND.BLEND, 1 / stairAt('WL', n - 1)], [b + BAND.BLEND, 1 / stairAt('WL', n)]);
    }
    return K;
  })();
  function freqKnots() { return FREQ_KNOTS; }
  function bandFreq(x) {
    var K = freqKnots();
    if (x <= 0) return K[0][1];
    for (var i = 0; i < K.length - 1; i++) if (x < K[i + 1][0]) return K[i][1] + (K[i + 1][1] - K[i][1]) * (x - K[i][0]) / (K[i + 1][0] - K[i][0]);
    return K[K.length - 1][1];
  }
  function bandWavelength(x) { return 1 / bandFreq(x); }
  function bandPhase(x) {
    var K = freqKnots(), c = 0;
    if (x <= 0) return 2 * Math.PI * x * K[0][1];
    for (var i = 0; i < K.length - 1; i++) {
      var a = K[i][0], b = K[i + 1][0];
      if (x <= a) break;
      var e = Math.min(x, b), fe = K[i][1] + (K[i + 1][1] - K[i][1]) * (e - a) / (b - a);
      c += (e - a) * (K[i][1] + fe) / 2;
    }
    var last = K[K.length - 1];
    if (x > last[0]) c += (x - last[0]) * last[1];
    return 2 * Math.PI * c;
  }
  function bandOffset(x) { return bandAmplitude(x) * Math.sin(bandPhase(x)); }      // 基準線からの上下（m）
  function bandBase(x) {
    return x < BAND.KNEE ? BAND.H0 - (BAND.H0 - BAND.H_KNEE) * x / BAND.KNEE : Math.max(BAND.BASE_FLOOR, BAND.H_KNEE - BAND.SLOPE2 * (x - BAND.KNEE));
  }
  function bandCenter(x) { return bandBase(x) + bandOffset(x); }
  // 帯との関係。rel: 'in'（帯の中）/ 'above'（帯は上＝ジャンパーが下にいる）/ 'below'（帯は下）
  function bandStatus(x, h) {
    var c = bandCenter(x), hw = bandHalfWidth(x), dy = h - c, a = Math.abs(dy);
    var rel = x < 0 ? 'none' : a <= hw ? 'in' : dy < 0 ? 'above' : 'below';
    return { center: c, hw: hw, dy: dy, inBand: rel === 'in', rel: rel, excess: Math.max(0, a - hw), closeness: rel === 'in' ? 1 - a / hw : 0 };
  }
  // 周回ごとの帯の難しさ（その周の街の入口での値。表示・テスト用）
  function lapDifficulty(lap) {
    var n = (lap - 1) * LOOP.length, d = zoneDifficulty(n);
    return { lap: lap, x: d.from, halfWidth: d.halfWidth, amplitude: d.amplitude, wavelength: d.wavelength, chargeRate: d.chargeRate };
  }
  // 帯の中心へ向けたピッチ（先読み τ 秒の予測高度と、先の帯中心との差で比例制御）。
  // テストの帯追従ボットと、画面テスト用のデバッグ自動操縦（?debug のみ）が共用する。noGuard = 失速よけ無し（v4 のボットと同じ）
  var AUTO_STALL_MARGIN = 0;
  function autoPitch(f, aim, minP, noGuard) {
    var tau = 1.4, ahead = f.x + f.vx * tau, want = bandCenter(ahead) + (aim || 0), pred = f.h - f.sink * tau;
    var now = bandCenter(f.x) + (aim || 0) - f.h;
    var p = clamp((want - pred) * 0.22 + now * 0.1, -1, 1), lo = minP == null ? -0.42 : minP;
    if (p < lo) p = lo;
    if (noGuard) return p;
    var cap = clamp((f.vx - FLIGHT.V_STALL - AUTO_STALL_MARGIN) * 0.15 + 0.4, 0.4, 1);   // 失速の手前ではフレアを弱める（上手い人は速度を落としすぎない）
    return p > cap ? cap : p;
  }

  // 維持率 k のボット（tests/sim.js と、画面テスト用のデバッグ自動操縦 autopilot({ keep }) が共用）：
  // 1.5 秒ごとに確率 k で帯を追い、それ以外は帯の下へ外れた高さ（下の縁の 8m 下）を狙う（帯を見失った状態。失速よけ無し）。s はボットの状態、r は乱数
  function keeperPitch(f, s, r, k) {
    if (s.until == null || f.t >= s.until) { s.until = f.t + 1.5; s.on = r() < k; }
    if (s.on) return autoPitch(f, 0);
    return autoPitch(f, -(bandHalfWidth(f.x) + 8), -0.6, true);
  }

  // ---------- 飛行物理（滑空比モデル。ゲーム用）----------
  // 操作はピッチ p（−1 = ダイブ 〜 0 = 普通 〜 +1 = フレア）。
  //  フレア：滑空比が上がり沈下が緩むが、速度平衡点が下がって減速。遅くなりすぎると失速（滑空比が急落）。
  //  ダイブ：滑空比が下がって高度を失うが、加速する。
  // 気流ゲージ（charge 0..1）：帯の中で溜まり（中心ほど速い）、帯の外で減る。溜まっているほど沈下を打ち消し、速度も維持する。
  // v7：風・ブレ・転倒は無い。v6 で「好条件（向かい風 +3 m/s 前後）」だった飛びを、風なしの標準にした（V0・GR_BASE。下の README の表）。
  var FLIGHT = {
    V0: 45.6,            // 初速（power 1）。v7：v6 の 44 × 向かい風 +3 m/s 相当の 1.036
    POP_V: 11,           // 踏み切りの跳ね上がり初速（m/s、power 比例）
    GR_BASE: 1.07,       // 滑空比の全体倍率（v7 で追加。v6 の向かい風 +3 m/s 相当は 1.09 だが、ブレの滑空比低下が無くなった分を差し引いて 1.07 に調整）
    LEAN_NEU: 22, LEAN_SPAN: 20, LEAN_MAX: 45, // 姿勢角（前傾）= LEAN_NEU − LEAN_SPAN·p（ダイブ 42° 〜 フレア 2°）
    V_NEU: 37.128, V_PITCH: 26, V_FOLLOW: 0.76,     // 速度平衡点 = V_NEU − V_PITCH·p（+ 気流）
    GR_NEU: 0.6, GR_PITCH: 0.892, GR_PITCH2: 0.509, GR_MIN: 0.3,    // 滑空比 = GR_NEU + GR_PITCH·p
    V_REF: 40, V_STALL: 22, STALL_POW: 3.183,       // 失速速度未満で滑空比と揚力が急落
    SINK_FOLLOW: 0.7, LIFT_FOLLOW: 6, LIFT_UP: 0.791, LIFT_UP_LO: 0.544, SPD_EDGE: 0, SPD_POW: 3, CHG_POW: 2.5, CHG_DECAY_HI: 4, CHG_START: 0.611, LIFT_ABOVE: 0,
    CHG_EDGE: 0.05, CHG_DECAY: 0.036,    // 帯の中：bandChargeRate(x)·(EDGE + (1−EDGE)·中心度)/s（v6：ゾーン階段）、帯の外：−DECAY/s
    LIFT_SINK: 4.87, LIFT_V: 3.112,                    // ゲージ^CHG_POW × LIFT_SINK が揚力の基礎（帯で溜めた分だけ沈下を打ち消す）、LIFT_V は速度平衡点への寄与
    FLARE_LIFT: 90,                             // ゲージ × フレア量 × FLARE_LIFT の追加揚力（揚力の主役。帯の中でフレア＝沈下が止まり、上昇もできる）
    LIFT_EDGE: 1, LIFT_OUT: 0.643,            // 揚力の効き：帯の中 1（＋中心からのずれで補正）、帯の下にいるとき 0.643、帯の上にいるとき 0
    LAND_GR: 1.0         // 着地操作後は急降下
  };
  var DT = 1 / 120;

  function leanForPitch(p) { return clamp(FLIGHT.LEAN_NEU - FLIGHT.LEAN_SPAN * clamp(p, -1, 1), 0, FLIGHT.LEAN_MAX); }
  function grFor(p) { p = clamp(p, -1, 1); return Math.max(FLIGHT.GR_MIN, FLIGHT.GR_NEU + FLIGHT.GR_PITCH * p + FLIGHT.GR_PITCH2 * Math.max(0, p) * Math.max(0, p)); }
  function vEqFor(p, charge) { return FLIGHT.V_NEU - FLIGHT.V_PITCH * clamp(p, -1, 1) + FLIGHT.LIFT_V * (charge || 0); }
  // 気流ゲージの増減（/s）。帯の中はプラス（中心ほど大）、外はマイナス
  function chargeRate(x, h) {
    var b = bandStatus(x, h);
    if (b.rel === 'none') return -FLIGHT.CHG_DECAY;   // 踏み切り前（x < 0）
    if (b.inBand) return bandChargeRate(x) * (FLIGHT.CHG_EDGE + (1 - FLIGHT.CHG_EDGE) * b.closeness);
    return b.rel === 'below' ? -FLIGHT.CHG_DECAY_HI : -FLIGHT.CHG_DECAY * bandDecayMul(x);   // v6：帯の下での減り方はゾーン階段
  }

  // ゲージによる揚力の効き（帯の中心ほど強い）
  function liftFactor(b) {
    if (!b.inBand) return b.rel === 'below' ? FLIGHT.LIFT_ABOVE : FLIGHT.LIFT_OUT;
    return clamp(FLIGHT.LIFT_EDGE + (1 - FLIGHT.LIFT_EDGE) * b.closeness + FLIGHT.LIFT_UP * (b.dy > 0 ? b.dy : b.dy * FLIGHT.LIFT_UP_LO) / b.hw, 0, 2);
  }
  // opts: { power, pitch }（v7：風・助走速度の倍率は無い）
  function createFlight(opts) {
    var power = opts.power;
    var v0 = FLIGHT.V0 * (0.6 + 0.4 * power);
    var p = opts.pitch || 0;
    return { t: 0, x: 0, h: TABLE_H, vx: v0, sink: -FLIGHT.POP_V * power, sinkBase: -FLIGHT.POP_V * power, lift: 0, pitch: p, lean: leanForPitch(p),
      charge: FLIGHT.CHG_START * power, power: power, band: bandStatus(0, TABLE_H), flyT: 0, inBandT: 0,
      mode: 'fly', landPressedAt: null, touched: false, maxH: TABLE_H, clearance: 4 };
  }
  function setPitch(f, p) { if (f.mode === 'fly') { f.pitch = clamp(p, -1, 1); f.lean = leanForPitch(f.pitch); } }
  function keepRate(f) { return f.flyT > 0 ? f.inBandT / f.flyT : 0; }
  // 「着地」ボタン：テレマークの体勢に入って降りる（mode 'landing'）。押さなくても地面に達すればテレマーク着地になる
  function pressLand(f) {
    if (f.mode !== 'fly' || f.touched) return false;
    f.mode = 'landing'; f.landPressedAt = f.x;
    return true;
  }
  // 1 サブステップ。返り値: イベント配列
  function stepFlight(f, dt) {
    var ev = [];
    if (f.touched) return ev;
    f.t += dt;
    var b = bandStatus(f.x, f.h);
    f.band = b;
    var gr, vEq, lift = 0, follow = 4;
    if (f.mode === 'fly') {
      f.flyT += dt; if (b.inBand) f.inBandT += dt;
      f.charge = clamp(f.charge + chargeRate(f.x, f.h) * dt, 0, 1);
      gr = grFor(f.pitch);
      vEq = vEqFor(f.pitch, f.charge * (b.inBand ? FLIGHT.SPD_EDGE + (1 - FLIGHT.SPD_EDGE) * Math.pow(b.closeness, FLIGHT.SPD_POW) : 0));
      lift = Math.pow(f.charge, FLIGHT.CHG_POW) * (FLIGHT.LIFT_SINK + FLIGHT.FLARE_LIFT * Math.max(0, f.pitch)) * liftFactor(b);
      follow = FLIGHT.SINK_FOLLOW;
    } else {   // landing：テレマークの体勢で降りる
      gr = FLIGHT.LAND_GR; vEq = FLIGHT.V_NEU - FLIGHT.V_PITCH;
      f.lean += (8 - f.lean) * (1 - Math.exp(-6 * dt));
      f.charge = Math.max(0, f.charge - FLIGHT.CHG_DECAY * 3 * dt);
    }
    f.vx += (vEq - f.vx) * (1 - Math.exp(-FLIGHT.V_FOLLOW * dt));
    var stall = f.vx < FLIGHT.V_STALL ? Math.pow(f.vx / FLIGHT.V_STALL, FLIGHT.STALL_POW) : 1;
    lift *= stall;                     // 失速すると気流の揚力も抜ける（フレア固定で帯に居座れない）
    var grEff = gr * clamp(f.vx / FLIGHT.V_REF, 0.6, 1.5) * stall * FLIGHT.GR_BASE;
    // 素の沈下（重力的。ゆっくり立ち上がる＝放物線に近い弾道）と、気流の揚力（応答が速い＝操作で効く）を分ける
    f.sinkBase += (f.vx / grEff - f.sinkBase) * (1 - Math.exp(-follow * dt));
    f.lift += (lift - f.lift) * (1 - Math.exp(-FLIGHT.LIFT_FOLLOW * dt));
    f.sink = f.sinkBase - f.lift;
    var px = f.x;
    f.x += f.vx * dt;
    f.h -= f.sink * dt;
    if (f.h > f.maxH) f.maxH = f.h;
    var gh = ground(f.x);
    f.clearance = f.h - gh;
    var ms = crossedMilestones(px, f.x);
    for (var i = 0; i < ms.length; i++) ev.push({ type: 'milestone', m: ms[i] });
    if (f.h <= gh) { f.h = gh; f.touched = true; f.clearance = 0; ev.push({ type: 'touch' }); }
    return ev;
  }

  // ---------- 着地（v7：無条件にテレマーク成功）----------
  // 「着地」ボタンで降りても（byButton）、高度が尽きて地面に達しても、どのゾーン・どの姿勢でも必ず成功する。乱数は使わない。
  function landingLabel(zone) { return zone.name + 'に着地！'; }
  function judgeLanding(f) {
    var zone = zoneAt(f.x), info = zoneInfo(f.x);
    return { success: true, telemark: true, byButton: f.mode === 'landing', zone: zone, distance: f.x, keepRate: keepRate(f),
      maxH: f.maxH, area: info.area, lap: info.lap, landLabel: landingLabel(zone) };
  }

  // ---------- ゲーム全体の状態機械（描画側・テスト共通）----------
  // phase: title → inrun（助走・踏み切り）→ flight → landed（テレマーク着地の演出）→ result
  // seed は互換のために受け取るだけ（v7 のゲームは乱数を使わない）
  var LANDED_TIME = 2.2;   // テレマークで滑って止まるまでの演出時間（ゲーム内の秒）
  function createGame(seed) {
    var G = { seed: seed || 1, phase: 'title', events: [], best: 0 };
    function emit(e) { G.events.push(e); }

    // 「はじめる」「もう一度」：風待ちは無く、直接助走が始まる
    G.start = function () {
      G.phase = 'inrun'; G.inrunT = 0;
      G.flight = null; G.takeoff = null; G.result = null; G.reached = null; G.lap = 1; G.landedT = 0;
      emit({ type: 'phase', phase: 'inrun' });
      return true;
    };
    function takeoff(offset) {
      G.takeoff = evaluateTakeoff(offset);
      G.flight = createFlight({ power: G.takeoff.power });
      G.phase = 'flight'; G.reached = null;
      emit({ type: 'takeoff', takeoff: G.takeoff });
    }
    G.tap = function () {          // 踏み切りボタン/タップ
      if (G.phase !== 'inrun' || G.inrunT < TAP_IGNORE) return false;
      takeoff(G.inrunT - INRUN_TIME);
      return true;
    };
    G.setPitch = function (p) { if (G.flight) setPitch(G.flight, p); };
    G.land = function () {
      if (G.phase !== 'flight') return false;
      var ok = pressLand(G.flight);
      if (ok) emit({ type: 'landPress' });
      return ok;
    };
    G.step = function (dt) {
      var n = Math.max(1, Math.ceil(dt / DT)), h = dt / n;
      for (var i = 0; i < n; i++) sub(h);
    };
    function sub(dt) {
      if (G.phase === 'inrun') {
        G.inrunT += dt;
        if (G.inrunT > INRUN_TIME + LATE_MAX) takeoff(null);
      } else if (G.phase === 'flight') {
        var wasIn = G.flight.band && G.flight.band.inBand;
        var ev = stepFlight(G.flight, dt);
        if (G.flight.mode === 'fly' && G.flight.band.inBand !== wasIn) ev.unshift({ type: G.flight.band.inBand ? 'bandIn' : 'bandOut' });
        for (var i = 0; i < ev.length; i++) {
          emit(ev[i]);
          if (ev[i].type === 'milestone') { G.reached = ev[i].m; if (ev[i].m.type === 'lap') G.lap = ev[i].m.lap; }
          if (ev[i].type === 'touch') {
            var res = judgeLanding(G.flight);
            res.milestone = milestoneFor(res.distance);
            res.takeoff = G.takeoff;
            G.result = res; G.phase = 'landed'; G.landedT = 0;
            // v7：結果は常に成功。飛距離がベストを超えたら毎回更新する
            if (res.distance > G.best) { res.newBest = true; G.best = res.distance; }
            emit({ type: 'landed', result: res });
          }
        }
      } else if (G.phase === 'landed') {
        G.landedT += dt;
        if (G.landedT >= LANDED_TIME) { G.phase = 'result'; emit({ type: 'phase', phase: 'result' }); }
      }
    }
    G.drain = function () { var e = G.events; G.events = []; return e; };
    return G;
  }

  return {
    rng: rng, clamp: clamp, smoothstep: smoothstep,
    INRUN_TIME: INRUN_TIME, LATE_MAX: LATE_MAX, TAP_IGNORE: TAP_IGNORE, TAKEOFF: TAKEOFF, evaluateTakeoff: evaluateTakeoff, inrunPos: inrunPos,
    TABLE_H: TABLE_H, STADIUM_END: STADIUM_END, STADIUM_PARTS: STADIUM_PARTS, LOOP: LOOP, ZONE_LEN: ZONE_LEN, CYCLE: CYCLE, ZONES: ZONES,
    zoneInfo: zoneInfo, lapAt: lapAt, zoneAt: zoneAt, ground: ground, zoneFloor: zoneFloor, cellAt: cellAt, CELL: CELL, hash: hash,
    MILESTONES: MILESTONES, MARK_EVERY: MARK_EVERY, crossedMilestones: crossedMilestones, milestoneFor: milestoneFor,
    BAND: BAND, bandHalfWidth: bandHalfWidth, bandAmplitude: bandAmplitude, bandWavelength: bandWavelength, bandFreq: bandFreq, bandPhase: bandPhase,
    bandOffset: bandOffset, bandBase: bandBase, bandCenter: bandCenter, bandStatus: bandStatus, lapDifficulty: lapDifficulty, keeperPitch: keeperPitch,
    zoneDifficulty: zoneDifficulty, stairAt: stairAt, stairValue: stairValue, zoneNum: zoneNum, STAIR_END: STAIR_END, bandChargeRate: bandChargeRate, bandDecayMul: bandDecayMul, autoPitch: autoPitch,
    FLIGHT: FLIGHT, DT: DT, leanForPitch: leanForPitch, grFor: grFor, vEqFor: vEqFor, chargeRate: chargeRate, liftFactor: liftFactor,
    createFlight: createFlight, setPitch: setPitch, keepRate: keepRate, pressLand: pressLand, stepFlight: stepFlight,
    LANDED_TIME: LANDED_TIME, landingLabel: landingLabel, judgeLanding: judgeLanding, createGame: createGame
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SkiLogic;
