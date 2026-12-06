// 画面テスト共通：playwright-core ＋ インストール済みの Google Chrome（ヘッドレス）で起動する。
// ブラウザの起動はこのファイルだけで行う。呼び出し側は chromium.launch() でよい。
// Chrome が標準の場所にない環境では、環境変数 PW_CHROME_PATH に実行ファイルのパスを入れる。
const { chromium: base } = require('playwright-core');

const chromium = {
  launch: (opts = {}) => base.launch({
    headless: true,
    ...(process.env.PW_CHROME_PATH ? { executablePath: process.env.PW_CHROME_PATH } : { channel: 'chrome' }),
    ...opts,
  }),
};

module.exports = { chromium };
