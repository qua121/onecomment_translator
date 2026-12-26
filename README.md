# コメント翻訳プラグイン for わんコメ

日本語以外のコメント（英語・中国語・韓国語・スペイン語など）をリアルタイムで日本語に翻訳して別タブに表示するわんコメ用プラグインです。

## 動作環境

- わんコメ v5.2 以上
- 翻訳エンジン（いずれか）:
  - **DeepL**（推奨）: インターネット接続 + DeepL アカウント（無料）
  - **Google翻訳**: インターネット接続 + Google Cloud アカウント
  - **Ollama**: NVIDIA GPU推奨（VRAM 6GB以上）、インターネット不要

## 導入手順

### 1. DeepL APIキーを取得する

1. [DeepL公式サイト](https://www.deepl.com/account/summary) でアカウントを作成
2. 無料の「Developer」プランを選択（**合計**100万文字まで。毎月のリセットはありません）
3. ダッシュボードからAPIキーをコピーする

### 2. プラグインをインストールする

1. [Releases](../../releases) から最新の `comment-translator-vX.X.X.zip` をダウンロード
2. ZIPを展開する
3. わんコメ右上メニュー → **プラグイン** → **プラグインフォルダ** を開く
4. 展開した `comment-translator` フォルダをプラグインフォルダ内に配置する
5. わんコメのプラグインウィンドウで **再読み込み** → プラグインを **有効化**

### 3. 翻訳エンジンを設定する

プラグインUIには以下のいずれかの方法でアクセスできます：

**方法A（推奨）**: わんコメのプラグイン管理パネルから、このプラグインの **設定ボタン** をクリック

**方法B**: ブラウザで直接URLを開く（わんコメ起動中）
   ```
   http://localhost:11180/plugins/com.qua121.comment-translator/index.html
   ```

#### DeepL を使う場合

1. **設定** タブを開く
2. 翻訳エンジンを **DeepL** に選択
3. DeepL APIキーを入力して **保存**

#### Google翻訳 を使う場合

1. [Google Cloud Console](https://console.cloud.google.com/apis/library/translate.googleapis.com) で **Cloud Translation API** を有効化（課金の設定が必要な場合があります）
2. APIキーを発行する（認証情報 → APIキーを作成）。キーの制限で、使えるAPIを Cloud Translation API だけにすることをおすすめします
3. **設定** タブで翻訳エンジンを **Google翻訳** に選択
4. Google Cloud APIキーを入力して **保存**

#### Ollama（ローカルLLM）を使う場合

1. プラグインUIの **Ollamaガイド** タブに沿ってセットアップ
2. **設定** タブで翻訳エンジンを **ローカル / Ollama** に変更して **保存**

### 4. OBSに表示する（未検証のため非推奨）

翻訳結果をOBSのシーンに重ねて表示できます：

1. OBS → ブラウザソース追加
2. URLに以下を入力：
   ```
   http://localhost:11180/plugins/com.qua121.comment-translator/index.html
   ```
3. 幅・高さを任意に設定（推奨：幅 400px 以上）

---

## プラグインUIについて

このプラグインのUIは `http://localhost:11180/plugins/com.qua121.comment-translator/index.html` として独立したWebページで動作します。わんコメ本体のウィンドウ内に統合されるものではありません。

| 用途 | 方法 |
|------|------|
| 設定・翻訳履歴確認 | わんコメ プラグイン管理の設定ボタン、またはブラウザで直接URLを開く |
| 配信画面への表示 | OBSのブラウザソースとして追加（上記URLを使用） |

---

## 注意事項

### データの外部送信について

選択した翻訳エンジンに応じて、**コメントのテキストが外部サーバーに送信されます**。

| エンジン | 送信先 | 備考 |
|----------|--------|------|
| DeepL | DeepL社サーバー | Free APIはサービス改善に使用される場合あり。Pro APIは翻訳後すぐに削除 |
| Google翻訳 | Google社サーバー | [Google Cloud プライバシーポリシー](https://cloud.google.com/terms/cloud-privacy-notice) 参照 |
| Ollama | ローカルのみ | 外部送信なし |

ユーザー自身がAPIキーを発行・設定することで、各サービスへの送信に同意したものとみなします。

### 文字数制限について

DeepL の無料枠は、契約しているプランで異なります。上限に達するとエラータブに通知が表示されます。

- **Developer**（新規登録はこちら）: 合計100万文字まで。使い切ってもリセットされません
- **API Free**（新規受付は終了。以前からの利用者のみ）: 月50万文字まで

最新の条件は [DeepL のヘルプ](https://support.deepl.com/hc/en-us/articles/360021200939-DeepL-API-Free) を確認してください。

Google Cloud Translation API は一定量（月500,000文字）の無料枠があります。超過後は従量課金となります。詳細は [Google Cloud 料金ページ](https://cloud.google.com/translate/pricing) を確認してください。

---

## 免責事項

本プラグインを導入・使用した時点で、以下の事項に同意したものとみなします。

### 各種利用規約への準拠

本プラグインは、わんコメのプラグイン機能を通じて動作します。使用にあたっては以下の利用規約に各自で準拠してください。開発者はこれらの規約との適合性を保証しません。

- **わんコメ利用規約**（[https://onecomme.com](https://onecomme.com) に準拠）
- **各配信プラットフォームの利用規約**（YouTube、Twitch、ニコニコ生放送 等）
- 上記規約への違反が生じた場合、その責任はユーザーに帰属します

### 翻訳エンジンの使用に関する責任

#### DeepL を使用する場合

- コメントのテキストが DeepL 社のサーバーに送信されます
- DeepL Free API では、送信されたテキストがサービス改善に利用される場合があります
- DeepL の利用規約（[https://www.deepl.com/terms](https://www.deepl.com/terms)）への準拠はユーザーの責任です

#### Google翻訳 を使用する場合

- コメントのテキストが Google 社のサーバーに送信されます
- Cloud Translation API の利用規約（[https://cloud.google.com/terms](https://cloud.google.com/terms)）への準拠はユーザーの責任です
- 無料枠超過後は従量課金が発生します。利用量の管理はユーザーの責任です
- このエンジンでの翻訳には [Google Cloud Translation](https://cloud.google.com/translate) を使用しています（powered by [Google 翻訳](https://translate.google.com)）

> このサービスには、Google により提供される翻訳が含まれる場合があります。Google は、明示的か黙示的かを問わず、翻訳に関するすべての保証（精度、信頼性に関するあらゆる保証、および商品性、特定目的への適合性、第三者の権利の非侵害性に関するあらゆる黙示的保証を含みます）を放棄します。

#### Ollama（ローカルLLM）を使用する場合

- 使用するモデルの選択はユーザー自身が行います
- **選択したモデルのライセンスを遵守する責任はユーザーにあります**
- 特に商用配信（収益化配信等）においては、使用するモデルが商用利用を許可しているか必ず確認してください
- 参考として、主要モデルのライセンス種別を以下に示しますが、最新情報は各モデルの公式ページを参照してください

| モデル | ライセンス | 商用利用 |
|--------|-----------|---------|
| Hy-MT3 | Apache 2.0 | 可 |
| Qwen3 / Qwen3.5 | Apache 2.0 | 可 |
| TranslateGemma | Gemma Terms of Use | 条件付き可（要確認） |
| Gemma 3 | Gemma Terms of Use | 条件付き可（要確認） |
| Phi-4 / Phi-4-Mini | MIT | 可 |
| Llama 3.x | Llama Community License | 条件付き可（要確認） |
| Aya Expanse | CC-BY-NC-4.0 | **不可（非商用限定）** |

### 翻訳精度について

本プラグインが提供する翻訳結果の正確性・完全性は保証しません。誤訳・訳抜け等により生じた不利益・損害について、開発者は一切の責任を負いません。

### 損害賠償の免責

本プラグインの使用・不使用・動作不良により生じたいかなる損害（直接・間接・偶発的損害を含む）についても、開発者は責任を負いません。

---

## クレジット

このプラグインはわんコメのプラグイン機能を使用して制作されています。

```
配信者のためのコメントアプリ「わんコメ」https://onecomme.com
```

わんコメ無料版を利用する配信者の方は、概要欄等への上記クレジット記載をお願いします（わんコメ利用規約に基づく要件です）。

---

## 配布について

このプラグインは GitHub Releases の zip ファイルとして配布しています。npm では配布していません。

## ライセンス

MIT License

---

## 開発者

**qua121**  
GitHub: [github.com/qua121](https://github.com/qua121)
