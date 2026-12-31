<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Versi mana yang kita pilih? Apa yang masih perlu diperbaiki?</b><br>
  CAM mengelola konteks multimodal untuk agen AI.
</p>

<p align="center">
  <b><a href="#install">Instalasi</a></b> &nbsp;·&nbsp; <a href="#review">Contoh</a> &nbsp;·&nbsp; <a href="#platforms">Platform</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Gambar, audio, video, PDF, dan log alat.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Bahasa Indonesia &nbsp;·&nbsp; <a href="#languages">18 bahasa</a></sub></p>

<a name="install"></a>

## Mulai dalam tiga langkah

**1. Pasang plugin.** Kirim kalimat berikut ke agen Anda. Agen akan mengenali platformnya dan menjalankan langkah pemasangan yang sesuai.

> **Sebelum memasang** Proxy lokal dapat membaca isi permintaan dan header autentikasi. Biaya penggunaan model tetap berlaku seperti biasa. Fitur [transfer PNG otomatis](INSTALL.md#visual-handoff) aktif secara default. Penyedia model lain bisa menerima deskripsi gambar, informasi tentang desain yang Anda pilih, kutipan langsung dari masukan Anda, serta gambar asli jika diminta.

```text
Pasang Context Attachment Manager untuk saya dengan mengikuti panduan di
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Setelah itu, jalankan ulang agen. Di Claude Desktop, cukup buka sesi Code baru. Untuk pemasangan manual, lihat [panduan pemasangan, pembaruan, dan penghapusan](INSTALL.md) dalam bahasa Inggris. Di Codex dan Claude Code, versi baru dipasang di latar belakang dan mulai digunakan saat agen dijalankan lagi.

**2. Bekerja seperti biasa.** Plugin aktif secara bawaan. Gambar lama menjadi penanda satu baris. Gambar baru dan referensi yang disematkan tetap dikirim utuh.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Model mengambil gambar asli berdasarkan ID.** Jika perlu melihat gambar dari giliran sebelumnya, model dapat mengambil gambar asli meski riwayat sudah diringkas. Gambar dan riwayat percakapan tetap ada di komputer Anda.

<details>
<summary>Lihat cara mengambil kembali gambar asli</summary>

Dalam percakapan panjang, CAM mengurangi pengiriman ulang gambar asli dengan mengganti tangkapan layar dan rancangan lama dengan ID singkat. Codex dan Claude Code bisa mengambil kembali gambar asli meski riwayat percakapan sudah diringkas.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Tanpa plugin, setiap permintaan mengirim ulang gambar sebelumnya. Dengan plugin, referensi yang disematkan tetap dikirim, sedangkan gambar lainnya menjadi penanda ber-ID. Model mengambil gambar asli saat diperlukan." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Melanjutkan tinjauan desain di percakapan baru](docs/projects.md#review)

Anda mengunggah tiga desain halaman tinjauan dalam format PNG, memilih desain kedua, lalu meminta judul diperbesar dan warna tombol diubah menjadi hijau. Setelah mengonfirmasi bahwa judul sudah sesuai, buka percakapan utama baru dan tanyakan “Which version of the review page did we choose? What's left to change?” CAM otomatis menampilkan kembali pilihan Anda dan revisi yang tersisa. Tombol pada desain kedua masih perlu diubah menjadi hijau.

Gunakan komputer, folder proyek, akun, dan profil yang sama di satu aplikasi, baik Codex, Claude Code maupun Gemini (Antigravity App). **Auto-select** dan `handoff` aktif secara default. CAM mengenali beberapa ungkapan dalam bahasa Inggris dan Mandarin.

Untuk [berbagi pilihan dan masukan antaraplikasi](docs/projects.md#share-review), pengelola proyek perlu memberi izin kepada setiap identitas secara terpisah. Agen Node.js buatan sendiri juga memerlukan [integrasi CAM SDK](sdk/README.md#follow-a-design-review). [Pustaka proyek](docs/projects.md#library) menyimpan versi gambar, audio, video, PDF, dan file log. Beberapa aplikasi hanya menyediakan audio sebagai lampiran.

Fitur [transfer PNG otomatis](INSTALL.md#visual-handoff) aktif secara default meski belum ada pustaka. Saat beralih antara Codex dan Claude Code atau antara Codex dan Antigravity, pilihan dan gambar Anda dapat dikirim ke penyedia model lain.

<a name="platforms"></a>

## Agen yang didukung

Codex dan Claude Code telah diuji, dan panel tersedia di aplikasi desktop Codex dan Claude. WorkBuddy, Gemini CLI, DeepSeek Harness, dan Hermes Agent juga telah diuji langsung dengan pemilihan otomatis. [Google Antigravity App](INSTALL.md#google-antigravity-app) mendukung pemilihan gambar otomatis di Windows, macOS, dan Linux dengan akun Google tanpa kunci API. Agen lainnya mendukung pemilihan otomatis melalui adaptor yang belum diuji dalam penggunaan langsung.

Codex bisa [mendengarkan kembali audio dalam percakapan](INSTALL.md#conversation-audio). Dengan izin terpisah untuk audio dan video, Codex bisa [mendengarkan file WAV proyek](INSTALL.md#project-wav-files) dan Anda bisa [membandingkan versi MP4 yang tersimpan di panel lokal](INSTALL.md#local-mp4-versions). Claude Code bisa membuka kembali halaman tertentu dari PDF yang sudah dibaca.

Di Antigravity App, Gemini bisa membaca ulang file MP3 dan MP4 lokal berdasarkan jalurnya. CAM dapat melewati unggahan ulang pada giliran berikutnya jika Gemini sudah membaca seluruh file dengan `read_file` dan masih diizinkan membukanya. Biarkan file asli di lokasi yang sama dengan nama yang sama. Video dan audio yang Anda unggah langsung tetap diproses seperti biasa.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Lihat [INSTALL.md](INSTALL.md#other-agents) untuk menyiapkannya. Bila Anda mencoba adaptor ini, [ceritakan hasilnya](https://github.com/chipfighter/context-attachment-manager/issues). Untuk menambahkan agen lain, lihat [ADAPTERS.md](ADAPTERS.md).

## Panel untuk melihat gambar berdasarkan karakter dan lokasi

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Di kiri ada kartu lokasi. Di kanan terbuka kartu Qinghe, dengan gambar referensi karakter diikuti cuplikan adegannya di jalan." width="100%">
  </picture>
</p>

- **Telusuri berdasarkan kategori.** Gambar dikelompokkan dalam kartu karakter, lokasi, layar, dan dokumen. Kartu karakter menampilkan gambar referensi terlebih dahulu, lalu cuplikan adegan yang dikelompokkan berdasarkan lokasi.
- **Cari lewat detail atau komentar.** Ketik yang Anda ingat, misalnya “malam hujan” atau “wajah terbaik”.
- **Sematkan referensi.** Buka gambar lalu centang **Send every turn**.
- **Pilih gambar sendiri.** Nonaktifkan **Auto-select**, lalu tandai gambar untuk pesan berikutnya.

Di Codex, buka **Context Assets** dari panel samping tugas. Di tab Code pada Claude Desktop, panel terbuka otomatis saat ada gambar. Ketik `/cam` untuk membukanya kembali. Plugin tetap bekerja saat panel ditutup.

## Cara menjaga cache tetap berguna

Layanan model dapat membaca bagian awal percakapan yang masih sama dari cache. Perubahan di bagian awal membuat isi setelahnya diproses ulang. Plugin menempatkan perubahan sedekat mungkin dengan akhir percakapan.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Empat cara mengirim permintaan berikutnya. Dengan penanda plugin, hanya sisa giliran sebelumnya yang diproses ulang." width="100%">
</p>

Penanda dibuat pada giliran setelah gambar muncul, lalu tetap sama pada permintaan berikutnya. Saat model mengambil gambar asli, gambar ditambahkan di akhir giliran saat ini dan penanda lama tetap di tempatnya.

Setelah giliran yang memuat gambar, sisa giliran itu diproses ulang satu kali dan model menulis catatan singkat untuk setiap gambar baru. Mengubah pilihan gambar lama dari panel memicu pemrosesan ulang satu kali mulai dari titik tersebut.

## Hasil pengujian

Dalam [perbandingan sesi panjang multimodal Codex di proyek nyata](eval/codex-long-sessions.md), Codex bawaan memerlukan 21 permintaan dan 8 menit 13 detik pada tinjauan video, sedangkan CAM selesai dalam 5 permintaan dan 1 menit 45 detik (total token input −75,6%). Pada sesi fork besar lainnya, kompresi otomatis Codex bawaan terputus 5 kali tanpa jawaban akhir, sementara CAM selesai dalam ~126 detik dan memulihkan file asli beserta dua pratinjau secara identik byte demi byte. Dari 3.773 respons terukur pada kedua proyek, rasio hit cache tertimbang mencapai 97,71%. Lihat [indeks evaluasi](eval/README.md) untuk rincian dan batasannya.

<a name="faq"></a>

## Pertanyaan umum

<details>
<summary>Mengapa percakapan dengan banyak gambar jadi lambat atau gagal dengan "request too large" (413)?</summary>

Agen mengirim ulang semua gambar lama di setiap pesan baru, sehingga ukuran permintaan dan biaya token membengkak cepat hingga bisa membentur batas ukuran (seperti `413 Payload Too Large`) atau gagal terkirim.

</details>

<details>
<summary>Bagaimana cara menghapus gambar lama dari konteks tanpa merusak prompt cache, dan apa bedanya dengan meringkas riwayat atau mengecilkan gambar?</summary>

Meringkas riwayat atau mengecilkan gambar mengubah bagian awal percakapan sehingga prompt cache rusak dan hampir seluruh percakapan diproses ulang. Plugin ini mengganti gambar lama sekali saja dengan penanda ID tetap; saat model mengambil gambar asli lewat `cam_view_image`, gambar ditempel di akhir giliran saat ini sehingga giliran sebelumnya tetap terbaca dari prompt cache.

</details>

<details>
<summary>Bisakah model menemukan gambar lama setelah riwayat diringkas?</summary>

Ya. Setiap gambar memiliki ID seperti `IMG-001` beserta catatan berisi kategori, nama, dan karakter di dalamnya. Model bisa mengambil gambar asli berdasarkan ID.

</details>

<details>
<summary>Apakah mendukung banyak tangkapan layar dari computer use dan browser use?</summary>

Ya. Saat alat computer-use atau browser-use mengembalikan puluhan tangkapan layar dalam satu giliran, yang lama diganti penanda secara berkelompok dan beberapa yang terbaru tetap dikirim utuh agar konteks dan token tidak cepat membengkak. Model bisa mengambil kembali tangkapan layar mana pun berdasarkan ID.

</details>

<details>
<summary>Apakah ini mengurangi pemakaian token PDF dan menangani PDF besar?</summary>

Di Claude Code, ya. Normalnya seluruh PDF yang dibaca Claude Code dikirim ulang di setiap pesan berikutnya. Saat **Auto-select** aktif, PDF dari giliran sebelumnya diwakili penanda seperti `PDF-001` dan model hanya mengambil halaman yang diperlukan berdasarkan ID dan nomor halaman (PDF teks maupun pindaian). Di Codex, halaman yang diubah menjadi gambar ditangani seperti gambar lain.

</details>

<details>
<summary>Ke mana gambar dan permintaan saya dikirim, dan apakah banyak sesi berbagi satu mesin lokal?</summary>

Gambar asli dan riwayat tetap di komputer Anda dan permintaan diteruskan ke layanan yang sudah digunakan agen Anda. Saat PNG ditransfer antaraplikasi, masukan Anda dan gambar yang diminta juga bisa dikirim ke penyedia model lain. Agen berbasis proxy berbagi satu mesin lokal dan server MCP (`cam_view_image`) dengan ID gambar terikat per sesi sehingga sesi paralel tidak pernah tertukar gambar; DeepSeek Harness dan Hermes Agent berjalan sebagai plugin bawaan di dalam prosesnya sendiri. Pemeriksaan pembaruan GitHub tidak mengirim data pribadi dan bisa dimatikan di panel.

</details>

<details>
<summary>Apakah perlu terminal dan apakah plugin gratis?</summary>

Minta agen memasangnya atau gunakan halaman Plugins di Codex. Untuk pemasangan manual, lihat [INSTALL.md](INSTALL.md). Plugin ini gratis dan bersumber terbuka dengan lisensi MIT.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Catatan rilis</a> · <a href="CONTRIBUTING.md">Cara berkontribusi</a> · <a href="LICENSE">Lisensi MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <b>Bahasa&nbsp;Indonesia</b> · <a href="README_TH.md">ไทย</a>
</sub></p>
