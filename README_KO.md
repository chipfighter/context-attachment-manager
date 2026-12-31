<h1 align="center"><img src="plugin/assets/logo.png" width="34" height="34" align="absmiddle" alt=""> Context Attachment Manager (CAM)</h1>

<p align="center">
  <b>어떤 시안을 골랐죠? 아직 고칠 곳은 어디인가요?</b><br>
  대화를 수십 번 주고받아도 AI 에이전트가 그때 그 이미지를 다시 찾을 수 있습니다.
</p>

<p align="center">
  <b><a href="#install">설치</a></b> &nbsp;·&nbsp; <a href="#review">디자인 검토</a> &nbsp;·&nbsp; <a href="#platforms">지원 환경</a> &nbsp;·&nbsp; <a href="#faq">FAQ</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/project-media.svg#still">
    <img src="docs/images/project-media.svg" width="100%" alt="Claude Code · Codex · Gemini (Antigravity) · Your Agent (SDK) — 이미지, 오디오, 비디오, PDF, 도구 로그.">
  </picture>
</p>

<p align="center"><sub><a href="README.md">English</a> &nbsp;·&nbsp; 한국어 &nbsp;·&nbsp; <a href="#languages">전체 18개 언어</a></sub></p>

<a name="install"></a>

## 세 단계로 시작하기

**1. 설치하기.** 아래 문장을 에이전트에게 보내세요. 에이전트가 실행 중인 플랫폼을 확인해 그에 맞게 설치합니다.

