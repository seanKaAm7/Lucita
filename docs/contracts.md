# T00 · 환경 검증용 계약 v1
Electron main이 엔진 실행 인수로 --db <절대 sqlite 경로>를 전달한다. UTF-8 NDJSON, 한 요청당 응답 한 줄. 요청 {id,method,params}, 성공 {id,result}, 오류 {id,error:{code,message}}. id는 1~64자의 문자열. stdout은 프로토콜 전용. params는 아래 키만 허용한다.
- system.health {} → {version:1,provider:"mock"}
- notes.get {} → {text:string,revision:integer}. 최초 빈 문자열, revision 0. 스파이크는 단일 작업 메모만 지원한다.
- notes.save {text:string,expectedRevision:integer} → {text,revision}. 최대 100000 유니코드 코드 포인트, 실패 시 기존 값 유지. 오래된 리비전은 CONFLICT.
- drafts.preview {revision:integer} → {markdown:string,provider:"mock",revision:integer}. 저장된 메모의 요청 리비전을 확인한 결정적 로컬 미리보기. 유료 API 호출 및 공개 발행 없음.
- 오류 코드는 INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, CONFLICT, EMPTY_NOTE, INTERNAL_ERROR. 잘못된 JSON에는 id:null.
렌더러 계약은 window.devlog.getNote(), saveNote(text,expectedRevision), preview(revision), getTheme(), setTheme(mode). 앞 세 메서드는 위 결과의 Promise, 실패 시 reject. 테마 모드 system/light/dark, 반환은 선택 모드 문자열. Electron nativeTheme.themeSource로 시스템 연동. 창 재실행 시 복원.
