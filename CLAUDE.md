# わんコメ用コメント翻訳プラグイン

## 目的
配信コメントを日本語などに翻訳し、別タブに表示する、わんコメ用プラグイン。翻訳は DeepL か、手元の Ollama で行う。

## 構成
- `plugin.js`: わんコメが読み込む本体。コメントの受信、言語判定、翻訳 API の呼び出し、訳文の整形、設定の保存、画面向け API
- `index.html`: 翻訳の表示と設定の画面。`plugin.js` の API を定期的に読む
- 外部ライブラリは使わない
- 配布は GitHub Releases の zip。`v` で始まるタグを push すると `.github/workflows/release.yml` が自動で公開する。zip に入るファイルはこのワークフローに列挙してあり、配布ファイルを増やすときは追記が要る
- `.gitignore` は README.md と CLAUDE.md 以外の `.md` を除外している

## 確認方法
- 自動テスト: `npm test`(Node.js 22)。言語判定と訳文の整形を変えたら、`test/plugin.test.js` に入力例を足す
- 実機: プラグインフォルダの `comment-translator` に `plugin.js` と `index.html` を置き、わんコメのプラグインウィンドウで再読み込みして有効化する。画面は http://localhost:11180/plugins/com.qua121.comment-translator/index.html
- 自動テストは DeepL、Ollama、わんコメとの接続を確認しない。そこを変えたら実機で確認し、未確認なら PR にそう書く

## 守ること
- API キーを、コード、ログ、画面の応答に出さない
- コメントの送信先が増える場合は、README の外部送信の説明も更新する
- 今の利用者の設定が、更新後もそのまま使えるようにする
- バージョン番号は `package.json` と `plugin.js` の両方にあるので、そろえる
- 外部の人への返信、マージ、リリース(タグの push を含む)の前には、必ず くあ に確認する

## 進め方
- 変更は小さな PR に分け、確認方法を日本語で書く
- やりとりは日本語で行う
