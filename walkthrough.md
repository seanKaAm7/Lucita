# 개발 및 검증 기록
개발을 시작하며 계획서 v2.5와 PRODUCT.md를 확인했다. 기존 구현과 user_log.js는 없었다. 현재 개발 요청부터 번호를 할당한다. 개발 착수 이전의 문서 열람·초기화 대화는 소급 작성하지 않았다.

## 단계 0 검증 결과

| 범위 | 실행 및 관찰 |
|---|---|
| 작업 분배 | Astra 총괄이 T00을 확정한 뒤 Sol High 3개를 실제 실행했다. Frontend는 renderer, Backend는 engine, Automation은 blog-template를 수정했다. 관리자 통합 시 공용 작업 공간에서 소유 경계를 확인했다. |
| 엔진 | CPython 3.13.5에서 `.venv-build/bin/python -m unittest discover -s engine -v` 7개 통과. UTF-8, 요청 유효성, 10만 코드 포인트 상한, 재실행 복구, 두 프로세스의 리비전 충돌, DB 오류 시 롤백을 포함한다. |
| IPC와 기록 | `npm test` 통과. Node→실제 Python 요청 왕복 및 SQLite 복구 1개, 임시 프로젝트의 동시 기록·번호·실패/중단·마스킹·원문 복원·접두부 보존과 패치 최신순/중복 차단 2개. JS 주석 파일은 node --check로 검사했다. |
| 패키지 | `npm run package` 통과. Electron 42.8.0과 PyInstaller 6.22.3, CPython 3.13.5 arm64를 묶었다. 실행 파일과 엔진을 포함한 앱은 release/mac-arm64에 있다. asar 파일 목록과 Git 제외 규칙을 검사했다. |
| 실제 앱 | `npm run e2e`에서 임시 프로필로 패키지를 실행, 한글 합성 메모 자동 저장→모의 미리보기→테마 변경→창 축소→종료·재실행 후 본문·테마 복구 통과. 첫 E2E의 미디어 질의 검사는 실패했다. 명시적 다크 설정은 nativeTheme 값과 실제 문서에 적용된 CSS 색상 모드로 검증하고 최종 패키지에서 다시 통과했다. |
| Impeccable 및 화면 | 앱과 블로그 정적 검사 결과는 빈 목록이었다. 라이트 편집기·다크 미리보기·좁은 창을 열어 직접 캡처하고 검토했다. 내용이 있는 편집 화면에도 새 글 안내가 남아 제목을 ‘작업 메모’로 바꾸고 중복 안내를 덜었다. 수정 후 패키지를 다시 빌드·실행·캡처했다. 아래 증빙 참조. |
| 별도 UI 검사 | Chromium 합성 조합 이벤트로 한글 조합 중 중간 저장 차단, 저장 경합, 실패/충돌 복구, 360px 레이아웃 검증. 실제 macOS 입력기 수동 입력이나 VoiceOver 검수는 아직 수행하지 않았다. |
| 블로그 | Astro 6.4.8, 잠금 파일로 별도 설치 및 빌드. 홈과 예제 글 2개를 기본 경로와 하위 경로에서 빌드했다. 실제 Chrome에서 목차·필터·코드 복사·테마 복원·키보드 조작과 JS 비활성화 시 읽기를 확인했다. |

[라이트 편집](docs/design-review/editor-light.png) · [다크 미리보기](docs/design-review/preview-dark.png) · [좁은 창](docs/design-review/editor-narrow.png) · [블로그 홈](docs/design-review/blog-home.png) · [모바일 본문](docs/design-review/blog-post-mobile.png)

다음 구현은 글쓰기 MVP의 다중 메모와 원본 버전 마이그레이션, 필수/제외 요청 및 작성 프리셋 계약부터 진행한다. SDK·실제 모델, 계정 권한, 이미지 제공자, GitHub Pages 발행, 배포 서명·공증 및 macOS 15 호환성은 미검증이다.

## 단계 1 첫 구현 · T00b~T04b
요청 2에서 단계 0 코드를 212a407로 커밋하고 기존 arm64 앱 사본을 로컬에 보존했다. 사용량 제한 뒤 요청 3에서 같은 세 작업자가 다중 메모·버전 엔진, 작성 요청·프리셋, 편집 UI를 구현했다. 요청 4에서 디스크의 결과를 확인하고 총괄이 패키징과 최종 검수를 마쳤다.

