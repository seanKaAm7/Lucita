# T00 · 환경 검증용 계약 v1

후속 초안 저장 계약은 [T00c](draft-contract.md)에 있다. AI 제공자 계약은 [T05a](ai-contract.md)에 있다.
Electron main이 엔진 실행 인수로 --db <절대 sqlite 경로>를 전달한다. UTF-8 NDJSON, 한 요청당 응답 한 줄. 요청 {id,method,params}, 성공 {id,result}, 오류 {id,error:{code,message}}. id는 1~64자의 문자열. stdout은 프로토콜 전용. params는 아래 키만 허용한다.
- system.health {} → {version:1,provider:"mock"}
- notes.get {} → {text:string,revision:integer}. 최초 빈 문자열, revision 0. 스파이크는 단일 작업 메모만 지원한다.
- notes.save {text:string,expectedRevision:integer} → {text,revision}. 최대 100000 유니코드 코드 포인트, 실패 시 기존 값 유지. 오래된 리비전은 CONFLICT.
- drafts.preview {revision:integer} → {markdown:string,provider:"mock",revision:integer}. 저장된 메모의 요청 리비전을 확인한 결정적 로컬 미리보기. 유료 API 호출 및 공개 발행 없음.
- 오류 코드는 INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, CONFLICT, EMPTY_NOTE, INTERNAL_ERROR. 잘못된 JSON에는 id:null.
렌더러 계약은 window.devlog.getNote(), saveNote(text,expectedRevision), preview(revision), getTheme(), setTheme(mode). 앞 세 메서드는 위 결과의 Promise, 실패 시 reject. 테마 모드 system/light/dark, 반환은 선택 모드 문자열. Electron nativeTheme.themeSource로 시스템 연동. 창 재실행 시 복원.

## T00b · 다중 메모와 작성 설정
이름을 명시한 브리지 메서드만 추가한다. 아래에서 단일 params 객체를 받는 브리지는 그대로 엔진에 전달한다. v1의 네 메서드 및 반환 모양은 보존하고 v1 메모는 항상 영구 ID "legacy"를 가리킨다. 단계 0 working_note의 현재 원문과 revision을 보존하고 과거에 관측하지 않은 리비전을 만들지 않는다. SQLite 트랜잭션에서 초기화·버전 보존. 최신 지원 버전 초과 DB에는 쓰지 않는다.

| 브리지 | 엔진 메서드 | params → result |
|---|---|---|
| listNotes() | library.list | {} → [{id,title,revision}] (title은 첫 비어 있지 않은 줄 최대 60자 또는 '새 메모') |
| createNote() | library.create | {} → {id,text,revision} (빈 메모, revision 0) |
| readNote({noteId}) | library.get | → {id,text,revision} |
| writeNote({noteId,text,expectedRevision}) | library.save | → {id,text,revision} |
| listVersions({noteId}) | library.versions | → [{revision,title}] 최신순 |
| readVersion({noteId,revision}) | library.version | → {id,text,revision} |
| previewNote({noteId,revision}) | library.preview | → {markdown,provider:"mock",revision}, v1 미리보기와 같은 모양 |
| listPresets() | presets.list | {} → [{id,name,rules,version,archived,isDefault}] |
| createPreset({name,rules}) | presets.create | → preset (버전 1) |
| editPreset({id,name,rules,expectedVersion}) | presets.edit | → preset (새 버전) |
| archivePreset({id,archived}) | presets.archive | → preset (기본값 보관 시 기본 해제) |
| defaultPreset({id}) | presets.default | id 또는 null → {id} |
| getRequest({noteId}) | requests.get | → request |
| saveRequest({noteId,expectedRevision,mustInclude,exclude,instructions,presetId,presetVersion}) | requests.save | → request |
| snapshotRequest({noteId,noteRevision,requestRevision}) | requests.snapshot | → {snapshotId,noteId,noteRevision,requestRevision,mustInclude,exclude,instructions,presetId,presetVersion,presetName,presetRules} |

