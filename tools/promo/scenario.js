// 告知動画の台本（スキージャンプ 風に乗って飛べ）。npm run promo で ../video/ski-jump-promo.mp4 を作る。
// ゲームは dist/ski-jump/ を ?promo=1 で開き、window.__game（src/game.html の確認用の入口）で1コマずつ進める。
// 遠いゾーンは __game.teleport（帯の中心へ移す）＋ __game.autopilot（帯を追う自動操縦）で見せる。
// 使える操作はスキルの references/scenario-api.md。

export const config = {
  slug: 'ski-jump',
  url: 'https://game.chozo.net/ski-jump/',
  orientation: 'portrait',
  game: { width: 360, height: 640 },
  serveDir: 'dist',
  gamePath: '/ski-jump/',
  background: 'radial-gradient(circle at 50% 35%, rgba(255,255,255,0.35), transparent 60%), linear-gradient(170deg, #7fd3ff 0%, #2f8be0 55%, #1b4fa8 100%)',
  music: { file: 'tools/promo/bgm.wav', volume: 0.10 },
};

const ZONE = (n) => 300 + 350 * n; // ゾーン n の始まり（0=街, 1=草原, 2=大都会, 3=森, 4=砂漠, 5=田舎の村, 6=雪原, 7=溶岩地帯）

// 助走から PERFECT で踏み切るところまでを撮らずに進める
async function quickTakeoff(p) {
  await p.call('start');
  await p.until((s) => s.phase === 'inrun' && s.inrunT >= 2.6, { record: false, max: 5 });
  await p.call('tap');
}

export default async function scenario(p) {
  await p.seed(7);

  p.on('takeoff', (e) => {
    if (e.grade === 'PERFECT') { p.flash({ dur: 0.2, strength: 0.6 }); p.shake(8, 0.3); }
  });

  // ---- 0〜2.3秒 つかみ：大都会の上空を気流に乗って飛ぶ ----
  await quickTakeoff(p);
  await p.call('autopilot', true);
  await p.skip(0.5);
  await p.call('teleport', ZONE(2) + 120);
  await p.skip(1.5);
  await p.call('audio.resync');
  p.zoom(1.18, 0.01, { x: 0.5, y: 0.45 });
  p.zoom(1, 2.0, { x: 0.5, y: 0.45 });
  p.caption('どこまで\n飛べる！？', { y: 0.27, dur: 2.1, size: 58 });
  await p.wait(2.3);

  // ---- 2.3〜5.8秒 タイトルと一言 ----
  p.title({ title: 'スキージャンプ\n風に乗って飛べ', sub: '気流の帯に乗って、どこまでも', dur: 3.3 });
  await p.wait(3.5);

  // ---- 実際のプレイ：助走 → PERFECT 踏み切り ----
  await p.call('autopilot', false);
  await p.call('start');
  await p.skip(0.3);
  await p.call('audio.resync');
  p.caption('台の端で\nタップ！', { y: 0.27, dur: 2.0 });
  await p.until((s) => s.phase === 'inrun' && s.inrunT >= 2.25, { max: 4 });
  p.speed(0.35);
  p.zoom(1.15, 0.25, { x: 0.5, y: 0.55 });
  await p.until((s) => s.inrunT >= 2.6, { max: 3 });
  await p.call('tap');
  await p.wait(0.9);
  p.speed(1);
  p.zoom(1, 0.4);

  // ---- 気流の帯に乗る ----
  await p.call('autopilot', true);
  p.caption('気流の帯に\n乗り続けろ！', { y: 0.27, dur: 2.4 });
  await p.wait(2.7);
  p.caption('姿勢を操って\nぐんぐん伸びる', { y: 0.27, dur: 2.0 });
  p.speed(3);
  await p.wait(2.2);
  p.speed(1, { badge: false });
  await p.skip(1.6); // 早送り中に通過した「街に入った！」などの表示を撮らずに流しきる

  // ---- 8つの地形めぐり（遠いゾーンは帯の中心へ移して見せる） ----
  p.caption('8つの地形が\n無限に続く', { y: 0.27, dur: 3.8 });
  for (const n of [4, 6, 7]) {
    await p.call('teleport', ZONE(n) - 25);
    await p.skip(0.4);
    await p.call('audio.resync');
    await p.wait(1.3);
  }

  // ---- クライマックス：テレマーク着地 ----
  p.caption('着地は\nテレマーク！', { y: 0.27, dur: 1.3 });
  await p.call('autopilot', false);
  await p.call('land');
  await p.until((s) => s.phase === 'landed', { max: 4 });
  p.speed(0.5);
  p.zoom(1.12, 0.3, { x: 0.5, y: 0.55 });
  await p.wait(1.4);
  p.speed(1);
  p.zoom(1, 0.3);
  await p.until((s) => s.phase === 'result', { max: 4 });
  p.flash({ dur: 0.25, strength: 0.5 });
  await p.wait(2.2);

  // ---- エンドカード ----
  p.endCard({ title: 'スキージャンプ\n風に乗って飛べ', sub: 'スマホでもPCでも', cta: '今すぐ遊べる！' });
  await p.wait(3);
}
