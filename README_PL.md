<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>Context Attachment Manager (CAM) zarządza multimodalnym kontekstem agentów AI.</b><br>CAM zastępuje wcześniejsze zrzuty ekranu, klatki kluczowe z filmów i szkice krótkimi identyfikatorami. Dzięki temu rzadziej wysyła ponownie oryginały. Codex i Claude Code mogą pobrać potrzebne obrazy nawet po skróceniu historii rozmowy.</p>

<p align="center">
  <a href="https://github.com/chipfighter/context-attachment-manager/releases"><img src="https://img.shields.io/github/v/release/chipfighter/context-attachment-manager?include_prereleases" alt="GitHub Releases"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows, macOS, Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português (Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <b>Polski</b><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa Indonesia</a> · <a href="README_TH.md">ไทย</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Bez wtyczki wcześniejsze obrazy są wysyłane ponownie. Z wtyczką w żądaniu pozostaje przypięty obraz, a pozostałe mają krótkie wpisy z ID. Model pobiera oryginał w razie potrzeby." width="100%">
  </picture>
</p>

## Zacznij w trzech krokach

**1. Zainstaluj wtyczkę.** Wyślij agentowi poniższe polecenie. Sam rozpozna platformę i przeprowadzi instalację.

```text
Zainstaluj dla mnie Context Attachment Manager zgodnie z instrukcją https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Następnie uruchom agenta ponownie. W Claude Desktop rozpocznij nową sesję Code. Przy instalacji ręcznej zajrzyj do [instrukcji instalacji, aktualizacji i usuwania](INSTALL.md) po angielsku. W Codex i Claude Code nowe wersje instalują się w tle i działają od następnego uruchomienia.

**2. Pracuj jak zwykle.** Wtyczka jest domyślnie włączona. Wcześniejsze obrazy zastępuje krótkimi wpisami, a nowe i przypięte wysyła w całości.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Model pobiera oryginał po ID.** Gdy potrzebuje ponownie obejrzeć wcześniejszy obraz, może go pobrać również po skróceniu historii. CAM nie zmienia oryginałów ani lokalnej historii rozmów.

Codex może ponownie odsłuchać [nagrania z tej samej rozmowy](INSTALL.md#conversation-audio). Po udzieleniu osobnych uprawnień Codex może też odsłuchać [pliki WAV z projektu](INSTALL.md#project-wav-files), a Ty możesz [porównać zapisane wersje pliku MP4](INSTALL.md#local-mp4-versions) w lokalnym panelu. Claude Code może pobrać wybrane strony z wcześniej odczytanych plików PDF.

**[Kontynuuj przegląd projektu graficznego w nowym czacie](docs/projects.md#review) · v0.22.0**

Przesyłasz trzy makiety strony weryfikacji w formacie PNG, wybierasz drugą i prosisz o powiększenie tytułu i zmianę koloru przycisku na zielony. Po zaakceptowaniu większego tytułu otwórz nowy czat główny i zapytaj „Which version of the review page did we choose? What's left to change?” CAM automatycznie przypomni Ci wybraną wersję i pozostałe poprawki. Na drugiej makiecie trzeba jeszcze zmienić kolor przycisku na zielony.

Korzystaj z tego samego komputera, folderu projektu, konta i profilu w tej samej aplikacji — Codex, Claude Code lub Gemini (Antigravity App). **Auto-select** i `handoff` są domyślnie włączone. CAM rozpoznaje niektóre polecenia po angielsku i chińsku.

Aby [udostępniać wybór i uwagi między aplikacjami](docs/projects.md#share-review), administrator projektu musi nadać uprawnienia każdej tożsamości z osobna. Własne agenty Node.js wymagają też [integracji z CAM SDK](sdk/README.md#follow-a-design-review). [Biblioteka projektu](docs/projects.md#library) przechowuje wersje obrazów, nagrań audio, filmów, plików PDF i dzienników. Niektóre aplikacje zwracają dźwięk tylko jako załącznik.

[Automatyczne przekazywanie PNG](INSTALL.md#visual-handoff) jest domyślnie włączone nawet bez biblioteki między Codex a Claude Code lub między Codex a Antigravity. Twój wybór i obrazy mogą wtedy trafić do innego dostawcy modelu.

## Panel z postaciami i miejscami

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Po lewej są karty lokalizacji. Po prawej otwarto kartę Qinghe z obrazem referencyjnym postaci i kadrami z ulicy." width="100%">
  </picture>
</p>

- **Przeglądaj według kategorii.** Obrazy są zebrane na kartach postaci, miejsc, ekranów i dokumentów. Karta postaci pokazuje najpierw materiały referencyjne, a potem ujęcia z tą postacią według miejsca.
- **Szukaj po szczegółach lub komentarzach.** Wystarczy zapamiętany fragment w rodzaju „deszczowa noc” lub „najlepsza twarz”.
- **Przypnij obraz referencyjny.** Otwórz obraz i zaznacz **Send every turn**.
- **Wybierz obrazy ręcznie.** Wyłącz **Auto-select** i zaznacz to, co ma być wysłane z następną wiadomością.

W Codex otwórz **Context Assets** na pasku bocznym zadania. W zakładce Code w Claude Desktop panel otwiera się automatycznie, gdy pojawią się obrazy. Aby go przywrócić, wpisz `/cam`. Wtyczka działa też przy zamkniętym panelu.

## Wyniki

W [teście Codex](eval/README.md) poprosiliśmy o znalezienie konkretnych zamówień w tym samym zestawie podobnych zrzutów ekranu, z CAM i bez niego. Po włączeniu CAM łączna liczba tokenów wejściowych spadła, ale wzrosła liczba tych, których nie było w pamięci podręcznej. Wyniki nie dowodzą, że koszty spadły.

## Jak działa pamięć podręczna

Usługa modelu może wczytać niezmieniony początek rozmowy z pamięci podręcznej. Zmiana we wcześniejszej części oznacza ponowne przetworzenie tego, co następuje po niej. Wtyczka wprowadza zmiany możliwie późno.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Cztery sposoby wysłania kolejnego żądania. Wpisy z ID ograniczają ponowne przetwarzanie do pozostałej części poprzedniej tury." width="100%">
</p>

Wpis z identyfikatorem powstaje w turze po pojawieniu się obrazu i już się nie zmienia. Gdy model pobiera obraz, oryginał trafia na koniec bieżącej tury, a wcześniejszy wpis pozostaje na miejscu.

Po turze z obrazami trzeba raz przetworzyć ponownie jej pozostałą część. Model zapisuje też krótki opis każdego nowego obrazu. Ręczna zmiana wcześniejszego wyboru w panelu powoduje jednorazowe przeliczenie późniejszej części rozmowy.

## Obsługiwani agenci

Codex i Claude Code przeszły testy, a panel jest dostępny w aplikacjach Codex i Claude Desktop. WorkBuddy, Gemini CLI, DeepSeek Harness i Hermes Agent zostały również sprawdzone w praktyce z automatycznym wyborem. [Google Antigravity App](INSTALL.md#google-antigravity-app) obsługuje automatyczny wybór obrazów w systemach Windows, macOS i Linux po zalogowaniu na konto Google, bez klucza API. Pozostali agenci obsługują automatyczny wybór przez adaptery, których jeszcze nie sprawdziliśmy w praktyce.

W Antigravity App Gemini może w razie potrzeby ponownie otworzyć lokalny plik MP3 lub MP4 pod tą samą ścieżką. Jeśli plik spełnia wymagania i Gemini odczytał go w całości za pomocą `read_file`, CAM może pominąć ponowne przesyłanie go przy kolejnych pytaniach. Nie zmieniaj nazw ani lokalizacji oryginałów. Obsługa plików audio i wideo przesłanych bezpośrednio pozostaje bez zmian.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Instrukcje konfiguracji są w [INSTALL.md](INSTALL.md#other-agents). Jeśli wypróbujesz któryś adapter, [daj znać, jak poszło](https://github.com/chipfighter/context-attachment-manager/issues). Integrację kolejnego agenta opisuje [ADAPTERS.md](ADAPTERS.md).

## Najczęstsze pytania

### Dlaczego rozmowa z wieloma obrazami zwalnia lub kończy się błędem „request too large” (413)?

Agent przy każdej nowej wiadomości wysyła ponownie wszystkie wcześniejsze obrazy, więc rozmiar żądań i koszt tokenów szybko rosną, aż przekroczą limit (np. `413 Payload Too Large`) lub zablokują wysyłanie.

### Jak usunąć stare obrazy z kontekstu bez psucia prompt cache? Czym to się różni od skracania historii lub zmniejszania obrazów?

Skracanie historii i zmniejszanie obrazów zmieniają początek rozmowy, przez co niemal cała pamięć podręczna promptów przestaje działać i rozmowa jest przeliczana od nowa. Wtyczka raz zastępuje wcześniejszy obraz stałym wpisem z ID, a gdy model pobierze pełny oryginał przez `cam_view_image`, jest on dopisywany na końcu bieżącej tury — wcześniejsze tury pozostają w cache.

### Czy model odnajdzie obrazy po skróceniu historii?

Tak. Każdy obraz ma ID, na przykład `IMG-001`, oraz krótki opis z kategorią, nazwą i postaciami. Model może później pobrać oryginał po ID.

### Czy obsługuje dziesiątki zrzutów ekranu z computer use i browser use?

Tak. Gdy narzędzia computer use lub browser use zwracają wiele zrzutów w jednej turze, starsze trafiają grupami do krótkich wpisów, a kilka najnowszych pozostaje w całości — ogranicza to gwałtowny rozrost kontekstu i tokenów, a dowolny zrzut można pobrać po ID.

### Czy zmniejsza zużycie tokenów dla PDF-ów i obsługuje duże pliki PDF?

W Claude Code tak. Domyślnie każdy odczytany plik PDF jest wysyłany ponownie w całości z każdą kolejną wiadomością. Z włączonym **Auto-select** wcześniejszy PDF ma krótki wpis, np. `PDF-001`, a model pobiera tylko potrzebne strony według ID i numeru (PDF-y tekstowe i skany). W Codex strony zamienione w obrazy są traktowane jak inne obrazy.

### Gdzie trafiają moje obrazy i czy jeden lokalny silnik obsługuje wiele sesji naraz?

Oryginały i historia zostają na komputerze, a żądania idą do usługi używanej przez agenta. Agenci działający przez proxy dzielą jeden lokalny silnik i serwer MCP (`cam_view_image`), a ID obrazów są przypisane do konkretnej sesji, więc równoległe sesje nigdy nie mieszają obrazów; DeepSeek Harness i Hermes Agent działają jako natywne wtyczki wewnątrz własnego procesu. Sprawdzanie aktualizacji na GitHubie nie wysyła danych o Tobie i można je wyłączyć w panelu.

### Czy potrzebuję terminala i czy wtyczka jest darmowa?

Możesz poprosić agenta o instalację albo skorzystać ze strony Plugins w Codex. Instalację ręczną opisuje [INSTALL.md](INSTALL.md). Wtyczka jest darmowa i ma otwarty kod na licencji MIT.

<p align="center"><sub><a href="CHANGELOG.md">Historia zmian</a> · <a href="CONTRIBUTING.md">Jak się włączyć</a> · <a href="LICENSE">Licencja MIT</a></sub></p>
