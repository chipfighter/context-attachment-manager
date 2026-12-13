<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>Длинные чаты с изображениями в ИИ-агентах остаются быстрыми.</b><br>Работает с Codex, Claude Code, Google Antigravity App, WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent и другими. Изображения из прошлых сообщений заменяются короткими строками с ID; когда модели снова нужна картинка, она получает оригинал по этому ID, даже после сжатия истории.</p>

<p align="center">
  <a href="https://github.com/chipfighter/context-attachment-manager/releases"><img src="https://img.shields.io/github/v/release/chipfighter/context-attachment-manager?include_prereleases" alt="GitHub Releases"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows, macOS, Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português (Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <b>Русский</b> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa Indonesia</a> · <a href="README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="До установки все старые изображения отправляются заново. После установки в запросе остаётся закреплённый референс, остальные изображения заменяются строками с ID. Модель запрашивает нужный оригинал по ID." width="100%">
  </picture>
</p>

<table>
  <tr>
    <td align="center" width="33%"><h3>42,4 МБ → 0,12 МБ</h3>Размер одного запроса в чате Codex с девятью ключевыми кадрами</td>
    <td align="center" width="33%"><h3>20/20 против 8/20</h3>Правильных ответов о картинках после сжатия истории (Sonnet 5.5)</td>
    <td align="center" width="33%"><h3>Примерно та же стоимость</h3>Самый большой запрос — 41 859 вместо 110 671 токена</td>
  </tr>
</table>

## Быстрый старт в три шага

**1. Установите плагин.** Отправьте агенту эту фразу. Он определит свою платформу и выполнит нужную установку.

```text
Установи мне Context Attachment Manager по инструкции https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Затем перезапустите агент. В Claude Desktop достаточно открыть новый сеанс Code. Для ручной установки используйте [инструкцию по установке, обновлению и удалению](INSTALL.md) на английском. В Codex и Claude Code новые версии устанавливаются в фоне и применяются при следующем запуске.

**2. Работайте как обычно.** Плагин включён по умолчанию. Старые картинки заменяются строками с ID. Новые изображения и закреплённые референсы отправляются целиком.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Модель запрашивает оригинал по ID.** Если ей нужно снова рассмотреть старую картинку, она получает оригинал, в том числе после сжатия истории. Изображения и история остаются на вашем компьютере.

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

## Результаты тестирования

- **Codex.** В чате Codex с девятью ключевыми кадрами запрос вырос до 42,4 МБ и после перезапуска или сжатия истории не отправлялся. С плагином тот же запрос занимал 0,12 МБ и отправлялся.
- **Claude Code (Sonnet 5.5).** В задаче по короткометражке из 16 ходов Sonnet 5.5 после сжатия истории ответил на все 20 вопросов о картинках, которые были только в чате. Без плагина он ответил на 8 из 20. Самые большие запросы содержали 41 859 и 110 671 токен соответственно при примерно одинаковой стоимости.

Результаты и шаги для повторения есть в [тесте Codex](eval/README.md), [тесте сжатия в Claude Code](eval/compaction/README.md) и [тесте длинной задачи в Claude Code](eval/long-task/README.md).

## Как сохраняется кэш

Сервисы моделей могут брать из кэша неизменное начало диалога. Если изменить раннюю часть, содержимое после неё обрабатывается заново. Плагин вносит изменения ближе к концу разговора.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Сравнение четырёх способов отправки длинного чата. При использовании строк с ID заново обрабатывается только оставшаяся часть предыдущего хода." width="100%">
</p>

Строка с ID появляется в ходе после картинки и остаётся на месте. При запросе оригинал добавляется к текущему ходу, а старую строку модель продолжает получать из кэша.

После хода с картинками его оставшаяся часть один раз обрабатывается заново. Модель также пишет короткое описание для каждой новой картинки. Ручное изменение старой картинки в панели один раз сбрасывает кэш начиная с этого места. В [тесте длинной задачи](eval/long-task/README.md) из кэша прочитали 87% входных данных с плагином и 91% без него.

## Поддерживаемые агенты

Codex и Claude Code проверены, а панель доступна в настольных версиях Codex и Claude. WorkBuddy, Gemini CLI, DeepSeek Harness и Hermes Agent также проверены в реальной работе с автоматическим выбором. В [Google Antigravity App](INSTALL.md#google-antigravity-app) автоматический выбор изображений работает в Windows, macOS и Linux при входе через аккаунт Google без ключа API. Для остальных агентов автоматический выбор доступен через адаптеры, которые пока не проверены в реальной работе.

В Antigravity файлы MP4 и MP3, которые Gemini открывает через `read_file`, остаются доступными до конца ответа. При следующих вопросах CAM пропускает повторную отправку файлов, а Gemini может заново открыть только нужный файл. Сохраните исходные файлы на прежних местах и не переименовывайте их. Для аудио и видео, загруженных напрямую, ничего не меняется.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Инструкции по настройке есть в [INSTALL.md](INSTALL.md#other-agents). Если попробуете один из этих адаптеров, [расскажите о результате](https://github.com/chipfighter/context-attachment-manager/issues). Для подключения своего агента см. [ADAPTERS.md](ADAPTERS.md).

## Частые вопросы

### Почему длинный чат с картинками замедляется или падает с ошибкой «request too large» (413)?

Агент повторно отправляет все прошлые изображения с каждым новым сообщением, поэтому объём запроса и расход токенов быстро растут вплоть до лимита размера (например, `413 Payload Too Large`) или отказа отправки.

### Как убрать старые картинки из контекста, не ломая prompt cache? Чем это отличается от сжатия истории или уменьшения картинок?

Сжатие истории и уменьшение картинок меняют начало диалога, сбрасывая кэш промптов и заставляя переобрабатывать почти весь чат. Плагин один раз заменяет прошлую картинку неизменной строкой с ID, а при вызове `cam_view_image` добавляет полноразмерный оригинал в конец текущего хода, сохраняя кэш предыдущих ходов (87% против 91% в тесте длинной задачи).

### Модель сможет найти старую картинку после сжатия?

Да. У каждой картинки есть ID, например `IMG-001`, и короткое описание с категорией, названием и персонажами. По ID модель может запросить оригинал.

### Подходит ли плагин для десятков скриншотов в computer use и browser use?

Да. Когда инструменты computer use или browser use возвращают десятки скриншотов за один ход, старые заменяются строками с ID группами, а несколько самых свежих отправляются целиком, предотвращая резкий рост контекста и токенов. Любой нужный скриншот можно вернуть по его ID.

### Снижает ли он расход токенов на PDF и работает ли с большими PDF?

В Claude Code — да. Обычно каждый прочитанный PDF целиком пересылается с каждым новым сообщением. При включённом **Auto-select** ранее прочитанный PDF заменяется строкой с ID вроде `PDF-001`, а модель запрашивает только нужные страницы по ID и номеру (поддерживаются текстовые PDF и сканы). В Codex страницы, преобразованные в картинки, обрабатываются как обычные изображения.

### Удаляются ли мои изображения, и может ли один локальный движок обслуживать несколько сессий?

Плагин работает локально: оригиналы и история остаются на месте, а запросы идут в сервис вашего агента. Прокси-агенты разделяют один локальный движок и MCP-сервер (`cam_view_image`), а ID изображений привязаны к конкретной сессии, поэтому параллельные сессии никогда не путают картинки; DeepSeek Harness и Hermes Agent работают как встроенные плагины внутри своего процесса. Проверка обновлений на GitHub не передаёт данные о вас и отключается на панели.

### Нужен ли терминал и сколько стоит плагин?

Попросите агента установить плагин или откройте страницу Plugins в Codex. Для ручной установки см. [INSTALL.md](INSTALL.md). Плагин бесплатный и открыт по лицензии MIT.

<p align="center"><sub><a href="CHANGELOG.md">История изменений</a> · <a href="CONTRIBUTING.md">Как помочь проекту</a> · <a href="LICENSE">Лицензия MIT</a></sub></p>
