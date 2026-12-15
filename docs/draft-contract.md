# T00c · 원본과 연결된 초안

## 이번 구현

AI 생성에 성공하면 Markdown 초안과 사용량을 같은 SQLite 트랜잭션으로 저장한다. 초안마다 영구 ID, 원본 메모 ID, 작성 요청 snapshotId, 제공자와 모델, 편집 revision, 생성·수정 시각을 기록한다. 같은 원본으로 다시 생성하면 새 초안으로 보관한다. 외부 요청 중에는 SQLite 쓰기 잠금을 유지하지 않는다.

초안 수정은 Markdown 전체를 명시적으로 저장하는 첫 구현이다. 원본 메모의 revision과 초안의 revision은 독립적이다. 저장한 작성 요청 스냅샷을 그대로 참조하므로 이후 메모·프리셋 편집이 초안의 생성 근거를 바꾸지 않는다.

| 브리지 | 엔진 메서드 | 입력과 결과 |
|---|---|---|
| drafts.list | drafts.list | {noteId} → summary[] |
| drafts.get | drafts.get | {id} → draft |
| drafts.save | drafts.save | {id,expectedRevision,markdown} → draft |

summary는 {id,noteId,provider,model,revision,createdAt,updatedAt}이다. draft는 summary에 markdown과 snapshotId를 추가한다. 시각은 Unix 초 정수다. 목록은 수정 시각 내림차순, 동률이면 생성 순서 역순이다. revision은 1부터 시작한다. ID는 1~64자, Markdown은 UTF-8로 표현 가능한 최대 200000 Unicode 코드 포인트이며 빈 문자열도 저장할 수 있다.

기대 revision 불일치는 CONFLICT, 없는 메모나 초안은 NOT_FOUND, 잘못된 필드는 INVALID_PARAMS다. 오류가 발생하면 이전 초안을 보존한다. ai.generate의 기존 markdown/provider/model 응답에는 draftId, noteId, revision을 추가한다. 생성 응답이 저장된 뒤 UI 연결이 끊겨도 목록에서 초안을 다시 읽을 수 있다.

DB 버전 3은 기존 버전 0~2를 순차 이전한다. drafts 테이블과 색인을 추가하고 기존 메모·이력·프리셋·스냅샷·사용량을 보존한다. 새 버전으로 성공한 생성부터 영속 초안이 생긴다.

## 다음 구현에 사용할 구조

첨부와 블록 편집은 아래 계약을 기준으로 별도 티켓에서 구현한다. 아직 호출 가능한 IPC로 등록하지 않는다.

- Attachment는 id, noteId, revision, kind, originalName, contentHash, byteSize, mediaType, purpose, placementHint, rightsStatus를 가진다. purpose는 body/reference/excluded이며 기본값은 reference다. rightsStatus는 unconfirmed/userConfirmed/verified/restricted다. 사용자 파일 선택이나 붙여넣기가 공개 권한 확인을 대신하지 않는다.
- 첨부 파일은 앱 비공개 자료 디렉터리에 보관하고 렌더러에는 자료 ID를 전달한다. 가져올 때 실제 형식과 크기를 검사하고 원본 경로를 외부 요청이나 공개 출력에 포함하지 않는다. 먼저 임시 파일로 복사한 뒤 해시를 확인하고 DB 참조를 확정한다. 실패 시 임시 파일을 정리한다.
- GenerationRequest는 기존 작성 스냅샷에 원본 revision, 첨부 ID·해시·revision·purpose·배치 요청, 제공자·모델을 함께 고정한다. excluded 자료는 제공자 전송에서 제외하고 reference 자료는 본문 삽입 후보에서 제외한다.
- DraftDocument는 title, tags, ordered blocks와 문서 revision을 가진다. 각 블록은 안정적인 id, type, content, locked, sourceRefs를 가진다. type은 paragraph/heading/code/image다. sourceRefs는 실제 저장된 원본 revision·첨부·근거만 참조한다.
- 부분 AI 수정은 문서 revision과 대상 블록 ID를 고정한 제안으로 저장한다. 수락 전 원문을 유지하며 수락 시 현재 revision과 고정 상태를 다시 검사한다. 오래된 제안은 CONFLICT로 표시하고 다른 블록에 자동 적용하지 않는다.
- Markdown에서 지원하지 않는 구문은 원문 블록으로 보존한다. 코드 펜스, 이미지 배치와 고정 상태를 왕복 검사한 뒤 블록 편집기를 연결한다.
- 실행별 사용량 이벤트는 고유 requestId, 작업 ID, 제공자·모델, 관측 토큰, 응답 상태를 가진다. 같은 응답 재처리는 중복 집계하지 않는다. T05a의 관측 사용량 행을 이전할 때 출처가 없는 필드를 임의 생성하지 않는다.

