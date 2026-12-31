<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Quelle version a-t-on retenue ? Que reste-t-il à modifier ?</b><br>
  CAM gère le contexte multimodal des agents IA.
</p>

<p align="center">
  <b><a href="#install">Installer</a></b> &nbsp;·&nbsp; <a href="#review">Exemple</a> &nbsp;·&nbsp; <a href="#platforms">Plateformes</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Images, audio, vidéo, PDF et journaux des outils.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Français &nbsp;·&nbsp; <a href="#languages">18 langues</a></sub></p>

<a name="install"></a>

## Démarrer en trois étapes

**1. Installez.** Envoyez le message suivant à votre agent. Il détectera sa plateforme et effectuera l’installation correspondante.

> **Avant l’installation**　Le proxy local peut lire le corps des requêtes et les en-têtes d’authentification. L’utilisation des modèles reste facturée au tarif habituel. Le [transfert automatique de PNG](INSTALL.md#visual-handoff), activé par défaut, peut transmettre à un autre fournisseur de modèles de brèves descriptions, votre choix de maquette, des passages de vos commentaires cités mot pour mot et, sur demande, les images originales.

```text
Installe Context Attachment Manager en suivant les instructions sur
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Redémarrez ensuite l’agent. Dans Claude Desktop, ouvrez une nouvelle session Code. Pour une installation manuelle, consultez les [instructions d’installation, de mise à jour et de désinstallation](INSTALL.md) (en anglais). Ensuite, dans Codex et Claude Code, il se met à jour tout seul : les nouvelles versions s’installent en arrière-plan et s’appliquent au prochain démarrage de l’agent.

**2. Travaillez comme d’habitude.** Le plugin est actif par défaut. Les images des tours précédents partent sous forme de textes d’une ligne ; les nouvelles images et les références que vous épinglez partent telles quelles. Un texte de remplacement ressemble à ceci :

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. Le modèle récupère par identifiant.** Pour revoir une image précédente, il récupère l’original à partir de son identifiant, même après la compression. Rien n’est supprimé, et vos images et l’historique restent sur votre ordinateur.

<details>
<summary>Voir comment retrouver une image originale</summary>

Pour limiter les envois répétés des images originales, CAM remplace les anciennes captures d’écran, images clés et maquettes par de courts identifiants. Même après la compression du contexte, Codex et Claude Code peuvent retrouver les originaux dont ils ont besoin.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Animation en boucle en trois temps. Un : chaque message renvoie toutes les images précédentes ; 24 images clés s’accumulent et la requête grimpe à 15,6 Mo, en rouge. Deux : avec le plugin, les images précédentes deviennent des textes d’une ligne avec identifiant, comme « IMG-004 Street » ; seule la planche du personnage épinglée part encore, et la requête tombe à 1,3 Mo. Trois : le modèle récupère IMG-007 grâce à son identifiant ; l’original est ajouté à la fin du tour en cours, le texte de remplacement reste à sa place et tout ce qui précède est lu depuis le cache." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Reprendre la revue d’une maquette dans une nouvelle conversation](docs/projects.md#review)

Vous avez envoyé trois maquettes de la page de validation en PNG, choisi la deuxième et demandé d’agrandir le titre et de passer le bouton au vert. Vous avez validé le nouveau titre. Ouvrez une nouvelle conversation principale et demandez « Which version of the review page did we choose? What's left to change? » CAM rappelle automatiquement votre choix et les retouches en attente. Sur la deuxième maquette, il reste à passer le bouton au vert.

Gardez le même ordinateur, le même dossier de projet, le même compte et le même profil dans Codex, Claude Code ou Gemini (Antigravity App). **Auto-select** et `handoff` sont activés par défaut. CAM reconnaît certaines formulations en anglais et en chinois.

Pour [partager le choix et les commentaires entre applications](docs/projects.md#share-review), le propriétaire du projet doit autoriser chaque identité séparément, y compris les agents Node.js qui intègrent le [SDK de CAM](sdk/README.md#follow-a-design-review). La [bibliothèque du projet](docs/projects.md#library) conserve les versions des images, fichiers audio et vidéo, PDF et journaux. Certains clients ne proposent l’audio que sous forme de pièce jointe.

Le [transfert automatique de PNG](INSTALL.md#visual-handoff) est activé par défaut même sans bibliothèque entre Codex et Claude Code ou entre Codex et Antigravity. Votre choix et les images peuvent alors parvenir à un autre fournisseur de modèles.

<a name="platforms"></a>

## Agents compatibles

Codex et Claude Code ont été testés, et le panneau est disponible dans Codex et Claude Desktop. WorkBuddy, Gemini CLI, DeepSeek Harness et Hermes Agent ont également été testés en conditions réelles avec la sélection automatique. [Google Antigravity App](INSTALL.md#google-antigravity-app) prend en charge la sélection automatique des images sous Windows, macOS et Linux avec votre compte Google, sans clé API. Les autres agents du tableau sont pris en charge par des adaptateurs écrits à partir de leur code et de leur documentation, dont le fonctionnement reste à vérifier en conditions réelles. Si vous utilisez l’un de ces agents, [dites-nous comment cela s’est passé](https://github.com/chipfighter/context-attachment-manager/issues). Tous les retours sont les bienvenus.

**Codex** peut [réécouter un extrait audio de la conversation](INSTALL.md#conversation-audio). Avec une autorisation distincte pour chaque format, Codex peut [écouter les fichiers WAV du projet](INSTALL.md#project-wav-files) et vous pouvez [comparer les versions d’une vidéo MP4](INSTALL.md#local-mp4-versions) dans le panneau local. **Claude Code** peut consulter des pages précises d’un PDF déjà lu.

Dans **Antigravity App**, Gemini garde accès aux fichiers MP3 et MP4 locaux ouverts avec `read_file` jusqu’à la fin du tour. À la question suivante, CAM peut remplacer les fichiers compatibles par leur chemin d’origine. Gemini peut alors rouvrir uniquement le fichier dont il a besoin. Gardez les originaux au même endroit, sans les renommer. Les fichiers audio et vidéo envoyés directement restent inchangés.

| Agent | Description | Prise en charge |
|---|---|---|
| [Codex](https://github.com/openai/codex) | Agent de programmation d’OpenAI pour ordinateur et ligne de commande | Sélection automatique et panneau, testés |
| [Claude Code](https://github.com/anthropics/claude-code) | Agent de programmation d’Anthropic pour ordinateur et ligne de commande | Sélection automatique et panneau (version de bureau), testés |
| [WorkBuddy](https://www.workbuddy.cn) | Assistant IA de bureau de Tencent avec CodeBuddy intégré | Sélection automatique, testée |
| [Google Antigravity App](https://antigravity.google/) | Agent de bureau de Google avec connexion au compte Google | [Sélection automatique des images et lecture des MP4 et MP3 à la demande](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Agent open source de Google pour le terminal | Sélection automatique, testée |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Environnement d’agents de DeepSeek où tout fonctionne sous forme de plugins | Sélection automatique (plugin dsh), testée |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Agent open source de Nous Research pour terminal, bureau et passerelles | Sélection automatique (plugin Hermes), testée |
| [OpenCode](https://github.com/anomalyco/opencode) | Agent de programmation open source pour le terminal, compatible avec tout fournisseur de modèles | Sélection automatique, à tester |
| [pi](https://github.com/earendil-works/pi) | Agent de programmation minimaliste et extensible pour le terminal | Sélection automatique (extension pi), à tester |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Agent open source de Qwen pour le terminal | Sélection automatique, à tester |
| [Cline](https://github.com/cline/cline) | Agent de programmation open source pour VS Code, JetBrains et le terminal | Sélection automatique, à tester |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | Agent de programmation open source pour VS Code, JetBrains et le terminal | Sélection automatique, à tester |
| [goose](https://github.com/aaif-goose/goose) | Agent open source pour ordinateur et terminal, extensible via MCP | Sélection automatique, à tester |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | Application de bureau open source pour discuter avec de nombreux modèles | Sélection automatique, à tester |

Les étapes de configuration figurent dans [INSTALL.md](INSTALL.md#other-agents). Pour connecter un autre agent, consultez [ADAPTERS.md](ADAPTERS.md). Les deux guides sont en anglais.

## Le panneau : parcourir par personnage et par lieu

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="Le panneau. À gauche, la vue par lieu, avec six cartes comme Street, Railing et Courtyard. À droite, le personnage Qinghe ouvert : d’abord sa planche, puis ses plans dans la rue. En bas, la prochaine requête pèse 1,3 Mo au lieu de 15,6 Mo, soit 91 % de moins." width="100%">
  </picture>
</p>

Le plugin fonctionne sans le panneau ; ouvrez-le quand vous voulez garder la main :

- **Parcourez par personnage et par lieu.** Les images sont rangées en personnages, lieux, écrans et documents, avec une carte par nom. Ouvrez un personnage pour voir d’abord ses planches, puis les plans où il apparaît, lieu par lieu.
- **Retrouvez une image** à partir d’un détail ou d’un commentaire dont vous vous souvenez, comme « nuit pluvieuse » ou « meilleur visage ».
- **Gardez une image de référence.** Ouvrez l’image et cochez **Send every turn** pour l’envoyer avec chaque message.
- **Choisissez vous-même les images.** Désactivez **Auto-select**, puis sélectionnez les images à joindre à votre prochain message.

Dans **Codex**, ouvrez **Context Assets** dans le panneau latéral de la tâche. Dans l’**onglet Code de Claude Desktop**, le panneau s’ouvre automatiquement dès que la conversation contient des images. Saisissez `/cam` pour le rouvrir.

## Fonctionnement : préserver le cache

Les services de modèles mettent en cache le début de la conversation. Quand une requête commence exactement comme la précédente, cette partie est lue depuis le cache, ce qui est plus rapide et bien moins cher. Si quelque chose change au début de la conversation, tout ce qui suit la modification est traité à nouveau. Le plugin place sa modification le plus tard possible dans la conversation :

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Quatre façons de gérer une longue conversation avec des images, représentées par la requête suivante. Tout envoyer préserve le cache, mais renvoie toutes les images. Réduire les images ou supprimer le début de l’historique oblige à traiter à nouveau presque toute la conversation. Avec les textes de remplacement du plugin, seul le reste du tour précédent est traité à nouveau." width="100%">
</p>

- **Le texte de remplacement est écrit une seule fois.** L’image est remplacée au tour qui suit celui où elle est apparue, puis le texte reste identique d’une requête à l’autre.
- **Récupérer une image ne change rien à ce qui précède.** L’original est ajouté à la fin du tour en cours et le texte de remplacement reste à sa place : les tours précédents sont encore lus depuis le cache.
- **Le modèle récupère l’original.** Ce n’est ni une copie réduite ni un résumé.

<details>
<summary>Comment une image est récupérée, et ce que cela coûte</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="Quand le modèle récupère IMG-001, l’original est ajouté à la fin du tour en cours et le texte de remplacement du tour 1 reste tel quel : tous les tours précédents sont lus depuis le cache. Au tour suivant, la copie récupérée devient une note d’une ligne et seul ce qui la suivait est traité à nouveau." width="100%">
</p>

Ce n’est pas gratuit. Après un tour contenant des images, le reste de ce tour est traité à nouveau une fois, et le modèle écrit une courte ligne pour chaque nouvelle image. Si vous modifiez une ancienne image dans le panneau (la décocher, la recocher ou cocher **Send every turn**), la conversation change à cet endroit et ce qui suit est traité à nouveau une fois.

La compression de l’agent lui-même, et l’effacement d’anciens résultats d’outils côté API (par exemple le context editing d’Anthropic), retirent le contenu du début, si bien que ce qui suit est traité à nouveau : c’est la troisième ligne de la première figure.

</details>

## Résultats

Lors d’une [comparaison sur de longues sessions multimodales réelles de Codex](eval/codex-long-sessions.md), Codex natif a eu besoin de 21 requêtes et 8 min 13 s pour une revue vidéo, contre 5 requêtes et 1 min 45 s avec CAM (−75,6 % de tokens en entrée). Sur une autre très grande session ramifiée, la compaction automatique de Codex natif a échoué 5 fois sans réponse finale, tandis que CAM a terminé en ~126 s en récupérant l’original et deux aperçus à l’octet près. Sur 3 773 réponses mesurées dans ces deux projets, le taux pondéré de succès du cache était de 97,71 %. Voir l’[index des évaluations](eval/README.md) pour les détails et limites.

<a name="faq"></a>

## Questions fréquentes

<details>
<summary>Pourquoi les agents IA ralentissent-ils ou renvoient-ils une erreur « request too large » (413) quand il y a beaucoup d’images ?</summary>

Les agents renvoient toutes les images précédentes à chaque nouveau message : la taille des requêtes et le coût en tokens augmentent vite, et les longues conversations peuvent heurter les limites de taille (comme `413 Payload Too Large`) ou ne plus partir.

</details>

<details>
<summary>Comment retirer d’anciennes images du contexte sans casser le cache de prompts ?</summary>

Context Attachment Manager remplace une seule fois chaque image des tours précédents par une ligne fixe avec identifiant, qui ne change plus ensuite. Quand le modèle récupère l’original via `cam_view_image`, celui-ci est ajouté à la fin du tour en cours, si bien que les tours précédents restent lus depuis le cache de prompts. Après un tour contenant des images, seul le reste de ce tour est traité à nouveau une fois.

</details>

<details>
<summary>Quelle différence avec la compression, la troncature de l’historique ou le redimensionnement des images ?</summary>

La compression et la suppression de l’historique ancien retirent le début de la conversation, et redimensionner ou compresser les images le modifie. Dans les deux cas, presque toute la conversation perd le bénéfice du cache de prompts et doit être retraitée, en ne laissant au modèle qu’un résumé ou une copie réduite. Avec Context Attachment Manager, les tours précédents restent en cache, seul le reste du tour précédent est retraité, et le modèle récupère l’original en pleine résolution grâce à son identifiant.

</details>

<details>
<summary>Après la compression, le modèle reconnaît-il encore les images précédentes ?</summary>

Oui. Chaque image a un identifiant, par exemple `IMG-001`, et le modèle note une ligne pour chacune : sa catégorie, un nom et les personnages présents. Ces notes restent dans les textes de remplacement après la compression, et le modèle récupère l’original à partir de son identifiant quand il doit la revoir.

</details>

<details>
<summary>Gère-t-il les nombreuses captures d’écran de computer use et browser use ?</summary>

Oui. Quand des outils d’utilisation de l’ordinateur ou du navigateur renvoient des dizaines de captures d’écran dans un même tour, les plus anciennes deviennent des textes de remplacement par lots tandis que les plus récentes restent complètes, évitant un gonflement rapide du contexte et des tokens. Le modèle peut noter en une seule ligne une série de captures semblables et récupérer exactement celle voulue grâce à son identifiant.

</details>

<details>
<summary>Réduit-il la consommation de tokens des PDF et gère-t-il les gros PDF ?</summary>

Dans Claude Code, oui. Normalement, tout PDF lu par Claude Code est renvoyé en entier à chaque message suivant, ce qui fait vite grimper la consommation de tokens. Avec **Auto-select** activé, un PDF d’un tour précédent part sous forme d’un court texte de remplacement avec un identifiant comme `PDF-001`, et le modèle ne récupère que les pages précises dont il a besoin, par identifiant et numéro de page. Cela fonctionne pour les PDF texte comme pour les numérisations. Codex n’envoie jamais les fichiers PDF eux-mêmes au modèle ; les pages qui y sont converties en images sont gérées comme les autres images.

</details>

<details>
<summary>Mes images sont-elles supprimées ou envoyées ailleurs ?</summary>

CAM laisse vos images originales et votre historique intacts sur votre ordinateur. Si vous reprenez une revue avec un autre agent, le [transfert automatique de PNG](INSTALL.md#visual-handoff) peut transmettre vos commentaires et les images demandées à un autre fournisseur de modèles. Vous pouvez désactiver les vérifications automatiques des mises à jour sur GitHub dans le panneau.

</details>

<details>
<summary>Avec quels agents IA fonctionne-t-il, et un seul proxy partagé sert-il plusieurs sessions ?</summary>

Codex, Claude Code, WorkBuddy, Gemini CLI, DeepSeek Harness et Hermes Agent sont testés en conditions réelles (OpenCode, pi, Qwen Code, Cline, Kilo Code, goose et Cherry Studio disposent aussi d’adaptateurs non encore testés en conditions réelles). [Google Antigravity App](INSTALL.md#google-antigravity-app) prend en charge la sélection automatique des images avec votre compte Google, sans clé API. Les agents utilisant le proxy partagent un seul moteur local et serveur MCP (`cam_view_image`) entre sessions simultanées, avec des identifiants liés à chaque session pour ne jamais mélanger d’images ; DeepSeek Harness et Hermes Agent tournent comme plugins natifs dans leur propre processus. Le plugin est gratuit et open source, sous licence MIT.

</details>

<details>
<summary>Comment l’installer ? Faut-il utiliser le terminal ?</summary>

Non. Envoyez à votre agent le message de [Démarrer en trois étapes](#install) : il détecte sa plateforme et effectue l’installation lui-même, et il ne vous reste qu’à redémarrer l’agent (dans Claude Desktop, ouvrez une nouvelle session Code). Dans Codex, vous pouvez aussi l’installer depuis la page des plugins en quelques clics. Si vous préférez le faire à la main, il suffit d’une commande dans Codex et de deux commandes `claude` dans Claude Desktop ; voir [INSTALL.md](INSTALL.md) (en anglais).

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Historique des versions</a> · <a href="CONTRIBUTING.md">Contribuer</a> · <a href="LICENSE">Licence MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <b>Français</b> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
