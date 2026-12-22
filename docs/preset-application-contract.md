# T00n · 초안에 프리셋 적용

계획서 5.5, 5.6, 7.6과 13.0의 F27을 구현한다. 프리셋 선택은 로컬 미리보기다. 수락 전에는 초안 본문과 버전이 바뀌지 않는다. 생성 당시 설정, 메모의 작성 요청, 기본 프리셋은 수락 후에도 그대로 둔다.

## IPC와 저장

- `drafts.previewPreset({id, expectedRevision, presetId, presetVersion})`은 전송 시 쓰이는 `{presetRules, articleType, requestRevision}`을 로컬에서 계산한다. 생성 시점과 현재의 제외 조건을 함께 적용한다. 키체인과 모델에 접근하지 않고 사용량을 기록하지 않는다. 보관된 프리셋과 버전 불일치는 거절한다.
- `ai.applyPreset({id, expectedRevision, presetId, presetVersion, requestRevision, blockId, provider, model})`은 `PresetProposal` 하나를 반환한다. `id`는 초안, `blockId`는 선택한 블록의 ID이며 null이면 글 전체를 뜻한다. 프리셋의 현재 활성 버전과 미리 본 메모의 작성 요청 버전(0 이상 정수)을 명시해야 한다. 기존 생성 및 수정과 동시에 실행하지 않는다.
- `PresetChange`는 `{presetId, presetVersion, presetName, presetRules, articleType, blockId, provider, model}`이다. 규칙은 전송용으로 가린 문자열이다. 글 유형은 글별 선택을 우선하고 프리셋을 상속할 때 새 프리셋의 유형을 사용한다. 자동이거나 유형을 정하지 않으면 기존 생성 유형을 유지한다. 유형 정보가 없으면 null이다.
- `PresetProposal`은 PresetChange에 `{id, baseRevision, changes: [{blockId, before, after}]}`를 더한다. 변경된 블록만 원본 순서로 제공한다. 변경이 전혀 없으면 `NO_CHANGES`다. `drafts.get` 및 전체 초안 반환값에 `presetProposals`(대기 중인 제안 배열, 최신순)와 `presetChange`(해당 버전 수락 정보 또는 null)를 추가한다. `drafts.version`에도 `presetChange`를 제공한다. 일반 수정안은 그대로 둔다.
- `drafts.acceptPreset({id, proposalId, expectedRevision})`은 변경 전체를 하나의 새 초안 버전으로 저장한다. 이력 사유는 `accept`다. `drafts.rejectPreset({id, proposalId})`은 오래된 제안도 취소할 수 있고 버전을 추가하지 않는다. 두 응답은 저장된 초안이다.
- SQLite v12에 대기·수락·취소 상태, 제안과 수락 버전을 연결한다. 이전 버전의 초안, 작성 조건 검수 이력과 일반 수정안은 유지한다. 이미 받은 제안은 프리셋 편집·보관 뒤에도 요청한 버전을 사용한다. 초안 버전이나 검수 상태가 달라지면 수락하지 않는다.

## 전송과 검증

1. 전송 직전과 응답 저장 시 모델, 최신 활성 프리셋 버전, 초안 버전, 검수 상태와 최신 작성 요청을 검사한다. 대기 중 변경은 `CONFLICT`다. 글 전체는 고정되지 않은 비어 있지 않은 제목과 문단만 다룬다. 한 블록은 기존 고정·유형 검사를 사용한다. 대상이 없으면 `BLOCK_UNSUPPORTED`다.
2. 공통 제공자의 `generate`를 한 번 호출한다. 사용자 입력은 JSON `{"blocks":[{"index":0,"type":"paragraph","text":"…"}]}`이며 index는 전송 대상만 0부터 순서대로 센다. 블록 끝 구분 줄은 로컬에 남긴다. 지시문에는 새 프리셋과 글별 작성 조건, 고정된 문체 규칙을 사용한다. 메모 원본, 첨부, 문체 예시, 프리셋 이름·설명, 로컬 식별자, 비대상 블록 본문은 추가로 보내지 않는다.
3. 전송용 규칙에 생성 당시와 현재의 제외 조건을 함께 적용한다. 대상 본문이 제외 문구와 겹치면 블록 경계에 걸친 경우도 전송 전에 차단한다. 반환 형식은 JSON `{"blocks":[{"index":0,"text":"…"}]}`만 허용한다. 개수, 순서, 정수 인덱스, 필드, 블록 유형과 경계, 길이를 검사한다. 형식 오류는 `AI_INVALID_RESPONSE`다. 응답을 받았다면 형식 오류나 충돌 시에도 사용량을 한 번 기록한다.
4. 제안 생성과 수락 모두에서 각 블록의 원문 유지, 글 전체의 제외 조건과 원문 유지, 최신 제외 문구, 블록 ID와 고정 상태를 검사한다. 조건 위반은 `CONSTRAINT_CONFLICT`다. 의미 유지는 기존 검수 결과를 새 버전에 맞춰 재판정한다. 자동으로 사용자 확인을 부여하지 않는다.

## 실제 화면과 회귀 검증

초안 편집기의 ‘프리셋 변경’에서 ‘수정용 프리셋’을 선택하고 규칙, 버전과 전송 범위를 확인한다. ‘선택 문단에 적용’과 ‘글 전체에 적용’에서만 전송한다. 변경 비교에는 ‘프리셋 변경 수락’과 ‘프리셋 변경 취소’를 제공한다. 미저장·오래된 버전, 보관된 프리셋과 비대상 블록을 구분한다. 임시 데이터에서 한글과 키보드, 라이트와 560px 다크, 재실행, 두 제공자의 합성 응답과 사용량을 확인한다.
