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

## AI 초안 작성

1. 앱 오른쪽 위 **AI 설정**에서 OpenAI 또는 Gemini를 선택하고 해당 제공자의 API 키를 등록한다. 키를 교체하거나 삭제할 때도 같은 화면을 사용한다. 앱은 제공자별 키를 macOS Keychain에 저장한다.
2. **연결 확인**으로 해당 키가 조회할 수 있는 모델을 불러온다. 모델을 선택하거나 모델 ID를 입력한 뒤 **모델 저장**을 누른다. 이 선택은 다음 실행에도 유지된다. 모델 목록 조회와 초안 생성은 서로 다른 API 요청이며, 생성 가능 여부는 계정의 모델 접근 권한과 할당량에 따른다.
3. 편집 화면에서 전송할 제공자와 모델을 확인하고 **AI 초안 만들기**를 누른다. 생성한 Markdown은 로컬에 저장되며, **저장된 초안**에서 다시 열 수 있다. 초안을 직접 편집한 뒤 **초안 저장**을 눌러 보관한다. 메모를 전환하거나 앱을 다시 열어도 저장한 내용을 복구한다.

**모델별 사용량**에는 이 앱에서 성공한 초안 생성 요청 수와 제공자가 응답에 포함한 입력·출력·합계 토큰이 표시된다. 토큰 값이 빠진 응답 수는 ‘누락’으로, 관측된 값이 하나도 없는 칸은 ‘미제공’으로 표시한다. 제공자 추가에 필요한 인터페이스와 입력·응답 필드는 [AI 계약](docs/ai-contract.md)에 있다.

## 첨부와 블록 편집

메모에 파일을 선택하거나 끌어 놓을 수 있고, 클립보드의 이미지를 붙여넣을 수 있다. PNG·JPEG와 UTF-8 텍스트·코드를 파일당 4 MiB까지 앱의 비공개 자료 폴더에 복사한다. 첨부를 열어 미리보기, 용도, 배치 요청을 확인한다. 원본 파일을 옮겨도 앱에 저장한 복사본을 열 수 있다.

‘참고 자료’와 ‘본문에 사용’으로 지정한 텍스트·코드는 초안 생성 시 선택된 제공자에게 전송된다. 전송 가능한 첨부 내용은 요청당 합계 8 MiB다. ‘제외’한 자료와 이미지는 로컬에 보관한다.

저장된 초안에서는 전체 Markdown 또는 개별 블록을 편집할 수 있다. 블록 편집은 제목·문단·코드 펜스·이미지 구문을 원문 단위로 나눈다. 원하는 부분을 고친 뒤 **초안 저장**을 누르면 같은 초안의 새 버전으로 저장된다.

## 검증
```sh
npm test
.venv-build/bin/python -m unittest discover -s engine -v
npm run package
npm run e2e
```

E2E는 임시 프로필에서 패키지를 열어 기존 저장·복구, 단계 0 DB 이전과 AI 설정을 검증한다. 보존된 단계 0 엔진이 있는 환경에서는 그 엔진으로 테스트 메모를 생성한다. 편집기 회귀 캡처는 `.devlog-local/e2e/writing/`에 저장한다. 별도 임시 macOS 키체인에서 등록·교체·삭제·잠금을 확인하려면 `env DEVLOG_RUN_MACOS_KEYCHAIN_TESTS=1 .venv-build/bin/python -m unittest discover -s engine -p test_keychain.py -v`를 실행한다.

독자용 사이트의 실행·하위 경로 빌드는 [블로그 템플릿 안내](blog-template/README.md)를 따른다. 초기 설계 결정은 [아키텍처](docs/architecture.md), 화면과 검증 결과는 [검증 기록](walkthrough.md)에 있다.

초안은 생성 시점의 원본 메모와 작성 조건을 참조한다. 초안의 수동 수정은 원본 메모와 독립적으로 저장한다. 첨부와 블록 편집의 후속 계약은 [초안 저장 계약](docs/draft-contract.md)에 있다.
