// Playwright 画面テスト（v7：風・ブレ・着地の失敗を廃止、テレマーク着地。v3〜v6 の項目を継続）： npm run test:screen（= node tests/screens.js）
// ブラウザの起動は tests/pw.js だけ（playwright-core ＋ Google Chrome。環境変数 PW_CHROME_PATH で実行ファイルを変えられる）。
// 進め方：?debug の window.__game を manual(true) にして、ゲーム内の時間を __game.advance / step で進める（実時間の待ちに頼らない）。
//   until(cond) … 1/60 秒ずつ進めて cond が真になったら止め、1 回描画する。settle(n) … 時間は止めたまま姿勢・カメラの補間だけ進めて描画する。
// 1 本目：タイトル → 実クリックで「はじめる」→ 風待ちを経ずに助走 → 端で実クリック（PERFECT）
//        → 帯のリボンが描画されていること → 帯追従の自動操縦（?debug のみ）でマイルストーン・ゾーン突入バナー（HUD に風・成功率・ブレが無い）
//        → 草原の上で実クリックで着地 → テレマーク着地の演出（足の前後の開き）→ 結果（成功表示）・ベスト保存
// 2 本目：もう一度 → そのまま助走 → タップなし（AUTO）→ フレア/ダイブの姿勢比較 → 帯の中/上/下のインジケータ → 実ドラッグ・▲▼ボタン・キーでピッチ
//        → ▼長押しでダイブし続ける（見た目のふらつきは出るが崩れない）→ 地面に達してもテレマーク着地で成功（ベストより短いので据え置き）
// 3 本目（v4）：PERFECT 踏み切りでも、飛行中ピッチ入力ゼロ（無操作）なら K点あたり（80〜150m）にテレマーク着地する
// 5 本目（v6）：維持率 k=0.5 のボット（下手なキーパー相当）の自動操縦で街を越えて草原へ → 帯のリボンの太さが半幅に連動（草原 vs 2 周目の砂漠）
// 4 本目（v5）：実クリックで踏み切り → 自動操縦。デバッグの teleport で 8 ゾーンを撮影 → 溶岩→街の境界を実際に飛んで「2周目突入！」
//        → 5000m 超・9000m で描画統計（描画コール・三角形・ジオメトリ数）が序盤と同じか → 溶岩地帯で実クリック着地 → テレマーク成功「溶岩地帯に着地！」・ベスト更新
// 実時間に頼る箇所は 2 つだけ：FPS 計測（rAF を 5 秒数える。ゲームの時間は止める）と、manual(true) で rAF が状態を進めないことの確認（数フレーム）。
const path = require('path');
const fs = require('fs');
const { chromium } = require('./pw.js');

