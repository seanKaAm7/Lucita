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

- T05a (총괄·Frontend·Backend·Automation, 진행): OpenAI·Google Gemini, macOS Keychain, 설정·모델 조회/선택, 실제 생성 경로와 모델별 관측 사용량. 계약 docs/ai-contract.md. 이전 T00c와 독립해 우선 통합한다.
