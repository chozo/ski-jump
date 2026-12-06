// public/ogp.png（1200×630）を作り直す： npm run build && npm run ogp
// 1) index.html?debug をヘッドレスで開き、window.__game をゲーム内の時間で進めてタイトル画面と飛行画面を撮る（seed 固定）
// 2) その 2 枚とタイトル文字を 1200×630 の HTML に並べて撮る
// ブラウザの起動は tests/pw.js（PW_CHROME_PATH で Chrome の場所を変えられる）。外部の画像・フォントは使わない（文字は OS の日本語フォント）。
const path = require('path');
const fs = require('fs');
const { chromium } = require('../tests/pw.js');

const ROOT = path.resolve(__dirname, '..');
const FILE = 'file://' + path.join(ROOT, 'index.html');
const OUT = path.join(ROOT, 'public/ogp.png');
const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans CJK JP", "Noto Sans JP", "Yu Gothic", Meiryo, sans-serif';

(async () => {
  if (!fs.existsSync(path.join(ROOT, 'index.html'))) { console.error('index.html がありません。先に npm run build を実行してください'); process.exit(1); }
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 693 }, deviceScaleFactor: 2 });
  await page.goto(FILE + '?debug&seed=7');
  await page.waitForFunction(() => window.__game);
  const until = (src, maxSec = 120) => page.evaluate(({ src, maxSec }) => {
    const c = (0, eval)('(' + src + ')'); let t = 0;
    while (!c() && t < maxSec) { __game.advance(1 / 60); t += 1 / 60; }
    if (!c()) throw new Error('timeout: ' + src); __game.step(0);
  }, { src: src.toString(), maxSec });

  // タイトル画面
  await page.evaluate(() => { __game.manual(true); __game.step(1.2); __game.settle(6); });
  const titlePng = (await page.screenshot()).toString('base64');
  // 飛行画面（はじめる → そのまま助走 → PERFECT 踏み切り → 帯追従の自動操縦で街の上空へ。v7：風待ちは無い）
  await page.evaluate(() => { __game.start(); });
  await until(() => __game.state().inrunT >= __game.L.INRUN_TIME - 0.01, 30);
  await page.evaluate(() => { __game.tap(); __game.autopilot(true); });
  await until(() => __game.state().x > 395, 60);
  // 飛行開始時の resize（rAF）で HUD の小さなキャンバスが消えるので、rAF を 2 回待ってから描き直す
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => __game.settle(6));
  const flyPng = (await page.screenshot()).toString('base64');
  await page.close();

  // 1200×630 の合成
  const card = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await card.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; }
    body { width: 1200px; height: 630px; overflow: hidden; font-family: ${FONT}; color: #fff;
      background: linear-gradient(180deg, #2a6fc4 0%, #6fa9e6 52%, #cfe6f7 70%, #1f6db3 70.2%, #0b4a8c 100%); position: relative; }
    .wave { position: absolute; left: 0; right: 0; bottom: 0; height: 200px; }
    .title { position: absolute; left: 60px; top: 96px; width: 640px; }
    h1 { font-size: 76px; white-space: nowrap; line-height: 1.12; font-weight: 900; letter-spacing: .01em; text-shadow: 0 7px 0 #0b3d7a, 0 14px 28px rgba(0,0,0,.35); }
    h1 em { display: block; font-style: normal; color: #ffe066; font-size: 1.14em; }
    .tag { margin-top: 30px; font-size: 32px; font-weight: 800; text-shadow: 0 3px 8px rgba(0,0,0,.45); }
    .chip { display: inline-block; margin-top: 22px; padding: 8px 20px; border-radius: 999px; background: rgba(8,24,44,.55); font-size: 24px; font-weight: 700; }
    .phone { position: absolute; width: 270px; height: 480px; border-radius: 30px; overflow: hidden; border: 7px solid #0d1b2a; box-shadow: 0 22px 44px rgba(0,0,0,.4); background: #000; }
    .phone img { width: 100%; height: 100%; display: block; object-fit: cover; }
    .p1 { left: 720px; top: 92px; transform: rotate(-7deg); opacity: .96; }
    .p2 { left: 885px; top: 62px; width: 290px; height: 516px; transform: rotate(4deg); }
  </style></head><body>
    <svg class="wave" viewBox="0 0 1200 200" preserveAspectRatio="none">
      <path d="M0 40 Q75 10 150 40 T300 40 T450 40 T600 40 T750 40 T900 40 T1050 40 T1200 40 V200 H0Z" fill="#0b4a8c"/>
      <path d="M0 62 Q75 32 150 62 T300 62 T450 62 T600 62 T750 62 T900 62 T1050 62 T1200 62" fill="none" stroke="#bdf3ff" stroke-width="7" opacity=".85"/>
    </svg>
    <div class="title">
      <h1>スキージャンプ <em>風に乗って飛べ</em></h1>
      <div class="tag">気流の帯に乗って、どこまでも飛べ。</div>
      <div class="chip">踏み切る・帯に乗る・テレマーク</div>
    </div>
    <div class="phone p1"><img src="data:image/png;base64,${titlePng}"></div>
    <div class="phone p2"><img src="data:image/png;base64,${flyPng}"></div>
  </body></html>`);
  await card.evaluate(() => Promise.all(Array.from(document.images).map(i => i.decode())));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await card.screenshot({ path: OUT });
  await browser.close();
  console.log('wrote ' + path.relative(ROOT, OUT) + ' (1200x630)');
})().catch(e => { console.error(e); process.exit(1); });
