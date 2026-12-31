<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>どの案に決めた？　まだ直していないところは？</b><br>
  何十回やりとりしたあとでも、AI エージェントがあの画像を見つけられます。
</p>

<p align="center">
  <b><a href="#install">導入</a></b> &nbsp;·&nbsp; <a href="#review">レビュー</a> &nbsp;·&nbsp; <a href="#platforms">対応環境</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — 画像、音声、動画、PDF、ツールのログ.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; 日本語 &nbsp;·&nbsp; <a href="#languages">全18言語</a></sub></p>

<a name="install"></a>

## 3 ステップで使い始める

**1. インストールする。** 次の文をお使いのエージェントに送ってください。実行中のプラットフォームを確認し、それに合わせてインストールします。

> **インストール前にご確認ください**　ローカルプロキシはリクエスト本文と認証ヘッダーを読み取れます。モデルの利用料金は通常どおりかかります。既定でオンの [PNG の自動引き継ぎ](INSTALL.md#visual-handoff)では、画像の説明、採用案の情報、フィードバックの原文の一部、モデルが要求した元画像が別のモデル提供元に送信されることがあります。

```text
次の手順に従って、Context Attachment Manager をインストールしてください：
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

インストール後はエージェントを再起動してください（Claude Desktop では新しい Code セッションを始めてください）。手動で行う場合は[インストール・更新・アンインストールの手順](INSTALL.md)（英語）をご覧ください。その後、Codex と Claude Code では自動で更新されます。新しいバージョンはバックグラウンドでインストールされ、次回の起動時に有効になります。

**2. いつもどおり作業する。** プラグインは最初からオンです。以前のターンの画像は一行のプレースホルダーとして送られ、新しい画像と固定した参考画像はそのまま送られます。プレースホルダーは次のような形です。

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. モデルが ID で取り出す。** 以前の画像をもう一度見る必要があるとき、モデルが ID で元画像を取り出します。会話を圧縮したあとも同じです。何も削除せず、画像と会話履歴は自分のコンピューターに残ります。

<details>
<summary>元画像を取り出すデモを見る</summary>

Context Attachment Manager (CAM) は、AI エージェントのマルチモーダルコンテキストを管理します。以前のスクリーンショットや動画のキーフレーム、デザイン案を短い ID に置き換え、元画像の再送を減らします。Codex と Claude Code はコンテキストの圧縮後も必要な元画像を取り出せます。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="3 部構成のループ動画。1：メッセージのたびに以前の画像をすべて送り直し、24 枚のキーフレームがたまってリクエストは 15.6 MB に増え、赤くなります。2：プラグインを入れると、以前の画像は「IMG-004 Street」のような一行の ID プレースホルダーにまとまり、固定したキャラクター設定画だけが送られ、リクエストは 1.3 MB に減ります。3：モデルが ID で IMG-007 を取り出します。元画像は現在のターンの末尾に追加され、プレースホルダーは元の位置に残り、それより上はキャッシュから読み込まれます。" width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [新しいチャットでデザインレビューを続ける](docs/projects.md#review)

レビュー画面のデザイン案（PNG）を 3 枚送り、2 案目を採用。タイトルの拡大とボタンの色変更を依頼し、タイトルだけ確認済みと伝えました。新しいメインチャットで「Which version of the review page did we choose? What's left to change?」と聞くと、CAM が採用案と未対応の修正点を自動で引き継ぎます。残りは 2 案目のボタンを緑にすることです。

同じ端末で同じプロジェクトフォルダーを開き、Codex、Claude Code、Gemini（Antigravity App）のいずれかで同じアカウントとプロファイルを使ってください。**Auto-select** と `handoff` は既定でオンです。英語と中国語の一部の表現に対応しています。

[採用案とフィードバックを別のクライアントと共有する](docs/projects.md#share-review)には、プロジェクト管理者がクライアントごとに各アカウントとプロファイルを個別に承認します。自作の Node.js エージェントには [CAM SDK](sdk/README.md#follow-a-design-review) の組み込みも必要です。[プロジェクトライブラリ](docs/projects.md#library)では画像、音声、動画、PDF、ログのバージョンを管理できます。クライアントによっては音声は添付ファイルとしてのみ届きます。

別機能の [PNG の自動引き継ぎ](INSTALL.md#visual-handoff)はライブラリがなくても既定でオンです。Codex と Claude Code、または Codex と Antigravity の間で、選択内容や画像が別のモデル提供元に送信されることがあります。

<a name="platforms"></a>

## 対応エージェント

Codex と Claude Code は動作確認済みで、Codex と Claude Desktop にはパネルもあります。WorkBuddy、Gemini CLI、DeepSeek Harness、Hermes Agent も自動選択の動作を実機で確認済みです。[Google Antigravity App](INSTALL.md#google-antigravity-app) は Windows、macOS、Linux に対応しています。Google アカウントでログインすると画像の自動選択が使えます。API キーは不要です。残りのエージェントは各エージェントのコードとドキュメントをもとに接続層を書きましたが、まだ実機では試していません。お使いの方は、動いたかどうか[ぜひ教えてください](https://github.com/chipfighter/context-attachment-manager/issues)。

**Codex** は[会話中の音声](INSTALL.md#conversation-audio)を聞き直せます。音声と動画のアクセスを個別に許可すると、Codex に[プロジェクトの WAV ファイル](INSTALL.md#project-wav-files)を試聴させたり、ローカルのパネルで[保存した MP4 の各バージョン](INSTALL.md#local-mp4-versions)を見比べたりできます。**Claude Code** は読み込み済みの PDF から必要なページだけを取り出せます。

**Antigravity App** の Gemini が `read_file` で最後まで読み込んだローカルの MP3 や MP4 は、条件を満たせば次の質問で再送を省けます。Gemini が必要なファイルだけを読み直せるよう、元のパスに残してください。直接アップロードした音声や動画の扱いは変わりません。

| エージェント | 概要 | 対応状況 |
|---|---|---|
| [Codex](https://github.com/openai/codex) | OpenAI のコーディングエージェント（デスクトップ版・CLI） | 自動選択＋パネル、動作確認済み |
| [Claude Code](https://github.com/anthropics/claude-code) | Anthropic のコーディングエージェント（デスクトップ版・CLI） | 自動選択＋パネル（デスクトップ版）、動作確認済み |
| [WorkBuddy](https://www.workbuddy.cn) | Tencent のデスクトップ AI アシスタント（CodeBuddy 内蔵） | 自動選択、動作確認済み |
| [Google Antigravity App](https://antigravity.google/) | Google アカウントでログインできるデスクトップエージェント | [画像の自動選択と必要に応じた MP4・MP3 の再読み込み](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google のオープンソースのターミナル型エージェント | 自動選択、動作確認済み |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | すべてがプラグインの DeepSeek のエージェント基盤 | 自動選択（dsh プラグイン）、動作確認済み |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Nous Research のターミナル・デスクトップ・ゲートウェイ向けオープンソースエージェント | 自動選択（Hermes プラグイン）、動作確認済み |
| [OpenCode](https://github.com/anomalyco/opencode) | どのモデルサービスにもつながるオープンソースのターミナル型エージェント | 自動選択、未検証 |
| [pi](https://github.com/earendil-works/pi) | ミニマルで拡張できるターミナル型コーディングエージェント | 自動選択（pi 拡張）、未検証 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Qwen のオープンソースのターミナル型エージェント | 自動選択、未検証 |
| [Cline](https://github.com/cline/cline) | VS Code・JetBrains・ターミナルで使えるオープンソースのコーディングエージェント | 自動選択、未検証 |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | VS Code・JetBrains・ターミナルで使えるオープンソースのコーディングエージェント | 自動選択、未検証 |
| [goose](https://github.com/aaif-goose/goose) | MCP で拡張できる、デスクトップとターミナルのオープンソースエージェント | 自動選択、未検証 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | 多くのモデルにつながるオープンソースのデスクトップ AI チャット | 自動選択、未検証 |

これらのエージェントの設定手順は [INSTALL.md](INSTALL.md#other-agents)（英語）をご覧ください。ほかのエージェントを接続するには [ADAPTERS.md](ADAPTERS.md)（英語）をご覧ください。

## パネル：キャラクターや場所ごとに見る

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="パネル。左は場所ごとの表示で、Street、Railing、Courtyard など 6 枚の場所カード。右はキャラクター Qinghe を開いたところで、設定画が先頭、その下に通りでのカット。下部には、次のリクエストが 15.6 MB ではなく 1.3 MB、91% 小さいと表示されています。" width="100%">
  </picture>
</p>

パネルを開かなくても動きます。自分で管理したいときに開いてください。

- **キャラクターや場所ごとに表示**：画像はキャラクター・場所・画面・文書に分かれ、名前ごとに 1 枚のカードになります。キャラクターを開くと、設定画が先頭に、そのあとに登場するカットが場所ごとに並びます。
- **覚えていることから検索**：「雨の夜」「いちばん良い顔」など、画像の特徴や感想で探せます。
- **大切な参考画像を固定**：画像を開き、**Send every turn**（毎ターン送信）にチェックを入れます。
- **送る画像を自分で選択**：**Auto-select**（自動選択）をオフにして、次のメッセージに含める画像を選びます。

**Codex** ではタスクのサイドパネルから **Context Assets** を開きます。**Claude Desktop の Code タブ**では画像があると自動で開き、`/cam` で再び開けます。

## しくみ：キャッシュをなるべく壊さない

モデルのサービスは会話の先頭部分をキャッシュします。リクエストの先頭が前回とまったく同じなら、その部分はキャッシュから読み込まれ、速く、料金もずっと安くなります。会話の前のほうが変わると、変わった箇所から後ろはすべて処理し直しになります。このプラグインは、変える場所をできるだけ後ろにします。

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="画像の多い長い会話を扱う 4 つの方法を、次のリクエストとして描いた図。すべて送る場合はキャッシュが使えますが、毎回すべての画像を送り直します。画像を縮小する方法や古い履歴を捨てる方法では、会話のほぼ全体を処理し直します。このプラグインのプレースホルダーでは、処理し直すのは前のターンの残りだけです。" width="100%">
</p>

- **プレースホルダーは一度だけ書く**：画像は、登場した次のターンでプレースホルダーに置き換わり、それ以降はどのリクエストでも同じ文面です。
- **取り出しても前の部分は変わらない**：元画像は現在のターンの末尾に追加され、プレースホルダーは元の位置に残るので、それより前のターンはキャッシュから読み込まれます。
- **戻ってくるのは元画像**：縮小したコピーでも、要約でもありません。

<details>
<summary>取り出しのしくみとコスト</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="モデルが IMG-001 を取り出すと、元画像は現在のターンの末尾に追加され、ターン 1 のプレースホルダーはそのまま残るので、それより前のターンはすべてキャッシュから読み込まれます。次のターンでは取り出したコピーが一行の説明に変わり、処理し直すのはその後ろだけです。" width="100%">
</p>

コストがないわけではありません。画像のあったターンが終わると、そのターンの残りを一度処理し直し、モデルは新しい画像ごとに短い一行を書きます。パネルで古い画像の設定（チェックを外す、戻す、**Send every turn**）を変えると、会話がその画像の位置で変わるため、それ以降を一度処理し直します。

エージェント自身の圧縮や、API 側で古いツール結果を消す機能（Anthropic の context editing など）は、前のほうの内容を取り除くので、それ以降は処理し直しになります。1 つ目の図の 3 行目がこれにあたります。

</details>

## 効果

[実プロジェクトの長時間マルチモーダル Codex 比較](eval/codex-long-sessions.md)では、動画レビューの続きタスクで標準 Codex が 21 リクエスト・8 分 13 秒かかったのに対し、CAM 併用時は 5 リクエスト・1 分 45 秒で完了し、総入力トークンが 75.6% 減少しました。別の大規模フォークセッションでは、標準 Codex が自動圧縮中に 5 回中断して回答に至らなかった一方、CAM は約 126 秒で完了し、原画と 2 つのプレビューをバイト単位で正確に復元しました。両プロジェクト計 3,773 応答の加重キャッシュヒット率は 97.71% でした。詳細と制限は[評価一覧](eval/README.md)をご覧ください。

<a name="faq"></a>

## よくある質問

<details>
<summary>AI エージェントで画像が多い会話が重くなったり、「request too large」（413）で送信できなくなったりするのはなぜですか？</summary>

エージェントはメッセージを送るたびに以前の画像をすべて送り直すため、リクエストサイズとトークン消費が急増し、上限（`413 Payload Too Large` など）に達して送信できなくなることがあります。

</details>

<details>
<summary>プロンプトキャッシュを壊さずに、コンテキストから古い画像を減らすにはどうすればいいですか？</summary>

Context Attachment Manager は、前のターンの画像を一度だけ固定の ID 付きプレースホルダーに置き換え、以降は書き換えません。モデルが `cam_view_image` で元画像を取り出すときは現在のターンの末尾に追加されるため、それより前のターンはプロンプトキャッシュから読み込まれます。画像のあったターンが終わると、そのターンの残りだけを一度処理し直します。

</details>

<details>
<summary>会話の圧縮や履歴の削除、画像の縮小とは何が違いますか？</summary>

会話の圧縮や古い履歴の削除は会話の前のほうを取り除き、画像の縮小や再圧縮は前のほうを書き換えます。どちらもプロンプトキャッシュがほぼ無効になって全体を処理し直しになり、モデルの手元に残るのは要約か低解像度のコピーだけです。Context Attachment Manager では前のターンのキャッシュを保ったまま直前ターンの残りだけを処理し直し、モデルは ID でフル解像度の元画像を取り出せます。

</details>

<details>
<summary>会話を圧縮したあとも、モデルは以前の画像を見分けられますか？</summary>

はい。画像には `IMG-001` のような ID が付き、モデルは画像ごとに一行の特徴（種類、名前、写っているキャラクター）を記録します。これはプレースホルダーに入るので、圧縮したあとも残ります。もう一度見る必要があるとき、モデルが ID で元画像を取り出します。

</details>

<details>
<summary>Computer Use や Browser Use の大量のスクリーンショットにも対応していますか？</summary>

はい。パソコン操作（computer use）やブラウザー操作（browser use）のツールが 1 つのターンで何十枚ものスクリーンショットを返しても、古いものからまとめてプレースホルダーになり、最新の数枚だけがそのまま送られるため、コンテキストやトークンの急膨張を防げます。似たスクリーンショットの連続はモデルが一行にまとめて記録でき、任意の 1 枚を ID で取り出せます。

</details>

<details>
<summary>PDF のトークン消費を減らせますか？大きな PDF にも使えますか？</summary>

Claude Code では使えます。通常、Claude Code が読み込んだ PDF はその後のメッセージのたびにファイル全体が再送され、トークン消費が急速に増えます。**Auto-select** がオンなら、前のターンで読んだ PDF は `PDF-001` のような ID 付きの短いプレースホルダーになり、モデルは必要なときに ID とページ番号でそのページだけを取り戻します。テキストの PDF にもスキャンにも対応します。Codex は PDF ファイルそのものをモデルに送りません。そこで画像に変換されたページは、ほかの画像と同じように管理されます。

</details>

<details>
<summary>画像が削除されたり、ほかの場所に送られたりしませんか？</summary>

CAM は元画像や会話履歴を削除しません。リクエストは各エージェントが利用するサービスに送られます。既定でオンの [PNG の自動引き継ぎ](INSTALL.md#visual-handoff)では、別のモデル提供元にも採用案やフィードバック、要求された元画像が送られることがあります。また、1 日に 1 回ほど GitHub に新しいバージョンがあるかを確認します。この確認にはあなたの情報は含まれません。自動更新はパネルでオフにできます。

</details>

<details>
<summary>どの AI エージェントで使えますか？複数セッションで 1 つのローカルエンジンを共有できますか？</summary>

Codex、Claude Code、WorkBuddy、Gemini CLI、DeepSeek Harness、Hermes Agent は実機で検証済みです（OpenCode、pi、Qwen Code、Cline、Kilo Code、goose、Cherry Studio もアダプターで対応していますが、まだ実機では未検証です）。[Google Antigravity App](INSTALL.md#google-antigravity-app) では Google アカウントでログインするだけで画像の自動選択が使えます。API キーは不要です。ローカルプロキシ経由のエージェントは 1 つのローカルエンジンと MCP サーバー（`cam_view_image`）を共有し、画像 ID をセッションごとに分離するため、複数セッションを同時に動かしても画像が混ざることはありません。DeepSeek Harness と Hermes Agent はそれぞれのプロセス内で動くネイティブプラグインとして動作します。MIT ライセンスのオープンソースで、無料です。

</details>

<details>
<summary>どうやってインストールしますか？ ターミナルは必要ですか？</summary>

必要ありません。上の[3 ステップで使い始める](#install)にある一文をエージェントに送ると、エージェントが実行中のプラットフォームを確認し、自分でセットアップします。あとはエージェントを再起動するだけです（Claude Desktop では新しい Code セッションを始めてください）。Codex では、プラグインページから数回のクリックでインストールすることもできます。手動で行う場合は、Codex ではコマンド 1 つ、Claude Desktop では `claude` コマンド 2 つで済みます。詳しくは [INSTALL.md](INSTALL.md)（英語）をご覧ください。

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">変更履歴（英語）</a> · <a href="CONTRIBUTING.md">開発への参加（英語）</a> · <a href="LICENSE">MIT ライセンス</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <b>日本語</b> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