- Python 3.13.5에서 엔진 테스트 22개가 통과했다. 기존 7개와 신규 15개이며, 이전 원문 보존, 미지원 DB 변경 거부, 동시 저장·마이그레이션, 실패 롤백, 프리셋 고정 및 스냅샷 재시도를 포함한다.
- npm test에서 IPC 2개와 개발 기록 2개 통과. npm run package 후 npm run e2e로 배포용 디렉터리 안의 arm64 실행 파일을 검사했다. 구버전 엔진이 임시 DB에 저장한 한글 메모와 리비전 1을 새 UI에서 그대로 읽고, 수정 후 버전 1을 복원해 리비전 3이 된 상태로 재실행했다. 같은 테스트에서 기본 프리셋 v1을 선택한 글이 프리셋 v2 편집 뒤에도 v1 규칙을 유지하는지 확인했다. 기존 모의 미리보기·외관 전환·재시작 검증도 통과했다.
- Impeccable detect 결과는 빈 목록이었다. 실제 패키지에서 작성 프리셋과 작성 규칙을 레이블로 찾는 검사에 실패해 라벨과 컨트롤을 명시적으로 연결했다. 수정 뒤 같은 시나리오가 통과했다. 넓은 창의 사이드바와 작성 요청, 좁은 다크 창의 메모 전환·본문을 캡처하고 시각 확인했다. OS VoiceOver 수동 검사는 미실행이다.
- 독립 Astro 템플릿은 BLOG_BASE=/devlog-sample로 다시 빌드해 3페이지를 확인했다. 이번 범위는 메모·작성 조건 저장까지이며, 실제 AI의 조건 반영이나 공개 배포는 검증 대상이 아니었다.

[작성 조건 및 고정 프리셋](docs/design-review/stage1/writing-light.png) · [좁은 다크 창](docs/design-review/stage1/library-narrow-dark.png)

## T05a · 제공자 설정과 AI 초안

실행 환경은 Apple Silicon Mac, Electron 42.8.0과 패키지에 포함된 CPython 3.13.5 엔진이다. 요청 5~7에 걸쳐 계획·계약을 확정하고 두 제공자를 통합했다. 이전 단계의 캡처와 앱 사본을 보존했다.

| 실행 대상 | 확인한 동작 |
|---|---|
| Python 엔진 | 임시 키체인 옵션을 켜고 테스트 40개 모두 통과. 기존 메모와 프리셋 마이그레이션, 기존 스냅샷, 제3의 합성 어댑터 등록, 실패 시 다른 제공자로 자동 전송하지 않는 동작, 관측 토큰 집계를 포함한다. |
| macOS Keychain | 개인 자료가 없는 임시 키체인에서 두 항목 등록, 교체, 조회, 삭제, 잠금 오류 처리를 확인했다. 별도로 PyInstaller arm64 테스트 바이너리에서도 키체인 테스트 4개가 통과했다. |
| 제공자별 HTTPS | 모의 응답으로 OpenAI Responses와 Gemini generateContent의 요청 형식, 모델 목록, 오류·차단·불완전 응답, 토큰 필드를 검사했다. 실제 계정 인증 및 과금 요청은 미실행이다. |
| Electron 및 개발 로그 | IPC 테스트 3개와 로그 테스트 2개가 통과했다. AI 요청이 진행 중일 때 중복 생성을 막고 실패 후 재시도할 수 있다. |
| 원본 arm64 패키지 | 저장·외관·모의 미리보기, 단계 0 메모의 이전·버전 복원·재실행을 확인했다. 새 임시 프로필에서 두 제공자 설정과 빈 사용량을 조회하고 선택한 모델을 재실행 후 다시 읽었다. |
| 복제 arm64 패키지 | 시스템 키체인과 외부 제공자를 합성 응답으로 교체했다. 실제 편집기·IPC·SQLite를 통해 키 등록·교체·삭제, 모델 조회·선택, 작성 조건을 포함한 생성, 원본 보존과 사용량 표시를 검증했다. |
| 독자용 블로그 | 기존 하위 경로 `/devlog-sample`에서 3페이지 정적 빌드가 통과했다. |