## T00d · 로컬 첨부와 Markdown 블록 입력

자료 하나의 상한은 4 MiB다. Electron의 파일 선택 창은 단일 파일을 읽고, 드롭·이미지 붙여넣기는 파일 이름과 실제 바이트를 main으로 전달한다. main은 원본 경로를 제거하고 Python 엔진에 attachments.import({noteId,originalName,dataBase64})를 보낸다. 실제 형식 판정과 영구 보관은 엔진이 맡는다. 미디어 범위는 PNG·JPEG와 UTF-8 텍스트·코드다.

| 브리지 | 입력 | 결과 |
|---|---|---|
| attachments.pick | {noteId} | attachment 또는 선택 취소 시 null |
| attachments.add | {noteId,originalName,bytes} | attachment |
| attachments.preview | {id} | {mediaType,dataBase64}. 저장된 복사본의 해시를 확인한 뒤 미리보기를 연다. |
| attachments.list | {noteId} | attachment[] |
| attachments.update | {id,expectedRevision,purpose,placementHint} | 새 revision의 attachment |
| attachments.remove | {id,expectedRevision} | {ok:true} |

attachment 필드는 앞 절의 Attachment 정의를 따른다. 위치 메모는 최대 500자다. 생성 시 body·reference 텍스트/코드를 자료로 전달한다. 선택한 텍스트·코드의 전체 바이트 상한은 8 MiB다. 제외한 자료는 보내지 않는다. 이미지는 이 단계에서 로컬 보관과 용도·위치 지정까지 지원한다.

블록 모드는 기존 Markdown 초안을 열 때 heading/code/image/paragraph/raw 원문 조각으로 나눈다. 공백 줄과 줄바꿈 형식을 보존한다. 편집 후 동일 순서로 이어 붙인 결과를 기존 drafts.save와 expectedRevision으로 저장한다. 블록 식별의 유효 범위는 현재 편집 세션이다. 영구 블록 고정, 부분 AI 수정 제안과 수락은 후속 구현에 속한다.

실행용 요청 정의는 contracts/schemas/writing.json, 가져오기와 Markdown 왕복 예시는 contracts/fixtures/attachment-blocks.json에 있다.

## T00e · 선택 블록 고정과 AI 수정 제안

저장된 초안의 상세 응답에는 순서가 있는 `blocks`와 대기 중인 `proposals`가 있다. 각 블록의 `id, type, text, locked`를 저장하고 모든 text를 이어 붙이면 줄바꿈을 포함해 원문과 일치해야 한다. 기존 v4 초안은 ID와 초기 고정 해제 상태를 부여한다. 목록 응답은 기존 요약 형식을 유지한다.

| 호출 | 입력 | 결과 |
|---|---|---|
| drafts.saveBlock | id, blockId, expectedRevision, text | 직접 편집 후 초안 상세 |
| drafts.lock | id, blockId, expectedRevision, locked | 저장된 초안 상세 |
| ai.rewrite | id, blockId, expectedRevision, instruction, provider, model | 제안 한 건 |
| drafts.accept | id, proposalId, expectedRevision | 적용 후 초안 상세 |
| drafts.reject | id, proposalId | 취소 후 초안 상세 |

