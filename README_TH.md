<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>ให้แชตยาวที่มีรูปจำนวนมากในเอเจนต์ AI ยังทำงานได้รวดเร็ว</b><br>รองรับ Codex, Claude Code, Google Antigravity App, WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent และอีกหลายแพลตฟอร์ม รูปจากรอบก่อนหน้าจะถูกแทนด้วยข้อความสั้นหนึ่งบรรทัดที่มีรหัส เมื่อโมเดลต้องการดูรูปเดิมอีกครั้ง จะเรียกรูปต้นฉบับด้วยรหัสนั้นได้ แม้หลังย่อประวัติแชต</p>

<p align="center">
  <a href="https://github.com/chipfighter/context-attachment-manager/releases"><img src="https://img.shields.io/github/v/release/chipfighter/context-attachment-manager?include_prereleases" alt="GitHub Releases"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows, macOS, Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português (Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa Indonesia</a> · <b>ไทย</b>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="ก่อนติดตั้ง ระบบส่งรูปเก่าซ้ำทุกครั้ง หลังติดตั้ง ระบบยังส่งรูปอ้างอิงที่ปักหมุดไว้ ส่วนรูปอื่นใช้ข้อความที่มีรหัสแทน โมเดลเรียกรูปต้นฉบับเมื่อจำเป็น" width="100%">
  </picture>
</p>

<table>
  <tr>
    <td align="center" width="33%"><h3>42.4 MB → 0.12 MB</h3>ขนาดคำขอหนึ่งครั้งในแชต Codex ที่มีคีย์เฟรมเก้าภาพ</td>
    <td align="center" width="33%"><h3>20/20 เทียบกับ 8/20</h3>จำนวนคำตอบที่ถูกต้องเกี่ยวกับรูปหลังย่อประวัติแชต (Sonnet 5.5)</td>
    <td align="center" width="33%"><h3>ค่าใช้จ่ายใกล้เคียงเดิม</h3>คำขอที่ใหญ่ที่สุดใช้ 41,859 แทน 110,671 โทเค็น</td>
  </tr>
</table>

## เริ่มใช้งานในสามขั้นตอน

**1. ติดตั้งปลั๊กอิน** ส่งข้อความด้านล่างให้เอเจนต์ของคุณ เอเจนต์จะตรวจสอบแพลตฟอร์มและติดตั้งตามขั้นตอนที่เหมาะสม

```text
ติดตั้ง Context Attachment Manager ให้ฉันตามคู่มือนี้ https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

จากนั้นเปิดเอเจนต์ใหม่ หากใช้ Claude Desktop ให้เริ่มเซสชัน Code ใหม่ ติดตั้งเองได้ตาม [คู่มือติดตั้ง อัปเดต และถอนการติดตั้ง](INSTALL.md) ภาษาอังกฤษ สำหรับ Codex และ Claude Code เวอร์ชันใหม่จะติดตั้งเบื้องหลังและเริ่มใช้เมื่อเปิดเอเจนต์อีกครั้ง

**2. ทำงานตามปกติ** ปลั๊กอินเปิดใช้งานตามค่าเริ่มต้น รูปเก่าจะถูกแทนด้วยข้อความหนึ่งบรรทัด ส่วนรูปใหม่และรูปอ้างอิงที่ปักหมุดไว้จะส่งแบบเต็ม

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. โมเดลเรียกรูปต้นฉบับด้วยรหัส** เมื่อจำเป็นต้องดูรูปจากรอบก่อนหน้า โมเดลจะเรียกต้นฉบับกลับมาได้แม้ประวัติแชตจะถูกย่อแล้ว รูปและประวัติยังอยู่ในเครื่องของคุณ

## แผงดูรูปตามตัวละครและสถานที่

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="ด้านซ้ายเป็นการ์ดสถานที่ ด้านขวาเปิดการ์ดของ Qinghe โดยแสดงรูปอ้างอิงตัวละครก่อน แล้วตามด้วยช็อตบนถนน" width="100%">
  </picture>
</p>

- **ดูรูปตามหมวดหมู่** รูปจัดเป็นการ์ดตัวละคร สถานที่ หน้าจอ และเอกสาร การ์ดตัวละครแสดงรูปอ้างอิงก่อน ตามด้วยช็อตที่ตัวละครปรากฏ แยกตามสถานที่
- **ค้นหาจากรายละเอียดหรือคำพูดที่จำได้** เช่น “คืนฝนตก” หรือ “รูปที่หน้าดูดีที่สุด”
- **ปักหมุดรูปอ้างอิง** เปิดรูปแล้วเลือก **Send every turn**
- **เลือกรูปเอง** ปิด **Auto-select** แล้วเลือกรูปที่จะส่งพร้อมข้อความถัดไป

ใน Codex ให้เปิด **Context Assets** จากแถบข้างของงาน ส่วนแท็บ Code ใน Claude Desktop จะเปิดแผงอัตโนมัติเมื่อมีรูป พิมพ์ `/cam` เพื่อเปิดอีกครั้ง ปลั๊กอินยังทำงานเมื่อปิดแผง

## ผลการทดสอบ

- **Codex.** ในแชต Codex ที่มีคีย์เฟรมเก้าภาพ คำขอมีขนาดเพิ่มขึ้นถึง 42.4 MB และส่งไม่ได้หลังเปิดใหม่หรือย่อประวัติ เมื่อใช้ปลั๊กอิน คำขอเดิมมีขนาด 0.12 MB และส่งได้สำเร็จ
- **Claude Code (Sonnet 5.5).** ในการทำหนังสั้น 16 รอบ หลังย่อประวัติแชต Sonnet 5.5 ตอบคำถามเกี่ยวกับรูปที่มีเฉพาะในแชตได้ถูก 20 จาก 20 ข้อ เมื่อไม่ใช้ปลั๊กอินตอบถูก 8 จาก 20 ข้อ คำขอที่ใหญ่ที่สุดลดจาก 110,671 เหลือ 41,859 โทเค็น โดยค่าใช้จ่ายใกล้เคียงกัน

ดูผลและวิธีทดสอบซ้ำใน [การเปรียบเทียบ Codex](eval/README.md) [การทดสอบย่อประวัติใน Claude Code](eval/compaction/README.md) และ [การทดสอบงานยาวใน Claude Code](eval/long-task/README.md)

## แคชยังใช้งานได้อย่างไร

บริการโมเดลอ่านส่วนต้นของแชตจากแคชได้เมื่อเนื้อหายังเหมือนเดิม ถ้าเปลี่ยนเนื้อหาช่วงต้น ส่วนหลังจะต้องประมวลผลอีกครั้ง ปลั๊กอินจึงเปลี่ยนเนื้อหาให้ใกล้ท้ายแชตที่สุด

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="สี่วิธีในการส่งคำขอครั้งถัดไป เมื่อใช้ข้อความแทนรูป จะประมวลผลซ้ำเฉพาะส่วนที่เหลือของรอบก่อนหน้า" width="100%">
</p>

ข้อความที่มีรหัสจะถูกสร้างในรอบถัดจากรอบที่รูปปรากฏและคงเดิมในคำขอต่อ ๆ ไป เมื่อเรียกรูปต้นฉบับ ระบบจะเพิ่มรูปท้ายรอบปัจจุบัน โดยข้อความเดิมยังอยู่ที่เดิม

เมื่อรอบหนึ่งมีรูป ระบบจะประมวลผลส่วนที่เหลือของรอบนั้นซ้ำหนึ่งครั้ง และโมเดลเขียนคำอธิบายสั้นให้รูปใหม่แต่ละรูป หากเปลี่ยนการเลือกรูปเก่าในแผง เนื้อหาหลังจุดนั้นจะประมวลผลซ้ำหนึ่งครั้ง ใน [การทดสอบงานยาว](eval/long-task/README.md) ระบบอ่านอินพุตจากแคชได้ 87% เมื่อใช้ปลั๊กอิน และ 91% เมื่อไม่ใช้

## เอเจนต์ที่รองรับ

ทดสอบแล้วกับ Codex และ Claude Code โดยแผงรูปภาพใช้ได้ในแอปเดสก์ท็อป Codex และ Claude ส่วน WorkBuddy, Gemini CLI, DeepSeek Harness และ Hermes Agent ทดสอบการใช้งานจริงแล้วสำหรับโหมดเลือกรูปอัตโนมัติ [Google Antigravity App](INSTALL.md#google-antigravity-app) รองรับการเลือกรูปภาพอัตโนมัติบน Windows, macOS และ Linux เมื่อลงชื่อเข้าใช้ด้วยบัญชี Google โดยไม่ต้องใช้คีย์ API เอเจนต์ที่เหลือรองรับการเลือกรูปอัตโนมัติผ่านตัวเชื่อมต่อที่ยังไม่ได้ทดสอบใช้งานจริง

ใน Antigravity นั้น Gemini ใช้ไฟล์ MP4 และ MP3 ที่เปิดด้วย `read_file` ได้จนจบรอบ เมื่อคุณถามต่อ CAM จะไม่อัปโหลดไฟล์เดิมซ้ำ และ Gemini จะเปิดอ่านเฉพาะไฟล์ที่จำเป็นอีกครั้งได้ โปรดเก็บไฟล์ต้นฉบับไว้ที่พาธเดิม การจัดการวิดีโอและเสียงที่คุณอัปโหลดโดยตรงยังคงเหมือนเดิม

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

ดูวิธีตั้งค่าใน [INSTALL.md](INSTALL.md#other-agents) ถ้าลองใช้ตัวเชื่อมต่อเหล่านี้ [บอกผลให้เราทราบ](https://github.com/chipfighter/context-attachment-manager/issues) หากต้องการเชื่อมต่อเอเจนต์อื่น ดู [ADAPTERS.md](ADAPTERS.md)

## คำถามที่พบบ่อย

### ทำไมแชตยาวที่มีรูปเยอะถึงช้าลงหรือขึ้นข้อผิดพลาด "request too large" (413)

เอเจนต์มักส่งรูปทั้งหมดก่อนหน้านี้ซ้ำทุกครั้งที่ส่งข้อความใหม่ ทำให้ขนาดคำขอและค่าโทเค็นพุ่งสูงอย่างรวดเร็ว จนอาจชนเพดานขนาดคำขอ (เช่น `413 Payload Too Large`) หรือส่งไม่สำเร็จ

### จะนำรูปเก่าออกจากบริบทโดยไม่ทำลาย prompt cache ได้อย่างไร และต่างจากการย่อประวัติหรือย่อรูปอย่างไร

การย่อประวัติหรือย่อขนาดรูปจะเปลี่ยนเนื้อหาส่วนต้นของแชต ทำให้ prompt cache หลุดและต้องประมวลผลแทบทั้งแชตใหม่ ปลั๊กอินนี้แทนรูปเก่าด้วยข้อความพร้อมรหัสคงที่เพียงครั้งเดียว และเมื่อโมเดลเรียกรูปต้นฉบับความละเอียดเต็มผ่าน `cam_view_image` รูปจะถูกต่อท้ายรอบปัจจุบัน รอบก่อนหน้าจึงยังอ่านจากแคชได้ (87% เทียบกับ 91% ในการทดสอบงานยาว)

### หลังย่อประวัติแชตยังหารูปเก่าเจอไหม

ได้ แต่ละรูปมีรหัส เช่น `IMG-001` พร้อมคำอธิบายสั้น ๆ ระบุหมวดหมู่ ชื่อ และตัวละคร โมเดลใช้รหัสเพื่อเรียกต้นฉบับกลับมาได้

### รองรับภาพหน้าจอจำนวนมากจาก computer use และ browser use ไหม

ได้ เมื่อเครื่องมือ computer use หรือ browser use ส่งภาพหน้าจอหลายสิบภาพในรอบเดียว ภาพเก่าจะถูกแทนด้วยข้อความพร้อมรหัสเป็นชุด เหลือเฉพาะภาพล่าสุดที่ส่งเต็ม เพื่อกันไม่ให้บริบทและโทเค็นบวมเร็ว และเรียกดูภาพใดก็ได้ตามรหัส

### ช่วยลดการใช้โทเค็นกับ PDF และรองรับ PDF ขนาดใหญ่ไหม

ได้ใน Claude Code ปกติไฟล์ PDF ที่อ่านแล้วจะถูกส่งซ้ำทั้งไฟล์ในทุกข้อความถัดไป เมื่อเปิด **Auto-select** ระบบจะแทนไฟล์ที่อ่านไปแล้วด้วยข้อความสั้นที่มีรหัส เช่น `PDF-001` แล้วโมเดลเรียกเฉพาะหน้าที่ต้องการด้วยรหัสและเลขหน้า รองรับทั้ง PDF ข้อความและไฟล์สแกน ใน Codex หน้าที่ถูกแปลงเป็นรูปจะจัดการเหมือนรูปทั่วไป

### รูปและคำขอของฉันไปที่ไหน และหลายเซสชันใช้เอนจินในเครื่องร่วมกันได้ไหม

ต้นฉบับและประวัติแชตอยู่ในเครื่อง และคำขอยังส่งไปยังบริการเดิมที่เอเจนต์ใช้ เอเจนต์ที่ผ่านพร็อกซีจะใช้เอนจินและเซิร์ฟเวอร์ MCP (`cam_view_image`) ร่วมกัน โดยผูก ID รูปตามแต่ละเซสชันเพื่อไม่ให้รูปปะปนกันเมื่อเปิดพร้อมกัน ส่วน DeepSeek Harness และ Hermes Agent รันเป็นปลั๊กอินเนทีฟในโปรเซสของตัวเอง การเช็กอัปเดตกับ GitHub ไม่ส่งข้อมูลส่วนตัวและปิดได้ในแผง

### ต้องใช้เทอร์มินัลไหม และปลั๊กอินฟรีหรือเปล่า

ขอให้เอเจนต์ติดตั้ง หรือใช้หน้า Plugins ใน Codex ได้ หากจะติดตั้งเองให้ดู [INSTALL.md](INSTALL.md) ปลั๊กอินเป็นโอเพนซอร์ส ใช้ได้ฟรีภายใต้สัญญาอนุญาต MIT

<p align="center"><sub><a href="CHANGELOG.md">รายการเปลี่ยนแปลง</a> · <a href="CONTRIBUTING.md">ร่วมพัฒนา</a> · <a href="LICENSE">สัญญาอนุญาต MIT</a></sub></p>