Impeccable 검사에서 자동 지적은 없었다. 실제 화면에서 두 모델의 사용량을 대조하고, 좁은 다크 창에서 ‘미제공’과 누락 응답 수를 확인했다. 초안 화면의 ‘로컬에 저장됨’이 생성 결과에도 적용되는 것으로 읽혀, 저장 대상을 ‘원본 메모’로 명시하고 임시 초안의 유지 범위를 표시했다. 키보드로 설정 진입과 편집기로 돌아갈 때의 포커스를 검사했다. 캡처의 모델명·응답·토큰은 합성 데이터다.

[라이트 설정](docs/design-review/ai/fixture-settings-light.png) · [좁은 다크 설정](docs/design-review/ai/fixture-settings-narrow-dark.png) · [다크 초안](docs/design-review/ai/fixture-draft-dark.png)

## T00c~T04c · 초안 영속 저장과 편집

요청 9에서 원본·작성 조건 스냅샷을 참조하는 초안 저장 계약을 확정했다. 첨부의 사용 목적, 블록 문서, 부분 수정 제안과 사용량 이벤트의 후속 구현 경계를 docs/draft-contract.md에 기록했다. 현재 단계는 Markdown 초안의 생성·저장·편집·복구까지다.

- 임시 macOS 키체인 옵션을 포함한 Python 엔진 테스트 46개가 모두 통과했다. 신규 6개는 v2 데이터 이전, 영구 초안 ID, 원본 및 스냅샷 보존, Unicode 길이 경계, 동시 저장 충돌, 초안과 사용량의 트랜잭션 롤백을 검사한다.
- npm test의 IPC 3개와 개발 로그 2개가 통과했다. 신규 IPC의 빈 목록, 추가 필드 거절, 잘못된 revision과 존재하지 않는 초안 ID도 확인했다.
- npm run package로 arm64 앱을 빌드했다. 기존 smoke/writing 시나리오에서 단계 0 이전·메모 저장·이력 복원·프리셋 고정·외관과 재실행이 통과했다.
- ai.cjs는 원본 패키지의 신규 drafts.list를 검사하고, 제공자·Keychain만 합성으로 바꾼 격리 복제 패키지에서 양쪽 초안을 실제 SQLite에 저장했다. Markdown 편집 전 DB 불변, 명시 저장 후 revision 증가, 오래된 저장의 충돌, 다른 메모와 초안 격리, 메모 전환 및 앱 재실행 복구를 확인했다.
- Impeccable detect는 빈 지적 목록을 반환했다. Chromium 합성 브리지에서 한글 조합 중 저장 차단, 저장 중 추가 입력 보존, 키보드 목록 진입과 선택, 설정 왕복, 375px 다크 화면과 노출된 main/footer가 각각 하나인지 확인했다. 패키지 캡처의 라이트·다크 대비와 저장 상태·작업 버튼을 직접 확인했다.

개인 키나 실제 제공자 호출은 사용하지 않았다. OS VoiceOver 수동 검사, 서명·공증과 다른 macOS 버전은 미검증이다. 이번 E2E는 첨부·블록 편집·공개 발행을 실행하지 않는다.

[라이트 초안 목록](docs/design-review/ai/fixture-draft-list-light.png) · [좁은 다크 초안 편집](docs/design-review/ai/fixture-draft-narrow-dark.png)

## T00d~T04d · 첨부 가져오기와 블록 편집

v3 패키지 엔진으로 임시 DB에 저장한 한글 메모와 모델 선택을 새 arm64 패키지(v4)에서 다시 읽었다. 엔진 테스트 53개(임시 macOS Keychain 포함), Node 테스트 5개와 개발 로그 테스트 2개가 통과했다. 저장 도중 실패·재시작 정리, 손상된 첨부의 해시 확인, 용도에 따른 생성 입력과 스냅샷을 검사했다. 기존 메모·초안 복구 및 독립 Astro 블로그 3페이지 빌드도 확인했다.

화면 검수 중 코드 첨부가 전송 개수와 원문 미리보기에서 빠지는 문제를 수정했다. 첨부 용도 선택기에 표시된 이름을 명시적으로 연결해 키보드로 같은 컨트롤을 찾을 수 있게 했다. Impeccable 자동 검사와 패키지 화면을 함께 검수했다.

