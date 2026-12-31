<div dir="rtl">

<h1 align="center" dir="ltr"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>أي نسخة اخترنا؟ وما الذي لا يزال بحاجة إلى تعديل؟</b><br>
  يدير CAM السياق متعدد الوسائط لوكلاء الذكاء الاصطناعي.
</p>

<p align="center">
  <b><a href="#install">التثبيت</a></b> &nbsp;·&nbsp; <a href="#review">مثال</a> &nbsp;·&nbsp; <a href="#platforms">المنصات</a> &nbsp;·&nbsp; <a href="#faq">أسئلة شائعة</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — صور وصوت وفيديو وملفات PDF وسجلات الأدوات.">
  </picture>
</p>

<p align="center" dir="ltr"><sub><a href="README.md">English</a> &nbsp;·&nbsp; العربية &nbsp;·&nbsp; <a href="#languages">كل اللغات الـ18</a></sub></p>

<a name="install"></a>

## البدء في ثلاث خطوات

**1. ثبّت الإضافة.** أرسل الجملة التالية إلى وكيلك. سيتعرّف على منصته ويتبع خطوات التثبيت المناسبة.

> **قبل التثبيت** يمكن للخادم الوكيل المحلي قراءة محتوى الطلبات وترويسات المصادقة. تُحتسب رسوم استخدام النموذج كالمعتاد. قد ترسل ميزة [نقل ملفات PNG تلقائيًا](INSTALL.md#visual-handoff) المفعّلة افتراضيًا أوصاف الصور واختيارك للتصميم ومقتطفات حرفية من ملاحظاتك إلى مزوّد نماذج آخر، وكذلك الصور الأصلية عند طلبها.

```text
ثبّت لي Context Attachment Manager باتباع هذا الدليل:
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

بعد ذلك أعد تشغيل الوكيل. في Claude Desktop، ابدأ جلسة Code جديدة. للتثبيت اليدوي، راجع [دليل التثبيت والتحديث والإزالة](INSTALL.md) بالإنجليزية. في Codex وClaude Code تُثبّت الإصدارات الجديدة في الخلفية وتعمل عند إعادة التشغيل.

**2. واصل عملك كالمعتاد.** الإضافة مفعّلة افتراضيًا. تحل سطور تحمل المعرّفات محل الصور القديمة، بينما تُرسل الصور الجديدة والمراجع المثبّتة كاملة.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. يسترجع النموذج الأصل بالمعرّف.** عندما يحتاج إلى مراجعة صورة سابقة، يمكنه استرجاعها حتى بعد اختصار المحادثة. تبقى الصور الأصلية وسجل المحادثة على جهازك.

<details>
<summary>شاهد كيفية استعادة الصورة الأصلية</summary>

في المحادثات الطويلة، يضع CAM معرّفات قصيرة مكان لقطات الشاشة ومسودات التصميم السابقة لتقليل تكرار إرسال الصور الأصلية. ويستطيع كل من Codex وClaude Code استرجاع الصور الأصلية حتى بعد اختصار سجل المحادثة.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="قبل تثبيت الإضافة تُرسل الصور القديمة مجددًا مع كل طلب. بعد تثبيتها تُرسل الصورة المرجعية المثبّتة ويحل سطر بمعرّف محل كل صورة قديمة أخرى. يسترجع النموذج الأصل عند الحاجة." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [متابعة مراجعة التصميم في محادثة جديدة](docs/projects.md#review)

رفعت ثلاثة تصاميم لصفحة المراجعة بصيغة PNG واخترت الثاني وطلبت تكبير العنوان وتغيير لون الزر إلى الأخضر. بعد تأكيدك أن العنوان أصبح مناسبًا، افتح محادثة رئيسية جديدة واسأل «Which version of the review page did we choose? What's left to change?» يسترجع CAM اختيارك والتعديلات المتبقية تلقائيًا. ما زال عليك تغيير لون الزر في التصميم الثاني إلى الأخضر.

استخدم الجهاز نفسه ومجلد المشروع نفسه والحساب والملف الشخصي نفسيهما داخل تطبيق واحد، سواء كان Codex أو Claude Code أو Gemini في Antigravity App. يعمل **Auto-select** و`handoff` افتراضيًا. يتعرّف CAM على بعض العبارات بالإنجليزية والصينية.

[لمشاركة الاختيار والملاحظات بين التطبيقات](docs/projects.md#share-review)، على مسؤول المشروع منح الإذن لكل هوية على حدة. يحتاج وكلاء Node.js الذين تطوّرهم أيضًا إلى [دمج CAM SDK](sdk/README.md#follow-a-design-review). تحفظ [مكتبة المشروع](docs/projects.md#library) إصدارات الصور والصوت والفيديو وملفات PDF والسجلات. قد تتيح بعض التطبيقات الصوت كمرفق فقط.

تعمل ميزة [نقل ملفات PNG تلقائيًا](INSTALL.md#visual-handoff) افتراضيًا حتى دون مكتبة بين Codex وClaude Code أو بين Codex وAntigravity. وقد يصل اختيارك والصور إلى مزوّد نماذج آخر.

<a name="platforms"></a>

## الوكلاء المدعومون

اختبرنا Codex وClaude Code، وتتوفر اللوحة في تطبيقَي Codex وClaude لسطح المكتب. كما اختبرنا الاختيار التلقائي فعليًا في WorkBuddy وGemini CLI وDeepSeek Harness وHermes Agent. يدعم [Google Antigravity App](INSTALL.md#google-antigravity-app) اختيار الصور تلقائيًا على Windows وmacOS وLinux عند تسجيل الدخول بحساب Google دون الحاجة إلى مفتاح API. تدعم بقية الوكلاء الاختيار التلقائي عبر موصّلات لم نختبرها بعد في تشغيل فعلي.

يستطيع Codex [الاستماع مجددًا إلى المقاطع الصوتية في المحادثة](INSTALL.md#conversation-audio). وبإذنين منفصلين للصوت والفيديو، يمكنه [الاستماع إلى ملفات WAV في المشروع](INSTALL.md#project-wav-files) ويمكنك [مقارنة النسخ المحفوظة من ملفات MP4 في اللوحة المحلية](INSTALL.md#local-mp4-versions). ويستطيع Claude Code الرجوع إلى صفحات محددة من ملف PDF سبق له قراءته.

في Antigravity App، يستطيع Gemini إعادة قراءة ملفات MP3 وMP4 المحلية من مساراتها. يمكن لـ CAM تجنّب رفع الملف مجددًا في الجولة التالية إذا كان Gemini قد قرأه كاملًا باستخدام `read_file` وظلّ استخدام الأداة مسموحًا. أبقِ الملفات الأصلية في مساراتها نفسها. لا يغيّر CAM طريقة التعامل مع ملفات الصوت والفيديو التي ترفعها مباشرةً.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

راجع [INSTALL.md](INSTALL.md#other-agents) للإعداد. إذا جرّبت أحد هذه الموصّلات، [أخبرنا بالنتيجة](https://github.com/chipfighter/context-attachment-manager/issues). لإضافة وكيل آخر، راجع [ADAPTERS.md](ADAPTERS.md).

## لوحة لتصفّح الصور بحسب الشخصية والمكان

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="على اليسار بطاقات الأماكن. على اليمين بطاقة شخصية Qinghe، وفيها الصورة المرجعية ثم لقطاتها في الشارع." width="100%">
  </picture>
</p>

- **تصفّح بحسب الفئة.** تُجمع الصور في بطاقات للشخصيات والأماكن والشاشات والمستندات. تظهر الصور المرجعية أولًا في بطاقة الشخصية، ثم اللقطات التي تظهر فيها الشخصية مرتبة حسب المكان.
- **ابحث بتفصيل أو تعليق تتذكّره.** اكتب مثلًا «ليلة ممطرة» أو «أفضل لقطة للوجه».
- **ثبّت صورة مرجعية.** افتح الصورة واختر **Send every turn**.
- **اختر الصور بنفسك.** أوقف **Auto-select** وحدّد الصور التي تريد إرسالها مع الرسالة التالية.

في Codex افتح **Context Assets** من الشريط الجانبي للمهمة. وفي تبويب Code في Claude Desktop تُفتح اللوحة تلقائيًا عند وجود صور. اكتب `/cam` لفتحها مجددًا. تعمل الإضافة أيضًا عندما تكون اللوحة مغلقة.

## كيف تستمر الاستفادة من التخزين المؤقت؟

يمكن لخدمة النموذج قراءة بداية المحادثة من ذاكرة التخزين المؤقت ما دامت ثابتة. عند تغيير جزء سابق تُعاد معالجة ما يليه. تُجري الإضافة تغييراتها في أقرب نقطة ممكنة إلى نهاية المحادثة.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="أربع طرق لإرسال الطلب التالي. عند استخدام السطور التي تحمل المعرّفات، تُعاد معالجة الجزء المتبقي من الجولة السابقة فقط." width="100%">
</p>

يُكتب سطر المعرّف في الجولة التي تلي ظهور الصورة ويبقى ثابتًا. عند طلب الأصل يُضاف إلى نهاية الجولة الحالية، ويبقى سطره السابق في مكانه.

بعد جولة فيها صور، تُعاد معالجة ما تبقّى من تلك الجولة مرة واحدة، ويكتب النموذج وصفًا موجزًا لكل صورة جديدة. إذا غيّرت اختيار صورة قديمة من اللوحة، تُعاد معالجة ما يليها مرة واحدة.

## نتائج الاختبارات

في [مقارنة لجلسات Codex الطويلة الواقعية](eval/codex-long-sessions.md)، استغرق Codex الافتراضي 21 طلباً و8 دقائق و13 ثانية في مشروع مراجعة فيديو، بينما أنهى CAM المهمة في 5 طلبات ودقيقة واحدة و45 ثانية (−75.6% من إجمالي رموز الإدخال). وفي جلسة متشعبة ضخمة، انقطع الضغط التلقائي في Codex الافتراضي 5 مرات دون إجابة نهائية، بينما أكمل CAM في نحو 126 ثانية واستعاد الأصل ومعاينتين بدقة البايت. وعلى مدار 3,773 استجابة في المشروعين، بلغ معدل إصابة ذاكرة التخزين المؤقت 97.71%. راجع [فهرس التقييمات](eval/README.md) للتفاصيل والحدود.

<a name="faq"></a>

## أسئلة شائعة

<details>
<summary>لماذا تتباطأ المحادثة الطويلة المليئة بالصور أو تفشل بخطأ «request too large» (413)؟</summary>

تعيد الوكلاء إرسال جميع الصور السابقة مع كل رسالة جديدة، فيتضخّم الطلب وتكلفة الرموز (tokens) بسرعة حتى يبلغ حدّ الحجم مثل `413 Payload Too Large` أو يتعذّر إرساله.

</details>

<details>
<summary>كيف أزيل الصور القديمة من السياق دون كسر ذاكرة التخزين المؤقت (prompt cache)؟ وما الفرق عن اختصار السجل أو تصغير الصور؟</summary>

يغيّر اختصار السجل أو تصغير الصور الجزء السابق من المحادثة فيُبطل ذاكرة التخزين المؤقت ويعيد معالجة السجل تقريبًا بالكامل. أمّا الإضافة فتستبدل كل صورة قديمة بسطر ثابت يحمل معرّفًا مرة واحدة، وعندما يستدعي النموذج `cam_view_image` تُضاف الصورة الأصلية بدقّتها الكاملة في نهاية الجولة الحالية، فتبقى الجولات السابقة مقروءة من الذاكرة المؤقتة.

</details>

<details>
<summary>هل يمكن العثور على صور سابقة بعد اختصار السجل؟</summary>

نعم. لكل صورة معرّف مثل `IMG-001` ووصف موجز يضم فئتها واسمها والشخصيات فيها. يستطيع النموذج استرجاع الأصل بالمعرّف.

</details>

<details>
<summary>هل تدعم لقطات الشاشة الكثيرة في computer use وbrowser use؟</summary>

نعم. عندما تُعيد أدوات استخدام الحاسوب أو المتصفّح عشرات اللقطات في جولة واحدة، تُستبدل اللقطات الأقدم بسطور معرّفات على دفعات وتُرسل أحدث اللقطات كاملة لتفادي تضخّم السياق والرموز، مع إمكانية استرجاع أي لقطة بمعرّفها.

</details>

<details>
<summary>هل تقلّل الإضافة استهلاك الرموز في ملفات PDF وتدعم الملفات الكبيرة؟</summary>

نعم في Claude Code. افتراضيًا يُعاد إرسال ملف PDF كاملًا مع كل رسالة لاحقة. عند تفعيل **Auto-select** يُستبدل الملف المقروء سابقًا بسطر يحمل معرّفًا مثل `PDF-001` ويسترجع النموذج الصفحات المطلوبة فقط بالمعرّف ورقم الصفحة (للنصّية والممسوحة ضوئيًا). في Codex تُدار الصفحات المحوّلة إلى صور مثل أي صورة أخرى.

</details>

<details>
<summary>أين تذهب صوري وطلباتي؟ وهل تتشارك الجلسات المتعددة محرّكًا محليًا واحدًا؟</summary>

تبقى الصور الأصلية والسجل على جهازك وتذهب الطلبات إلى الخدمة التي يستخدمها وكيلك. عند نقل ملفات PNG بين التطبيقات، قد تصل ملاحظاتك والصور المطلوبة إلى مزوّد نماذج آخر. تتشارك الوكلاء المعتمدة على الوكيل المحلي محرّكًا واحدًا وخادم MCP (`cam_view_image`) مع ربط المعرّفات بكل جلسة لمنع اختلاط الصور بين الجلسات المتزامنة، بينما يعمل DeepSeek Harness وHermes Agent كإضافات مدمجة داخل العملية. لا يرسل فحص تحديثات GitHub بيانات عنك ويمكن إيقافه من اللوحة.

</details>

<details>
<summary>هل أحتاج إلى الطرفية؟ وهل الإضافة مجانية؟</summary>

يمكنك طلب التثبيت من وكيلك أو استخدام صفحة Plugins في Codex. للتثبيت اليدوي، راجع [INSTALL.md](INSTALL.md). الإضافة مجانية ومفتوحة المصدر بترخيص MIT.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">سجل التغييرات</a> · <a href="CONTRIBUTING.md">المساهمة في المشروع</a> · <a href="LICENSE">ترخيص MIT</a></sub></p>

<a name="languages"></a>

<p align="center" dir="ltr"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <b>العربية</b> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>

</div>
