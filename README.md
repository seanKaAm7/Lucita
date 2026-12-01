# DevLog Agent
Mac에서 한글 메모를 입력하면 SQLite에 자동 저장한다. ‘내 메모’에서 여러 글을 작성하고 ‘메모 이력’에서 저장한 버전을 확인하거나 새 버전으로 복원할 수 있다. ‘작성 요청’에서 필수 내용·제외 내용과 프리셋을 저장한다. 모의 Markdown 미리보기는 원문을 보여 주고, 해당 시점의 작성 조건을 로컬에 보관한다. 독자용 Astro 템플릿은 별도 디렉터리에서 빌드한다.

## 앱 실행과 빌드
이미 빌드한 로컬 앱은 Finder에서 `release/mac-arm64/DevLog Agent.app`을 연다. 재실행하면 같은 프로필의 메모와 외관을 복구한다. 배포용 서명 및 공증은 후속 단계다.

개발 환경은 Apple Silicon, Node 26.3.1, npm 11.16.0, Python 3.13.5에서 확인했다. 루트에서 다음을 실행한다.

```sh
npm ci
npx --no-install install-electron
uv venv --python 3.13.5 .venv-build
uv pip install --python .venv-build/bin/python -r scripts/requirements-build.txt
npm start
```

`npm run package`는 렌더러와 Python 엔진을 빌드하고 arm64 앱으로 묶는다. 패키지 실행 시 개발 서버와 시스템 Python 설치는 필요 없다.

## 검증
```sh
npm test
.venv-build/bin/python -m unittest discover -s engine -v
npm run package
npm run e2e
```

E2E는 임시 프로필에서 패키지를 열어 기존 저장·복구와 단계 0 DB 이전을 검증한다. 보존된 단계 0 엔진이 있는 환경에서는 그 엔진으로 테스트 메모를 생성한다. 화면 캡처는 `docs/design-review/stage1/`에 저장한다. 독자용 사이트의 실행·하위 경로 빌드는 [블로그 템플릿 안내](blog-template/README.md)를 따른다. 초기 설계 결정은 [아키텍처](docs/architecture.md), 실제 테스트 결과와 한계는 [검증 기록](walkthrough.md)에 있다.
