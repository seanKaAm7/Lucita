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