원본 arm64 앱에서 파일 선택(선택 창 반환값만 대체), 이미지 붙여넣기, 드롭, 미리보기, 용도·위치 저장, 제거·재실행 복구를 확인했다. 합성 제공자를 연결한 패키지에서는 본문·참고 자료만 전달됐고, 블록을 편집한 뒤 전체 Markdown과 재실행 시 복구한 내용이 일치했다. 실제 계정이나 개인 파일은 사용하지 않았다. 이미지의 AI 분석과 영구 블록 고정·부분 재작성은 후속 작업이다.

[첨부 라이트](docs/design-review/attachments/fixture-attachments-light.png) · [첨부 다크](docs/design-review/attachments/fixture-attachments-dark.png) · [블록 편집 라이트](docs/design-review/ai/fixture-draft-block-light.png) · [좁은 다크 블록 편집](docs/design-review/ai/fixture-draft-block-narrow-dark.png)

## T00e~T04e · 블록 고정과 선택 수정 제안

원본 v4 엔진으로 준비한 임시 DB를 v5 arm64 엔진에서 열었다. 첨부 바이트, 메모, 합성 초안의 본문·CRLF·버전·스냅샷이 일치했고, 고정 후 재시작해도 ID와 상태를 유지했다. 엔진 테스트 61개(임시 macOS Keychain 포함), Node 테스트 5개, 로그 테스트 2개와 패키지 E2E 네 시나리오가 통과했다.

합성 제공자를 연결한 앱에서 고정한 제목은 AI 요청 전 차단됐다. 선택 문단에서 제안 두 건을 만들어 하나는 취소하고 하나는 수락했다. 원본 메모와 주변 블록을 대조하고 설정의 모델별 사용량에 두 요청이 포함되는지 확인했다. 엔진 테스트에서는 응답 중 편집 경합, 중복 문단의 고정, 변경된 버전에 대한 수락 거절, DB 저장 실패 시 롤백을 검사했다. 실제 계정 호출은 별도 인수 항목이다.

Impeccable 검사와 라이트·다크 화면 검수를 진행했다. 좁은 폭에서 비교 패널이 세로로 배치되고 키보드로 원문, 수정안 및 수락·취소를 조작할 수 있다. 375px에서 수락 버튼이 불필요하게 한 줄을 차지하던 문제를 수정했다.

[라이트 수정 제안](docs/design-review/ai/fixture-draft-rewrite-narrow-light.png) · [다크 수정 제안](docs/design-review/ai/fixture-draft-rewrite-narrow-dark.png) · [고정된 제목](docs/design-review/ai/fixture-draft-locked-narrow-dark.png)

최종 패키지에서 키보드로 수정 요청을 열 때 입력란이 즉시 포커스를 받고 응답 뒤에는 비교 제목으로 이동하는지 확인했다. 지연된 포커스 처리를 제거한 뒤 연속 요청·취소·수락 및 패키지 E2E 네 시나리오가 통과했다.

## T00f~T04f · 초안 이력 비교와 복원

v5 패키지 엔진에 저장된 버전 8을 v6 패키지 엔진으로 열었다. 버전 8을 첫 이력으로 읽고 본문을 편집해 버전 9를 만든 뒤, 버전 8의 본문·블록 ID·고정을 버전 10으로 복원했다. 앱 재시작 후 버전 9, 원본 메모, 첨부 바이트와 CRLF가 보존됐다.

엔진 테스트 66개(임시 Keychain 포함), Node 테스트 5개, 로그 테스트 2개와 macOS arm64 패키지 E2E 네 시나리오를 통과했다. 패키지에서는 합성 문단의 편집·고정·AI 수정 수락 이력을 비교하고 키보드로 복원했다. 복원 후 사용량과 다른 초안은 그대로였고, 이전 버전으로 보낸 중복 복원 요청은 충돌 처리됐다.

Impeccable 검사와 실제 라이트·다크 화면에서 변경 문단 강조와 블록 고정 상태 표시를 확인했다. 넓은 창은 두 버전을 좌우로, 좁은 창은 위아래로 배치한다. [라이트 화면](docs/design-review/ai/fixture-draft-history-light.png) · [좁은 다크 화면](docs/design-review/ai/fixture-draft-history-narrow-dark.png)