> **설치 전 확인 사항**　로컬 프록시는 요청 본문과 인증 헤더를 읽을 수 있습니다. 모델 이용 요금은 평소와 같이 부과됩니다. 기본으로 켜져 있는 [PNG 자동 전달](INSTALL.md#visual-handoff) 기능을 통해 이미지 설명, 시안 선택 결과, 피드백 원문 일부, 모델이 요청한 원본 이미지가 다른 모델 제공업체로 전송될 수 있습니다.

```text
이 안내에 따라 CAM을 설치해 줘.
https://github.com/chipfighter/context-attachment-manager/blob/main/INSTALL.md
```

설치가 끝나면 에이전트를 다시 시작하세요. Claude Desktop에서는 새 Code 세션을 시작하면 됩니다. 직접 설치하려면 [설치, 업데이트 및 제거 안내](INSTALL.md)(영어)를 참고하세요. 그 뒤로 Codex와 Claude Code에서는 스스로 업데이트됩니다. 새 버전은 백그라운드에서 설치되고 다음 실행부터 적용됩니다.

**2. 평소처럼 작업하기.** 플러그인은 기본으로 켜져 있습니다. 이전 턴의 이미지는 한 줄짜리 텍스트로 바뀌어 전송되고, 새 이미지와 고정한 참고 이미지는 그대로 전송됩니다. 이미지를 대신하는 텍스트는 다음과 같습니다.

```text
[Image IMG-004 omitted | shot-1.png | generated image | turn 2 | 505×505]
Features: place: Street | Qinghe | medium shot, umbrella, lanterns
For the original, call cam_view_image with "IMG-004".
```

**3. 모델이 번호로 불러오기.** 모델이 이전 이미지를 다시 봐야 할 때 번호로 원본을 불러옵니다. 대화가 압축된 뒤에도 마찬가지입니다. 아무것도 삭제하지 않으며, 이미지와 대화 기록은 내 컴퓨터에 남습니다.

<details>
<summary>원본 이미지 불러오기 예시</summary>

Context Attachment Manager (CAM)는 AI 에이전트의 멀티모달 컨텍스트를 관리합니다. 이전 스크린샷, 동영상 키프레임, 디자인 시안을 짧은 ID로 바꿔 원본을 반복해서 보내는 횟수를 줄입니다. Codex와 Claude Code는 컨텍스트가 압축된 뒤에도 필요한 원본을 불러올 수 있습니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.gif">
    <img src="docs/images/hero.gif" alt="세 부분으로 된 반복 애니메이션. 첫째, 메시지를 보낼 때마다 이전 이미지를 모두 다시 보내 키프레임 24개가 쌓이고, 요청 크기가 15.6 MB까지 커지며 빨간색으로 바뀝니다. 둘째, 플러그인을 켜면 이전 이미지가 “IMG-004 Street” 같은 한 줄짜리 번호 텍스트로 바뀌고, 고정한 캐릭터 설정화만 그대로 전송되어 요청이 1.3 MB로 줄어듭니다. 셋째, 모델이 번호로 IMG-007을 불러옵니다. 원본은 현재 턴의 끝에 추가되고, 번호 텍스트는 원래 자리에 남으며, 그 위의 내용은 캐시에서 읽습니다." width="100%">
  </picture>
</p>

</details>

<a name="review"></a>

## [새 채팅에서 디자인 검토 이어 가기](docs/projects.md#review)

검토 페이지 PNG 시안 세 장 중 두 번째를 골라 제목을 키우고 버튼을 초록색으로 바꿔 달라고 했습니다. 제목 수정만 확인했다고 알린 뒤 새 기본 대화에서 “Which version of the review page did we choose? What's left to change?”라고 물어보세요. CAM이 선택한 시안과 남은 수정 사항을 자동으로 불러옵니다. 두 번째 시안의 버튼을 초록색으로 바꾸는 일이 남았습니다.

같은 기기에서 같은 프로젝트 폴더를 열고 Codex, Claude Code, Gemini(Antigravity App) 중 한 앱에서 같은 계정과 프로필을 사용하세요. **Auto-select**와 `handoff`는 기본으로 켜져 있습니다. 일부 영어 및 중국어 표현만 인식합니다.

[선택한 시안과 피드백을 다른 앱과 공유](docs/projects.md#share-review)하려면 프로젝트 관리자가 각 앱의 계정과 프로필별로 권한을 부여해야 합니다. 직접 만든 Node.js 에이전트는 [CAM SDK](sdk/README.md#follow-a-design-review)를 연동하고 별도 승인을 받아야 합니다. [프로젝트 라이브러리](docs/projects.md#library)에서 이미지, 오디오, 동영상, PDF, 로그의 버전을 관리할 수 있습니다. 일부 앱은 오디오를 첨부 파일로만 제공합니다.

별도의 [PNG 자동 전달](INSTALL.md#visual-handoff) 기능은 라이브러리가 없어도 기본으로 켜져 있습니다. Codex와 Claude Code 또는 Codex와 Antigravity 사이에서 선택 결과와 이미지가 다른 모델 제공업체로 전송될 수 있습니다.

<a name="platforms"></a>

## 지원 에이전트

Codex와 Claude Code는 실제로 테스트했고, Codex와 Claude Desktop에서는 패널도 사용할 수 있습니다. WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent도 실제 환경에서 자동 선택 동작을 테스트했습니다. [Google Antigravity App](INSTALL.md#google-antigravity-app)은 Windows, macOS, Linux를 지원합니다. Google 계정으로 로그인하면 API 키 없이 이미지를 자동으로 선택할 수 있습니다. 나머지 에이전트는 각 플랫폼의 코드와 문서를 바탕으로 만든 어댑터를 통해 지원하며, 실제 환경에서는 아직 테스트하지 않았습니다. 아래 에이전트 중 하나를 사용 중이라면 잘 작동했는지 여부와 관계없이 [사용 결과를 알려 주세요](https://github.com/chipfighter/context-attachment-manager/issues).

**Codex**는 [대화에 포함된 오디오](INSTALL.md#conversation-audio)를 다시 들을 수 있습니다. 오디오와 동영상에 각각 접근 권한을 부여하면 Codex에 [프로젝트의 WAV 파일](INSTALL.md#project-wav-files)을 들어 보라고 요청하거나 로컬 패널에서 [저장한 MP4 버전](INSTALL.md#local-mp4-versions)을 비교할 수 있습니다. **Claude Code**는 이미 읽은 PDF에서 필요한 페이지만 다시 불러올 수 있습니다.

**Antigravity App**에서 Gemini가 `read_file`로 끝까지 읽은 로컬 MP3와 MP4 파일은 조건에 따라 후속 질문에서 재전송을 생략할 수 있습니다. Gemini가 필요한 파일만 다시 읽을 수 있도록 원본은 같은 경로에 두세요. 직접 업로드한 오디오와 동영상은 기존과 동일하게 처리됩니다.

| 에이전트 | 소개 | 지원 범위 |
|---|---|---|
| [Codex](https://github.com/openai/codex) | OpenAI의 데스크톱 및 명령줄 코딩 에이전트 | 자동 선택 및 패널, 테스트 완료 |
| [Claude Code](https://github.com/anthropics/claude-code) | Anthropic의 데스크톱 및 명령줄 코딩 에이전트 | 자동 선택 및 패널(데스크톱), 테스트 완료 |
| [WorkBuddy](https://www.workbuddy.cn) | CodeBuddy를 내장한 Tencent의 데스크톱 AI 업무 도우미 | 자동 선택, 테스트 완료 |
| [Google Antigravity App](https://antigravity.google/) | Google 계정으로 로그인하는 데스크톱 에이전트 | [이미지 자동 선택 및 필요할 때 MP4·MP3 다시 읽기](INSTALL.md#google-antigravity-app) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google의 오픈소스 터미널 에이전트 | 자동 선택, 테스트 완료 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | 모든 구성 요소가 플러그인인 DeepSeek의 에이전트 프레임워크 | 자동 선택(dsh 플러그인), 테스트 완료 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Nous Research의 터미널·데스크톱·게이트웨이용 오픈소스 에이전트 | 자동 선택(Hermes 플러그인), 테스트 완료 |
| [OpenCode](https://github.com/anomalyco/opencode) | 다양한 모델 제공업체를 연결할 수 있는 오픈소스 터미널 코딩 에이전트 | 자동 선택, 아직 테스트하지 않음 |
| [pi](https://github.com/earendil-works/pi) | 간결하고 확장 가능한 터미널 코딩 에이전트 | 자동 선택(pi 확장), 아직 테스트하지 않음 |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | Qwen의 오픈소스 터미널 에이전트 | 자동 선택, 아직 테스트하지 않음 |
| [Cline](https://github.com/cline/cline) | VS Code, JetBrains, 터미널에서 사용할 수 있는 오픈소스 코딩 에이전트 | 자동 선택, 아직 테스트하지 않음 |
| [Kilo Code](https://github.com/Kilo-Org/kilocode) | VS Code, JetBrains, 터미널에서 사용할 수 있는 오픈소스 코딩 에이전트 | 자동 선택, 아직 테스트하지 않음 |
| [goose](https://github.com/aaif-goose/goose) | MCP로 확장할 수 있는 오픈소스 데스크톱 및 터미널 에이전트 | 자동 선택, 아직 테스트하지 않음 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | 여러 모델을 사용할 수 있는 오픈소스 데스크톱 채팅 앱 | 자동 선택, 아직 테스트하지 않음 |

위 에이전트의 설치 방법은 [INSTALL.md](INSTALL.md#other-agents)(영어)에 있습니다. 다른 에이전트를 연결하려면 [어댑터 안내](ADAPTERS.md)(영어)를 참고하세요.

## 패널: 캐릭터와 장소별로 보기

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="패널입니다. 왼쪽은 장소별 보기로 Street, Railing, Courtyard 등 장소 카드 6개가 있습니다. 오른쪽은 캐릭터 Qinghe를 연 화면으로, 설정화가 맨 앞에 있고 그 아래에 거리에서 찍은 컷이 있습니다. 아래쪽에는 다음 요청이 15.6 MB가 아니라 1.3 MB로 91% 작다고 표시됩니다." width="100%">
  </picture>
</p>

패널을 열지 않아도 플러그인은 작동합니다. 직접 관리하고 싶을 때 여세요.

- **캐릭터와 장소별로 보기** — 이미지가 캐릭터, 장소, 화면, 문서로 나뉘고 이름마다 카드가 하나씩 만들어집니다. 캐릭터를 열면 설정화가 맨 앞에, 그 뒤에 등장 컷이 장소별로 정리되어 있습니다.
- **기억나는 단서로 이미지 찾기** — “비 오는 밤”이나 “얼굴이 가장 잘 나온 컷”처럼 기억나는 특징이나 의견으로 검색하세요.
- **중요한 참고 이미지 고정하기** — 이미지를 열고 **Send every turn**(매번 보내기)을 선택하세요.
- **보낼 이미지 직접 선택하기** — **Auto-select**(자동 선택)를 끈 다음, 다음 메시지에 포함할 이미지를 고르세요.

**Codex**에서는 작업의 사이드 패널에서 **Context Assets**를 엽니다. **Claude Desktop의 Code 탭**에서는 이미지가 있으면 패널이 자동으로 열립니다. 다시 열려면 `/cam`을 입력하세요.

## 작동 원리: 캐시를 최대한 유지하기

모델 서비스는 대화의 앞부분을 캐시합니다. 요청의 앞부분이 직전 요청과 완전히 같으면 그 부분은 캐시에서 읽어 오므로 더 빠르고 비용도 훨씬 적게 듭니다. 대화 앞쪽의 내용이 바뀌면 바뀐 지점부터 뒤는 모두 다시 처리해야 합니다. 이 플러그인은 바꾸는 위치를 최대한 뒤쪽에 둡니다.

<p align="center">
  <img src="docs/images/cache-compare.svg" alt="이미지가 많은 긴 대화를 다루는 네 가지 방법을 다음 요청으로 그린 그림. 전부 보내면 캐시는 유지되지만 모든 이미지를 매번 다시 보냅니다. 이미지를 줄이거나 앞쪽 기록을 버리면 대화의 거의 전부를 다시 처리합니다. 이 플러그인의 대체 텍스트를 쓰면 직전 턴의 나머지 부분만 다시 처리합니다." width="100%">
</p>

- **대체 텍스트는 한 번만 작성** — 이미지는 등장한 다음 턴에 짧은 텍스트로 바뀌고, 그 뒤로는 요청마다 같은 텍스트가 그대로 전송됩니다.
- **불러와도 앞부분은 그대로** — 원본은 현재 턴의 끝에 추가되고 대체 텍스트는 원래 자리에 남으므로, 그 이전의 턴은 계속 캐시에서 읽습니다.
- **돌아오는 것은 원본** — 축소한 사본이나 요약이 아닙니다.

<details>
<summary>불러오는 과정과 비용</summary>

<p align="center">
  <img src="docs/images/cache-fetch.svg" alt="모델이 IMG-001을 불러오면 원본은 현재 턴의 끝에 추가되고 1턴의 대체 텍스트는 그대로 남아, 이전 턴은 모두 캐시에서 읽습니다. 다음 턴에는 불러온 사본이 한 줄 설명으로 바뀌고, 그 뒤의 내용만 다시 처리합니다." width="100%">
</p>

비용이 전혀 없는 것은 아닙니다. 이미지가 있던 턴이 끝나면 그 턴의 나머지 부분을 한 번 다시 처리하고, 모델은 새 이미지마다 짧은 한 줄을 씁니다. 패널에서 예전 이미지의 설정(선택 해제, 다시 선택, **Send every turn**)을 바꾸면 대화가 그 이미지 위치에서 달라지므로 그 뒤를 한 번 다시 처리합니다.

에이전트 자체의 압축이나 API 쪽에서 오래된 도구 결과를 지우는 기능(예: Anthropic의 context editing)은 앞쪽 내용을 없애므로 그 뒤는 다시 처리됩니다. 첫 번째 그림의 세 번째 줄이 여기에 해당합니다.

</details>

## 테스트 결과

[실제 장시간 멀티모달 Codex 세션 비교](eval/codex-long-sessions.md)에서 영상 리뷰 이어가기 작업은 기본 Codex가 21회 요청·8분 13초 걸린 반면, CAM 사용 시 5회 요청·1분 45초로 끝났고 총 입력 토큰이 75.6% 줄었습니다. 또 다른 대형 분기 세션에서는 기본 Codex가 자동 압축 중 5회 중단되어 최종 답변을 내지 못했지만, CAM은 약 126초 만에 완료하며 원본과 미리보기 2장을 바이트 단위로 정확히 복원했습니다. 두 실제 프로젝트의 총 3,773개 측정 응답에서 가중 캐시 적중률은 97.71%였습니다. 자세한 내용과 한계는 [평가 색인](eval/README.md)을 참고하세요.

<a name="faq"></a>

## 자주 묻는 질문

<details>
<summary>AI 에이전트에서 이미지가 많은 대화가 느려지거나 "request too large" (413) 오류가 나는 이유는 무엇인가요?</summary>

에이전트는 새 메시지를 보낼 때마다 이전 이미지를 모두 다시 전송하기 때문에 요청 크기와 토큰 비용이 빠르게 커지고, 결국 요청 크기 제한(`413 Payload Too Large` 등)에 걸려 전송이 실패할 수 있습니다.

</details>

<details>
<summary>프롬프트 캐시를 깨뜨리지 않고 컨텍스트에서 이전 이미지를 줄이는 방법은 무엇인가요?</summary>

Context Attachment Manager는 이전 턴의 이미지를 한 번만 고정된 한 줄짜리 ID 플레이스홀더로 바꾸고 이후에는 수정하지 않습니다. 모델이 `cam_view_image`로 원본을 다시 불러올 때는 현재 턴의 끝에 추가되므로, 그 이전 턴은 계속 프롬프트 캐시에서 읽습니다. 이미지가 있던 턴이 끝나면 그 턴의 나머지 부분만 한 번 다시 처리합니다.

</details>

<details>
<summary>대화 압축, 기록 잘라내기, 이미지 축소와는 무엇이 다른가요?</summary>

대화 압축이나 초기 기록 삭제는 대화의 앞쪽 내용을 없애고, 이미지 축소·압축은 앞쪽 내용을 바꿉니다. 어느 쪽이든 프롬프트 캐시가 거의 깨져 전체 대화를 다시 처리해야 하고, 모델에게는 요약이나 저해상도 사본만 남습니다. Context Attachment Manager에서는 이전 턴의 캐시가 유지되며 직전 턴의 나머지 부분만 다시 처리하고, 모델은 ID로 원본 해상도 이미지를 불러옵니다.

</details>

<details>
<summary>대화가 압축된 뒤에도 모델이 이전 이미지를 구분할 수 있나요?</summary>

네. 이미지마다 `IMG-001` 같은 번호가 붙고, 모델은 이미지마다 특징(종류, 이름, 화면 속 캐릭터)을 한 줄로 기록합니다. 이 내용은 이미지를 대신하는 텍스트에 들어 있어 압축된 뒤에도 남습니다. 다시 봐야 할 때는 번호로 원본을 불러옵니다.

</details>

<details>
<summary>Computer use나 browser use에서 나오는 많은 스크린샷도 관리할 수 있나요?</summary>

네. 컴퓨터 조작(computer use)이나 브라우저 조작(browser use) 도구가 한 턴에 수십 장의 스크린샷을 반환하더라도, 오래된 것부터 묶어서 플레이스홀더로 바꾸고 최신 몇 장만 그대로 보내 컨텍스트와 토큰 급증을 막습니다. 모델은 비슷한 스크린샷 여러 장을 한 줄로 기록할 수 있고, 필요한 스크린샷을 ID로 정확히 다시 불러올 수 있습니다.

</details>

<details>
<summary>PDF 토큰 사용량을 줄이고 큰 PDF도 관리할 수 있나요?</summary>

Claude Code에서는 됩니다. 기본적으로 Claude Code가 읽은 PDF는 다음 메시지를 보낼 때마다 파일 전체가 다시 전송되어 토큰 사용량이 빠르게 늘어납니다. **Auto-select**가 켜져 있으면 이전 턴에서 읽은 PDF는 `PDF-001` 같은 ID가 붙은 짧은 플레이스홀더로 바뀌고, 모델은 필요할 때 ID와 페이지 번호로 꼭 필요한 페이지만 가져옵니다. 텍스트 PDF와 스캔본 모두 됩니다. Codex는 PDF 파일 자체를 모델에 보내지 않으며, 그곳에서 이미지로 바뀐 페이지는 다른 이미지처럼 관리됩니다.

</details>

<details>
<summary>이미지가 삭제되거나 다른 곳으로 전송되나요?</summary>

CAM은 원본 이미지와 대화 기록을 삭제하지 않습니다. 요청은 각 에이전트가 사용하는 서비스로 전송됩니다. 기본으로 켜져 있는 [PNG 자동 전달](INSTALL.md#visual-handoff) 기능을 통해 선택 결과와 피드백, 모델이 요청한 원본 이미지가 다른 모델 제공업체로 전송될 수 있습니다. 또한 하루에 한 번쯤 GitHub에 새 버전이 있는지 확인합니다. 이 확인에는 사용자 정보가 담기지 않으며, 자동 업데이트는 패널에서 끌 수 있습니다.

</details>

<details>
<summary>어떤 AI 에이전트에서 쓸 수 있나요? 여러 세션이 로컬 엔진 하나를 공유해도 되나요?</summary>

Codex, Claude Code, WorkBuddy, Gemini CLI, DeepSeek Harness, Hermes Agent는 실제 환경에서 테스트를 마쳤습니다(OpenCode, pi, Qwen Code, Cline, Kilo Code, goose, Cherry Studio도 어댑터로 지원하지만 아직 실사용 테스트는 하지 않았습니다). [Google Antigravity App](INSTALL.md#google-antigravity-app)에서는 Google 계정으로 로그인하면 API 키 없이 이미지를 자동으로 선택할 수 있습니다. 프록시 기반 에이전트는 여러 동시 세션이 하나의 로컬 엔진과 MCP 서버(`cam_view_image`)를 공유하며, 이미지 ID가 세션별로 분리되어 서로의 이미지가 섞이지 않습니다. DeepSeek Harness와 Hermes Agent는 자체 프로세스 안에서 실행되는 네이티브 플러그인으로 동작합니다. MIT 라이선스의 오픈소스이며 무료입니다.

</details>

<details>
<summary>어떻게 설치하나요? 터미널이 필요한가요?</summary>

필요하지 않습니다. 위 [세 단계로 시작하기](#install)에 있는 문장을 에이전트에게 보내면, 에이전트가 실행 중인 플랫폼을 확인해 직접 설치합니다. 설치가 끝나면 에이전트만 다시 시작하면 됩니다. Claude Desktop에서는 새 Code 세션을 시작하세요. Codex에서는 플러그인 페이지에서 몇 번의 클릭으로 설치할 수도 있습니다. 직접 설치하려면 Codex에서는 명령 한 줄, Claude Desktop에서는 `claude` 명령 두 줄이면 됩니다. 자세한 내용은 [INSTALL.md](INSTALL.md)(영어)를 참고하세요.

</details>

---

<p align="center"><sub><a href="https://github.com/chipfighter/context-attachment-manager/releases">GitHub Releases</a> · <a href="CHANGELOG.md">변경 기록</a> · <a href="CONTRIBUTING.md">기여하기</a> · <a href="LICENSE">MIT 라이선스</a></sub></p>

<a name="languages"></a>

<p align="center"><sub>
  <a href="README.md">English</a> · <a href="README_CN.md">简体中文</a> · <a href="README_TW.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <b>한국어</b> · <a href="README_VI.md">Tiếng&nbsp;Việt</a><br>
  <a href="README_ES.md">Español</a> · <a href="README_PT_BR.md">Português&nbsp;(Brasil)</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_IT.md">Italiano</a> · <a href="README_PL.md">Polski</a><br>
  <a href="README_RU.md">Русский</a> · <a href="README_TR.md">Türkçe</a> · <a href="README_AR.md">العربية</a> · <a href="README_HI.md">हिन्दी</a> · <a href="README_ID.md">Bahasa&nbsp;Indonesia</a> · <a href="README_TH.md">ไทย</a>
</sub></p>
