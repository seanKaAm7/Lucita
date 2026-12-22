# T05a · AI 설정 및 실행 계약
window.devlog.ai 아래 명시적인 메서드를 둔다. 각각 ai.<같은 이름> 엔진 요청에 연결한다. 입력은 단일 객체, 없는 경우 {}. 공급자 ID openai, gemini. 출력에 API 키·서버 오류 본문을 포함하지 않는다.
- settings() → {providers:[{id,label,hasKey:boolean}],selection:null|{provider,model}}
- saveKey({provider,key}), removeKey({provider}) → {ok:true}. Keychain 서비스 local.devlog.agent.ai, account는 공급자 ID.
- test({provider}) → {models:string[]}. 저장한 키로 실제 모델 목록 요청. 성공=인증/목록 확인, 생성 권한이나 할당량 보장은 별도. Gemini 모델은 generateContent 지원만, models/ 접두사 제거.
- select({provider,model}) → {provider,model}. provider/model은 쌍으로 영속 저장한다. 모델 목록과 수동 입력 지원.
- usage() → [{provider,model,requests,inputTokens,outputTokens,totalTokens,missingUsage}]. 앱에서 수신한 생성 응답 기준, 각 토큰 합계는 관측된 값만, 미제공 값만 있으면 null. missingUsage는 일부 또는 전체 토큰 필드 누락 응답 수.
- generate({noteId,revision,requestRevision,provider,model}) → {markdown,generation,provider,model,draftId,noteId,revision}. 반환 revision은 새 초안의 편집 버전 1이다. 사용자가 본 대상과 저장된 선택이 일치할 때만 호출, 저장한 메모/작성 조건 스냅샷으로 초안 생성. 다른 제공자에 자동 재전송하지 않는다. 기존 모의 미리보기와 별도 버튼. 생성 버튼에 전송 대상 제공자·모델 안내 또는 생성 전 확인. 성공한 초안과 사용량은 같은 트랜잭션에서 보관한다. 원본을 수정하지 않는다.
총괄: engine/ai_service.py, engine/main.py, main/preload IPC와 SQLite 설정/사용량. Backend: engine/ai_providers.py 및 어댑터 테스트. Automation: engine/keychain.py 및 키체인 테스트. Frontend: desktop/renderer. 공통 ProviderAdapter 인스턴스 레지스트리 PROVIDERS[id], .label, .list_models(key)->list[str], .generate(key,model,instructions,text)->dict(markdown,model,inputTokens,outputTokens,totalTokens); 토큰 누락은 None. Keychain은 has_key(provider), get_key(provider), set_key(provider,key), delete_key(provider). 실패는 errors.RequestError(code,한국어 안전 메시지).

T00d에서는 저장한 메모가 비어 있어도 본문 또는 참고 용도의 비어 있지 않은 텍스트·코드 첨부로 생성할 수 있다. 생성 시작 시 내용과 용도를 고정하며, 이미지 및 제외 자료의 내용은 제공자 입력에 포함하지 않는다. 선택한 첨부가 없을 때에는 기존 메모 입력 형식을 사용한다. 첨부가 있을 때의 로컬 스냅샷과 미리보기 계약은 [첨부·초안 계약](draft-contract.md)에 있다.

T00e의 `rewrite`는 선택 블록에 대한 제안을 만든다. 초안 생성과 같은 제공자 레지스트리·모델 선택·Keychain·사용량 집계를 사용한다. 메인 프로세스는 생성과 부분 수정을 합쳐 한 번에 한 요청만 실행하고 그동안 메모 자동 저장을 계속 받는다. 제안 내용과 적용 조건은 [초안 계약](draft-contract.md)에 있다.

## F04 개인 문체 프로필

`style.get({})`은 현재 프로필을, `style.get({version})`은 해당 저장본을 반환한다. 반환값은 `{version, rules, examples}`다. 초기 버전 0은 빈 규칙과 빈 예시 목록이다. `style.versions({})`는 최신순 버전 번호를 반환한다.

`style.save({expectedVersion, rules, examples})`는 편집 기준 버전을 확인하고 저장한 프로필을 반환한다. 규칙은 8,000자, 예시는 최대 5개이고 각각 2,000자까지다. 복원은 과거 버전의 규칙과 예시를 다시 저장하는 방식이다. 초기화와 예시 제거도 저장 후 다음 생성에 적용된다. 과거 버전은 로컬 이력에 보관한다.

생성 요청은 원본과 작성 조건을 읽을 때 사용할 문체 버전도 고정한다. 두 제공자가 같은 문체 입력을 받는다. 예시는 표현 방식의 참고로만 사용하며 글의 사실·경험은 원본과 본문 자료를 따른다.

## F03 생성 응답

전체 글 생성 때 두 공식 어댑터는 `generate_article`로 공통 JSON 스키마를 전달한다. 추가 제공자는 `generate`만 구현해도 같은 JSON 응답 형식을 사용할 수 있다. 같은 모델이 구조화 형식을 지원하지 않는다고 명시적으로 거절하면 일반 생성 인터페이스로 JSON을 요청할 수 있다. 엔진은 한 작업에서 최대 두 차례 호출하며 생성 당시의 입력을 유지한다. 본문 블록 수정은 기존 Markdown 계약을 사용한다. [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) · [Gemini 구조화 출력](https://ai.google.dev/gemini-api/docs/structured-output)

본문을 추출하기 전 패키지 엔진은 Pydantic으로 출력 형식을 검증하고 유형·길이·원본 인용을 확인한다. 유효한 본문을 저장하지 못했더라도 어댑터가 반환한 생성 응답의 사용량은 모델별 통계에 포함된다.

## T00n · 프리셋 적용

`ai.applyPreset`은 선택된 제공자의 공통 `generate`를 사용한다. 기본 생성과 문단 수정, 프리셋 적용 중 하나만 동시에 실행된다. [전송과 검증 규칙](preset-application-contract.md)에 따라 로컬에서 미리 본 요청 버전을 확인한다. 형식 오류, 변경 없음, 요청 중 수정 충돌도 제공자가 반환한 응답의 사용량은 한 번 기록한다. 키체인 조회나 전송 전에 거절한 요청은 집계하지 않는다.