## T00g~T04g · 블로그 미리보기

공개 Astro 템플릿과 Electron 미리보기가 본문 CSS를 공유한다. 임시 프로필의 macOS arm64 패키지에서 미저장 한글 Markdown의 제목·목록·강조·표·코드·인용·이미지 대체 텍스트를 확인했다. 링크를 눌러도 페이지 이동이나 HTTP 요청이 발생하지 않았다. 키보드로 편집기로 돌아온 뒤 원문, 선택 위치와 스크롤을 대조했다. 원본 메모, 저장 이력, 사용량도 동일했다.

패키지 E2E 네 시나리오, Node 테스트 5개, 로그 테스트 2개, Astro 하위 경로 3페이지 빌드가 통과했다. Impeccable 검사와 실제 화면에서 앱과 본문의 외관 조합을 확인했다. npm 감사 결과는 변경 전후 모두 19건(중간 12, 높음 6, 심각 1)이다.

[라이트 본문](docs/design-review/ai/fixture-blog-preview-light.png) · [좁은 다크 본문](docs/design-review/ai/fixture-blog-preview-narrow-dark.png)

## T00h~T04h · 사용자 테마

macOS arm64 패키지에서 합성 메모와 초안으로 사용자 테마를 만들고 복제했다. 라이트·다크 팔레트와 편집 설정을 적용한 뒤 앱을 다시 열어 선택이 유지되는지 확인했다. 대비가 부족한 색상의 저장 거절, 초기화 후 취소, 사용자 테마 삭제 후 Editorial 복원, 초안과 사용량 보존을 검증했다.

패키지 E2E 5종, 엔진 테스트 66개, Node 테스트 10개, 로그 테스트 2개가 통과했다. Impeccable 정적 검사 결과와 실제 패키지의 라이트 및 좁은 다크 화면을 대조했다. AI 생성 회귀에는 합성 제공자를 사용했다.

[라이트 테마 설정](docs/design-review/appearance/fixture-appearance-light.png) · [좁은 다크 테마 설정](docs/design-review/appearance/fixture-appearance-narrow-dark.png)

## T00i~T04i · 개인 문체 프로필

원본 macOS arm64 앱에서 한글 규칙과 예시 두 개를 입력한 뒤 저장·취소·예시 제거·재실행·이전 버전 복원·초기화를 확인했다. Impeccable 검사와 라이트·좁은 다크 화면 검수에서 접근성 이름 중복을 수정하고 패키지 E2E 5종을 다시 실행해 모두 통과했다.

복제 패키지의 합성 OpenAI·Gemini 제공자가 서로 다른 버전의 규칙과 예시를 전달받는 것을 확인했다. 기존 초안의 블록 수정에는 생성 당시 규칙이 유지됐다. v6과 v7 패키지 엔진으로 같은 임시 DB를 차례로 열어 메모·프리셋·작성 스냅샷·초안·편집 이력·사용량을 대조했다. 엔진 테스트 70개(임시 macOS Keychain 포함), Node 테스트 10개, 로그 테스트 2개 및 Astro 3페이지 빌드가 통과했다.

[라이트 화면](docs/design-review/style/fixture-style-light.png) · [좁은 다크 화면](docs/design-review/style/fixture-style-narrow-dark.png)

## T00j~T04j · 글 생성과 인용 확인

이전 arm64 패키지에서 만든 임시 v7 DB를 새 v8 앱 엔진으로 열어 메모·작성 스냅샷·프리셋·문체·초안·이력·사용량을 비교했다. 원본 패키지에서 단계 0 데이터 이전과 생성 정보가 없는 기존 초안도 검증했다.

합성 제공자를 연결한 앱 복제본에서 OpenAI의 원본 메모 인용과 Gemini의 첨부 코드 인용을 확인했다. 메모에 없는 문장을 인용으로 표시하지 않았고 근거 확인이 필요한 주장으로 표시했다. 키보드로 생성 정보를 열고 닫은 뒤 편집 중 본문과 선택 범위, 이력, 사용량을 대조했다. Impeccable 정적 검사와 실제 화면 검수를 마쳤다.

