# 작업 목록
| 티켓 | 소유자 | 상태 | 선행 조건 | 완료 기준 |
|---|---|---|---|---|
| T00 | 총괄 | 완료 | 계획서 | docs/contracts.md 및 요청 스키마·fixture 확정 |
| T01a | Frontend | 완료 | T00 | 편집·저장·mock 미리보기·테마 전환 시제품 |
| T02a | Backend | 완료 | T00 | SQLite와 stdio 계약, 충돌·재실행 검증 |
| T03a | Automation | 완료 | T00 | 공개 샘플만 포함한 독립 Astro 빌드 |
| T04a | 총괄 | 완료 | T01a~03a | arm64 앱과 독립 엔진 패키징·통합 검증 |
| T00b | 총괄 | 대기 | T04a | 기존 단일 메모를 보존하는 다중 메모 마이그레이션과 작성 요청·프리셋 계약 확정 |

완료 근거는 [검증 기록](walkthrough.md)과 [화면 캡처](docs/design-review/)에 있다. a 티켓은 단계 0 범위다.
