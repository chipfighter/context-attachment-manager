<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>¿Qué versión elegimos? ¿Qué falta por cambiar?</b><br>
  CAM gestiona el contexto multimodal de los agentes de IA.
</p>

<p align="center">
  <b><a href="#install">Instalar</a></b> &nbsp;·&nbsp; <a href="#review">Ejemplo</a> &nbsp;·&nbsp; <a href="#platforms">Plataformas</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Imágenes, audio, vídeo, PDF y registros de herramientas.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Español &nbsp;·&nbsp; <a href="#languages">18 idiomas</a></sub></p>

<a name="install"></a>

## Empieza en tres pasos

**1. Instálalo.** Envía este mensaje a tu agente. Identificará la plataforma en la que se ejecuta y hará la instalación correspondiente.

> **Antes de instalar**　El proxy local puede leer el cuerpo de las solicitudes y las cabeceras de autenticación. El uso de los modelos se factura como siempre. La [transferencia automática de PNG](INSTALL.md#visual-handoff), activada por defecto, puede enviar a otro proveedor de modelos descripciones breves, tu elección de boceto, fragmentos literales de tus comentarios y, si se solicitan, las imágenes originales.

```text
Instala Context Attachment Manager siguiendo estas instrucciones:
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Después, reinicia el agente. En Claude Desktop, inicia una nueva sesión de Code. Si prefieres hacerlo a mano, consulta las [instrucciones de instalación, actualización y desinstalación](INSTALL.md) (en inglés). A partir de ahí, en Codex y Claude Code se actualiza solo: las versiones nuevas se instalan en segundo plano y se aplican la próxima vez que se inicia el agente.

**2. Trabaja como siempre.** El complemento está activado por defecto. Las imágenes de turnos anteriores se envían como referencias de una línea; las imágenes nuevas y las de referencia que fijes se envían tal cual. Una referencia tiene este aspecto:

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. El modelo recupera por identificador.** Cuando tiene que volver a ver una imagen anterior, recupera la original por su identificador, incluso después de compactar la conversación. No se borra nada, y tus imágenes y el historial se quedan en tu equipo.

<details>
<summary>Ver cómo se recupera una imagen original</summary>

Para reducir los envíos repetidos de imágenes originales, CAM sustituye las capturas de pantalla, los fotogramas clave y los bocetos de turnos anteriores por identificadores breves. Codex y Claude Code pueden recuperar los originales que necesiten incluso después de compactar el contexto.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Animación en bucle en tres partes. Una: cada mensaje vuelve a enviar todas las imágenes anteriores; se acumulan 24 fotogramas clave y la solicitud crece hasta 15,6 MB y se pone en rojo. Dos: con el complemento, las imágenes anteriores se convierten en referencias de una línea con identificador, como «IMG-004 Street»; solo se sigue enviando el diseño del personaje fijado y la solicitud baja a 1,3 MB. Tres: el modelo recupera IMG-007 por su identificador; la original se añade al final del turno actual, su referencia se queda donde estaba y todo lo anterior se lee de la caché." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Retomar la revisión de un diseño en otro chat](docs/projects.md#review)

Subiste tres bocetos de la página de revisión en PNG, elegiste el segundo y pediste un título más grande y un botón verde. Ya aprobaste el cambio del título. Abre un nuevo chat principal y pregunta «Which version of the review page did we choose? What's left to change?» CAM recupera automáticamente la elección y los cambios pendientes. En el segundo boceto aún falta poner el botón en verde.

Usa el mismo equipo, la misma carpeta del proyecto y la misma cuenta y perfil en Codex, Claude Code o Gemini (Antigravity App). **Auto-select** y `handoff` vienen activados. CAM reconoce algunas peticiones en inglés y chino.

Para [compartir la elección y los comentarios entre aplicaciones](docs/projects.md#share-review), quien administra el proyecto debe autorizar cada identidad por separado, incluidos los agentes de Node.js que integren el [SDK de CAM](sdk/README.md#follow-a-design-review). La [biblioteca del proyecto](docs/projects.md#library) guarda versiones de imágenes, audio, vídeos, PDF y registros. Algunos clientes solo entregan el audio como archivo adjunto.

La [transferencia automática de PNG](INSTALL.md#visual-handoff) está activa por defecto incluso sin biblioteca entre Codex y Claude Code o entre Codex y Antigravity. Tu elección y las imágenes pueden llegar a otro proveedor de modelos.

<a name="platforms"></a>

## Agentes compatibles

Hemos probado Codex y Claude Code; el panel está disponible en Codex y Claude Desktop. También hemos probado en uso real la selección automática en WorkBuddy, Gemini CLI, DeepSeek Harness y Hermes Agent. [Google Antigravity App](INSTALL.md#google-antigravity-app) admite la selección automática de imágenes en Windows, macOS y Linux con tu cuenta de Google, sin clave de API. Los demás agentes de la tabla son compatibles mediante adaptadores desarrollados a partir de su código y documentación que todavía no hemos probado en los propios agentes. Si usas alguno, [cuéntanos qué tal te fue](https://github.com/chipfighter/context-attachment-manager/issues), tanto si funcionó como si tuviste algún problema.

**Codex** puede [volver a escuchar un audio de la conversación](INSTALL.md#conversation-audio). Con permisos independientes para cada formato, Codex puede [escuchar archivos WAV del proyecto](INSTALL.md#project-wav-files) y tú puedes [comparar versiones de un vídeo MP4](INSTALL.md#local-mp4-versions) en el panel local. **Claude Code** puede consultar páginas concretas de un PDF que ya ha leído.

En **Antigravity App**, Gemini conserva el acceso a los archivos MP3 y MP4 locales que abre con `read_file` durante todo el turno. Si haces otra pregunta, CAM puede sustituir los archivos compatibles por sus rutas originales. Así, Gemini puede volver a abrir solo el archivo que necesite. No muevas ni cambies de nombre los originales. Los archivos de vídeo y audio que subas directamente no se modifican.

| Agente | Qué es | Compatibilidad |
|---|---|---|
| [Codex](https://github.com/openai/codex) | Agente de programación de OpenAI para escritorio y terminal | Selección automática y panel, probado |
| [Claude Code](https://github.com/anthropics/claude-code) | Agente de programación de Anthropic para escritorio y terminal | Selección automática y panel (escritorio), probado |
| [WorkBuddy](https://www.workbuddy.cn) | Asistente de trabajo con IA de Tencent para escritorio, con CodeBuddy integrado | Selección automática, probado |
| [Google Antigravity App](https://antigravity.google/) | Agente de escritorio de Google con inicio de sesión de Google | [Selección automática de imágenes y lectura de MP4 y MP3 bajo demanda](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Agente de código abierto de Google para terminal | Selección automática, probado |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Entorno de agentes de DeepSeek en el que todo funciona mediante complementos | Selección automática (complemento de dsh), probado |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Agente de código abierto de Nous Research para terminal, escritorio y pasarelas | Selección automática (complemento de Hermes), probado |
| [OpenCode](https://github.com/anomalyco/opencode) | Agente de programación de código abierto para terminal, compatible con cualquier proveedor de modelos | Selección automática, pendiente de pruebas |
| [pi](https://github.com/earendil-works/pi) | Agente de programación minimalista y ampliable para terminal | Selección automática (extensión de pi), pendiente de pruebas |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Agente de código abierto de Qwen para terminal | Selección automática, pendiente de pruebas |
| [Cline](https://github.com/cline/cline) | Agente de programación de código abierto para VS Code, JetBrains y terminal | Selección automática, pendiente de pruebas |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | Agente de programación de código abierto para VS Code, JetBrains y terminal | Selección automática, pendiente de pruebas |
| [goose](https://github.com/aaif-goose/goose) | Agente de código abierto para escritorio y terminal, ampliable con MCP | Selección automática, pendiente de pruebas |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | Cliente de chat de escritorio de código abierto, compatible con distintos modelos | Selección automática, pendiente de pruebas |

Para configurar estos agentes, consulta [INSTALL.md](INSTALL.md#other-agents). Para conectar otro agente, consulta [ADAPTERS.md](ADAPTERS.md). Ambas guías están en inglés.

## El panel: explora por personaje y lugar

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="El panel. A la izquierda, la vista por lugares, con seis tarjetas como Street, Railing y Courtyard. A la derecha, el personaje Qinghe abierto: primero su diseño y después sus tomas en la calle. Abajo, la siguiente solicitud ocupa 1,3 MB en lugar de 15,6 MB, un 91 % menos." width="100%">
  </picture>
</p>

El complemento funciona con el panel cerrado; ábrelo cuando quieras decidir tú:

- **Explora por personaje y lugar.** Las imágenes se ordenan en personajes, lugares, pantallas y documentos, con una tarjeta por nombre. Al abrir un personaje verás primero sus diseños y después las tomas en las que aparece, lugar por lugar.
- **Busca una imagen** por un detalle o un comentario que recuerdes, como «noche lluviosa» o «la mejor cara».
- **Ten siempre a mano una imagen de referencia.** Ábrela y marca **Send every turn** (Enviar en cada turno).
- **Elige las imágenes manualmente.** Desactiva **Auto-select** (Selección automática) y elige cuáles se enviarán con tu próximo mensaje.

En **Codex**, abre **Context Assets** en el panel lateral de la tarea. En la **pestaña Code de Claude Desktop**, el panel se abre automáticamente cuando hay imágenes. Escribe `/cam` para volver a abrirlo.

## Cómo funciona: conservar la caché

Los servicios de modelos guardan en caché el principio de la conversación. Cuando una solicitud empieza exactamente igual que la anterior, esa parte se lee de la caché, lo que es más rápido y mucho más barato. Si cambia algo al principio de la conversación, todo lo que viene después del cambio se vuelve a procesar. El complemento hace su cambio lo más tarde posible en la conversación:

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Cuatro formas de manejar una conversación larga con imágenes, dibujadas como la siguiente solicitud. Enviarlo todo conserva la caché, pero vuelve a enviar todas las imágenes. Reducir las imágenes o descartar el historial inicial obliga a procesar de nuevo casi toda la conversación. Con las referencias del complemento, solo se vuelve a procesar el resto del turno anterior." width="100%">
</p>

- **La referencia se escribe una sola vez.** La imagen se sustituye por su referencia en el turno siguiente al que apareció, y a partir de ahí es el mismo texto en todas las solicitudes.
- **Recuperar una imagen no cambia nada de lo anterior.** La original se añade al final del turno actual y su referencia se queda donde estaba, así que los turnos anteriores se siguen leyendo de la caché.
- **El modelo recupera la original.** No es una copia reducida ni un resumen.

<details>
<summary>Cómo se recupera una imagen y lo que cuesta</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="Cuando el modelo recupera IMG-001, la original se añade al final del turno actual y la referencia del turno 1 se queda como estaba, así que todos los turnos anteriores se leen de la caché. En el turno siguiente, la copia recuperada pasa a ser una nota de una línea y solo se vuelve a procesar lo que venía después." width="100%">
</p>

No es gratis. Después de un turno con imágenes, el resto de ese turno se vuelve a procesar una vez, y el modelo escribe una línea breve por cada imagen nueva. Si cambias una imagen antigua en el panel (la desmarcas, la vuelves a marcar o marcas **Send every turn**), la conversación cambia en ese punto y lo que viene después se vuelve a procesar una vez.

La compactación del propio agente, y el borrado de resultados antiguos de herramientas desde la API (por ejemplo, context editing de Anthropic), eliminan contenido del principio, así que lo que sigue se vuelve a procesar: es la tercera fila de la primera figura.

</details>

## Resultados

En la [comparativa de sesiones largas reales de Codex](eval/codex-long-sessions.md), Codex sin CAM necesitó 21 solicitudes y 8 min 13 s en una revisión de vídeo, frente a 5 solicitudes y 1 min 45 s con CAM (−75,6 % de tokens de entrada). En otra sesión ramificada de gran tamaño, Codex nativo falló 5 veces durante la compactación automática sin dar respuesta final, mientras que CAM terminó en ~126 s y recuperó el original y dos vistas previas byte a byte. En 3.773 respuestas medidas de ambos proyectos, la tasa ponderada de aciertos de caché fue del 97,71 %. Consulta el [índice de evaluaciones](eval/README.md) para ver detalles y límites.

<a name="faq"></a>

## Preguntas frecuentes

<details>
<summary>¿Por qué los agentes de IA se vuelven lentos o fallan con «request too large» (413) en chats con muchas imágenes?</summary>

Los agentes vuelven a enviar todas las imágenes anteriores con cada mensaje nuevo, así que el tamaño de las solicitudes y el gasto de tokens crecen rápido y las conversaciones largas pueden topar con límites de tamaño (como `413 Payload Too Large`) o dejar de enviarse.

</details>

<details>
<summary>¿Cómo quito imágenes antiguas del contexto sin romper la caché de prompts?</summary>

Context Attachment Manager sustituye cada imagen de turnos anteriores por una referencia fija de una línea con ID una sola vez y nunca la vuelve a cambiar. Cuando el modelo recupera la original con `cam_view_image`, esta se añade al final del turno actual, así que los turnos anteriores se siguen leyendo de la caché de prompts. Después de un turno con imágenes, solo el resto de ese turno se vuelve a procesar una vez.

</details>

<details>
<summary>¿En qué se diferencia de la compactación, descartar el historial o redimensionar imágenes?</summary>

La compactación y el descarte del historial antiguo eliminan el principio de la conversación, y redimensionar o comprimir imágenes lo modifica. En ambos casos se pierde casi toda la caché de prompts y la conversación se vuelve a procesar, dejando al modelo solo un resumen o una copia de menor resolución. Con Context Attachment Manager los turnos anteriores siguen en caché, solo se vuelve a procesar el resto del turno anterior y el modelo recupera la imagen original en resolución completa por su ID.

</details>

<details>
<summary>¿El modelo sigue distinguiendo las imágenes anteriores después de compactar?</summary>

Sí. Cada imagen tiene un identificador, como `IMG-001`, y el modelo anota una línea sobre cada una: su categoría, un nombre y los personajes que aparecen. Esas notas siguen en las referencias después de compactar, y el modelo recupera la original por su identificador cuando necesita volver a verla.

</details>

<details>
<summary>¿Sirve para las muchas capturas de pantalla de computer use y browser use?</summary>

Sí. Cuando las herramientas de uso del ordenador o del navegador devuelven decenas de capturas en un mismo turno, las más antiguas pasan a ser referencias por tandas y las más recientes se envían tal cual, evitando que el contexto y los tokens se disparen. El modelo puede anotar en una sola línea una serie de capturas parecidas y recuperar cualquier captura exacta por su identificador.

</details>

<details>
<summary>¿Reduce el consumo de tokens con PDF y maneja PDF grandes?</summary>

En Claude Code, sí. Normalmente, cada PDF que Claude Code lee se vuelve a enviar entero con cada mensaje siguiente, lo que dispara rápidamente el consumo de tokens. Con **Auto-select** activado, un PDF de un turno anterior se envía como una referencia breve con un ID como `PDF-001`, y el modelo recupera solo las páginas concretas que necesita por ID y número de página. Funciona con PDF de texto y con escaneos. Codex nunca envía los archivos PDF al modelo; las páginas que allí se convierten en imágenes se gestionan como cualquier otra imagen.

</details>

<details>
<summary>¿Mis imágenes se borran o se envían a otro sitio?</summary>

CAM mantiene intactos los originales y el historial en tu equipo. Si retomas la revisión con otro agente, la [transferencia automática de PNG](INSTALL.md#visual-handoff) puede enviar tus comentarios y las imágenes solicitadas a otro proveedor de modelos. Puedes desactivar la búsqueda automática de actualizaciones en GitHub desde el panel.

</details>

<details>
<summary>¿Con qué agentes de IA funciona y un solo proxy compartido sirve para varias sesiones?</summary>

Codex, Claude Code, WorkBuddy, Gemini CLI, DeepSeek Harness y Hermes Agent están probados en uso real (OpenCode, pi, Qwen Code, Cline, Kilo Code, goose y Cherry Studio también tienen adaptadores que aún no hemos probado). [Google Antigravity App](INSTALL.md#google-antigravity-app) admite la selección automática de imágenes con tu cuenta de Google, sin clave de API. Los agentes con proxy comparten un único motor local y servidor MCP (`cam_view_image`) entre sesiones simultáneas, con ID de imagen vinculados a cada sesión para que nunca se mezclen imágenes; DeepSeek Harness y Hermes Agent funcionan como complementos nativos en el propio proceso. Es gratuito y de código abierto, con licencia MIT.

</details>

<details>
<summary>¿Cómo se instala? ¿Hace falta usar la terminal?</summary>

No. Envía a tu agente el mensaje de [Empieza en tres pasos](#install): identificará su plataforma y hará la instalación por sí mismo, y tú solo tendrás que reiniciar el agente (en Claude Desktop, inicia una nueva sesión de Code). En Codex también puedes instalarlo desde la página de complementos con unos pocos clics. Si prefieres hacerlo a mano, basta un comando en Codex y dos comandos `claude` en Claude Desktop; consulta [INSTALL.md](INSTALL.md) (en inglés).

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Historial de cambios</a> · <a href="CONTRIBUTING.md">Cómo contribuir</a> · <a href="LICENSE">Licencia MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <b>Español</b> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
