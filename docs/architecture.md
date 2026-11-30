# 아키텍처 결정 · 단계 0
React 편집기 → sandbox preload의 다섯 메서드 → Electron main → stdio → Python → SQLite 경계를 채택한다. 로컬 HTTP 서버를 설치할 필요가 없고 렌더러에 경로·명령 실행 권한을 주지 않는다. main은 응답 ID를 대응시키고 엔진 종료 시 대기 호출을 거절한다. DB는 앱 userData 안에 둔다.
공개 Astro 템플릿은 별도 패키지에서 합성 예제만 빌드한다. 향후 공개 export는 명시적 허용 목록을 사용한다. 원본, 설정, 내부 로그를 배포 입력으로 사용하지 않는다.
첫 수직 검증은 단일 메모 저장·재실행 복구 및 mock 미리보기다. 이후 다중 메모, 글 버전, presets, jobs와 실제 AI는 별도 마이그레이션 및 계약으로 추가한다. 단계 0의 단일 revision은 향후 원본 이력의 대체물이 아니다.

## 개발 환경과 결정 근거
macOS 27.0.1 arm64, Codex CLI 0.172.0, Node 26.3.1, npm 11.16.0에서 착수했다. 기본 python3은 3.14.7이어서 애플리케이션 패키지는 별도 CPython 3.13.5 환경과 고정된 PyInstaller 의존성으로 만든다. 단계 0에서 엔진은 표준 라이브러리만 사용한다. 배포 대상 확장 전 macOS 15에서 별도 검증이 필요하다.
역할 설정은 [공식 Subagents 문서](https://learn.chatgpt.com/docs/agent-configuration/subagents)의 프로젝트 설정 및 역할 파일 스키마를 따랐다. 이 세션은 명시적인 모델·추론 강도와 소유 범위로 세 작업자를 생성했다. 새 세션에서 프로젝트 설정 자동 로딩은 별도 확인 대상이다. 계정 한도·작업자별 토큰은 측정하지 않았다.
프로젝트에 설치되어 초기화된 Impeccable 4.12.0과 [공식 저장소](https://github.com/pbakaus/impeccable)를 확인했다. 실행 의존성은 개발 도구에만 둔다.