패키지 E2E 5종, 엔진 테스트 78개(임시 macOS Keychain 포함), Node 10개, 기록 도구 2개, Astro 3페이지 빌드가 통과했다. 실제 제공자 요청 형식은 모의 HTTP 응답으로 검사했다. 구조 오류 시 동일 모델의 재시도와 관측된 응답별 토큰을 검증했다.

[메모 인용과 라이트 화면](docs/design-review/generation/fixture-generation-openai-light.png) · [첨부 인용과 좁은 다크 화면](docs/design-review/generation/fixture-generation-gemini-dark.png)

## T00k~T04k · 글 유형 선택과 생성 당시 설정

보존한 v8 엔진으로 합성 자료를 저장한 후 v9 패키지 엔진으로 두 번 열었다. 기존 메모, 작성 요청, 개인 문체, 프리셋 버전 고정, 초안, 생성 정보, 이력과 사용량을 비교했다. 데이터베이스의 무결성과 외래 키 검사도 통과했다.

macOS arm64 앱에서 프리셋의 기본 글 유형을 바꾸고 복제했다. 이미 연결한 글의 버전은 유지됐고, 글별 자동·직접 지정, 변경 취소, 저장과 재실행을 확인했다. 편집을 재개하면 직전 저장 완료 안내를 지우도록 수정하고 두 입력 영역의 회귀 테스트를 추가했다. 실제 Electron 창에서 한글 조합 입력, Tab 이동, Enter 저장, 라이트 및 560px 다크 화면을 검수했다. Impeccable 정적 진단 결과는 0건이었다.

`npm run package`와 `npm run e2e` 5종, 임시 Keychain을 포함한 엔진 80개, Node 11개, 기록 도구 2개, Astro 3페이지 빌드를 통과했다. OpenAI와 Gemini는 합성 응답으로 글 유형 우선순위와 잘못된 응답의 재시도·사용량을 검증했다. 실제 계정은 사용하지 않았다.

[프리셋 상속](docs/design-review/writing/fixture-article-type-light.png) · [글별 지정](docs/design-review/writing/fixture-article-type-narrow-dark.png) · [생성 당시 설정 라이트](docs/design-review/generation/fixture-writing-context-light.png) · [생성 당시 설정 다크](docs/design-review/generation/fixture-writing-context-dark.png)

## T00l~T04l · F22 작성 조건과 반영 검수

보존한 v9 패키지 엔진으로 합성 메모와 프리셋, 작성 요청을 만들고 이전 형식의 초안과 사용량을 구성했다. `python3 tests/upgrade-constraints.py .devlog-local/t00l-v9/engine-v9`로 v10에서 두 번 열어 CRLF 원문, 글별 조건, 프리셋의 고정 버전, 초안 이력, 개인 문체와 사용량을 비교했다. 새 검수 결과와 기존 작성 스냅샷이 별도로 보존됐고 SQLite 무결성 및 외래 키 검사도 통과했다.

실제 arm64 앱과 합성 제공자를 연결한 복제본에서 한글 조합과 키보드 선택, 보조 평면 문자 뒤의 범위, 직접 입력·수정·삭제, 오래된 범위 거절을 확인했다. 원문과 제외 조건이 겹치면 API를 호출하지 않았다. 동일한 제외 문구를 메모·첨부·배치 요청·문체 예시·프리셋에 넣어 전송 전에 가려졌는지 대조했다. 제공자 응답은 합성 데이터였다.

첫 패키지에서 제외 결과가 ‘반영됨’으로 표시돼 ‘제외됨’으로 고치고 블록 이동 문구를 다듬었다. 다시 빌드한 뒤 라이트와 560px 다크에서 연결된 블록으로의 포커스 이동, 확인·해제·취소, 재실행과 본문 편집 후 재판정을 확인했다. Impeccable 정적 진단은 0건이었다. 미리보기의 Markdown 모듈을 필요할 때 불러오도록 분리한 뒤 초기 자바스크립트가 503.22kB에서 339.37kB로 줄었다. 미리보기 진입과 편집 복귀 테스트도 통과했다.

`npm run package`, `npm run e2e` 6종, 별도 임시 macOS Keychain을 포함한 엔진 94개, Node 12개, 기록 도구 2개, Astro 3페이지 빌드를 통과했다. 실행용 캡처는 로컬 폴더로 분리하고 검수한 파일만 문서에 남겼다.

