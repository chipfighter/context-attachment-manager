<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Hangi taslağı seçtik? Daha neleri düzeltmeliyiz?</b><br>
  CAM, yapay zekâ ajanlarının çok modlu bağlamını yönetir.
</p>

<p align="center">
  <b><a href="#install">Kurulum</a></b> &nbsp;·&nbsp; <a href="#review">Örnek</a> &nbsp;·&nbsp; <a href="#platforms">Platformlar</a> &nbsp;·&nbsp; <a href="#faq">SSS</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Görsel, ses, video, PDF ve araç günlükleri.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Türkçe &nbsp;·&nbsp; <a href="#languages">18 dil</a></sub></p>

<a name="install"></a>

## Üç adımda başlayın

**1. Eklentiyi kurun.** Aşağıdaki cümleyi ajanınıza gönderin. Ajan hangi platformda çalıştığını belirleyip uygun kurulumu yapar.

> **Kurulumdan önce**　Yerel proxy, isteklerin içeriğini ve kimlik doğrulama başlıklarını okuyabilir. Model kullanımı her zamanki tarifeye göre ücretlendirilir. Varsayılan olarak açık olan [PNG aktarımı](INSTALL.md#visual-handoff) ile görsel açıklamaları, hangi taslağı seçtiğiniz, yorumlarınızdan birebir alıntılar ve istendiğinde orijinal görseller başka bir model sağlayıcısına gönderilebilir.

```text
Şu talimatları izleyerek benim için Context Attachment Manager’ı kur:
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Ardından ajanı yeniden başlatın. Claude Desktop’ta yeni bir Code oturumu açmanız yeterli. Elle kurmak için İngilizce [kurulum, güncelleme ve kaldırma kılavuzuna](INSTALL.md) bakın. Codex ve Claude Code’da yeni sürümler arka planda yüklenir ve ajan bir sonraki kez başlatıldığında devreye girer.

**2. Her zamanki gibi çalışın.** Eklenti varsayılan olarak açıktır. Önceki görseller tek satırlık yer tutucularla değiştirilir. Yeni görseller ve sabitlediğiniz referanslar olduğu gibi gönderilir.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Model orijinali kimlik numarasıyla getirir.** Model eski bir görsele yeniden bakmak isterse sohbet sıkıştırıldıktan sonra da orijinaline erişebilir. CAM, orijinal dosyaları ve yerel sohbet geçmişini değiştirmez.

<details>
<summary>Orijinal görseli geri getirme örneği</summary>

CAM, önceki ekran görüntülerini, videolardaki anahtar kareleri ve taslakları kısa kimliklerle temsil ederek orijinal görsellerin tekrar gönderilmesini azaltır. Codex ve Claude Code, bağlam sıkıştırıldıktan sonra bile ihtiyaç duydukları orijinalleri getirebilir.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Eklenti olmadan eski görseller her istekte yeniden gönderilir. Eklenti açıkken yalnızca sabitlenen referans gönderilir, diğerlerinin yerini kimlik numaraları alır. Model gerektiğinde orijinal görseli numarasıyla getirir." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Tasarım incelemesine yeni sohbette devam edin](docs/projects.md#review)

İnceleme sayfası için üç PNG taslağı yüklediniz, ikincisini seçtiniz ve başlığın büyütülüp düğmenin yeşil yapılmasını istediniz. Başlık değişikliğini onayladıktan sonra yeni bir ana sohbet açıp “Which version of the review page did we choose? What's left to change?” diye sorun. CAM, seçiminizi ve kalan değişiklikleri otomatik olarak hatırlatır. İkinci taslakta düğmenin hâlâ yeşil yapılması gerekiyor.

Aynı bilgisayarda, aynı proje klasöründe ve aynı uygulamada (Codex, Claude Code veya Antigravity App’te Gemini) aynı hesap ve profili kullanın. **Auto-select** ve `handoff` varsayılan olarak açıktır. CAM, İngilizce ve Çince yazılmış bazı ifadeleri tanır.

[Seçimi ve geri bildirimleri uygulamalar arasında paylaşmak](docs/projects.md#share-review) için proje yöneticisi her kimliğe ayrı ayrı izin vermelidir. Kendi Node.js ajanlarınız için ayrıca [CAM SDK entegrasyonu](sdk/README.md#follow-a-design-review) gerekir. [Proje kitaplığı](docs/projects.md#library) görsellerin, ses ve video dosyalarının, PDF’lerin ve günlüklerin sürümlerini saklar. Bazı uygulamalar sesi yalnızca dosya eki olarak sunar.

[Otomatik PNG aktarımı](INSTALL.md#visual-handoff) kitaplık olmasa da varsayılan olarak açıktır. Codex ile Claude Code veya Codex ile Antigravity arasında aktarım yapılırken seçiminiz ve görselleriniz başka bir model sağlayıcısına gönderilebilir.

<a name="platforms"></a>

## Desteklenen ajanlar

Codex ve Claude Code test edildi; panel, Codex ve Claude’un masaüstü uygulamalarında kullanılabilir. WorkBuddy, Gemini CLI, DeepSeek Harness ve Hermes Agent de otomatik seçimle gerçek kullanımda test edildi. [Google Antigravity App](INSTALL.md#google-antigravity-app), Windows, macOS ve Linux üzerinde Google hesabınızla oturum açtığınızda API anahtarı gerektirmeden otomatik görsel seçimini destekler. Kalan diğer ajanlar henüz gerçek kullanımda denenmemiş adaptörler üzerinden otomatik seçimi destekler.

Codex [aynı sohbetteki ses kayıtlarını](INSTALL.md#conversation-audio) yeniden dinleyebilir. Ses ve video için ayrı ayrı izin verdiğinizde Codex [projedeki WAV dosyalarını](INSTALL.md#project-wav-files) dinleyebilir, siz de yerel panelde [kaydettiğiniz MP4 sürümlerini karşılaştırabilirsiniz](INSTALL.md#local-mp4-versions). Claude Code daha önce okuduğu PDF dosyalarından istediği sayfaları getirebilir.

Antigravity App’te Gemini, yerel MP3 ve MP4 dosyalarını gerektiğinde aynı dosya yolundan yeniden okuyabilir. Gemini dosyayı `read_file` ile tamamen okuduysa ve dosya koşulları karşılıyorsa CAM sonraki sorularda dosyayı tekrar yüklemeyebilir. Orijinal dosyaların adlarını ve konumlarını değiştirmeyin. Doğrudan yüklediğiniz ses ve video dosyaları eskisi gibi işlenir.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Kurulum için [INSTALL.md](INSTALL.md#other-agents) dosyasına bakın. Adaptörlerden birini denerseniz [sonucu bizimle paylaşın](https://github.com/chipfighter/context-attachment-manager/issues). Yeni bir ajan eklemek için [ADAPTERS.md](ADAPTERS.md) dosyasına bakın.

## Karakter ve konuma göre göz atma paneli

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Solda konum kartları, sağda Qinghe’nin referans görseli ve sokak sahnelerindeki kareleri açık." width="100%">
  </picture>
</p>

- **Kategoriye göre gezinin.** Görseller karakter, konum, ekran ve belge kartlarında gruplanır. Bir karakterin kartında önce referans çizimleri, ardından konuma göre gruplanmış sahne kareleri görünür.
- **Ayrıntı veya yorumla arayın.** “Yağmurlu gece” ya da “yüzün en iyi göründüğü kare” gibi hatırladığınız bir ifade yazın.
- **Bir referansı sabitleyin.** Görseli açıp **Send every turn** seçeneğini işaretleyin.
- **Görselleri kendiniz seçin.** **Auto-select** seçeneğini kapatıp bir sonraki mesajla gidecek görselleri işaretleyin.

Codex’te görev kenar çubuğundan **Context Assets** panelini açın. Claude Desktop’ın Code sekmesinde görsel varsa panel kendiliğinden açılır. Tekrar açmak için `/cam` yazın. Eklenti panel kapalıyken de çalışır.

## Önbellek nasıl korunur?

Model hizmeti sohbetin değişmeyen başlangıcını önbellekten okuyabilir. Önceki bir bölüm değişirse onun ardından gelen içerik yeniden işlenir. Eklenti değişiklikleri sohbetin sonuna mümkün olduğunca yakın yapar.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Bir sonraki isteği hazırlamanın dört yolu. Eklentinin yer tutucularıyla yalnızca bir önceki turun kalan bölümü yeniden işlenir." width="100%">
</p>

Yer tutucu, görselin göründüğü turdan sonra bir kez yazılır ve aynı kalır. Model orijinali istediğinde görsel mevcut turun sonuna eklenir. Eski yer tutucu yerinde kalır.

Görselli bir turun kalan kısmı bir kez yeniden işlenir. Model her yeni görsel için kısa bir açıklama da yazar. Panelden eski bir seçimi değiştirmek, o noktadan sonrasını bir kez daha işlettirir.

## Test sonuçları

[Gerçek uzun çok kipli Codex oturumları karşılaştırmasında](eval/codex-long-sessions.md), bir video incelemesi standart Codex ile 21 istek ve 8 dk 13 sn sürerken CAM ile 5 istek ve 1 dk 45 sn’de tamamlandı (toplam girdi tokenı −%75,6). Büyük dallanmış başka bir oturumda standart Codex otomatik sıkıştırma sırasında 5 kez kesilip sonuca ulaşamazken CAM ~126 sn’de tamamladı ve orijinal ile iki önizlemeyi bayt bayt doğrulayarak geri getirdi. İki gerçek projedeki 3.773 ölçümlü yanıtta ağırlıklı önbellek isabet oranı %97,71 oldu. Ayrıntılar ve sınırlar için [değerlendirme dizinine](eval/README.md) bakın.

<a name="faq"></a>

## Sık sorulan sorular

<details>
<summary>Bol görselli bir sohbet neden yavaşlar veya "request too large" (413) hatası verir?</summary>

Ajanlar her yeni mesajla önceki tüm görselleri yeniden gönderir; bu yüzden istek boyutu ve token maliyeti hızla artar, sonunda boyut sınırlarına (`413 Payload Too Large` gibi) çarpabilir veya mesaj gönderilemeyebilir.

</details>

<details>
<summary>Prompt önbelleğini bozmadan eski görselleri bağlamdan nasıl kaldırırım? Sohbeti sıkıştırmaktan ya da görselleri küçültmekten farkı nedir?</summary>

Sıkıştırma veya yeniden boyutlandırma sohbetin önceki kısmını değiştirerek prompt önbelleğini bozar ve neredeyse tüm sohbetin yeniden işlenmesine yol açar. Eklenti ise önceki görseli bir kez sabit bir kimlik yer tutucusuyla değiştirir; model `cam_view_image` ile tam çözünürlüklü orijinali çağırdığında görsel geçerli turun sonuna eklenir ve önceki turlar önbellekten okunmaya devam eder.

</details>

<details>
<summary>Model sıkıştırmadan sonra eski görselleri bulabilir mi?</summary>

Evet. Her görselin `IMG-001` gibi bir numarası ve kategori, ad ve karakterleri içeren kısa bir notu vardır. Model orijinali bu numarayla çağırabilir.

</details>

<details>
<summary>Computer use ve browser use araçlarından gelen çok sayıda ekran görüntüsünü yönetir mi?</summary>

Evet. Computer use veya browser use araçları bir turda onlarca ekran görüntüsü döndürdüğünde eskiler gruplar hâlinde yer tutucuya dönüşür, yalnızca en yeni birkaç tanesi tam gönderilir; böylece bağlam ve token şişmesi önlenir ve istenen görüntü numarasıyla geri çağrılabilir.

</details>

<details>
<summary>PDF token tüketimini azaltır mı ve büyük PDF’lerle çalışır mı?</summary>

Claude Code’da evet. Normalde okunan PDF her sonraki mesajla birlikte tamamen yeniden gönderilir. **Auto-select** açıkken önceki turda okunan PDF `PDF-001` gibi kısa bir yer tutucuya dönüşür ve model yalnızca gereken sayfaları kimlik ve sayfa numarasıyla getirir (metinli ve taranmış PDF’ler). Codex’te görüntüye dönüştürülen sayfalar normal görseller gibi işlenir.

</details>

<details>
<summary>Görsellerim nereye gider ve birden fazla oturum tek yerel motoru paylaşabilir mi?</summary>

CAM orijinal görselleri ve sohbet geçmişini değiştirmez. İstekler ajanınızın kullandığı hizmete gider. Varsayılan olarak açık olan [PNG aktarımı](INSTALL.md#visual-handoff) ile seçiminiz, yorumlarınız ve istenen görseller başka bir model sağlayıcısına da gönderilebilir. Proxy tabanlı ajanlar oturuma bağlı görsel kimlikleriyle tek bir yerel motoru ve MCP sunucusunu (`cam_view_image`) paylaşır, böylece eşzamanlı oturumlar görselleri asla karıştırmaz; DeepSeek Harness ve Hermes Agent kendi süreçlerinde yerel eklenti olarak çalışır. GitHub güncelleme kontrolü kişisel veri göndermez ve panelden kapatılabilir.

</details>

<details>
<summary>Terminal gerekli mi ve eklenti ücretsiz mi?</summary>

Ajanınızdan kurmasını isteyebilir veya Codex’in Plugins sayfasını kullanabilirsiniz. Elle kurmak için [INSTALL.md](INSTALL.md) dosyasına bakın. Eklenti ücretsizdir ve MIT lisansıyla açık kaynak olarak yayımlanır.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Sürüm notları</a> · <a href="CONTRIBUTING.md">Katkıda bulunun</a> · <a href="LICENSE">MIT Lisansı</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <b>Türkçe</b> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