제안은 id, blockId, baseRevision, before, after, provider, model, instruction을 보관한다. 생성은 저장된 선택 블록, 수정 지시, 동결한 작성 조건만 사용한다. 작성자가 수락할 때 대상, 고정 상태 및 기준 revision을 재검사하고 대상 밖 원문을 보존한다. 취소는 본문을 변경하지 않는다. 고정 변경과 수동 편집에는 저장 버전 검사를 적용한다. 모델 사용량은 제안 생성에 귀속된다. 한글 수정 지시는 공백을 제외한 내용이 있어야 하며 최대 8,000 코드포인트를 허용한다.

제목과 문단은 AI 수정 대상이다. 고정된 블록도 작성자가 직접 수정할 수 있다. 전체 원문 편집에서 고정 블록의 귀속을 판정할 수 없으면 저장을 보류한다.

## T00f · 초안 편집 이력

초안별 revision이 증가할 때 같은 트랜잭션에서 해당 시점의 블록 ID·순서·원문·고정 상태를 기록한다. 스키마 v6으로 이전할 때 기존 초안은 이전 직전의 버전부터 이력을 제공한다. 당시 저장되지 않은 과거 편집은 재구성하지 않는다.

| 메서드 | 인자 | 반환 |
|---|---|---|
| drafts.versions | id | 최신순 요약 배열 |
| drafts.version | id, revision | 요약 및 id, markdown, blocks |
| drafts.restore | id, revision, expectedRevision | 복원 후 StoredDraft |

요약은 revision, createdAt(Unix 초), reason, sourceRevision을 가진다. reason은 baseline(이전 당시 상태), generate, edit, lock, accept, restore 중 하나다. 복원한 경우 sourceRevision은 선택한 과거 버전이고 나머지는 null이다. 현재 버전 복원은 그대로 반환하고 과거 버전 복원은 최신본 뒤에 새 버전으로 추가한다. 복원 시 현재 버전을 검사하고, 오래된 제안은 기존 수락 규칙에 따라 차단한다. 조회·복원은 로컬에서 처리한다.

## T00g · 로컬 블로그 미리보기

미리보기 입력은 현재 편집 버퍼의 Markdown이다. 초안 저장, 새 revision, AI 사용량, 공개 배포를 발생시키지 않는다. 읽기 화면은 공개 Astro 본문의 색·서체·코드 스타일을 공유한다. Markdown 링크는 표시용이며 이미지 위치는 대체 텍스트로 나타낸다. 사용자 HTML을 실행하거나 파일·외부 이미지를 읽지 않는다. 앱과 별도로 읽기 외관을 선택한다. 시스템 외관은 Electron main의 theme.systemAppearance에서 읽는다.

## F03 구조화된 글 생성

전체 생성은 글 유형, 제목, 태그, Markdown 본문과 주장 목록을 한 응답으로 받는다. 엔진은 주장별 분류와 출처 식별자를 읽고 생성에 사용한 자료에서 인용문이 실제로 일치하는지 검사한다. `note`는 원본 메모이고 `attachment:1`부터는 해당 요청에 포함한 텍스트·코드 첨부의 순번이다. 인용 일치는 기술적 사실의 외부 검증과 구분한다.

`drafts.get`의 `generation`은 생성 당시의 `articleType`, `title`, `tags`, `claims`를 제공한다. 각 주장은 `id`, `text`, `kind`, `source`, `quote`, `status`를 갖는다. 출처·인용이 일치하면 `matched`, 확인할 수 없으면 `unverified`다. 이후 본문 수정과 복원에서도 생성 당시의 기록을 유지한다. 이전 버전에서 작성한 초안은 `generation: null`로 연다.
