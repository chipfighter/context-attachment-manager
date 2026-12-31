<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Đã chọn bản nào? Còn gì cần sửa?</b><br>
  Sau hàng chục lượt trao đổi, AI agent vẫn tìm được đúng ảnh bạn nhắc đến.
</p>

<p align="center">
  <b><a href="#install">Cài đặt</a></b> &nbsp;·&nbsp; <a href="#review">Duyệt mẫu</a> &nbsp;·&nbsp; <a href="#platforms">Nền tảng</a> &nbsp;·&nbsp; <a href="#faq">Hỏi đáp</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Ảnh, âm thanh, video, PDF và nhật ký công cụ.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Tiếng Việt &nbsp;·&nbsp; <a href="#languages">18 ngôn ngữ</a></sub></p>

<a name="install"></a>

## Bắt đầu trong ba bước

**1. Cài plugin.** Gửi câu dưới đây cho agent. Agent tự nhận diện nền tảng đang dùng và thực hiện các bước cài đặt phù hợp.

> **Trước khi cài đặt**　Proxy cục bộ có thể đọc nội dung yêu cầu và các header xác thực. Phí sử dụng mô hình vẫn được tính như thường lệ. Tính năng [tự động chuyển PNG](INSTALL.md#visual-handoff) được bật mặc định và có thể gửi mô tả ảnh, thông tin về bản đã chọn, trích đoạn nguyên văn từ phản hồi của bạn và ảnh gốc mà mô hình yêu cầu đến một nhà cung cấp mô hình khác.

```text
Cài Context Attachment Manager cho tôi theo hướng dẫn tại
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Sau đó khởi động lại agent. Trong Claude Desktop, hãy mở một phiên Code mới. Nếu cài thủ công, xem [hướng dẫn cài đặt, cập nhật và gỡ cài đặt](INSTALL.md) bằng tiếng Anh. Với Codex và Claude Code, phiên bản mới được cài đặt ở chế độ nền và có hiệu lực khi khởi động lại.

**2. Làm việc như bình thường.** Plugin được bật sẵn. Ảnh cũ được thay bằng một dòng ghi ID. Ảnh mới và ảnh tham chiếu đã ghim vẫn được gửi nguyên vẹn.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Mô hình lấy ảnh gốc theo ID.** Khi cần xem lại một ảnh từ lượt trước, mô hình có thể lấy ảnh gốc ngay cả sau khi thu gọn lịch sử. Ảnh và lịch sử trò chuyện vẫn nằm trên máy của bạn.

<details>
<summary>Xem cách lấy lại ảnh gốc</summary>

Context Attachment Manager (CAM) quản lý ngữ cảnh đa phương thức cho AI agent. CAM thay ảnh chụp màn hình, khung hình chính của video và bản thiết kế từ các lượt trước bằng ID ngắn để hạn chế gửi lại ảnh gốc. Codex và Claude Code có thể lấy lại ảnh cần xem ngay cả khi ngữ cảnh đã được thu gọn.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Khi chưa cài plugin, mỗi yêu cầu gửi lại toàn bộ ảnh cũ. Sau khi cài, ảnh tham chiếu đã ghim vẫn được gửi, còn các ảnh khác được thay bằng dòng ghi ID. Mô hình lấy ảnh gốc khi cần." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Tiếp tục duyệt thiết kế trong cuộc trò chuyện mới](docs/projects.md#review)

Bạn đã tải lên ba mẫu trang duyệt ở định dạng PNG, chọn bản thứ hai và yêu cầu phóng to tiêu đề, đổi nút sang màu xanh lá. Sau khi xác nhận đã sửa xong tiêu đề, hãy mở cuộc trò chuyện chính mới và hỏi “Which version of the review page did we choose? What's left to change?” CAM tự động nhắc lại bản đã chọn và phần việc còn lại. Bản thứ hai vẫn cần đổi màu nút sang xanh lá.

Dùng cùng máy, thư mục dự án, tài khoản và hồ sơ trong cùng một ứng dụng từ đầu đến cuối, chẳng hạn Codex, Claude Code hoặc Gemini (Antigravity App). **Auto-select** và `handoff` được bật mặc định. CAM nhận diện một số cách diễn đạt bằng tiếng Anh và tiếng Trung.

Để [chia sẻ bản đã chọn và góp ý giữa các ứng dụng](docs/projects.md#share-review), người quản lý dự án cần cấp quyền riêng cho từng danh tính. Agent Node.js tự xây dựng còn cần [tích hợp CAM SDK](sdk/README.md#follow-a-design-review). [Thư viện dự án](docs/projects.md#library) lưu các phiên bản hình ảnh, âm thanh, video, PDF và tệp nhật ký. Một số ứng dụng chỉ cung cấp âm thanh dưới dạng tệp đính kèm.

Tính năng [tự động chuyển PNG](INSTALL.md#visual-handoff) được bật mặc định ngay cả khi chưa tạo thư viện. Khi chuyển giữa Codex và Claude Code hoặc giữa Codex và Antigravity, lựa chọn và hình ảnh có thể được gửi đến nhà cung cấp mô hình khác.

<a name="platforms"></a>

## Các agent được hỗ trợ

Codex và Claude Code đã được thử nghiệm, và bảng duyệt ảnh có trong ứng dụng Codex và Claude Desktop. WorkBuddy, Gemini CLI, DeepSeek Harness và Hermes Agent cũng đã được thử nghiệm thực tế với tính năng tự chọn ảnh. [Google Antigravity App](INSTALL.md#google-antigravity-app) hỗ trợ tự động chọn ảnh trên Windows, macOS và Linux khi đăng nhập bằng tài khoản Google mà không cần khóa API. Với các agent còn lại, tính năng tự chọn ảnh hoạt động qua bộ tích hợp chưa được thử trong thực tế.

**Codex** có thể nghe lại [âm thanh trong cuộc trò chuyện](INSTALL.md#conversation-audio). Bạn có thể cấp quyền riêng cho âm thanh và video để nhờ Codex nghe thử [tệp WAV trong dự án](INSTALL.md#project-wav-files) hoặc so sánh [các phiên bản MP4 đã lưu](INSTALL.md#local-mp4-versions) trên bảng điều khiển cục bộ. **Claude Code** có thể mở lại từng trang cần xem trong tệp PDF đã đọc.

Trong **Antigravity App**, sau khi Gemini đọc toàn bộ tệp MP3 hoặc MP4 trên máy bằng `read_file`, CAM có thể bỏ qua việc gửi lại tệp đủ điều kiện khi bạn hỏi tiếp. Hãy giữ tệp gốc ở nguyên đường dẫn để Gemini có thể đọc lại đúng tệp cần dùng. Cách xử lý âm thanh và video bạn tải lên trực tiếp vẫn như cũ.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Xem [INSTALL.md](INSTALL.md#other-agents) để thiết lập. Nếu dùng thử, hãy [chia sẻ kết quả](https://github.com/chipfighter/context-attachment-manager/issues). Muốn kết nối thêm agent, xem [ADAPTERS.md](ADAPTERS.md).

## Bảng duyệt ảnh theo nhân vật và địa điểm

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Bên trái là các thẻ địa điểm. Bên phải là thẻ của nhân vật Qinghe, với ảnh tham chiếu ở đầu và các khung hình trên đường phố ở dưới." width="100%">
  </picture>
</p>

- **Duyệt theo nhóm.** Ảnh được gom thành các thẻ nhân vật, địa điểm, màn hình và tài liệu. Thẻ nhân vật hiển thị ảnh tạo hình trước, rồi đến các khung hình có nhân vật đó theo từng địa điểm.
- **Tìm qua chi tiết hoặc nhận xét.** Nhập điều bạn còn nhớ, chẳng hạn “đêm mưa” hoặc “khuôn mặt đẹp nhất”.
- **Ghim ảnh tham chiếu.** Mở ảnh rồi bật **Send every turn**.
- **Tự chọn ảnh cần gửi.** Tắt **Auto-select** rồi chọn ảnh cho tin nhắn tiếp theo.

Trong Codex, mở **Context Assets** trên thanh bên của tác vụ. Trong thẻ Code của Claude Desktop, bảng tự mở khi có ảnh. Gõ `/cam` để mở lại. Plugin vẫn hoạt động khi bảng đóng.

## Cách plugin giữ bộ nhớ đệm

Dịch vụ mô hình có thể đọc phần đầu cuộc trò chuyện từ bộ nhớ đệm khi phần đó giữ nguyên. Nếu nội dung ở đầu thay đổi, những gì theo sau phải được xử lý lại. Plugin thực hiện thay đổi càng gần cuối cuộc trò chuyện càng tốt.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Bốn cách gửi yêu cầu tiếp theo. Khi dùng dòng ghi ID của plugin, chỉ phần còn lại của lượt trước được xử lý lại." width="100%">
</p>

Dòng ghi ID được tạo ở lượt sau khi ảnh xuất hiện và giữ nguyên trong các yêu cầu tiếp theo. Khi mô hình lấy ảnh gốc, ảnh được thêm vào cuối lượt hiện tại và dòng ghi ID cũ vẫn ở chỗ cũ.

Sau một lượt có ảnh, phần còn lại của lượt đó được xử lý lại một lần. Mô hình cũng ghi mô tả ngắn cho mỗi ảnh mới. Đổi lựa chọn của một ảnh cũ trong bảng sẽ khiến nội dung sau điểm đó được xử lý lại một lần.

## Kết quả thử nghiệm

Trong [so sánh các phiên Codex đa phương thức dài thực tế](eval/codex-long-sessions.md), một tác vụ rà soát video mất 21 yêu cầu và 8 phút 13 giây trên Codex gốc, trong khi dùng CAM chỉ mất 5 yêu cầu và 1 phút 45 giây (giảm 75,6% tổng token đầu vào). Ở một phiên phân nhánh lớn khác, Codex gốc bị gián đoạn 5 lần khi tự nén và không ra câu trả lời cuối, còn CAM hoàn tất trong ~126 giây và khôi phục nguyên bản cùng hai bản xem trước khớp từng byte. Trên 3.773 phản hồi đo được của hai dự án thực tế, tỷ lệ trúng cache có trọng số đạt 97,71%. Xem chi tiết và giới hạn tại [mục lục đánh giá](eval/README.md).

<a name="faq"></a>

## Câu hỏi thường gặp

<details>
<summary>Vì sao cuộc trò chuyện dài có nhiều ảnh bị chậm hoặc lỗi "request too large" (413)?</summary>

Mỗi tin nhắn mới thường gửi lại toàn bộ ảnh cũ, khiến kích thước yêu cầu và chi phí token tăng rất nhanh, dễ chạm giới hạn kích thước (như `413 Payload Too Large`) hoặc không gửi được.

</details>

<details>
<summary>Làm sao bỏ ảnh cũ khỏi ngữ cảnh mà không phá prompt cache, và khác gì với thu gọn lịch sử hay thu nhỏ ảnh?</summary>

Thu gọn lịch sử hoặc thu nhỏ ảnh đều làm thay đổi phần đầu cuộc trò chuyện, khiến prompt cache mất hiệu lực và phải xử lý lại gần như toàn bộ. Plugin chỉ thay mỗi ảnh cũ một lần bằng dòng ghi ID cố định; khi mô hình lấy ảnh gốc đầy đủ qua `cam_view_image`, ảnh được nối vào cuối lượt hiện tại nên các lượt trước vẫn đọc từ bộ nhớ đệm.

</details>

<details>
<summary>Sau khi thu gọn lịch sử, mô hình có tìm lại được ảnh không?</summary>

Có. Mỗi ảnh có một ID như `IMG-001` và mô tả ngắn gồm nhóm, tên và các nhân vật xuất hiện. Mô hình có thể dùng ID để lấy ảnh gốc.

</details>

<details>
<summary>Có xử lý được hàng chục ảnh chụp màn hình từ computer use và browser use không?</summary>

Có. Khi công cụ computer use hoặc browser use trả về nhiều ảnh chụp trong một lượt, các ảnh cũ được thay bằng dòng ghi ID theo lô còn vài ảnh mới nhất giữ nguyên, tránh phình to ngữ cảnh và token; mô hình vẫn lấy lại được chính xác từng ảnh theo ID.

</details>

<details>
<summary>Plugin có giảm token cho PDF và hỗ trợ PDF lớn không?</summary>

Trong Claude Code là có. Mặc định mọi tệp PDF đã đọc sẽ được gửi lại nguyên tệp ở mỗi tin nhắn sau. Khi bật **Auto-select**, PDF ở lượt trước được thay bằng dòng có ID như `PDF-001` và mô hình chỉ lấy đúng trang cần xem theo ID và số trang (cả PDF văn bản lẫn bản quét). Trong Codex, trang đã chuyển thành ảnh được xử lý như các ảnh khác.

</details>

<details>
<summary>Ảnh và yêu cầu đi đâu, và nhiều phiên có dùng chung một engine cục bộ không?</summary>

CAM giữ nguyên ảnh gốc và lịch sử trò chuyện trên máy bạn. Yêu cầu được gửi đến dịch vụ mà mỗi agent đang dùng. Tính năng [tự động chuyển PNG](INSTALL.md#visual-handoff) được bật mặc định và có thể gửi thông tin về bản đã chọn, phản hồi và ảnh gốc theo yêu cầu đến một nhà cung cấp mô hình khác. Các agent chạy qua proxy dùng chung một engine cục bộ và máy chủ MCP (`cam_view_image`) với ID ảnh gắn theo từng phiên để các phiên song song không bao giờ lẫn ảnh; DeepSeek Harness và Hermes Agent chạy dưới dạng plugin gốc ngay trong tiến trình. Kiểm tra cập nhật trên GitHub không gửi dữ liệu cá nhân và có thể tắt trong bảng.

</details>

<details>
<summary>Có cần dùng dòng lệnh không? Plugin có miễn phí không?</summary>

Bạn có thể nhờ agent cài hoặc mở trang Plugins trong Codex. Cài thủ công theo [INSTALL.md](INSTALL.md). Plugin miễn phí, mã nguồn mở theo giấy phép MIT.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Nhật ký thay đổi</a> · <a href="CONTRIBUTING.md">Đóng góp</a> · <a href="LICENSE">Giấy phép MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <b>Tiếng&nbsp;Việt</b><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
