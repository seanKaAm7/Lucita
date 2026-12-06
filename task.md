# 작업 목록
| 티켓 | 소유자 | 상태 | 선행 조건 | 완료 기준 |
|---|---|---|---|---|
| T00 | 총괄 | 완료 | 계획서 | docs/contracts.md 및 요청 스키마·fixture 확정 |
| T01a | Frontend | 완료 | T00 | 편집·저장·mock 미리보기·테마 전환 시제품 |
| T02a | Backend | 완료 | T00 | SQLite와 stdio 계약, 충돌·재실행 검증 |
| T03a | Automation | 완료 | T00 | 공개 샘플만 포함한 독립 Astro 빌드 |
| T04a | 총괄 | 완료 | T01a~03a | arm64 앱과 독립 엔진 패키징·통합 검증 |
| T00b | 총괄 | 완료 | T04a | 기존 단일 메모를 보존하는 다중 메모 마이그레이션과 작성 요청·프리셋 계약 확정 |

완료 근거는 [검증 기록](walkthrough.md)과 [화면 캡처](docs/design-review/)에 있다. a 티켓은 단계 0 범위다.

### 단계 1 첫 구현
- T01b (Frontend, 완료): 메모 목록·전환·원본 버전 열기와 복원, 저장 경합 보호.
- T02b (Backend, 완료): 단일 메모 무손실 이전, 다중 메모·버전 SQLite 엔진.
- T03b (Automation, 완료): 프리셋 버전 및 메모별 작성 요청·스냅샷 저장 검증.
- T04b (총괄, 완료): IPC 통합, 작성 설정 UI, 실제 마이그레이션·회귀·화면 검수.

T00b~T04b 증빙은 walkthrough.md의 단계 1 첫 구현 참조. 다음 T00c는 원본 버전과 첨부 사용 목적, 구조화 초안·블록 편집 및 사용량 이벤트의 계약을 확정하는 작업이다.

- T05a (총괄·Frontend·Backend·Automation, 구현 완료): OpenAI·Google Gemini 어댑터, macOS Keychain, 연결 테스트와 모델 선택, AI 초안 생성, 모델별 관측 사용량. 패키지 회귀 및 오프라인 합성 응답을 검증했다. [AI 계약](docs/ai-contract.md) · [실행 증빙](walkthrough.md)
- T05a 실계정 인수 확인 (대기): 사용자 승인 후 각 제공자에서 실제 키로 연결 테스트와 한국어 초안 생성을 확인한다.
- T00c (총괄, 완료): 원본·작성 조건과 연결된 초안 저장 API, 첨부 사용 목적, 블록 편집과 사용량 이벤트 계약. docs/draft-contract.md 참조.
- T01c (Frontend, 완료): 저장된 초안 목록과 Markdown 편집·저장·이탈 보호.
- T02c (Backend, 완료): DB v3 이전, 생성 초안과 사용량의 원자 저장, 독립 초안 revision.
- T03c (Automation, 완료): 패키지에서 초안 수정·메모 전환·재실행 복구 검증.
- T04c (총괄, 완료): IPC 통합, 기존 메모와 AI 설정 회귀, Impeccable 화면 검수.
- T00d (완료): 자료 등록·목록·용도·삭제와 Markdown 블록 왕복 예시를 docs/draft-contract.md 및 contracts/fixtures/attachment-blocks.json에 기록했다.
- T01d~T04d (완료): 비공개 파일 보관과 미리보기, 첨부 용도·배치 지정, 텍스트·코드 생성 입력, 블록 직접 편집과 재실행 복구를 원본 및 합성 제공자 패키지에서 검증했다.
- T00e~T04e (완료): 영구 블록 ID·고정·직접 편집, 선택 제목/문단의 AI 수정 제안과 비교·수락·취소, 버전 충돌 및 v4→v5 이전을 검증했다.
- T00f~T04f (완료): 초안 편집 이력 조회·비교·복원, v5 데이터 이전 및 패키지 재실행 회귀 검증.
- 다음 작업: 편집 중인 초안을 공개 블로그 스타일로 확인하는 로컬 미리보기.
