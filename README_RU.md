<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Какую версию мы выбрали? Что ещё нужно исправить?</b><br>
  CAM управляет мультимодальным контекстом ИИ-агентов.
</p>

<p align="center">
  <b><a href="#install">Установка</a></b> &nbsp;·&nbsp; <a href="#review">Пример</a> &nbsp;·&nbsp; <a href="#platforms">Платформы</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Изображения, аудио, видео, PDF и журналы инструментов.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Русский &nbsp;·&nbsp; <a href="#languages">18 языков</a></sub></p>

<a name="install"></a>

## Быстрый старт в три шага

**1. Установите плагин.** Отправьте агенту эту фразу. Он определит свою платформу и выполнит нужную установку.

> **Перед установкой**　Локальный прокси может читать содержимое запросов и заголовки аутентификации. Использование модели оплачивается по обычному тарифу. [Передача PNG](INSTALL.md#visual-handoff) включена по умолчанию. Другой поставщик модели может получить описания изображений, сведения о выбранном макете, дословные фрагменты ваших комментариев и по запросу — оригиналы изображений.

```text
Установи мне Context Attachment Manager по инструкции
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Затем перезапустите агент. В Claude Desktop достаточно открыть новый сеанс Code. Для ручной установки используйте [инструкцию по установке, обновлению и удалению](INSTALL.md) на английском. В Codex и Claude Code новые версии устанавливаются в фоне и применяются при следующем запуске.

**2. Работайте как обычно.** Плагин включён по умолчанию. Старые картинки заменяются строками с ID. Новые изображения и закреплённые референсы отправляются целиком.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Модель запрашивает оригинал по ID.** Если ей нужно снова рассмотреть старую картинку, она получает оригинал, в том числе после сжатия истории. CAM не меняет оригиналы и локальную историю чата.

<details>
<summary>Как открыть исходное изображение</summary>

CAM заменяет старые скриншоты, ключевые кадры видео и макеты короткими идентификаторами, чтобы реже отправлять оригиналы повторно. Codex и Claude Code могут запросить нужные изображения даже после сжатия контекста.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="До установки все старые изображения отправляются заново. После установки в запросе остаётся закреплённый референс, остальные изображения заменяются строками с ID. Модель запрашивает нужный оригинал по ID." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Продолжить обсуждение макета в новом чате](docs/projects.md#review)

Вы загрузили три макета страницы проверки в PNG, выбрали второй и попросили увеличить заголовок и сделать кнопку зелёной. Подтвердите, что заголовок вас устраивает, откройте новый основной чат и спросите «Which version of the review page did we choose? What's left to change?» CAM автоматически напомнит, какой макет вы выбрали и что осталось исправить. Во втором макете ещё нужно сделать кнопку зелёной.

Используйте тот же компьютер, папку проекта, учётную запись и профиль в одном и том же приложении — Codex, Claude Code или Gemini (Antigravity App). **Auto-select** и `handoff` включены по умолчанию. CAM распознаёт некоторые запросы на английском и китайском языках.

Чтобы [передавать выбор и замечания между приложениями](docs/projects.md#share-review), администратор проекта должен дать доступ каждому участнику отдельно. Для собственных агентов на Node.js также нужно [подключить CAM SDK](sdk/README.md#follow-a-design-review). В [библиотеке проекта](docs/projects.md#library) можно хранить версии изображений, аудио, видео, PDF и журналов. Некоторые приложения возвращают звук только в виде вложения.

Между Codex и Claude Code или между Codex и Antigravity по умолчанию включена отдельная [автоматическая передача PNG](INSTALL.md#visual-handoff). Даже без библиотеки ваш выбор и изображения могут попасть к другому поставщику модели.

<a name="platforms"></a>

## Поддерживаемые агенты

Codex и Claude Code проверены, а панель доступна в настольных версиях Codex и Claude. WorkBuddy, Gemini CLI, DeepSeek Harness и Hermes Agent также проверены в реальной работе с автоматическим выбором. В [Google Antigravity App](INSTALL.md#google-antigravity-app) автоматический выбор изображений работает в Windows, macOS и Linux при входе через аккаунт Google без ключа API. Для остальных агентов автоматический выбор доступен через адаптеры, которые пока не проверены в реальной работе.

Codex может ещё раз прослушать [аудиозаписи из этого же чата](INSTALL.md#conversation-audio). Если отдельно разрешить доступ к каждому типу файлов, Codex сможет прослушивать [WAV-файлы проекта](INSTALL.md#project-wav-files), а вы — [сравнивать сохранённые версии MP4](INSTALL.md#local-mp4-versions) на локальной панели. Claude Code может запросить отдельные страницы из ранее прочитанных PDF.

В Antigravity App Gemini может заново открыть локальный файл MP3 или MP4 по тому же пути. Если файл соответствует требованиям и Gemini целиком прочитал его через `read_file`, CAM может пропустить повторную отправку при следующих вопросах. Не перемещайте и не переименовывайте оригиналы. Для аудио и видео, загруженных напрямую, ничего не меняется.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Инструкции по настройке есть в [INSTALL.md](INSTALL.md#other-agents). Если попробуете один из этих адаптеров, [расскажите о результате](https://github.com/chipfighter/context-attachment-manager/issues). Для подключения своего агента см. [ADAPTERS.md](ADAPTERS.md).

## Панель с персонажами и локациями

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Слева показаны карточки локаций. Справа открыт персонаж Цинхэ, сначала его референс, затем кадры на улице." width="100%">
  </picture>
</p>

- **Просматривайте картинки по категориям.** У персонажей, локаций, экранов и документов есть отдельные группы. На карточке персонажа сначала идут референсы, затем кадры с ним, сгруппированные по локациям.
- **Ищите по описанию или своей реплике.** Например, «дождливая ночь» или «лучшее лицо».
- **Закрепляйте референсы.** Откройте картинку и отметьте **Send every turn**.
- **Выбирайте картинки вручную.** Выключите **Auto-select** и отметьте изображения для следующего сообщения.

В Codex откройте **Context Assets** на боковой панели задачи. В разделе Code приложения Claude Desktop панель открывается сама, когда в чате есть изображения. Чтобы открыть её снова, введите `/cam`. В остальное время можно работать без панели.

## Как сохраняется кэш

Сервисы моделей могут брать из кэша неизменное начало диалога. Если изменить раннюю часть, содержимое после неё обрабатывается заново. Плагин вносит изменения ближе к концу разговора.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Сравнение четырёх способов отправки длинного чата. При использовании строк с ID заново обрабатывается только оставшаяся часть предыдущего хода." width="100%">
</p>

Строка с ID появляется в ходе после картинки и остаётся на месте. При запросе оригинал добавляется к текущему ходу, а старую строку модель продолжает получать из кэша.

После хода с картинками его оставшаяся часть один раз обрабатывается заново. Модель также пишет короткое описание для каждой новой картинки. Ручное изменение старой картинки в панели один раз сбрасывает кэш начиная с этого места.

## Результаты тестирования

В [тесте Codex](eval/README.md) мы попросили модель найти нужные заказы в одном и том же наборе похожих скриншотов с CAM и без него. С CAM общее число входных токенов сократилось, но выросло число токенов, которые не удалось прочитать из кэша. Эти результаты не доказывают, что расходы снизились.

<a name="faq"></a>

## Частые вопросы

<details>
<summary>Почему длинный чат с картинками замедляется или падает с ошибкой «request too large» (413)?</summary>

Агент повторно отправляет все прошлые изображения с каждым новым сообщением, поэтому объём запроса и расход токенов быстро растут вплоть до лимита размера (например, `413 Payload Too Large`) или отказа отправки.

</details>

<details>
<summary>Как убрать старые картинки из контекста, не ломая prompt cache? Чем это отличается от сжатия истории или уменьшения картинок?</summary>

Сжатие истории и уменьшение картинок меняют начало диалога, сбрасывая кэш промптов и заставляя переобрабатывать почти весь чат. Плагин один раз заменяет прошлую картинку неизменной строкой с ID, а при вызове `cam_view_image` добавляет полноразмерный оригинал в конец текущего хода, сохраняя кэш предыдущих ходов.

</details>

<details>
<summary>Модель сможет найти старую картинку после сжатия?</summary>

Да. У каждой картинки есть ID, например `IMG-001`, и короткое описание с категорией, названием и персонажами. По ID модель может запросить оригинал.

</details>

<details>
<summary>Подходит ли плагин для десятков скриншотов в computer use и browser use?</summary>

Да. Когда инструменты computer use или browser use возвращают десятки скриншотов за один ход, старые заменяются строками с ID группами, а несколько самых свежих отправляются целиком, предотвращая резкий рост контекста и токенов. Любой нужный скриншот можно вернуть по его ID.

</details>

<details>
<summary>Снижает ли он расход токенов на PDF и работает ли с большими PDF?</summary>

В Claude Code — да. Обычно каждый прочитанный PDF целиком пересылается с каждым новым сообщением. При включённом **Auto-select** ранее прочитанный PDF заменяется строкой с ID вроде `PDF-001`, а модель запрашивает только нужные страницы по ID и номеру (поддерживаются текстовые PDF и сканы). В Codex страницы, преобразованные в картинки, обрабатываются как обычные изображения.

</details>

<details>
<summary>Удаляются ли мои изображения, и может ли один локальный движок обслуживать несколько сессий?</summary>

CAM не изменяет и не удаляет оригиналы изображений и историю чата. Запросы поступают в сервис вашего агента. При [передаче PNG](INSTALL.md#visual-handoff), включённой по умолчанию, другой поставщик модели может получить сведения о вашем выборе, комментарии и запрошенные изображения. Прокси-агенты разделяют один локальный движок и MCP-сервер (`cam_view_image`), а ID изображений привязаны к конкретной сессии, поэтому параллельные сессии никогда не путают картинки; DeepSeek Harness и Hermes Agent работают как встроенные плагины внутри своего процесса. Проверка обновлений на GitHub не передаёт данные о вас и отключается на панели.

</details>

<details>
<summary>Нужен ли терминал и сколько стоит плагин?</summary>

Попросите агента установить плагин или откройте страницу Plugins в Codex. Для ручной установки см. [INSTALL.md](INSTALL.md). Плагин бесплатный и открыт по лицензии MIT.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">История изменений</a> · <a href="CONTRIBUTING.md">Как помочь проекту</a> · <a href="LICENSE">Лицензия MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <b>Русский</b> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
