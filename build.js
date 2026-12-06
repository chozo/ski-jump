// index.html を生成：src/game.html の /*__THREE__*/ に Three.js、/*__LOGIC__*/ に src/logic.js をインライン化する（外部依存なし）
// Three.js r18x は ESM のみなので、import/export を外し classic script（window.THREE）に変換する。
// three はこのプロジェクトの node_modules（package.json の devDependencies、npm ci で入る）から相対パスで読む。
const fs = require('fs');
const path = require('path');

const core = fs.readFileSync(path.join(__dirname, 'node_modules/three/build/three.core.js'), 'utf8');
const mod = fs.readFileSync(path.join(__dirname, 'node_modules/three/build/three.module.js'), 'utf8');
const threeVersion = JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules/three/package.json'), 'utf8')).version;

function names(list) {
  return list.split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const m = s.split(/\s+as\s+/);
    return { local: m[0].trim(), exported: (m[1] || m[0]).trim() };
  });
}
// three.core.js：末尾の export { ... }; を回収
const coreExportRe = /^export\s*\{([^}]*)\};?\s*$/m;
const ce = core.match(coreExportRe);
if (!ce) throw new Error('core export not found');
const coreNames = names(ce[1]);
const coreBody = core.replace(coreExportRe, '');
// three.module.js：import from core / re-export from core / 自前 export
let modBody = mod;
const imp = modBody.match(/^import\s*\{([^}]*)\}\s*from\s*'\.\/three\.core\.js';?\s*$/m);
if (!imp) throw new Error('module import not found');
const impNames = names(imp[1]);
if (impNames.some(n => n.local !== n.exported)) throw new Error('aliased import not supported');
modBody = modBody.replace(imp[0], () => 'var { ' + impNames.map(n => n.local).join(', ') + ' } = __core;');
modBody = modBody.replace(/^export\s*\{[^}]*\}\s*from\s*'\.\/three\.core\.js';?\s*$/m, '');
const me = modBody.match(/^export\s*\{([^}]*)\};?\s*$/m);
if (!me) throw new Error('module export not found');
const modNames = names(me[1]);
modBody = modBody.replace(me[0], '');
if (/^\s*(import|export)\s/m.test(coreBody + modBody)) throw new Error('leftover import/export');

const threeScript = [
  `/* three.js ${threeVersion} (MIT) — inlined from local node_modules, converted to classic script */`,
  'var THREE = (function () {',
  'var __core = (function () {', coreBody,
  'return {' + coreNames.map(n => `${n.exported}: ${n.local}`).join(',') + '};',
  '})();',
  '(function () {', modBody,
  modNames.map(n => `__core.${n.exported} = ${n.local};`).join('\n'),
  '})();',
  'return __core;',
  '})();'
].join('\n');

const logic = fs.readFileSync(path.join(__dirname, 'src/logic.js'), 'utf8');
const tpl = fs.readFileSync(path.join(__dirname, 'src/game.html'), 'utf8');
for (const ph of ['/*__THREE__*/', '/*__LOGIC__*/']) {
  if (tpl.split(ph).length !== 2) { console.error('ERROR: placeholder ' + ph + ' must appear exactly once'); process.exit(1); }
}
// favicon：ルートの index.html（単一ファイル版）は public/favicon.svg を data URI で埋め込む。公開用の dist/<slug>/index.html は同じフォルダの ./favicon.svg を参照する
if (tpl.split('__FAVICON_HREF__').length !== 2) { console.error('ERROR: placeholder __FAVICON_HREF__ must appear exactly once'); process.exit(1); }
const favicon = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(__dirname, 'public/favicon.svg')).toString('base64');
const safe = s => s.replace(/<\/script/gi, '<\\/script');
const html = tpl.replace('__FAVICON_HREF__', () => favicon).replace('/*__THREE__*/', () => safe(threeScript)).replace('/*__LOGIC__*/', () => safe(logic));

// 地雷チェック：リンクタグ（a + href）はどこにも置かない
for (const [name, text] of [['src/game.html', tpl], ['src/logic.js', logic], ['index.html', html]]) {
  if (/<a\s+href\s*=/i.test(text)) { console.error('ERROR: link tag (a+href) found in ' + name + ' — index.html not written'); process.exit(1); }
}
// 外部読み込み（script src / http(s) の src・href・content・url() / import / @font-face）を禁止。
// <link href> は favicon（rel="icon"）で、data: URI か public/ 以下の相対パスのものだけ許す。それ以外の <link href> はすべて禁止
const badLink = (html.match(/<link\b[^>]*>/gi) || []).filter(tag => {
  const rel = (tag.match(/\brel\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
  const href = (tag.match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1];
  if (href === undefined) return false;
  const iconRel = /^(icon|shortcut icon|apple-touch-icon)$/i.test(rel.trim());
  const okHref = /^data:image\//i.test(href) || /^(\.\/)?(public\/)?[\w.\-\/]+$/.test(href);
  return !(iconRel && okHref);
});
if (badLink.length) { console.error('ERROR: external/disallowed <link href> found: ' + badLink[0].slice(0, 120) + ' — index.html not written'); process.exit(1); }
// OGP のメタタグ（og:url・og:image）だけは公開 URL（https://game.chozo.net/<slug>/）を書くので検査から外す。読み込みは発生しない
const OG_URL_RE = /<meta property="og:(url|image)" content="https:\/\/game\.chozo\.net\/ski-jump\/[\w.\-]*">/g;
if (/<script[^>]+src=|(src|href|content)\s*=\s*["']\s*(https?:)?\/\/|url\(\s*["']?\s*(https?:)?\/\/|import\s*\(|@font-face/i.test(html.replace(OG_URL_RE, ''))) {
  console.error('ERROR: external reference found — index.html not written'); process.exit(1);
}
const MB = Buffer.byteLength(html) / 1024 / 1024;
if (MB > 4) { console.error(`ERROR: index.html would be ${MB.toFixed(2)} MB (> 4 MB) — not written`); process.exit(1); }
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
// 公開用：dist/<slug>/ を空にしてから index.html（favicon は ./favicon.svg を参照）と public/ の中身（favicon.svg・ogp.png）を置く
const SLUG = 'ski-jump', DIST = path.join(__dirname, 'dist', SLUG), PUB = path.join(__dirname, 'public');
const distHtml = html.replace('href="' + favicon + '"', 'href="./favicon.svg"');
if (distHtml === html) { console.error('ERROR: favicon link not found for dist'); process.exit(1); }
fs.rmSync(path.join(__dirname, 'dist'), { recursive: true, force: true }); fs.mkdirSync(DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, 'index.html'), distHtml);
fs.cpSync(PUB, DIST, { recursive: true });
console.log('dist/' + SLUG + '/: ' + fs.readdirSync(DIST).join(', '));
console.log(`built index.html (${MB.toFixed(2)} MB, ${Buffer.byteLength(html)} bytes, three r${threeVersion.split('.')[1]})`);
