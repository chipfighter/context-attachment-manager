<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>हमने कौन सा डिज़ाइन चुना था? अब क्या बदलना बाकी है?</b><br>
  CAM AI एजेंटों के लिए मल्टीमॉडल कॉन्टेक्स्ट संभालता है।
</p>

<p align="center">
  <b><a href="#install">इंस्टॉल करें</a></b> &nbsp;·&nbsp; <a href="#review">उदाहरण</a> &nbsp;·&nbsp; <a href="#platforms">प्लैटफ़ॉर्म</a> &nbsp;·&nbsp; <a href="#faq">आम सवाल</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — तस्वीरें, ऑडियो, वीडियो, PDF और टूल लॉग.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; हिन्दी &nbsp;·&nbsp; <a href="#languages">सभी 18 भाषाएँ</a></sub></p>

<a name="install"></a>

## तीन चरणों में शुरू करें

**1. प्लगइन इंस्टॉल करें।** अपने एजेंट को नीचे दिया गया वाक्य भेजें। वह अपना प्लैटफ़ॉर्म पहचानकर उसके हिसाब से इंस्टॉल करेगा।

> **इंस्टॉल करने से पहले जान लें** लोकल प्रॉक्सी अनुरोध की सामग्री और ऑथेंटिकेशन हेडर पढ़ सकता है। मॉडल के इस्तेमाल का शुल्क पहले की तरह लगता है। डिफ़ॉल्ट रूप से चालू [PNG ट्रांसफ़र](INSTALL.md#visual-handoff) के ज़रिए तस्वीरों के विवरण, आपके चुने हुए ड्राफ़्ट की जानकारी और आपके फ़ीडबैक के कुछ अंश ज्यों के त्यों किसी दूसरे मॉडल प्रदाता को भेजे जा सकते हैं। अनुरोध पर मूल तस्वीरें भी भेजी जा सकती हैं।

```text
इस गाइड के अनुसार मेरे लिए Context Attachment Manager इंस्टॉल करो:
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

इसके बाद एजेंट को फिर से शुरू करें। Claude Desktop में नया Code सत्र खोलें। खुद इंस्टॉल करने के लिए अंग्रेज़ी में [इंस्टॉलेशन, अपडेट और हटाने की गाइड](INSTALL.md) देखें। Codex और Claude Code में नया संस्करण बैकग्राउंड में इंस्टॉल होता है और अगले स्टार्ट पर लागू होता है।

**2. पहले की तरह काम करें।** प्लगइन शुरू से चालू रहता है। पुरानी तस्वीरों की जगह ID वाली पंक्ति जाती है। नई तस्वीरें और पिन किए गए संदर्भ पूरे भेजे जाते हैं।

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. मॉडल ID से मूल तस्वीर लेता है।** पुरानी तस्वीर फिर से देखने के लिए मॉडल उसे ID से मँगा सकता है, इतिहास संक्षिप्त होने के बाद भी। मूल तस्वीरें और चैट का इतिहास आपके कंप्यूटर पर रहते हैं।

<details>
<summary>मूल तस्वीर वापस लाने का उदाहरण देखें</summary>

लंबी चैट में CAM पुराने स्क्रीनशॉट और डिज़ाइन ड्राफ़्ट की जगह छोटे ID रखता है, जिससे मूल तस्वीरें बार-बार भेजने की ज़रूरत कम पड़ती है। चैट का इतिहास संक्षिप्त होने के बाद भी Codex और Claude Code मूल तस्वीरें दोबारा मँगा सकते हैं।

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="प्लगइन के बिना हर अनुरोध में पुरानी तस्वीरें दोबारा भेजी जाती हैं। प्लगइन के साथ पिन किया हुआ संदर्भ भेजा जाता है और बाकी तस्वीरों की जगह उनकी ID रहती है। ज़रूरत पड़ने पर मॉडल मूल तस्वीर मँगाता है।" width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [नई चैट में डिज़ाइन की समीक्षा जारी रखें](docs/projects.md#review)

आपने समीक्षा पेज के तीन PNG ड्राफ़्ट अपलोड किए, दूसरा चुना और शीर्षक बड़ा करने और बटन हरा करने को कहा। शीर्षक की पुष्टि करने के बाद नई मुख्य चैट में पूछें “Which version of the review page did we choose? What's left to change?” CAM अपने आप याद दिलाता है कि आपने कौन सा ड्राफ़्ट चुना था और क्या बदलना बाकी है। दूसरे ड्राफ़्ट में बटन अभी हरा करना है।

उसी कंप्यूटर पर उसी प्रोजेक्ट फ़ोल्डर में एक ही ऐप (Codex, Claude Code या Antigravity App में Gemini), खाते और प्रोफ़ाइल का इस्तेमाल करें। **Auto-select** और `handoff` डिफ़ॉल्ट रूप से चालू हैं। CAM अंग्रेज़ी और चीनी में लिखे कुछ ही अनुरोध पहचानता है।

[चुना हुआ ड्राफ़्ट और फ़ीडबैक दूसरे ऐप के साथ साझा करने](docs/projects.md#share-review) के लिए प्रोजेक्ट एडमिन को हर पहचान को अलग से अनुमति देनी होती है। अपने बनाए Node.js एजेंट में [CAM SDK भी जोड़ें](sdk/README.md#follow-a-design-review)। [प्रोजेक्ट लाइब्रेरी](docs/projects.md#library) में इमेज, ऑडियो, वीडियो, PDF और लॉग के अलग-अलग वर्शन रख सकते हैं। कुछ ऐप ऑडियो सिर्फ़ अटैचमेंट के रूप में देते हैं।

[PNG का अपने आप ट्रांसफ़र](INSTALL.md#visual-handoff) लाइब्रेरी के बिना भी डिफ़ॉल्ट रूप से चालू रहता है। Codex और Claude Code या Codex और Antigravity के बीच आपकी पसंद और इमेज किसी दूसरे मॉडल प्रदाता को भेजी जा सकती हैं।

<a name="platforms"></a>

## समर्थित एजेंट

Codex और Claude Code का परीक्षण हुआ है और पैनल Codex व Claude के डेस्कटॉप ऐप में मिलता है। WorkBuddy, Gemini CLI, DeepSeek Harness और Hermes Agent पर भी ऑटो-सेलेक्शन का सीधे परीक्षण हो चुका है। [Google Antigravity App](INSTALL.md#google-antigravity-app) Windows, macOS और Linux पर उपलब्ध है। Google खाते से साइन इन करने पर अपने आप तस्वीरें चुनी जाती हैं। API कुंजी की ज़रूरत नहीं है। बाकी एजेंट अडैप्टर के ज़रिए ऑटो-सेलेक्शन का समर्थन करते हैं, जिनका सीधे परीक्षण अभी नहीं हुआ है।

Codex [चैट में मौजूद ऑडियो फिर से सुन सकता है](INSTALL.md#conversation-audio)। प्रोजेक्ट के ऑडियो और वीडियो के लिए अलग-अलग अनुमति देने पर Codex [WAV फ़ाइलें सुन सकता है](INSTALL.md#project-wav-files) और आप [स्थानीय पैनल में MP4 के सहेजे गए संस्करणों की तुलना कर सकते हैं](INSTALL.md#local-mp4-versions)। Claude Code पहले पढ़ी गई PDF के ज़रूरी पन्ने दोबारा खोल सकता है।

Antigravity App में Gemini स्थानीय MP3 और MP4 फ़ाइलें उनके पाथ से दोबारा पढ़ सकता है। अगर Gemini ने `read_file` से पूरी फ़ाइल पढ़ी थी और उसे अब भी इस टूल के इस्तेमाल की अनुमति है, तो अगले सवाल पर CAM उस फ़ाइल को फिर से अपलोड करने से बच सकता है। मूल फ़ाइलों के नाम और जगह न बदलें। सीधे अपलोड की गई ऑडियो और वीडियो फ़ाइलों पर इसका असर नहीं पड़ता।

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

सेटअप के लिए [INSTALL.md](INSTALL.md#other-agents) देखें। इनमें से कोई अडैप्टर आज़माएँ, तो [अपना अनुभव बताएँ](https://github.com/chipfighter/context-attachment-manager/issues)। दूसरा एजेंट जोड़ने के लिए [ADAPTERS.md](ADAPTERS.md) देखें।

## किरदार और जगह के हिसाब से तस्वीरें देखने का पैनल

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="बाईं ओर जगहों के कार्ड हैं। दाईं ओर Qinghe के कार्ड में पहले किरदार का संदर्भ और फिर सड़क के दृश्य हैं।" width="100%">
  </picture>
</p>

- **श्रेणी के अनुसार देखें।** तस्वीरें किरदार, जगह, स्क्रीन और दस्तावेज़ के कार्ड में होती हैं। किसी किरदार के कार्ड पर पहले उसकी संदर्भ तस्वीरें दिखती हैं, फिर जगह के हिसाब से उसके शॉट।
- **किसी पहचान या टिप्पणी से खोजें।** जैसे “बारिश वाली रात” या “सबसे अच्छा चेहरा”।
- **संदर्भ पिन करें।** तस्वीर खोलकर **Send every turn** चुनें।
- **तस्वीरें खुद चुनें।** **Auto-select** बंद करें और अगले संदेश में भेजी जाने वाली तस्वीरें चुनें।

Codex में टास्क के साइड पैनल से **Context Assets** खोलें। Claude Desktop के Code टैब में तस्वीरें होने पर पैनल खुद खुलता है। फिर खोलने के लिए `/cam` लिखें। पैनल बंद रहने पर भी प्लगइन काम करता है।

## प्रॉम्प्ट कैश कैसे बना रहता है

चैट का शुरुआती हिस्सा ज्यों का त्यों रहे, तो मॉडल सेवा उसे कैश से पढ़ सकती है। अगर शुरुआती सामग्री बदलती है, तो उसके बाद की सामग्री दोबारा प्रोसेस होती है। प्लगइन बदलाव बातचीत के अंत के जितना पास हो सके, उतना पास करता है।

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="अगला अनुरोध भेजने के चार तरीके। प्लगइन की ID वाली पंक्तियों से केवल पिछले चरण का बचा हुआ हिस्सा दोबारा प्रोसेस होता है।" width="100%">
</p>

तस्वीर आने के अगले चरण में ID वाली पंक्ति बनती है और उसके बाद नहीं बदलती। मॉडल मूल तस्वीर मँगाता है, तो वह मौजूदा चरण के अंत में जुड़ती है और पुरानी पंक्ति अपनी जगह रहती है।

तस्वीर वाले चरण का बचा हुआ हिस्सा एक बार दोबारा प्रोसेस होता है। मॉडल हर नई तस्वीर के लिए छोटा नोट भी लिखता है। पैनल में पुरानी तस्वीर का चयन बदलने पर उसके बाद की सामग्री एक बार और प्रोसेस होती है।

## परीक्षण के नतीजे

[वास्तविक लंबे मल्टीमॉडल Codex सत्रों की तुलना](eval/codex-long-sessions.md) में एक वीडियो समीक्षा कार्य के लिए सामान्य Codex को 21 अनुरोध और 8 मिनट 13 सेकंड लगे, जबकि CAM ने 5 अनुरोध और 1 मिनट 45 सेकंड में काम पूरा किया (कुल इनपुट टोकन −75.6%)। एक अन्य बड़े फ़ॉर्क सत्र में सामान्य Codex ऑटो-कॉम्पैक्शन के दौरान 5 बार रुका और अंतिम उत्तर नहीं दे सका, जबकि CAM ने ~126 सेकंड में मूल चित्र और दो प्रीव्यू बाइट-दर-बाइट वापस लाकर उत्तर पूरा किया। दोनों वास्तविक परियोजनाओं की 3,773 मापी गई प्रतिक्रियाओं में भारित कैश हिट दर 97.71% रही। विवरण और सीमाओं के लिए [मूल्यांकन सूचकांक](eval/README.md) देखें।

<a name="faq"></a>

## आम सवाल

<details>
<summary>ढेरों तस्वीरों वाली चैट धीमी क्यों हो जाती है या "request too large" (413) त्रुटि क्यों आती है?</summary>

एजेंट हर नए संदेश के साथ पहले की सभी तस्वीरें दोबारा भेजते हैं। इससे अनुरोध का आकार और टोकन खर्च तेज़ी से बढ़ते हैं और सीमा (`413 Payload Too Large` जैसी) पार होने पर संदेश भेजा जाना रुक सकता है।

</details>

<details>
<summary>प्रॉम्प्ट कैश तोड़े बिना पुरानी तस्वीरें संदर्भ से कैसे हटाएँ? यह इतिहास संक्षिप्त करने या तस्वीर छोटी करने से कैसे अलग है?</summary>

इतिहास संक्षिप्त करने या तस्वीर छोटी करने से चैट की पिछली सामग्री बदल जाती है, जिससे प्रॉम्प्ट कैश टूटता है और लगभग पूरी चैट दोबारा प्रोसेस होती है। यह प्लगइन पुरानी तस्वीर को एक बार स्थिर ID पंक्ति से बदलता है; `cam_view_image` से मँगाई गई मूल तस्वीर मौजूदा चरण के अंत में जुड़ती है, इसलिए पहले के चरण कैश से पढ़े जाते हैं।

</details>

<details>
<summary>इतिहास संक्षिप्त होने के बाद पुरानी तस्वीर मिल सकती है?</summary>

हाँ। हर तस्वीर के साथ एक ID, जैसे `IMG-001`, और उसकी श्रेणी, नाम व किरदारों का छोटा नोट रहता है। मॉडल ID से मूल तस्वीर मँगा सकता है।

</details>

<details>
<summary>क्या यह computer use और browser use के ढेरों स्क्रीनशॉट संभालता है?</summary>

हाँ। जब computer-use या browser-use टूल एक ही चरण में दर्जनों स्क्रीनशॉट लौटाते हैं, तो पुराने स्क्रीनशॉट समूहों में ID पंक्तियों से बदल जाते हैं और कुछ नए पूरे भेजे जाते हैं, जिससे संदर्भ और टोकन अनावश्यक नहीं फूलते। मॉडल किसी भी स्क्रीनशॉट को उसकी ID से वापस मँगा सकता है।

</details>

<details>
<summary>क्या यह PDF के टोकन खर्च घटाता है और बड़ी PDF संभालता है?</summary>

Claude Code में हाँ। सामान्यतः पढ़ी गई पूरी PDF हर अगले संदेश के साथ दोबारा जाती है। **Auto-select** चालू होने पर पहले पढ़ी PDF की जगह `PDF-001` जैसी पंक्ति रहती है और मॉडल ID व पेज नंबर से सिर्फ़ ज़रूरी पेज मँगाता है (टेक्स्ट और स्कैन दोनों)। Codex में तस्वीरों में बदले पेज सामान्य तस्वीरों की तरह संभाले जाते हैं।

</details>

<details>
<summary>मेरी तस्वीरें और अनुरोध कहाँ जाते हैं? क्या कई सत्र एक ही लोकल इंजन साझा कर सकते हैं?</summary>

मूल तस्वीरें और इतिहास आपके कंप्यूटर पर रहते हैं और अनुरोध एजेंट की मौजूदा सेवा पर जाते हैं। एक ऐप से दूसरे में PNG ट्रांसफ़र करते समय CAM आपका फ़ीडबैक और माँगी गई तस्वीरें किसी दूसरे मॉडल प्रदाता को भी भेज सकता है। प्रॉक्सी-आधारित एजेंट एक ही लोकल इंजन और MCP सर्वर (`cam_view_image`) साझा करते हैं और सत्र-बद्ध ID के कारण समानांतर सत्रों की तस्वीरें आपस में नहीं मिलतीं; DeepSeek Harness और Hermes Agent अपनी ही प्रक्रिया में नेटिव प्लगइन के रूप में चलते हैं। GitHub अपडेट जाँच में आपकी जानकारी नहीं जाती और इसे पैनल से बंद कर सकते हैं।

</details>

<details>
<summary>टर्मिनल चाहिए? क्या प्लगइन मुफ़्त है?</summary>

एजेंट से इसे इंस्टॉल करवा सकते हैं या Codex का Plugins पेज इस्तेमाल कर सकते हैं। खुद इंस्टॉल करने के लिए [INSTALL.md](INSTALL.md) देखें। यह मुफ़्त और MIT लाइसेंस वाला ओपन सोर्स प्लगइन है।

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">बदलावों का रिकॉर्ड</a> · <a href="CONTRIBUTING.md">योगदान दें</a> · <a href="LICENSE">MIT लाइसेंस</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <b>हिन्दी</b> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