[작성 조건 지정](docs/design-review/constraints/fixture-constraints-input-light.png) · [문단 반영 확인](docs/design-review/constraints/fixture-constraints-review-light.png) · [좁은 다크에서 재검토](docs/design-review/constraints/fixture-constraints-review-narrow-dark.png)

## T00m~T04m · F26·F27 프리셋 재사용과 버전 복원

보존한 v9와 v10 엔진으로 각각 만든 임시 DB를 v11 패키지에서 두 번 열었다. `tests/upgrade-constraints.py`로 원문, 문체, 초안, 사용량, 검수 이력과 과거 프리셋 버전의 보존을 대조했다. 재사용한 프리셋의 복사 범위, 이전 버전 복원, SQLite 외래 키와 무결성 검사도 통과했다.

실제 arm64 앱에서 한글 조합 입력과 이름·설명 검색, 복사 대상 선택, 제외 문구 가리기와 오래된 요청 거절을 확인했다. 키보드로 버전 1을 새 버전 3으로 복원하고 기본 프리셋을 보관했을 때 기본 지정이 해제됐다. 기존 글의 연결은 재실행 후에도 이전 버전으로 유지됐다.

Impeccable로 검수하면서 560px 다크 화면의 프리셋 이력 초점 표시가 다음 라벨에 닿는 것을 확인했다. 10px 간격과 회귀 검사를 추가하고 다시 패키징해 화면을 확인했다. 정적 진단은 0건이었다. 엔진 102개(임시 macOS Keychain 포함), Node 13개, 기록 도구 2개, `npm run package`, `npm run e2e` 7종과 Astro 샘플 3페이지 빌드가 통과했다. 개발 패키지는 서명하지 않았다. 모델 응답은 합성 데이터로 검증했고 실제 API와 공개 배포는 사용하지 않았다.

[복사할 항목 확인](docs/design-review/presets/fixture-preset-reuse-light.png) · [좁은 다크에서 버전 비교](docs/design-review/presets/fixture-preset-history-narrow-dark.png)

## T00n~T04n · F27 초안에 프리셋 적용

실제 macOS arm64 패키지와 제공자 응답을 합성한 격리된 복제본을 사용했다. 한글 조합 입력과 키보드 포커스, Enter, Shift+Tab을 확인했다. macOS 기본 선택 메뉴는 자동화된 방향키로 값이 바뀌지 않아 직접 선택값을 지정하고 실제 변경 이벤트와 선택 결과를 검사했다. 선택 문단 요청을 취소하고 글 전체 변경안을 수락하기 전에 프리셋을 보관한 뒤 앱을 다시 열었다. 수락한 세 블록은 한 버전으로 기록됐고 고정 문단·코드·이미지·원문, 원본 메모와 생성 당시 설정은 유지됐다.

첫 검수에서 선택한 프리셋의 기본 유형과 원문 규칙이 전송 미리보기에 보였다. 글별 유형과 제외 조건을 반영하는 함수를 미리보기와 실제 전송이 공유하도록 고쳤다. 미리보기 후 작성 조건이 바뀌면 키체인 접근 전에 중단한다. 비교 화면에서 제안 당시 규칙을 다시 볼 수 있게 하고 560px 다크 화면에서 비교 제목과 수락 버튼이 동시에 보이는지 확인했다. Impeccable 진단 0건과 실제 화면을 함께 검수했다.

`npm run package`와 `npm run e2e` 8종, 임시 macOS Keychain 통합을 포함한 엔진 111개, Node 15개, 기록 도구 2개, Astro 3페이지 빌드가 통과했다. 초기의 기존 초안 이력 검사에서는 신규 필드가 누락돼 일반 수정에서 `presetChange`가 null임을 명시적으로 확인하도록 보완했다. `tests/upgrade-constraints.py`에서 보존한 v9·v10·v11 엔진별 임시 DB를 v12로 이전하고 재실행했다. 이전 수정안의 수락, 보호된 원문 수정 거절, 무결성과 외래 키를 검증했다. 앱은 개발용 미서명 패키지다. 실제 계정의 API를 호출하거나 공개 배포하지 않았다.

[선택 문단 비교](docs/design-review/preset-application/fixture-preset-application-single-light.png) · [좁은 다크에서 글 전체 변경 검토](docs/design-review/preset-application/fixture-preset-application-whole-narrow-dark.png)

