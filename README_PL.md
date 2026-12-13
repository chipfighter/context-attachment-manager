<p align="center">
  <img src="plugin/assets/logo.png" width="96" height="96" alt="Context Attachment Manager">
</p>

<h1 align="center">Context Attachment Manager</h1>

<p align="center"><b>Długie rozmowy pełne obrazów w agentach AI pozostają szybkie.</b><br>Działa z Codex, Claude Code, Google Antigravity App, WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent i innymi. Obrazy z poprzednich tur zastępuje krótki wpis z identyfikatorem; gdy model znów potrzebuje obrazu, pobiera oryginał po ID, nawet po skróceniu historii rozmowy.</p>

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

<table>
  <tr>
    <td align="center" width="33%"><h3>42,4 MB → 0,12 MB</h3>Rozmiar jednego żądania w rozmowie Codex z dziewięcioma klatkami kluczowymi</td>
    <td align="center" width="33%"><h3>20/20 wobec 8/20</h3>Poprawne odpowiedzi o obrazach po skróceniu historii (Sonnet 5.5)</td>
    <td align="center" width="33%"><h3>Zbliżony koszt</h3>Największe żądanie: 41 859 zamiast 110 671 tokenów</td>
  </tr>
</table>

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

**3. Model pobiera oryginał po ID.** Gdy potrzebuje ponownie obejrzeć wcześniejszy obraz, może go pobrać również po skróceniu historii. Oryginały i historia rozmów pozostają na komputerze.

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

- **Codex.** W rozmowie Codex z dziewięcioma klatkami kluczowymi żądanie urosło do 42,4 MB i nie wysyłało się po ponownym uruchomieniu lub skróceniu historii. Z wtyczką to samo żądanie miało 0,12 MB i zostało wysłane.
- **Claude Code (Sonnet 5.5).** W zadaniu nad krótkim filmem obejmującym 16 tur Sonnet 5.5 po skróceniu historii poprawnie odpowiedział na 20 z 20 pytań o obrazy obecne tylko w rozmowie. Bez wtyczki odpowiedział na 8 z 20. Największe żądania miały 41 859 i 110 671 tokenów przy zbliżonym koszcie.

Wyniki i sposób powtórzenia prób są w [teście Codex](eval/README.md), [teście skracania historii w Claude Code](eval/compaction/README.md) i [teście długiego zadania w Claude Code](eval/long-task/README.md).

## Jak działa pamięć podręczna

Usługa modelu może wczytać niezmieniony początek rozmowy z pamięci podręcznej. Zmiana we wcześniejszej części oznacza ponowne przetworzenie tego, co następuje po niej. Wtyczka wprowadza zmiany możliwie późno.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Cztery sposoby wysłania kolejnego żądania. Wpisy z ID ograniczają ponowne przetwarzanie do pozostałej części poprzedniej tury." width="100%">
</p>

Wpis z identyfikatorem powstaje w turze po pojawieniu się obrazu i już się nie zmienia. Gdy model pobiera obraz, oryginał trafia na koniec bieżącej tury, a wcześniejszy wpis pozostaje na miejscu.

Po turze z obrazami trzeba raz przetworzyć ponownie jej pozostałą część. Model zapisuje też krótki opis każdego nowego obrazu. Ręczna zmiana wcześniejszego wyboru w panelu powoduje jednorazowe przeliczenie późniejszej części rozmowy. W [teście długiego zadania](eval/long-task/README.md) odczytano z pamięci podręcznej 87% wejścia z wtyczką i 91% bez niej.

## Obsługiwani agenci

Codex i Claude Code przeszły testy, a panel jest dostępny w aplikacjach Codex i Claude Desktop. WorkBuddy, Gemini CLI, DeepSeek Harness i Hermes Agent zostały również sprawdzone w praktyce z automatycznym wyborem. [Google Antigravity App](INSTALL.md#google-antigravity-app) obsługuje automatyczny wybór obrazów w systemach Windows, macOS i Linux po zalogowaniu na konto Google, bez klucza API. Pozostali agenci obsługują automatyczny wybór przez adaptery, których jeszcze nie sprawdziliśmy w praktyce.

W Antigravity Gemini ma dostęp do plików MP4 i MP3 otwartych za pomocą `read_file` przez całą turę. Przy kolejnych pytaniach CAM pomija ponowne przesyłanie plików, a Gemini może ponownie otworzyć tylko ten, którego potrzebuje. Nie zmieniaj nazw ani lokalizacji oryginałów. Obsługa plików audio i wideo przesłanych bezpośrednio pozostaje bez zmian.

[Codex](https://github.com/openai/codex) · [Claude Code](https://github.com/anthropics/claude-code) · [WorkBuddy](https://www.workbuddy.cn) · [Google Antigravity App](https://antigravity.google/) · [Gemini CLI](https://github.com/google-gemini/gemini-cli) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Hermes Agent](https://github.com/NousResearch/hermes-agent) · [OpenCode](https://github.com/anomalyco/opencode) · [pi](https://github.com/earendil-works/pi) · [Qwen Code](https://github.com/QwenLM/qwen-code) · [Cline](https://github.com/cline/cline) · [Kilo Code](https://github.com/Kilo-Org/kilocode) · [goose](https://github.com/aaif-goose/goose) · [Cherry Studio](https://github.com/CherryHQ/cherry-studio)

Instrukcje konfiguracji są w [INSTALL.md](INSTALL.md#other-agents). Jeśli wypróbujesz któryś adapter, [daj znać, jak poszło](https://github.com/chipfighter/context-attachment-manager/issues). Integrację kolejnego agenta opisuje [ADAPTERS.md](ADAPTERS.md).

## Najczęstsze pytania

### Dlaczego rozmowa z wieloma obrazami zwalnia lub kończy się błędem „request too large” (413)?

Agent przy każdej nowej wiadomości wysyła ponownie wszystkie wcześniejsze obrazy, więc rozmiar żądań i koszt tokenów szybko rosną, aż przekroczą limit (np. `413 Payload Too Large`) lub zablokują wysyłanie.

### Jak usunąć stare obrazy z kontekstu bez psucia prompt cache? Czym to się różni od skracania historii lub zmniejszania obrazów?

Skracanie historii i zmniejszanie obrazów zmieniają początek rozmowy, przez co niemal cała pamięć podręczna promptów przestaje działać i rozmowa jest przeliczana od nowa. Wtyczka raz zastępuje wcześniejszy obraz stałym wpisem z ID, a gdy model pobierze pełny oryginał przez `cam_view_image`, jest on dopisywany na końcu bieżącej tury — wcześniejsze tury pozostają w cache (87% vs 91% w teście długiego zadania).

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
