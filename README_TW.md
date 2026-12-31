<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>哪一版定稿了？還有哪些地方沒改？</b><br>
  聊了幾十輪，AI Agent 還能找回你說的那張圖。
</p>

<p align="center">
  <b><a href="#install">安裝</a></b> &nbsp;·&nbsp; <a href="#review">選稿</a> &nbsp;·&nbsp; <a href="#platforms">平台</a> &nbsp;·&nbsp; <a href="#faq">常見問題</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — 圖片、音訊、影片、PDF 和工具日誌.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; 繁體中文 &nbsp;·&nbsp; <a href="#languages">全部 18 種語言</a></sub></p>

<a name="install"></a>

## 三個步驟開始使用

**1. 安裝外掛。** 把下面這句話傳給你的 Agent。它會辨認目前的平台，並執行適用的安裝流程。

> **安裝前請留意**　本機代理可以讀取請求內容和驗證標頭，模型使用費照常計算。預設開啟的 [PNG 自動交接](INSTALL.md#visual-handoff)功能可能會將圖片描述、選稿結果、部分回饋原文和模型要求的原圖傳給另一家模型供應商。

```text
請依照這份說明幫我安裝 Context Attachment Manager：
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

安裝後重新啟動 Agent。若使用 Claude Desktop，開啟新的 Code 工作階段即可。手動安裝請參考英文的[安裝、更新與解除安裝說明](INSTALL.md)。Codex 和 Claude Code 之後會在背景安裝新版，在下次啟動時生效。

**2. 照常使用。** 外掛預設啟用。先前幾輪的圖片會換成一行佔位文字，新圖和你固定的參考圖仍會完整傳送。

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. 模型依編號取圖。** 要再看舊圖時，模型可依編號取回原圖，壓縮對話後也能取回。原始圖片和對話紀錄都留在你的電腦。

<details>
<summary>查看原圖取回示範</summary>

Context Attachment Manager (CAM) 幫 AI Agent 管理多模態上下文，用簡短編號代替先前的螢幕截圖、影片關鍵影格和設計稿，減少重複傳送原圖。即使上下文已壓縮，Codex 和 Claude Code 仍能按需取回原圖。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="未安裝時，每個請求都會重傳之前的圖片。安裝後，只保留已固定的參考圖，其餘圖片換成一行編號。模型需要時再依編號取回原圖。" width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [開新對話接著改設計稿](docs/projects_CN.md#review)

上傳三張審核頁的 PNG 設計稿，選定第二版，請助理放大標題、把按鈕改成綠色。告訴助理你已確認標題改好了，再開新主對話問「审核页最后选了哪版？还有哪些没改？」CAM 會自動帶入選稿和待改項目。選的是第二版，還要把按鈕改成綠色。

在同一台電腦開啟同一個專案資料夾，兩次都用 Codex、Claude Code 或 Gemini（Antigravity App）中的同一款應用程式、同一帳號和設定檔。**Auto-select** 和 `handoff` 預設開啟。目前只辨識部分簡體中文和英文說法。

要[跨應用程式共享選稿與修改意見](docs/projects_CN.md#share-review)，專案管理員須逐一授權每個身分。自建的 Node.js Agent 也要[接入 CAM SDK](sdk/README.md#follow-a-design-review)。[專案素材庫](docs/projects_CN.md#library)可管理圖片、音訊、影片、PDF 和日誌的版本。部分應用程式只會把音訊存成附件。

另一項 [PNG 自動交接](INSTALL.md#visual-handoff)功能預設開啟，不必建庫。在 Codex 與 Claude Code 或 Codex 與 Antigravity 之間，選稿結果和圖片可能傳給另一家模型供應商。

<a name="platforms"></a>

## 支援的平台

Codex 與 Claude Code 已經過測試，Codex 與 Claude 的桌面版可使用面板。WorkBuddy、Gemini CLI、DeepSeek Harness 與 Hermes Agent 也已實測跑通自動選圖。[Google Antigravity App](INSTALL.md#google-antigravity-app) 支援 Windows、macOS 和 Linux。以 Google 帳戶登入即可自動選圖，無需 API 金鑰。其餘 Agent 透過轉接器支援自動選圖，尚未在各自的應用程式中實測。

**Codex** 可以重聽[對話中的音訊](INSTALL.md#conversation-audio)。分別授權後，Codex 可以試聽[專案裡的 WAV 檔](INSTALL.md#project-wav-files)，你也可以在本機面板比對[已儲存的 MP4 版本](INSTALL.md#local-mp4-versions)。**Claude Code** 可以按頁查閱先前讀過的 PDF。

**Antigravity App** 裡的 Gemini 用 `read_file` 完整讀取本機的 MP3 或 MP4 後，CAM 可以在你追問時省去重傳符合條件的檔案。請將原始檔留在原路徑，讓 Gemini 按需重讀。直接上傳的影音檔不受影響。

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

安裝方式請見 [INSTALL.md](INSTALL.md#other-agents)。如果試用了其中一項轉接器，歡迎[分享結果](https://github.com/chipfighter/context-attachment-manager/issues)。想接入其他 Agent，請參考 [ADAPTERS.md](ADAPTERS.md)。

## 在面板依角色與場景瀏覽

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="左側是各個場景的卡片。右側開啟青禾的角色卡，先顯示角色設定圖，再顯示街頭畫面。" width="100%">
  </picture>
</p>

- **依類別瀏覽。** 圖片會分入角色、場景、畫面和文件等類別。打開角色卡時，先顯示造型參考圖，再依場景列出該角色出現的畫面。
- **依細節或評語找圖。** 試著輸入還記得的字詞，例如「雨夜」或「臉最好看的版本」。
- **固定參考圖。** 打開圖片，勾選 **Send every turn**。
- **自己挑選要傳送的圖。** 關閉 **Auto-select**，再勾選下一則訊息要附上的圖片。

在 Codex 的任務側欄開啟 **Context Assets**。Claude Desktop 的 Code 分頁有圖片時，面板會自動開啟。輸入 `/cam` 可再次打開。面板關閉時，外掛仍會照常運作。

## 如何保留提示快取

如果對話開頭沒有變，模型服務可以直接從快取讀取。修改前面的內容會讓後續部分重新處理。外掛盡量在接近對話結尾的地方做變更。

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="四種送出下一次請求的方式。使用外掛的佔位文字時，只有上一輪剩下的內容需要重新處理。" width="100%">
</p>

圖片出現後的下一輪會產生一行帶編號的佔位文字，之後維持原樣。模型取圖時，原圖附在本輪的最後，舊的佔位文字仍留在原處。

有圖片的一輪結束後，該輪剩餘內容會重新處理一次，模型也會替每張新圖寫一行特徵。在面板修改舊圖片的勾選狀態，會讓那張圖之後的內容重新處理一次。

## 實測結果

在[真實多媒體長對話對照](eval/codex-long-sessions_CN.md)中，同一個影片審閱續聊任務，原生 Codex 花了 21 次請求、8 分 13 秒，啟用 CAM 僅需 5 次請求、1 分 45 秒（總輸入 token 減少 75.6%）。在另一項超大分岔會話中，原生 Codex 自動壓縮連續中斷 5 次未能作答，CAM 約 126 秒完成並逐位元組找回原畫與兩份預覽。兩個真實專案共 3,773 筆回應的長期快取命中率為 97.71%。詳情與邊界見[評測索引](eval/README_CN.md)。

<a name="faq"></a>

## 常見問題

<details>
<summary>為什麼圖片很多的長對話會變慢，甚至出現「請求過大（413）」錯誤？</summary>

Agent 每次送出新訊息時，通常會把先前的圖片全部重傳一次，讓請求體積和 token 消耗快速膨脹，最後可能撞到大小上限（例如 `413 Payload Too Large`）而無法送出。

</details>

<details>
<summary>怎麼把舊圖移出上下文又不打斷提示快取（prompt cache）？跟壓縮對話或縮圖有什麼差別？</summary>

壓縮對話、截斷歷史或縮小圖片都會改動前面的內容，讓提示快取失效並重算幾乎整段對話。此外掛只在下一輪把舊圖換成固定的一行編號佔位文字，模型透過 `cam_view_image` 取回完整原圖時會附加在本輪末尾，前面各輪仍從快取讀取。

</details>

<details>
<summary>壓縮後還找得到之前的圖片嗎？</summary>

可以。每張圖都有像 `IMG-001` 的編號，還有包含類別、名稱和角色的簡短描述。需要時，模型可依編號取回原圖。

</details>

<details>
<summary>電腦操作（computer use）、瀏覽器操作（browser use）的大量螢幕擷取畫面也適用嗎？</summary>

適用。當工具在同一輪回傳數十張螢幕擷取畫面時，較舊的畫面會分批換成佔位文字，只保留最新幾張完整傳送，避免上下文與 token 暴漲；模型仍可依編號取回任意一張原圖。

</details>

<details>
<summary>支援 PDF 嗎？能減少 Claude Code 讀 PDF 的 token 消耗嗎？</summary>

在 Claude Code 裡可以。預設每次發送訊息都會把已讀過的整份 PDF 再傳一次。開啟 **Auto-select** 後，先前讀過的 PDF 會換成 `PDF-001` 這類短佔位文字，模型只依編號和頁碼取回需要的頁面（文字 PDF 和掃描檔皆適用）。在 Codex 裡，轉成圖片的頁面依一般圖片處理。

</details>

<details>
<summary>我的圖片和請求會送到哪裡？多個工作階段能共用一個本機引擎嗎？</summary>

CAM 會保留電腦上的原圖和對話紀錄，請求照常送到各 Agent 使用的服務。預設開啟的 [PNG 自動交接](INSTALL.md#visual-handoff)功能也可能將選稿結果、回饋和模型要求的原圖傳給另一家模型供應商。走本機代理的平台共用同一個本機引擎和 MCP 服務（`cam_view_image`），並依工作階段隔離圖片編號，同時開多個對話也不會串圖；DeepSeek Harness 與 Hermes Agent 則作為原生行程內外掛執行。向 GitHub 查詢更新不傳送個人資料，也可在面板關閉。

</details>

<details>
<summary>一定要用終端機嗎？外掛免費嗎？</summary>

可以請 Agent 幫你安裝，或用 Codex 的 Plugins 頁面。手動安裝請見 [INSTALL.md](INSTALL.md)。外掛以 MIT 授權開放原始碼，可免費使用。

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">更新紀錄</a> · <a href="CONTRIBUTING.md">參與貢獻</a> · <a href="LICENSE">MIT 授權</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <b>繁體中文</b> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