## T00o~T04o · 초안 자동 저장과 중단 후 복구

원본 arm64 앱을 별도의 임시 프로필에서 열었다. 한글을 조합하는 동안 1.1초 이상 기다려도 저장하지 않았고 조합을 마치면 복구용으로 저장했다. 프로필과 창 수를 확인한 뒤 테스트 창의 렌더러만 강제로 종료했다. 다시 실행해 저장본과 자동 저장본을 비교하고 편집을 이어가거나 취소할 수 있었다. 고정 문단 편집 후에도 같은 방식으로 중단하고 복구해 Cmd+S로 저장했다. 블록 ID·고정 상태와 다른 문단을 보존했고 초안 이력은 단 한 건만 증가했다.

다른 버전을 저장한 뒤 남은 복구본의 적용을 차단하고 삭제 취소와 명시적 삭제를 확인했다. 두 엔진이 같은 자동 저장 버전에 동시에 기록한 경우 한 요청만 반영했고 뒤늦은 저장과 삭제는 거절했다. 초기 테스트가 IME 확정이나 IPC 처리를 기다리지 않고 다음 값을 읽던 부분은 조합 이벤트와 저장 상태를 확인하도록 보완했다.

Impeccable로 라이트와 560px 다크 화면을 검토했다. 좁은 창에서 편집 이어가기 버튼이 화면 아래로 밀려 비교 영역의 높이를 조정하고 긴 글의 첫 변경 위치가 보이도록 했다. 검토한 문장과 이어가기 버튼이 동시에 보이는지 실행 검사에 추가했다. 정적 진단 0건이었다.

[라이트에서 전체 편집 복구](docs/design-review/autosave/fixture-autosave-light.png) · [좁은 다크에서 고정 문단 복구](docs/design-review/autosave/fixture-autosave-narrow-dark.png)

검증은 엔진 118개(임시 macOS Keychain 포함), Node 17개, 기록 도구 2개와 Astro 3페이지 빌드가 통과했다. v9, v10, v11, v12에서 만든 합성 데이터로 v13 이전, 충돌 방지와 재실행을 확인했다. 미서명 macOS 앱의 실행 테스트는 프리셋 저장 검사에서 중단돼 버튼 활성화와 화면 갱신을 기다리도록 보완했다. 그 지점부터 나머지 5종을 재실행해 총 9종 모두 통과했다.

### 단계 1 통과 기준 확인

메모·첨부에서 초안 생성, 문단 수정, 저장·복구, 토큰 조회까지 연결했다. 필수·제외·원문 범위, 프리셋 고정과 일회성 변경, 테마의 변경·저장·복원도 확인했다. 이 결과는 계획서 21장의 로컬 글쓰기 단계에 대한 것이다. 두 제공자 응답은 합성했고 실계정 권한, 실제 모델의 결과 품질, 공개 발행과 정식 배포는 별도 검증 대상이다.

## 단계 2 · 개인 경험과 기술 주장 대조

- T05b~T07b에서 SQLite v14와 [근거 검수](docs/review-contract.md)를 연결했다. 원본 인용이 다른 경험을 설명하는 경우와 코드·부정문이 잘못 연결되는 경우를 검증했다. 기술 주장에는 원문이 같더라도 공식 자료 확인이 남는다.
- 임시 Keychain을 사용한 엔진 테스트 125개, `npm test`의 IPC·외관 19개와 기록 도구 2개가 통과했다. 보존한 v9~v13 엔진 5종으로 만든 임시 DB를 패키지에서 열어 기존 문서, 검수, 수정안, 사용량, 복구본과 무결성을 확인했다.
- `npm run package` 후 `node tests/e2e/review.cjs`로 합성 자료를 불러와 키보드 본문 이동, 확인·재시작·철회, 한국어 입력과 Cmd+S로 저장한 버전의 재검수를 확인했다. [라이트](docs/design-review/review/fixture-review-light.png)와 [560px 다크](docs/design-review/review/fixture-review-narrow-dark.png)에서 포커스, 인용과 경고 구분, 버튼과 가로 넘침을 봤다. Impeccable 정적 검사 0건. 실제 계정, VoiceOver와 공개 발행은 시험하지 않았다.
