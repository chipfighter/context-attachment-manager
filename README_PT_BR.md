<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>Qual versão escolhemos? O que falta ajustar?</b><br>
  O CAM gerencia o contexto multimodal dos agentes de IA.
</p>

<p align="center">
  <b><a href="#install">Instalar</a></b> &nbsp;·&nbsp; <a href="#review">Exemplo</a> &nbsp;·&nbsp; <a href="#platforms">Plataformas</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — Imagens, áudio, vídeo, PDF e registros de ferramentas.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; Português (Brasil) &nbsp;·&nbsp; <a href="#languages">18 idiomas</a></sub></p>

<a name="install"></a>

## Comece em três passos

**1. Instale.** Envie a mensagem abaixo ao seu agente. Ele identifica a plataforma em que está rodando e faz a instalação correspondente.

> **Antes de instalar**　O proxy local pode ler o corpo das solicitações e os cabeçalhos de autenticação. O uso dos modelos é cobrado normalmente. A [transferência automática de PNGs](INSTALL.md#visual-handoff), ativada por padrão, pode enviar a outro provedor de modelos descrições breves, sua escolha de versão, trechos literais dos seus comentários e, quando solicitadas, as imagens originais.

```text
Instale o Context Attachment Manager seguindo estas instruções:
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

Depois da instalação, reinicie o agente. No Claude Desktop, inicie uma nova sessão do Code. Para instalar manualmente, veja as [instruções de instalação, atualização e desinstalação](INSTALL.md) (em inglês). A partir daí, no Codex e no Claude Code ele se atualiza sozinho: as versões novas são instaladas em segundo plano e passam a valer na próxima vez que o agente iniciar.

**2. Trabalhe como sempre.** O plugin vem ativado por padrão. As imagens de turnos anteriores são enviadas como referências de uma linha; as imagens novas e as referências que você fixar são enviadas normalmente. Uma referência fica assim:

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. O modelo busca pelo ID.** Quando precisa rever uma imagem anterior, o modelo recupera a original pelo ID, mesmo depois da compactação. Nada é apagado, e suas imagens e o histórico da conversa ficam no seu computador.

<details>
<summary>Veja como recuperar uma imagem original</summary>

Para reduzir o reenvio das imagens originais, o CAM substitui capturas de tela, quadros-chave e esboços de mensagens anteriores por IDs curtos. Mesmo após a compactação do contexto, o Codex e o Claude Code podem recuperar os originais de que precisam.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="Animação em loop em três partes. Primeira: cada mensagem reenvia todas as imagens anteriores; 24 quadros-chave se acumulam e a solicitação cresce até 15,6 MB e fica vermelha. Segunda: com o plugin, as imagens anteriores viram referências de uma linha com ID, como “IMG-004 Street”; só o design de personagem fixado continua sendo enviado e a solicitação cai para 1,3 MB. Terceira: o modelo busca IMG-007 pelo ID; a original é adicionada ao final do turno atual, a referência fica onde estava e tudo o que vem antes é lido do cache." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [Retomar a revisão de um design em outra conversa](docs/projects.md#review)

Você enviou três opções em PNG para a página de revisão, escolheu a segunda e pediu para aumentar o título e deixar o botão verde. Já aprovou o novo título. Abra uma nova conversa principal e pergunte “Which version of the review page did we choose? What's left to change?” O CAM recupera automaticamente a versão escolhida e os ajustes pendentes. Na segunda versão, ainda falta deixar o botão verde.

Use o mesmo computador, a mesma pasta do projeto, a mesma conta e o mesmo perfil no Codex, no Claude Code ou no Gemini (Antigravity App). **Auto-select** e `handoff` vêm ativados. O CAM reconhece alguns pedidos em inglês e chinês.

Para [compartilhar a escolha e os comentários entre aplicativos](docs/projects.md#share-review), quem administra o projeto precisa autorizar cada identidade separadamente, inclusive os agentes Node.js que integram o [SDK do CAM](sdk/README.md#follow-a-design-review). A [biblioteca do projeto](docs/projects.md#library) guarda versões de imagens, áudio, vídeos, PDFs e arquivos de log. Alguns clientes só disponibilizam o áudio como anexo.

A [transferência automática de PNGs](INSTALL.md#visual-handoff) vem ativada mesmo sem a biblioteca entre o Codex e o Claude Code ou entre o Codex e o Antigravity. Sua escolha e as imagens podem chegar a outro provedor de modelos.

<a name="platforms"></a>

## Agentes compatíveis

Testamos o Codex e o Claude Code; o painel está disponível no Codex e no Claude Desktop. WorkBuddy, Gemini CLI, DeepSeek Harness e Hermes Agent também foram testados na prática com seleção automática. O [Google Antigravity App](INSTALL.md#google-antigravity-app) permite selecionar imagens automaticamente no Windows, macOS e Linux com sua conta do Google, sem chave de API. Os demais agentes da tabela são compatíveis por meio de adaptadores desenvolvidos com base no código e na documentação de cada um, ainda não testados nos próprios agentes. Se você usa algum deles, [conte como foi](https://github.com/chipfighter/context-attachment-manager/issues), tanto se deu certo quanto se encontrou algum problema.

O **Codex** pode [ouvir de novo um áudio da conversa](INSTALL.md#conversation-audio). Com autorizações separadas para cada formato, o Codex pode [ouvir arquivos WAV do projeto](INSTALL.md#project-wav-files) e você pode [comparar versões de um vídeo MP4](INSTALL.md#local-mp4-versions) no painel local. O **Claude Code** pode consultar páginas específicas de um PDF que já leu.

No **Antigravity App**, o Gemini mantém o acesso aos arquivos MP3 e MP4 locais abertos com `read_file` durante todo o turno. Se você fizer outra pergunta, o CAM pode substituir os arquivos compatíveis pelos caminhos originais. Assim, o Gemini pode reabrir só o arquivo de que precisar. Não mova nem renomeie os originais. Os arquivos de áudio e vídeo enviados diretamente permanecem inalterados.

| Agente | O que é | Compatibilidade |
|---|---|---|
| [Codex](https://github.com/openai/codex) | Agente de programação da OpenAI para desktop e terminal | Seleção automática e painel, testados |
| [Claude Code](https://github.com/anthropics/claude-code) | Agente de programação da Anthropic para desktop e terminal | Seleção automática e painel (desktop), testados |
| [WorkBuddy](https://www.workbuddy.cn) | Assistente de trabalho com IA da Tencent para desktop, com CodeBuddy integrado | Seleção automática, testada |
| [Google Antigravity App](https://antigravity.google/) | Agente de desktop do Google com login pela conta Google | [Seleção automática de imagens e leitura de MP4 e MP3 sob demanda](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Agente de código aberto do Google para terminal | Seleção automática, testada |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | Ambiente de agentes da DeepSeek em que tudo funciona por plugins | Seleção automática (plugin do dsh), testada |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Agente de código aberto da Nous Research para terminal, desktop e gateways | Seleção automática (plugin do Hermes), testada |
| [OpenCode](https://github.com/anomalyco/opencode) | Agente de programação de código aberto para terminal, compatível com qualquer provedor de modelos | Seleção automática, ainda não testada |
| [pi](https://github.com/earendil-works/pi) | Agente de programação minimalista e extensível para terminal | Seleção automática (extensão do pi), ainda não testada |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Agente de código aberto do Qwen para terminal | Seleção automática, ainda não testada |
| [Cline](https://github.com/cline/cline) | Agente de programação de código aberto para VS Code, JetBrains e terminal | Seleção automática, ainda não testada |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | Agente de programação de código aberto para VS Code, JetBrains e terminal | Seleção automática, ainda não testada |
| [goose](https://github.com/aaif-goose/goose) | Agente de código aberto para desktop e terminal, extensível com MCP | Seleção automática, ainda não testada |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | Cliente de chat de código aberto para desktop, compatível com vários modelos | Seleção automática, ainda não testada |

Para configurar esses agentes, consulte [INSTALL.md](INSTALL.md#other-agents). Para conectar outro agente, consulte [ADAPTERS.md](ADAPTERS.md). Os dois guias estão em inglês.

## O painel: navegue por personagem e lugar

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="O painel. À esquerda, a visão por lugares, com seis cartões como Street, Railing e Courtyard. À direita, a personagem Qinghe aberta: primeiro o design dela e depois as cenas na rua. Embaixo, a próxima solicitação tem 1,3 MB em vez de 15,6 MB, 91% menor." width="100%">
  </picture>
</p>

O plugin funciona com o painel fechado; abra-o quando quiser decidir você mesmo:

- **Navegue por personagem e lugar.** As imagens são organizadas em personagens, lugares, telas e documentos, com um cartão por nome. Ao abrir um personagem, você vê primeiro os designs e depois as cenas em que ele aparece, lugar por lugar.
- **Encontre uma imagem** por um detalhe ou comentário de que você se lembra, como “noite chuvosa” ou “melhor rosto”.
- **Mantenha uma imagem de referência à mão.** Abra a imagem e marque **Send every turn** (Enviar a cada turno).
- **Escolha as imagens manualmente.** Desative **Auto-select** (Seleção automática) e escolha quais imagens vão junto com a próxima mensagem.

No **Codex**, abra **Context Assets** no painel lateral da tarefa. Na **aba Code do Claude Desktop**, o painel abre automaticamente quando há imagens. Digite `/cam` para reabri-lo.

## Como funciona: preservar o cache

Os serviços de modelos guardam em cache o início da conversa. Quando uma solicitação começa exatamente igual à anterior, essa parte é lida do cache, o que é mais rápido e bem mais barato. Se algo muda no início da conversa, tudo o que vem depois da mudança é processado de novo. O plugin faz sua mudança o mais tarde possível na conversa:

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="Quatro formas de lidar com uma conversa longa com imagens, desenhadas como a próxima solicitação. Enviar tudo preserva o cache, mas reenvia todas as imagens. Reduzir as imagens ou descartar o histórico inicial faz quase toda a conversa ser processada de novo. Com as referências do plugin, só o restante do turno anterior é processado de novo." width="100%">
</p>

- **A referência é escrita uma única vez.** A imagem é trocada pela referência no turno seguinte àquele em que apareceu e, daí em diante, é o mesmo texto em todas as solicitações.
- **Buscar uma imagem não muda nada do que veio antes.** A original é adicionada ao final do turno atual e a referência fica onde estava, então os turnos anteriores continuam sendo lidos do cache.
- **O modelo recebe a original.** Não é uma cópia reduzida nem um resumo.

<details>
<summary>Como uma imagem é buscada, e o que isso custa</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="Quando o modelo busca IMG-001, a original é adicionada ao final do turno atual e a referência do turno 1 fica como estava, então todos os turnos anteriores são lidos do cache. No turno seguinte, a cópia buscada vira uma nota de uma linha, e só o que vinha depois dela é processado de novo." width="100%">
</p>

Isso tem um custo. Depois de um turno com imagens, o restante desse turno é processado de novo uma vez, e o modelo escreve uma linha curta para cada imagem nova. Se você alterar uma imagem antiga no painel (desmarcar, marcar de novo ou marcar **Send every turn**), a conversa muda naquele ponto e o que vem depois é processado de novo uma vez.

A compactação do próprio agente, e a remoção de resultados antigos de ferramentas pela API (por exemplo, o context editing da Anthropic), removem o conteúdo do início, então o que vem depois é processado de novo: é a terceira linha da primeira figura.

</details>

## Resultados

Na [comparação de longas sessões multimodais reais do Codex](eval/codex-long-sessions.md), o Codex padrão levou 21 requisições e 8 min 13 s em uma revisão de vídeo, enquanto com o CAM foram 5 requisições e 1 min 45 s (−75,6% de tokens de entrada). Em outra grande sessão bifurcada, a compactação automática do Codex padrão falhou 5 vezes sem resposta final, enquanto o CAM concluiu em ~126 s recuperando o original e duas prévias byte a byte. Ao longo de 3.773 respostas medidas nos dois projetos, a taxa ponderada de acerto de cache foi de 97,71%. Veja os detalhes e limites no [índice de avaliações](eval/README.md).

<a name="faq"></a>

## Perguntas frequentes

<details>
<summary>Por que agentes de IA ficam lentos ou falham com "request too large" (413) em chats com muitas imagens?</summary>

Os agentes reenviam todas as imagens anteriores a cada nova mensagem, fazendo o tamanho das solicitações e o custo de tokens crescerem depressa até esbarrar em limites de tamanho (como `413 Payload Too Large`) ou falhar no envio.

</details>

<details>
<summary>Como remover imagens antigas do contexto sem quebrar o cache de prompts?</summary>

O Context Attachment Manager substitui cada imagem de turnos anteriores por uma referência fixa de uma linha com ID uma única vez e nunca mais a altera. Quando o modelo recupera a original via `cam_view_image`, ela é adicionada ao final do turno atual, então os turnos anteriores continuam sendo lidos do cache de prompts. Depois de um turno com imagens, apenas o restante desse turno é processado de novo uma vez.

</details>

<details>
<summary>Qual é a diferença em relação à compactação, descarte de histórico ou redimensionamento de imagens?</summary>

A compactação e o descarte do histórico antigo removem o início da conversa, e redimensionar ou comprimir imagens altera esse início. Nos dois casos, quase toda a conversa perde o cache de prompts e é processada de novo, deixando o modelo apenas com um resumo ou uma cópia de menor resolução. Com o Context Attachment Manager, os turnos anteriores permanecem em cache, só o restante do turno anterior é processado de novo e o modelo recupera a imagem original em resolução completa pelo ID.

</details>

<details>
<summary>Depois da compactação, o modelo ainda distingue as imagens anteriores?</summary>

Sim. Cada imagem tem um ID, como `IMG-001`, e o modelo anota uma linha sobre cada uma: a categoria, um nome e os personagens que aparecem. Essas anotações continuam nas referências depois da compactação, e o modelo recupera a original pelo ID quando precisa revê-la.

</details>

<details>
<summary>Funciona com as muitas capturas de tela de computer use e browser use?</summary>

Sim. Quando ferramentas de uso do computador ou do navegador devolvem dezenas de capturas em um mesmo turno, as mais antigas viram referências em lotes enquanto as mais recentes seguem completas, evitando o crescimento rápido do contexto e dos tokens. O modelo pode anotar em uma só linha uma sequência de capturas parecidas e recuperar qualquer captura exata pelo ID.

</details>

<details>
<summary>Reduz o consumo de tokens de PDFs e lida com PDFs grandes?</summary>

No Claude Code, sim. Normalmente, todo PDF lido pelo Claude Code é reenviado por inteiro a cada mensagem seguinte, elevando rapidamente o gasto de tokens. Com **Auto-select** ligado, um PDF de um turno anterior vai como uma referência curta com um ID como `PDF-001`, e o modelo busca apenas as páginas específicas de que precisa, pelo ID e número da página. Funciona com PDFs de texto e digitalizações. O Codex nunca envia os arquivos PDF ao modelo; as páginas convertidas em imagens ali são gerenciadas como qualquer outra imagem.

</details>

<details>
<summary>Minhas imagens são apagadas ou enviadas para outro lugar?</summary>

O CAM mantém as imagens originais e o histórico intactos no seu computador. Se você retomar a revisão com outro agente, a [transferência automática de PNGs](INSTALL.md#visual-handoff) pode enviar seus comentários e as imagens solicitadas a outro provedor de modelos. Você pode desativar a verificação automática de atualizações no GitHub pelo painel.

</details>

<details>
<summary>Com quais agentes de IA ele funciona, e um único proxy compartilhado atende várias sessões?</summary>

Codex, Claude Code, WorkBuddy, Gemini CLI, DeepSeek Harness e Hermes Agent foram testados na prática (OpenCode, pi, Qwen Code, Cline, Kilo Code, goose e Cherry Studio também têm adaptadores que ainda não testamos). O [Google Antigravity App](INSTALL.md#google-antigravity-app) permite selecionar imagens automaticamente com sua conta do Google, sem chave de API. Os agentes com proxy compartilham um único motor local e servidor MCP (`cam_view_image`) entre sessões simultâneas, com IDs de imagem vinculados à sessão para nunca misturar imagens entre elas; DeepSeek Harness e Hermes Agent rodam como plugins nativos no próprio processo. O plugin é gratuito e de código aberto, sob a licença MIT.

</details>

<details>
<summary>Como instalar? Preciso usar o terminal?</summary>

Não. Envie ao seu agente a mensagem de [Comece em três passos](#install): ele identifica a plataforma em que está rodando e faz a instalação sozinho, e você só precisa reiniciar o agente depois (no Claude Desktop, inicie uma nova sessão do Code). No Codex, também dá para instalar pela página de plugins com alguns cliques. Se preferir fazer manualmente, é um comando no Codex e dois comandos `claude` no Claude Desktop; veja o [INSTALL.md](INSTALL.md) (em inglês).

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">Histórico de alterações</a> · <a href="CONTRIBUTING.md">Como contribuir</a> · <a href="LICENSE">Licença MIT</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_KO.md">한국어</a> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <b>Português&nbsp;(Brasil)</b> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