const OUT = path.resolve(__dirname, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT, f));   // 前回分を消す
const FILE = 'file://' + path.resolve(__dirname, '../index.html');
const SEED = 7;
let flyTop = 0;
const checks = [], errors = [], requests = [], shots = [], metrics = {};
const log = (...a) => console.log(...a);
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok }); log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  ' + detail : ''}`); };

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 693 }, deviceScaleFactor: 1, hasTouch: false });   // 9:16
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => { const u = r.url(); if (!/^(file|data|blob):/.test(u)) requests.push(u); });
  const S = () => page.evaluate(() => window.__game.state());
  const JP = () => page.evaluate(() => window.__game.jumper());
  // ゲーム内の時間を 1/60 秒ずつ進め、cond(arg) が真になったら止めて 1 回描画する（maxSec はゲーム内の秒）
  const until = async (cond, arg = null, maxSec = 120, soft = false) => {
    const r = await page.evaluate(({ src, arg, maxSec }) => {
      const c = (0, eval)('(' + src + ')'); let t = 0;
      while (!c(arg) && t < maxSec) { __game.advance(1 / 60); t += 1 / 60; }
      const ok = !!c(arg); __game.step(0); return { ok, t };
    }, { src: cond.toString(), arg, maxSec });
    if (!r.ok && !soft) throw new Error(`until: ${maxSec}s（ゲーム内）で条件が満たされない: ${cond.toString().slice(0, 120)}`);
    return r;
  };
  const draw = () => page.evaluate(() => __game.step(0));
  const settle = (n = 8) => page.evaluate(n => __game.settle(n), n);
  const shot = async name => { const p = path.join(OUT, name + '.png'); await page.screenshot({ path: p }); shots.push(p); log('    [shot] ' + name + '.png'); };
  const topOf = sel => page.evaluate(s => { const e = document.querySelector(s), a = document.getElementById('app').getBoundingClientRect(); return e.getBoundingClientRect().top - a.top; }, sel);
  const txt = id => page.evaluate(id => document.getElementById(id).innerText, id);
  const inView = (j, maxY) => ['head', 'hip', 'feet', 'tipL', 'tipR'].every(k => j[k].x > 0 && j[k].x < j.W && j[k].y > 0 && j[k].y < maxY && j[k].z < 1);
  const fmtJ = j => `head(${j.head.x.toFixed(0)},${j.head.y.toFixed(0)}) feet(${j.feet.x.toFixed(0)},${j.feet.y.toFixed(0)}) tips ${j.tipL.x.toFixed(0)}/${j.tipR.x.toFixed(0)}`;
  const bannerBox = () => page.evaluate(() => {
    const s = document.querySelector('#banner span'), app = document.getElementById('app').getBoundingClientRect();
    if (!s) return null; const r = s.getBoundingClientRect();
    return { text: s.textContent, top: r.top - app.top, bottom: r.bottom - app.top, H: app.height };
  });
  // バナーの CSS アニメーション（pop 1.1 秒）を、拡大が収まった 0.4 秒の位置で止める／再開する（実時間の待ちの代わり）
  const poseBanner = () => page.evaluate(() => { const s = document.querySelector('#banner span'); if (s) for (const a of s.getAnimations()) { a.pause(); a.currentTime = 400; } });
  const resumeBanner = () => page.evaluate(() => { const s = document.querySelector('#banner span'); if (s) for (const a of s.getAnimations()) a.play(); });
  // FPS（rAF の間隔を実時間で ms 数える）。計測中だけ manual を外し、timeScale 0 でゲームの時間は止めておく
  const fps = (ms) => page.evaluate(ms => new Promise(res => {
    __game.timeScale(0); __game.manual(false);
    const d = []; let last = performance.now(); const t0 = last;
    (function f(now) { d.push(now - last); last = now; if (now - t0 < ms) requestAnimationFrame(f); else {
      __game.manual(true); __game.timeScale(1);
      d.shift(); const s = d.slice().sort((a, b) => a - b), avg = d.reduce((a, b) => a + b, 0) / d.length;
      res({ frames: d.length, fps: 1000 / avg, medianMs: s[s.length >> 1], p95Ms: s[Math.floor(s.length * 0.95)] }); } })(last);
  }), ms);
  const rafFrames = (n) => page.evaluate(n => new Promise(r => { let k = 0; (function f() { if (++k >= n) r(); else requestAnimationFrame(f); })(); }), n);
  // WebGL キャンバスの画素（縮小）を取る（帯の表示/非表示の差分用）
  const canvasPixels = () => page.evaluate(() => {
    const cv = document.getElementById('cv'), c = document.createElement('canvas'); c.width = 130; c.height = 231;
    const x = c.getContext('2d'); x.drawImage(cv, 0, 0, c.width, c.height); return Array.from(x.getImageData(0, 0, c.width, c.height).data);
  });
  // 助走の端（INRUN_TIME の 0.01 秒手前）までゲーム内の時間で進め、実クリックで踏み切る
  const box0 = async () => page.locator('#app').boundingBox();
  const takeoffClick = async () => {
    await until(() => __game.state().inrunT >= __game.L.INRUN_TIME - 0.01, null, 30);
    const b = await box0();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.4);
  };

  // ---------- ?debug なしではフックが無い ----------
  await page.goto(FILE);
  await rafFrames(3);
  const nodbg = await page.evaluate(() => ({ hook: typeof window.__game, old: typeof window.__ski }));
  check('?debug なしでは window.__game（旧 __ski も）が存在しない', nodbg.hook === 'undefined' && nodbg.old === 'undefined', `typeof __game = ${nodbg.hook}, __ski = ${nodbg.old}`);

  // ---------- 1 本目 ----------
  await page.goto(FILE + `?debug&seed=${SEED}`);
  await page.waitForFunction(() => window.__game);
  await page.evaluate(() => __game.manual(true));
  await settle(6);
  // manual(true) の間は rAF でゲームが進まず、step(dt) でだけ進む
  {
    const t0 = (await S()).time; await rafFrames(4); const t1 = (await S()).time;
    await page.evaluate(() => __game.step(0.25)); const t2 = (await S()).time;
    check('__game.manual(true) の間は rAF で進まず、step(0.25) でゲーム内時間が 0.25 秒進む', t1 === t0 && Math.abs(t2 - t1 - 0.25) < 1e-9, `rAF 4 フレーム後 ${t0.toFixed(3)}→${t1.toFixed(3)}、step 後 ${t2.toFixed(3)}`);
  }
  await page.evaluate(() => __game.drainEvents());
  const gl0 = await page.evaluate(() => __game.gl()), cs0 = await page.evaluate(() => __game.canvasStats());
  check('WebGL で 3D が描画されている（タイトル）', gl0.webgl2 && gl0.calls > 10 && cs0.std > 10 && cs0.colors > 30, `WebGL2=${gl0.webgl2} drawCalls=${gl0.calls} tris=${gl0.triangles} / canvas σ=${cs0.std.toFixed(1)} 色数=${cs0.colors}`);
  metrics.title = gl0;
  await shot('01_title');
  const tt = await page.evaluate(() => ({ h1: document.querySelector('#title h1').innerText.replace(/\s+/g, ' ').trim(), all: document.body.innerText, docTitle: document.title, ogTitle: (document.querySelector('meta[property="og:title"]') || {}).content }));
  check('タイトル画面：タイトル・はじめるボタン・遊び方（気流の帯）', tt.h1 === 'スキージャンプ 風に乗って飛べ' && await page.isVisible('#startBtn') && tt.all.includes('気流の帯'), `h1="${tt.h1}"`);
  check('<title>・og:title が新タイトル「スキージャンプ 風に乗って飛べ」', tt.docTitle === 'スキージャンプ 風に乗って飛べ' && tt.ogTitle === 'スキージャンプ 風に乗って飛べ', `title="${tt.docTitle}" og="${tt.ogTitle}"`);
  check('画面に旧タイトル（海を越えろ）が残っていない', !tt.all.includes('海を越えろ') && !tt.docTitle.includes('海を越えろ'));
  const NG = ['debug', 'seed', 'DEBUG', 'GR', 'wobble', 'gust', '突風', '__ski', '__game', 'autopilot'];
  check('画面のどこにもデバッグ/内部仕様/突風の文字が無い', !NG.some(w => tt.all.includes(w)), JSON.stringify(NG.filter(w => tt.all.includes(w))));
  // v7：風・着地の失敗に関する文言（見えている文字だけを調べる。タイトルの「風に乗って飛べ」は残す）
  const NG7 = ['風待ち', '予報', '向かい風', '追い風', '無風', 'm/s', '着地成功率', '成功率', 'ブレ', '転倒', 'アウト', '溶岩はアウト', '度胸', '時間切れ'];
  const ng7 = text => { const t = text.replace(/ブレーキング/g, ''); return NG7.filter(w => t.includes(w)); };   // 「ブレーキングトラック」（着地点の名前）は除く
  const visibleText = () => page.evaluate(() => document.getElementById('app').innerText);
  const ngSeen = {};
  const scanNG = async label => { const t = await visibleText(), bad = ng7(t); if (bad.length) ngSeen[label] = bad; return bad; };
  check('v7：タイトルの遊び方は 2 つの判断（踏み切りのタイミング・姿勢コントロールで気流の帯）で、風・着地の成功率に触れない',
    tt.all.includes('踏み切りのタイミング') && tt.all.includes('姿勢コントロール') && tt.all.includes('気流の帯') && (await scanNG('title')).length === 0, JSON.stringify(ngSeen.title || []));

  {
    const dom = await page.evaluate(() => ({ wait: !!document.getElementById('wait'), goBtn: !!document.getElementById('goBtn'), windHud: !!document.getElementById('windHud'), chance: !!document.getElementById('chance'), wob: !!document.getElementById('wobBar'),
      hooks: ['go', 'setWind', 'setWobble'].filter(k => k in __game) }));
    check('v7：風待ち画面・スタートボタン・風 HUD・着地成功率・ブレゲージの要素が DOM に存在せず、__game に go/setWind/setWobble も無い', !dom.wait && !dom.goBtn && !dom.windHud && !dom.chance && !dom.wob && dom.hooks.length === 0, JSON.stringify(dom));
  }
  await page.evaluate(() => __game.drainEvents());
  await page.click('#startBtn');
  let s = await S();
  {
    const inrunT0 = s.inrunT;
    await page.evaluate(() => __game.step(1 / 60));   // 出来事は次の update で __game.drainEvents() 側へ渡る（画面の切り替えは描画時）
    const ev = await page.evaluate(() => __game.drainEvents()), phases = ev.filter(e => e.type === 'phase').map(e => e.phase);
    check('v7：はじめる → 風待ちを経ずに直接助走（phase=inrun、出来事の phase も inrun だけ）', s.phase === 'inrun' && inrunT0 === 0 && phases.join() === 'inrun' && await page.isVisible('#inrun'), `phase=${s.phase} 出来事 ${phases.join(',')}`);
  }
  await until(() => __game.state().inrunT > 0.5, null, 5);
  await settle(3);
  await shot('02_inrun_start');
  check('v7：助走の画面に風・成功率の表示が無い', (await scanNG('inrun')).length === 0, JSON.stringify(ngSeen.inrun || []));
  await until(() => __game.state().inrunT > 1.75, null, 10);
  await settle(4);
  await shot('03_inrun');
  j = await JP();
  check('助走：ジャンパーが踏み切りゲージより上に見え、ゲージ表示', inView(j, await topOf('#tapMsg')) && await page.isVisible('#gauge'), fmtJ(j));
  await takeoffClick();
  const box = await box0();
  s = await S();
  check('端で実クリック → PERFECT 踏み切り', s.phase === 'flight' && s.takeoff === 'PERFECT', `takeoff=${s.takeoff} inrunT=${s.inrunT.toFixed(3)}`);
  await page.evaluate(() => __game.advance(1 / 60));   // 踏み切りの出来事（PERFECT! の表示）は次の update で処理される
  check('踏み切り直後：PERFECT! 表示', ((await page.textContent('#grade').catch(() => '')) || '').includes('PERFECT'));
  await until(() => __game.G.flight.t > 0.32, null, 5);
  await settle(3);
  await shot('04_takeoff');

  // ---- 帯追従の自動操縦（デバッグフック）：突風なし。1 周目の草原まで ----
  await page.evaluate(() => { __game.autopilot(true); });
  await until(() => __game.G.flight.x > 150, null, 60);
  await settle(4);
  await shot('07_band_in_autopilot');
  flyTop = await topOf('#fly');
  const nat = await S(), natInd = await txt('bandInd'), natLift = await page.evaluate(() => parseFloat(document.getElementById('liftFill').style.width));
  check('自動操縦で帯に乗っている：インジケータ「帯の中！」・気流ゲージが溜まっている（強制なし）', nat.band === 'in' && natInd === '帯の中！' && natLift > 50, `x=${nat.x.toFixed(0)} 表示「${natInd}」 ゲージ ${natLift.toFixed(0)}%`);
  // 帯のリボンが 3D で描画されている（表示/非表示の画素差分と、帯中心の画面位置）
  const pxOn = await canvasPixels();
  await page.evaluate(() => __game.bandVisible(false)); await settle(4);
  const pxOff = await canvasPixels();
  await page.evaluate(() => __game.bandVisible(true)); await settle(4);
  let diff = 0; for (let i = 0; i < pxOn.length; i += 4) if (Math.abs(pxOn[i] - pxOff[i]) + Math.abs(pxOn[i + 1] - pxOff[i + 1]) + Math.abs(pxOn[i + 2] - pxOff[i + 2]) > 24) diff++;
  const frac = diff / (pxOn.length / 4);
  const bsc = await page.evaluate(() => [40, 120, 220].map(dx => __game.bandScreen(dx)));
  check('帯のリボンが描画されている（帯あり/なしで画面の画素が変わる）', frac > 0.05, `変化した画素 ${(frac * 100).toFixed(1)}%`);
  check('前方の帯の中心が画面内（HUD より上）に見える', bsc.every(p => p.x > 0 && p.x < 390 && p.y > 0 && p.y < flyTop && p.z < 1), bsc.map(p => `(${p.x.toFixed(0)},${p.y.toFixed(0)})`).join(' '));
  metrics.bandPixels = frac;
  const hudTxt = await page.evaluate(() => document.getElementById('fly').innerText + ' ' + document.getElementById('hud').innerText);
  check('v7：飛行 HUD：距離・気流ゲージ・帯インジケータ・周回/ゾーン・姿勢表示が出ている', /\d/.test(await txt('dist')) && hudTxt.includes('気流') && await page.isVisible('#liftBar') && (await txt('bandInd')).length > 0 && /周目・/.test(await txt('zoneHud')) && await page.isVisible('#leanCard'), hudTxt.replace(/\s+/g, ' ').slice(0, 90));
  check('v7：飛行 HUD に風・着地成功率・ブレの表示が無い', (await scanNG('flight')).length === 0 && !/風\s*[+−]/.test(hudTxt), JSON.stringify(ngSeen.flight || []) + ' / ' + hudTxt.replace(/\s+/g, ' ').slice(0, 80));
  await until(() => (document.querySelector('#banner span') || {}).textContent && document.querySelector('#banner span').textContent.includes('スタジアム超え'), null, 60);
  await poseBanner(); await settle(3);
  await shot('08_milestone');
  const bb = await bannerBox();
  check('マイルストーンのバナーは画面上部 25% 以内', bb && bb.bottom <= bb.H * 0.25 && bb.top >= 0, bb && `"${bb.text}" y ${bb.top.toFixed(0)}〜${bb.bottom.toFixed(0)} / 25%=${(bb.H * 0.25).toFixed(0)}`);
  await resumeBanner();
  await until(() => __game.state().x > 470, null, 60);
  metrics.fps = await fps(5000);
  await draw();
  metrics.flightGl = await page.evaluate(() => __game.gl());
  check('FPS 計測（飛行中。SwiftShader のソフトウェア描画なので実機の値ではない。描画が止まらず進むことだけ確認）', metrics.fps.frames >= 8, `${metrics.fps.fps.toFixed(1)} fps（中央値 ${metrics.fps.medianMs.toFixed(1)} ms、p95 ${metrics.fps.p95Ms.toFixed(1)} ms）drawCalls=${metrics.flightGl.calls} tris=${metrics.flightGl.triangles}`);
  await settle(3);
  await shot('08c_band_town');
  const sT = await S();
  check('v5：街の上空：HUD に「1周目・街」', sT.area === '街' && (await txt('zoneHud')).replace(/\s/g, '') === '1周目・街', `x=${sT.x.toFixed(0)} HUD「${await txt('zoneHud')}」 帯=${sT.band} 維持率=${(sT.keep * 100).toFixed(0)}%`);
  await until(() => (document.querySelector('#banner span') || {}).textContent && document.querySelector('#banner span').textContent.includes('草原に出た'), null, 60);
  await poseBanner(); await settle(3);
  await shot('08b_zone_banner');
  const bb2 = await bannerBox();
  check('v5：ゾーン突入バナー「草原に出た！」が画面上部 25% 以内', bb2 && bb2.text === '草原に出た！' && bb2.bottom <= bb2.H * 0.25 && bb2.top >= 0, bb2 && `"${bb2.text}" y ${bb2.top.toFixed(0)}〜${bb2.bottom.toFixed(0)} / 25%=${(bb2.H * 0.25).toFixed(0)}`);
  await resumeBanner();
  await until(() => __game.state().phase !== 'flight' || __game.state().x > 780, null, 60);
  let before = await S();
  if (before.phase === 'flight') { const lb = await page.locator('#landBtn').boundingBox(); await page.mouse.click(lb.x + lb.width / 2, lb.y + lb.height / 2); }
  await until(() => __game.state().phase === 'landed', null, 30);
  s = await S();
  log(`    着地操作時 x=${before.x.toFixed(1)} 維持率 ${(before.keep * 100).toFixed(0)}% → ${s.result.d.toFixed(1)}m ${s.result.zone} ${s.result.label}`);
  check('v5/v7：帯追従で 1 周目の草原まで飛び、実クリックの着地でテレマーク成功', s.result.zone === 'grass' && s.result.ok && s.result.telemark && s.result.byButton && s.result.area === '草原' && s.result.lap === 1, `${s.result.d.toFixed(1)}m ${s.result.zone} 維持率 ${(s.result.keep * 100).toFixed(0)}%`);
  {
    const ev = await page.evaluate(() => __game.drainEvents()), types = ev.map(e => e.type);
    const tk = ev.find(e => e.type === 'takeoff'), ld = ev.find(e => e.type === 'landed');
    check('__game.drainEvents()：踏み切り（PERFECT）・マイルストーン・着地（成功・草原）の出来事が届き、取り出すと空になる',
      tk && tk.grade === 'PERFECT' && types.includes('milestone') && ld && ld.success && ld.zone === 'grass' && (await page.evaluate(() => __game.drainEvents().length)) === 0,
      `${ev.length} 件（${[...new Set(types)].join(', ')}）、着地 ${ld && ld.distance.toFixed(1)}m`);
  }
  await page.evaluate(() => __game.autopilot(false));
  await until(() => __game.G.landedT > 0.7, null, 5);
  await settle(3);
  await shot('10_landing_telemark');
  const jl = await JP();
  check('v7：テレマーク着地の演出：片足を前に出した姿勢（足の前後の開き 0.6m 超・後ろ足の膝が前足の膝より低い）で滑走、「テレマーク！」表示、ジャンパーが画面内',
    jl.tele > 0.8 && jl.footSplit > 0.6 && jl.rearKneeY < jl.frontKneeY - 0.1 && inView(jl, 693) && ((await page.textContent('#landMsg').catch(() => '')) || '').includes('テレマーク'),
    `開き ${jl.tele.toFixed(2)}・足の前後差 ${jl.footSplit.toFixed(2)}m・膝の高さ 前 ${jl.frontKneeY.toFixed(2)} / 後 ${jl.rearKneeY.toFixed(2)}m / ${fmtJ(jl)}`);
  metrics.telemark = { tele: jl.tele, footSplit: jl.footSplit, frontKneeY: jl.frontKneeY, rearKneeY: jl.rearKneeY };
  {
    await until(() => __game.G.landedT > 2.0, null, 5); await settle(3);
    await shot('10b_telemark_stop');
    const j2 = await JP();
    check('v7：テレマークの姿勢のまま滑って止まる（止まる直前も足が前後に開いている）', j2.tele > 0.6 && j2.footSplit > 0.4 && inView(j2, 693), `開き ${j2.tele.toFixed(2)}・前後差 ${j2.footSplit.toFixed(2)}m`);
  }
  await until(() => __game.state().phase === 'result', null, 10);
  await settle(3);
  await shot('11_result');
  const st1 = await S();
  const rt = await page.evaluate(() => ({ head: document.getElementById('rHead').innerText, dist: document.getElementById('rDist').innerText, where: document.getElementById('rWhere').innerText, mile: document.getElementById('rMile').innerText, best: document.getElementById('rBest').innerText, table: document.getElementById('rTable').innerText }));
  check('v7：結果画面：「テレマーク着地 成功！」・飛距離・「草原に着地！」・到達ゾーン・周回数・キープ率・ベスト・もう一度', /\d/.test(rt.dist) && rt.head.includes('テレマーク着地') && rt.head.includes('成功') && rt.where === '草原に着地！' && rt.mile.includes('草原') && rt.table.includes('到達ゾーン') && rt.table.includes('周回数') && rt.table.includes('1周目') && rt.table.includes('気流帯キープ率') && rt.table.includes('テレマーク') && !/突風|海|対岸/.test(rt.table + rt.mile + rt.where) && await page.isVisible('#retryBtn'), JSON.stringify(rt).slice(0, 260));
  check('v7：結果画面に風・成功率・ブレ・転倒の表示が無い', (await scanNG('result1')).length === 0, JSON.stringify(ngSeen.result1 || []));
  const stored = await page.evaluate(() => localStorage.getItem('skiJumpSeaBest'));
  check('ベストを localStorage に保存（NEW! 表示）', +stored === st1.best && st1.best >= 650 && st1.result.newBest && rt.best.includes('NEW'), `stored=${stored} 表示「${rt.best}」`);
  metrics.success = st1.result;

  // ---------- 2 本目：もう一度 → そのまま助走 → タップなし（AUTO）→ ダイブし続けても崩れず、地面に達してテレマーク ----------
  await page.click('#retryBtn');
  s = await S();
  check('v7：もう一度 → 風待ちを経ずに助走から再開', s.phase === 'inrun' && s.inrunT === 0 && !s.result);
  // 弱い AUTO 飛行は 1 秒弱で着地してしまうので、飛行が始まった瞬間に高度と沈下を戻す（以降の撮り比べ用。時間は進めない）
  await until(() => __game.state().phase === 'flight', null, 10);
  await page.evaluate(() => {
    const f = __game.G.flight;
    f.h = __game.L.ground(f.x) + 90; f.sink = 0; if ('sinkBase' in f) f.sinkBase = 0;
    if (f.t < 0.5) f.t = 0.5;   // 姿勢ブレンド（crouch → flyPose は f.t で進む）を飛行姿勢側へ進めておく
  });
  const ti = await page.evaluate(() => ({ grade: __game.G.takeoff.grade, power: __game.G.takeoff.power }));
  check('タップなし → 自動の弱い踏み切り（AUTO）', ti.grade === 'AUTO' && ti.power < 0.6, JSON.stringify(ti));
  // ---- フレアとダイブを同じ位置・同じカメラで撮り比べ（姿勢はピッチに連動） ----
  const natB = await S(), natInd2 = await txt('bandInd');
  log(`    （参考）弱いスタート＋AUTO 踏み切り直後：帯=${natB.band} 表示「${natInd2}」`);
  await page.evaluate(() => __game.setPitch(1)); await settle(10);
  await shot('05_flight_flare');
  const jS = await JP(), sF = await S();
  check('飛行（フレア）：背後からジャンパー全身と両スキーが HUD より上に見える', inView(jS, flyTop + 30), `${fmtJ(jS)} / HUD 上端 ${flyTop.toFixed(0)}px`);
  check('飛行：スキーが V 字に開いている', jS.skiV > 0.45 && Math.abs(jS.tipL.x - jS.tipR.x) > 50, `V 角 ${(jS.skiV * 180 / Math.PI).toFixed(0)}°、先端間隔 ${Math.abs(jS.tipL.x - jS.tipR.x).toFixed(0)}px`);
  await page.evaluate(() => __game.setPitch(-1)); await settle(10);
  await shot('06_flight_dive');
  const jD = await JP(), sD = await S();
  const hS = jS.feet.y - jS.head.y, hD = jD.feet.y - jD.head.y;
  check('姿勢はピッチに連動：ダイブ＝深い前傾（体が板と平行に近い）、フレア＝起きる', jD.bodyToSkiDeg < 25 && jS.bodyToSkiDeg > 55 && sD.lean > 40 && sF.lean < 5,
    `体と板の角度 フレア ${jS.bodyToSkiDeg.toFixed(0)}°（前傾 ${sF.lean.toFixed(0)}°）→ ダイブ ${jD.bodyToSkiDeg.toFixed(0)}°（前傾 ${sD.lean.toFixed(0)}°）`);
  check('ダイブ：画面上の体（頭〜足）の縦の長さが縮む＝前に倒れて見える', hD < hS * 0.8, `頭〜足 ${hS.toFixed(0)}px → ${hD.toFixed(0)}px（${(hD / hS * 100).toFixed(0)}%）`);
  metrics.lean = { flare: { deg: jS.bodyToSkiDeg, px: hS }, dive: { deg: jD.bodyToSkiDeg, px: hD } };
  {
    const cmp = await browser.newPage();
    const [a, b] = ['05_flight_flare', '06_flight_dive'].map(n => 'data:image/png;base64,' + fs.readFileSync(path.join(OUT, n + '.png')).toString('base64'));
    const cx = Math.round((jS.feet.x + jS.head.x) / 2), cy = Math.round((jS.feet.y + jS.head.y) / 2);
    const png = await cmp.evaluate(async ({ a, b, cx, cy }) => {
      const load = s => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = s; });
      const A = await load(a), B = await load(b), w = 230, h = 300, c = document.createElement('canvas'); c.width = w * 2 + 6; c.height = h + 34;
      const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, c.width, c.height);
      const sx = Math.max(0, Math.min(A.width - w, cx - w / 2)), sy = Math.max(0, Math.min(A.height - h, cy - h / 2));
      x.drawImage(A, sx, sy, w, h, 0, 34, w, h); x.drawImage(B, sx, sy, w, h, w + 6, 34, w, h);
      x.fillStyle = '#fff'; x.font = 'bold 20px sans-serif'; x.fillText('▲フレア', 64, 24); x.fillText('▼ダイブ', w + 70, 24);
      return c.toDataURL('image/png').split(',')[1];
    }, { a, b, cx, cy });
    const p = path.join(OUT, '06c_pitch_compare.png'); fs.writeFileSync(p, Buffer.from(png, 'base64')); shots.push(p); log('    [shot] 06c_pitch_compare.png');
    await cmp.close();
  }
  await page.evaluate(() => __game.setPitch(0)); await settle(4);

  // ---- 帯の中／帯の下（▲帯は上）／帯の上（▼帯は下） ----
  const bandShot = async (dyFn, name, expectText, expectRel) => {
    await page.evaluate(fn => { const f = __game.G.flight, hw = __game.L.bandHalfWidth(f.x); return __game.forceBand(eval(fn)(hw)); }, dyFn);
    await settle(3);
    const st = await page.evaluate(fn => { const f = __game.G.flight, hw = __game.L.bandHalfWidth(f.x); return __game.forceBand(eval(fn)(hw)); }, dyFn);
    await settle(3);
    await shot(name);
    const ind = await txt('bandInd'), cls = await page.evaluate(() => document.getElementById('bandInd').className);
    const jj = await JP();
    check(`帯インジケータ「${expectText}」`, ind === expectText && st.rel === expectRel && (expectRel === 'in') === (cls === 'in') && inView(jj, flyTop + 30), `表示「${ind}」 rel=${st.rel} dy=${st.dy.toFixed(1)}m 半幅 ${st.hw.toFixed(1)}m / ${fmtJ(jj)}`);
  };
  await page.evaluate(() => { __game.G.flight.x = 230; });   // 帯が地面より十分上にある地点で撮る（踏み切り直後の低い位置だと帯の下＝地面の中になる）
  await bandShot('hw => 0', '07_band_in', '帯の中！', 'in');
  await bandShot('hw => -(hw + 9)', '07b_band_above', '▲帯は上', 'above');
  await bandShot('hw => hw + 9', '07c_band_below', '▼帯は下', 'below');
  await page.evaluate(() => __game.forceBand(0));
  // ---- 実操作でピッチ：上ドラッグ＝フレア、▼長押し＝ダイブ、▲長押し＝フレア（ゲーム内の時間は until で進める） ----
  await page.evaluate(() => { const f = __game.G.flight; f.h = __game.L.ground(f.x) + 110; f.sink = 0; if ('sinkBase' in f) f.sinkBase = 0; });   // v4: 実操作の確認中に地面に着かないよう高さと沈下を戻す
  const cx = box.x + box.width * 0.5, cy = box.y + box.height * 0.45;
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx, cy - i * 12);
  await until(() => __game.state().pitch > 0.6, null, 3, true);
  const pDrag = (await S()).pitch;
  await page.mouse.up();
  check('上ドラッグでフレア（ピッチ +）', pDrag > 0.6, `pitch=${pDrag.toFixed(2)}`);
  const holdBtn = async (sel, cond) => {
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await until(cond, null, 3, true);
    const p = (await S()).pitch; await page.mouse.up(); return p;
  };
  const pDown = await holdBtn('#downBtn', () => __game.state().pitch < -0.6);
  check('▼ボタン長押しでダイブ（ピッチ −、深い前傾）', pDown < -0.6, `pitch=${pDown.toFixed(2)}`);
  const pUp = await holdBtn('#upBtn', () => __game.state().pitch > 0.6);
  check('▲ボタン長押しでフレア（ピッチ +）', pUp > 0.6, `pitch=${pUp.toFixed(2)}`);
  await page.keyboard.down('ArrowDown'); await until(() => __game.state().pitch < -0.5, null, 3, true);
  const pKey = (await S()).pitch; await page.keyboard.up('ArrowDown');
  check('キーボード ↓ でダイブ', pKey < -0.5, `pitch=${pKey.toFixed(2)}`);

  await page.evaluate(() => { const f = __game.G.flight; f.h = __game.L.ground(f.x) + 170; f.sink = 0; if ('sinkBase' in f) f.sinkBase = 0; });
  // ロールの振れ幅：ゲーム内 0.03 秒ずつ 14 コマ進めながら最大値を取る（v7：見た目だけのふらつき sway）
  const rollAmp = () => page.evaluate(() => { let mx = 0; for (let n = 0; n < 14; n++) { __game.advance(0.03); mx = Math.max(mx, Math.abs(__game.jumper().roll)); } return mx; });
  // 帯の中心・普通の姿勢で 2 秒（ゲーム内）保ってふらつきを落ち着かせてから、低い状態のロールを測る
  await page.evaluate(() => { __game.setPitch(0); for (let i = 0; i < 120; i++) { __game.forceBand(0); __game.advance(1 / 60); } });
  const swayLow = (await S()).sway, rollLow = await rollAmp();
  const dn = await page.locator('#downBtn').boundingBox();
  await page.mouse.move(dn.x + dn.width / 2, dn.y + dn.height / 2); await page.mouse.down();
  await page.evaluate(() => { const f = __game.G.flight; f.h = __game.L.ground(f.x) + 420; f.sink = 0; if ('sinkBase' in f) f.sinkBase = 0; });   // ダイブを数秒続けられる高さへ
  await until(() => __game.state().sway > 0.6 || __game.state().phase !== 'flight', null, 60);
  const rollHigh = await rollAmp(), sDive = await S();
  await settle(2);
  await shot('09_dive_sway');
  j = await JP();
  check('v7：ダイブし続けると見た目のふらつき（ロール）は大きくなるが、崩れない（飛行状態のまま・ロジックにブレ/転倒の状態が無い）',
    rollHigh > rollLow * 2 && rollHigh > 0.15 && sDive.phase === 'flight' && sDive.mode === 'fly' && !('wobble' in sDive) && inView(j, 693),
    `ふらつき ${swayLow.toFixed(2)} でロール最大 ${(rollLow * 57.3).toFixed(1)}° → ${sDive.sway.toFixed(2)} で ${(rollHigh * 57.3).toFixed(1)}°、mode=${sDive.mode} / ${fmtJ(j)}`);
  check('v7：ダイブ中も HUD にブレ・成功率の表示が出ない', (await scanNG('dive')).length === 0, JSON.stringify(ngSeen.dive || []));
  metrics.roll = { low: rollLow, high: rollHigh, swayLow, swayHigh: sDive.sway };
  // 着地ボタンを押さずにダイブのまま地面へ → テレマーク着地で成功
  await until(() => __game.state().phase === 'landed', null, 60);
  await page.mouse.up();
  s = await S();
  check('v7：着地ボタンを押さずに地面に達しても（ダイブのまま）テレマーク着地で成功', s.result.ok && s.result.telemark && !s.result.byButton, `${s.result.d.toFixed(1)}m ${s.result.zone} ${s.result.label}`);
  await until(() => __game.G.landedT > 0.6, null, 5);
  await settle(3);
  await shot('12b_auto_telemark');
  const ja = await JP();
  check('v7：自動で地面に達したときもテレマークの姿勢（足の前後の開き）', ja.tele > 0.8 && ja.footSplit > 0.6 && inView(ja, 693), `開き ${ja.tele.toFixed(2)}・前後差 ${ja.footSplit.toFixed(2)}m`);
  await until(() => __game.state().phase === 'result', null, 10);
  await settle(3);
  await shot('12_result_auto');
  s = await S();
  const rh = await page.evaluate(() => ({ head: document.getElementById('rHead').innerText, where: document.getElementById('rWhere').innerText, best: document.getElementById('rBest').innerText, table: document.getElementById('rTable').innerText }));
  check('v7：結果は「テレマーク着地 成功！」（失敗の表示なし）・「○○に着地！」', rh.head.includes('成功') && /に着地！$/.test(rh.where) && rh.table.includes('気流が尽きて') && (await scanNG('result2')).length === 0, JSON.stringify(rh).slice(0, 200));
  const stored2 = await page.evaluate(() => localStorage.getItem('skiJumpSeaBest'));
  check('v7：ベストより短い記録ではベストは据え置き（NEW! なし）', stored2 === stored && !s.result.newBest && !rh.best.includes('NEW') && s.best === st1.best, `今回 ${s.result.d.toFixed(1)}m / stored=${stored2}`);
  metrics.autoLanding = s.result;

  // ---------- 3 本目（v4）：無操作プレイ → K点あたりに着地 ----------
  await page.click('#retryBtn');
  s = await S();
  check('もう一度（3 本目）→ 助走から再開', s.phase === 'inrun');
  await takeoffClick();   // 踏み切りだけ実クリック。以降ピッチ入力は一切しない
  s = await S();
  check('3 本目：端で実クリック → PERFECT 踏み切り（以降は無操作）', s.phase === 'flight' && s.takeoff === 'PERFECT', `takeoff=${s.takeoff}`);
  await until(() => __game.state().phase === 'result', null, 60);
  await settle(3);
  await shot('13_result_noinput');
  s = await S();
  check('v4/v7：無操作では PERFECT でも K点あたり（80〜150m）にテレマーク着地する', s.result.d >= 80 && s.result.d <= 150 && s.result.ok && s.result.telemark, `${s.result.d.toFixed(1)}m zone=${s.result.zone} ${s.result.label}`);
  metrics.noinput = s.result;


  // ---------- 4 本目（v5）：8 ゾーンの見た目 → 2 周目 → 長距離の描画統計 → 溶岩に着地 ----------
  await page.click('#retryBtn');
  s = await S();
  check('もう一度（4 本目）→ 助走から再開', s.phase === 'inrun');
  await takeoffClick();
  s = await S();
  check('4 本目：端で実クリック → 踏み切り（以降は自動操縦）', s.phase === 'flight', `takeoff=${s.takeoff}`);
  await page.evaluate(() => { __game.autopilot(true); });
  await until(() => __game.state().x > 360, null, 60);
  await settle(4);
  const glEarly = await page.evaluate(() => Object.assign(__game.gl(), { x: __game.state().x }));
  metrics.glEarly = glEarly;
  // 8 ゾーン（1 周目の各ゾーンの中央へ teleport → 自動操縦で少し飛ぶ → 撮影）
  const ZK = ['town', 'grass', 'metro', 'forest', 'desert', 'village', 'snow', 'lava'], ZJ = ['街', '草原', '大都会', '森', '砂漠', '田舎の村', '雪原', '溶岩地帯'];
  const zoneCols = [];
  for (let i = 0; i < 8; i++) {
    const x0 = 300 + i * 350 + 150;
    await page.evaluate(x => { __game.teleport(x); }, x0);
    await until(x => __game.state().x > x + 25 || __game.state().phase !== 'flight', x0, 30);
    await settle(4);
    const st = await S();
    await shot(`14_zone_${i + 1}_${ZK[i]}`);
    const col = await page.evaluate(() => {   // WebGL キャンバスの下半分（地面が見える部分。HUD は DOM なので含まない）の平均色
      const cv = document.getElementById('cv'), c = document.createElement('canvas'); c.width = 60; c.height = 106;
      const x = c.getContext('2d'); x.drawImage(cv, 0, 0, 60, 106); const d = x.getImageData(0, 40, 60, 40).data; let r = 0, g = 0, b = 0, n = 0;
      for (let k = 0; k < d.length; k += 4) { r += d[k]; g += d[k + 1]; b += d[k + 2]; n++; } return [r / n, g / n, b / n];
    });
    const hud = (await txt('zoneHud')).replace(/\s/g, '');
    zoneCols.push({ zone: ZK[i], col, x: st.x, hud });
    check(`v5：ゾーン「${ZJ[i]}」の上空を飛行中（HUD「1周目・${ZJ[i]}」）`, st.phase === 'flight' && st.area === ZJ[i] && hud === `1周目・${ZJ[i]}`, `x=${st.x.toFixed(0)} HUD「${hud}」 帯=${st.band} 地面の平均色 rgb(${col.map(v => v.toFixed(0)).join(',')})`);
  }
  // 見た目が区別できる：地面の平均色が互いに離れているゾーンの組（色距離 > 18）を数え、5 色以上に分かれていること
  const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const groups = [];
  for (const z of zoneCols) { const g = groups.find(g => dist3(g[0].col, z.col) <= 18); if (g) g.push(z); else groups.push([z]); }
  check('v5：8 ゾーンの地面の色が 5 グループ以上に分かれる（見た目が区別できる）', groups.length >= 5, groups.map(g => g.map(z => z.zone).join('+')).join(' / '));
  metrics.zoneColors = zoneCols;
  // 2 周目：溶岩地帯（1 周目）の終わり手前から実際に飛んで 3100m の境界を越える
  await page.evaluate(() => { __game.teleport(3030); });
  await until(() => (document.querySelector('#banner span') || {}).textContent === '2周目突入！' || __game.state().phase !== 'flight', null, 30);
  await poseBanner(); await settle(3);
  await shot('15_lap2_banner');
  const bb3 = await bannerBox(), sL = await S(), hudL = (await txt('zoneHud')).replace(/\s/g, '');
  check('v5：溶岩地帯 → 街 の境界を飛んで越えると「2周目突入！」バナー（上部 25% 以内）', bb3 && bb3.text === '2周目突入！' && bb3.bottom <= bb3.H * 0.25 && sL.x >= 3100, bb3 && `"${bb3.text}" x=${sL.x.toFixed(0)} y ${bb3.top.toFixed(0)}〜${bb3.bottom.toFixed(0)}`);
  check('v5：HUD が「2周目・街」になる', hudL === '2周目・街' && sL.lap === 2 && await page.evaluate(() => __game.G.lap) === 2, `HUD「${hudL}」 G.lap=${await page.evaluate(() => __game.G.lap)}`);
  await resumeBanner();
  // 長距離の描画統計（9000m・5600m）。プールなので序盤と同じであること
  await page.evaluate(() => { __game.teleport(9000); });
  await until(() => __game.state().x > 9040, null, 30); await settle(4);
  const gl9000 = await page.evaluate(() => Object.assign(__game.gl(), { x: __game.state().x, world: __game.world() }));
  await shot('16_far_9000m');
  await page.evaluate(() => { __game.teleport(5600); });
  await until(() => __game.state().x > 5630, null, 30); await settle(4);
  const gl5600 = await page.evaluate(() => Object.assign(__game.gl(), { x: __game.state().x, world: __game.world() }));
  metrics.glFar = { gl5600, gl9000 };
  // 要件は「描画負荷が距離で増えない」（有界・非増加）。序盤（〜360m）は競技場・ジャンプ台の一回きりの
  // ジオメトリが視界に入るため三角形が多く、遠方はプールしたゾーンチャンクのみで少なくなる。
  // よって序盤比は片側（増加のみ禁止）で判定し、プール後の安定性は 5600m と 9000m の比較で判定する。
  check('v5：5000m 超でも描画負荷は序盤以下で距離により増えない（プールで使い回し・有界）',
    gl5600.calls <= glEarly.calls + 2 && gl9000.calls <= glEarly.calls + 2
    && gl5600.triangles <= glEarly.triangles * 1.05 && gl9000.triangles <= glEarly.triangles * 1.05
    && Math.abs(gl9000.triangles - gl5600.triangles) <= gl5600.triangles * 0.02
    && gl5600.geometries === glEarly.geometries && gl9000.geometries === glEarly.geometries
    && gl5600.textures <= glEarly.textures + 8 && gl9000.textures <= glEarly.textures + 8 && gl9000.textures === gl5600.textures,
    `序盤 ${glEarly.x.toFixed(0)}m: calls ${glEarly.calls} tris ${glEarly.triangles} geo ${glEarly.geometries} tex ${glEarly.textures} ／ ${gl5600.x.toFixed(0)}m: ${gl5600.calls} / ${gl5600.triangles} / ${gl5600.geometries} / ${gl5600.textures} ／ ${gl9000.x.toFixed(0)}m: ${gl9000.calls} / ${gl9000.triangles} / ${gl9000.geometries} / ${gl9000.textures}（シーンの子 ${gl9000.world.sceneChildren}、チャンク作り直し ${gl9000.world.rebuilds} 回）`);
  // 溶岩地帯（2 周目、5550〜5900m）で実クリック着地
  const sV = await S();
  check('v5：着地前：2 周目の溶岩地帯の上空（HUD「2周目・溶岩地帯」）', sV.area === '溶岩地帯' && sV.lap === 2 && (await txt('zoneHud')).replace(/\s/g, '') === '2周目・溶岩地帯', `x=${sV.x.toFixed(0)} HUD「${await txt('zoneHud')}」`);
  await shot('17_over_lava');
  await page.evaluate(() => { __game.autopilot(false); });
  const lb2 = await page.locator('#landBtn').boundingBox(); await page.mouse.click(lb2.x + lb2.width / 2, lb2.y + lb2.height / 2);
  await until(() => __game.state().phase === 'landed', null, 30);
  await until(() => __game.G.landedT > 0.6, null, 5);
  await settle(3);
  await shot('18_lava_telemark');
  {
    const jv = await JP();
    check('v7：溶岩地帯でもテレマークの姿勢で着地して滑る', jv.tele > 0.8 && jv.footSplit > 0.6 && inView(jv, 693), `開き ${jv.tele.toFixed(2)}・前後差 ${jv.footSplit.toFixed(2)}m`);
  }
  await until(() => __game.state().phase === 'result', null, 10);
  await settle(3);
  await shot('19_result_lava');
  s = await S();
  const rv = await page.evaluate(() => ({ head: document.getElementById('rHead').innerText, where: document.getElementById('rWhere').innerText, mile: document.getElementById('rMile').innerText, table: document.getElementById('rTable').innerText }));
  check('v7：溶岩地帯に着地 → テレマーク成功・「溶岩地帯に着地！」（失敗の文言なし）・到達ゾーン 溶岩地帯・2周目', s.result.ok && s.result.telemark && s.result.zone === 'lava' && s.result.lap === 2 && rv.head.includes('成功') && rv.where === '溶岩地帯に着地！' && rv.table.includes('溶岩地帯') && rv.table.includes('2周目') && (await scanNG('resultLava')).length === 0, `${s.result.d.toFixed(1)}m ${JSON.stringify(rv).slice(0, 200)}`);
  const stored4 = await page.evaluate(() => localStorage.getItem('skiJumpSeaBest'));
  check('v7：溶岩地帯の着地でもベストを更新・保存する（記録がベストを超えたので NEW!）', +stored4 === s.result.d && s.result.newBest && +stored4 > +stored && (await txt('rBest')).includes('NEW'), `stored ${stored} → ${stored4}`);
  metrics.lava = s.result;
  const panelFit = await page.evaluate(() => { const r = document.querySelector('#result .panel').getBoundingClientRect(), a = document.getElementById('app').getBoundingClientRect(); return { bottom: r.bottom - a.top, H: a.height }; });
  check('結果パネルが画面内に収まる（行を 2 つ増やしても）', panelFit.bottom <= panelFit.H, `パネル下端 ${panelFit.bottom.toFixed(0)} / ${panelFit.H.toFixed(0)}`);

  // ---------- 5 本目（v6）：下手なキーパー相当（維持率 k=0.5 のボット）の自動操縦で街を越えて草原に入る ----------
  await page.click('#retryBtn');
  await takeoffClick();
  // logic.js の keeperPitch（tests/sim.js の維持率 k のボットと同じ定義）。seed 4 は 700m 時点の実測維持率が 30〜40% になる系列
  await page.evaluate(() => { __game.autopilot({ keep: 0.5, seed: 4 }); });
  await until(() => __game.state().phase !== 'flight' || __game.state().x > 700, null, 90);
  await settle(4);
  await shot('20_poor_keeper_grass');
  {
    const sp = await S(), hudP = (await txt('zoneHud')).replace(/\s/g, '');
    metrics.poorKeeper = { x: sp.x, keep: sp.keep, area: sp.area, hud: hudP, halfWidth: await page.evaluate(x => __game.L.bandHalfWidth(x), sp.x) };
    check('v6：下手なキーパー相当（維持率 k=0.5 のボット）の自動操縦でも街（〜650m）を越えて草原の上空を飛行中（HUD「1周目・草原」）',
      sp.phase === 'flight' && sp.x > 650 && sp.area === '草原' && hudP === '1周目・草原', `x=${sp.x.toFixed(0)} HUD「${hudP}」 帯=${sp.band}`);
    check('v6：そのときの実測の帯維持率は 30〜40%（下手なキーパーの水準）', sp.keep >= 0.3 && sp.keep <= 0.4, `維持率 ${(sp.keep * 100).toFixed(1)}%`);
  }
  // 帯のリボンの見た目の太さが半幅に連動：同じ条件（帯の中心へ teleport → 自動操縦で 25m 飛ぶ）で、前方 120m の帯の上の縁と下の縁の画面上の間隔を比べる
  //   1 周目の草原（半幅 18m）と 2 周目の砂漠（半幅 6.5m）。間隔の比が半幅の比（約 2.8）に近いこと
  const ribbonAt = async (x0, name) => {
    await page.evaluate(x => { __game.autopilot(true); __game.teleport(x); }, x0);
    await until(x => __game.state().x > x + 25 || __game.state().phase !== 'flight', x0, 30);
    await settle(4);
    await shot(name);
    return page.evaluate(() => { const lo = __game.bandScreen(120, -1), hi = __game.bandScreen(120, 1), x = __game.state().x;
      return { x, hw: __game.L.bandHalfWidth(x + 120), px: lo.y - hi.y, area: __game.state().area, lap: __game.state().lap }; });
  };
  const rG = await ribbonAt(300 + 350 + 120, '21_band_lap1_grass'), rD = await ribbonAt(300 + 12 * 350 + 120, '22_band_lap2_desert');
  metrics.ribbon = { grass: rG, lap2desert: rD };
  const ratioPx = rG.px / rD.px, ratioHw = rG.hw / rD.hw;
  check('v6：帯のリボンの見た目の太さが半幅に連動（前方 120m の上下の縁の画面上の間隔：1 周目の草原 ÷ 2 周目の砂漠 が半幅の比の ±25% 以内）',
    rG.area === '草原' && rD.area === '砂漠' && rD.lap === 2 && Math.abs(ratioPx / ratioHw - 1) < 0.25,
    `草原（半幅 ${rG.hw.toFixed(1)}m）${rG.px.toFixed(0)}px ／ 2周目・砂漠（半幅 ${rD.hw.toFixed(1)}m）${rD.px.toFixed(0)}px、比 ${ratioPx.toFixed(2)}（半幅の比 ${ratioHw.toFixed(2)}）`);
  await page.evaluate(() => __game.autopilot(false));

  // ---------- スクリーンショットが真っ白/真っ黒でないこと ----------
  const stat = await browser.newPage();
  for (const p of shots) {
    const b64 = fs.readFileSync(p).toString('base64');
    const r = await stat.evaluate(async src => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = 120; c.height = Math.round(120 * img.height / img.width);
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height).data, colors = new Set(); let sum = 0, sq = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; sq += l * l; n++; colors.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4); }
      const m = sum / n; return { colors: colors.size, std: Math.sqrt(sq / n - m * m), w: img.width, h: img.height };
    }, 'data:image/png;base64,' + b64);
    check(`非ブランク ${path.basename(p)}`, r.colors > 40 && r.std > 12, `${r.w}x${r.h}, 色数 ${r.colors}, 輝度σ ${r.std.toFixed(1)}`);
  }

  check('v7：どの場面でも見えている文字に風待ち・予報・風速・成功率・ブレ・転倒の文言が出なかった', Object.keys(ngSeen).length === 0, JSON.stringify(ngSeen));
  check('ページエラーなし', errors.length === 0, errors.slice(0, 3).join(' | '));
  check('外部リクエストなし', requests.length === 0, requests.slice(0, 3).join(' '));
  await browser.close();
  const failed = checks.filter(c => !c.ok).length;
  fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));
  log(`\n${checks.length - failed} passed, ${failed} failed, ${shots.length} screenshots`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