request = {noteId,revision,mustInclude,exclude,instructions,presetId,presetVersion,presetName,presetRules}. 최초 revision 0, 작성 요청 문자열 기본 빈 값. 새 메모 생성 시 당시 기본 프리셋 버전을 고정하며 이후 편집·보관·기본 변경은 소급하지 않는다. presetId와 presetVersion은 함께 null 가능. 프리셋 이름 1~80자(공백 이름 금지), 각 규칙과 요청 문자열 최대 8000자. duplicate는 선택한 버전의 이름·규칙만 create에 전달. 동일 스냅샷 재시도는 같은 ID. 모의 미리보기는 원문 확인용이며 작성 요청 반영을 가장하지 않는다. 없는 ID는 NOT_FOUND, 경합은 CONFLICT. 영구 note ID와 preset ID는 비어 있지 않은 64자 이내 문자열. readVersion은 읽기 전용이며 복원은 현재 기대 리비전으로 새 저장을 수행한다.

## T00k · 글 유형 지정

프리셋과 작성 요청에 선택 필드 `articleType`을 추가한다. 프리셋의 `null`은 자동 선택이며 그 밖에는 계획서 4.2에 정의한 글 유형 아홉 가지를 쓴다. 복제 시 이름·규칙과 함께 기본 글 유형도 복사한다. 작성 요청의 `null`은 고정된 프리셋 설정을 따르고, `"auto"`는 이 글만 자동 선택한다. 구버전의 저장 요청에서 이 필드가 생략되면 현재 값을 보존한다. 새 메모의 기본값은 `null`이다. 요청 조회와 스냅샷에는 선택된 프리셋의 `presetArticleType`도 포함한다.

생성 조건에는 확정된 유형이 있을 때만 `articleType`을 전달한다. 글별 지정이 프리셋보다 우선하며 지정값과 다른 유형의 응답은 형식 오류로 처리한다. 초안 조회·저장 결과의 `writingContext`는 생성 시점의 `articleType`, `presetArticleType`, `presetName`, `presetVersion`, `presetRules`, `styleVersion`을 반환한다. 이 값은 현재 편집 중인 메모의 설정과 독립적이다.

## T00l · 원본 범위와 반영 확인

작성 요청의 `constraints`, 저장된 초안의 `constraintResults`, `drafts.reviewConstraint`의 판정 및 전송 제외 처리는 [작성 조건 계약](constraint-contract.md)을 따른다. 스키마와 합성 예시는 각각 `contracts/schemas/writing.json`, `contracts/fixtures/writing-constraints.json`에 있다.

## T00m · 프리셋 이력과 글별 설정 재사용

버전 조회 및 복원, 재사용할 항목의 미리보기와 복사 계약은 [프리셋 계약](preset-contract.md)에 있다. `contracts/fixtures/preset-reuse.json`에서 이전에 연결한 프리셋, 수정한 프리셋, 글별 설정과 복사 결과를 비교할 수 있다.

## T00n · 초안 프리셋 변경

[프리셋 변경 계약](preset-application-contract.md)은 전송 규칙 미리보기, 제안 생성·비교·수락·취소와 버전 충돌 검사를 정의한다. `contracts/fixtures/preset-application.json`은 글 전체 중 두 블록이 달라진 경우다. 생성 정보는 그대로 두며, 초안 이력의 `presetChange`는 해당 버전이 프리셋 제안을 수락한 결과일 때만 기록한다.

## T00o · 초안 자동 저장과 복구

[자동 저장 계약](draft-autosave-contract.md)은 `drafts.getAutosave`, `drafts.autosave`, `drafts.clearAutosave`와 수동 저장 시 버전 확인을 정의한다. `contracts/fixtures/draft-autosave.json`에는 줄바꿈과 보조 평면 문자를 포함한 예시가 있다.
