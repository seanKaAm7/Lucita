# DevLog Agent
Mac에서 한글 메모를 입력하면 SQLite에 자동 저장한다. 현재 단계 0 시제품은 단일 작업 메모와 모의 Markdown 미리보기, 시스템·라이트·다크 외관을 제공한다. 독자용 Astro 템플릿은 별도 디렉터리에서 빌드한다.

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

E2E는 실제 패키지를 임시 프로필로 두 번 열어 저장·복구를 확인하고 화면을 `docs/design-review`에 캡처한다. 독자용 사이트의 실행·하위 경로 빌드는 [블로그 템플릿 안내](blog-template/README.md)를 따른다. 초기 설계 결정은 [아키텍처](docs/architecture.md), 실제 테스트 결과와 한계는 [검증 기록](walkthrough.md)에 있다.
