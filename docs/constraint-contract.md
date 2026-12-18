# T00l · F22 원본 범위와 반영 확인

## 작성 요청

`requests.save`의 선택 필드 `constraints`는 최대 32개다. 생략하면 직전 설정을 유지하고 빈 배열은 모두 해제한다. `requests.get`, 저장 결과와 스냅샷은 항상 배열을 반환한다. 새 메모는 빈 배열로 시작한다. 기존의 `mustInclude`, `exclude`, `instructions`는 자연어 작성 요청으로 유지한다.

| 필드 | 허용 값 |
|---|---|
| id | 한 요청 안에서 고유한 1~64자 문자열. `legacy-include`, `legacy-exclude`는 예약한다. |
| kind | `must_include_meaning` 의미 유지, `preserve_verbatim` 원문 유지, `exclude` 제외 |
| text | 공백만 있는 입력을 제외한 1~8,000자. 저장할 때 앞뒤 공백을 보존한다. |
| range | 직접 입력은 null. 선택한 메모 범위는 `{start,end}`다. CRLF와 CR을 LF로 바꾼 메모에서 유니코드 코드 포인트로 계산한다. 시작점은 포함하고 끝점은 제외한다. |

선택한 원문과 범위의 해시를 요청 버전별로 보존한다. 화면은 한글 조합 중 선택을 확정하지 않는다. 저장 시 범위 원문을 검사하고 생성 직전 다시 검사한다. 내용이 바뀌었으면 `CONSTRAINT_STALE`, 포함할 문구와 제외할 문구가 겹치면 `CONSTRAINT_CONFLICT`로 중단한다. 원본을 변경하지 않고 작성자가 범위를 다시 선택하거나 항목을 제거할 수 있다.

## AI 입력과 편집

새 배열에서 제외로 지정한 문구는 원문을 모델에 보내지 않는다. 같은 문구가 여러 번 나와도 메모, 첨부, 작성 규칙과 문체 예시에서 가린다. 새 제외 항목 자체는 모델 조건에 넣지 않는다. 기존 자연어 제외 지시는 AI에 전송된다는 점을 UI에서 구분한다. 의미·원문 유지 항목은 `constraints`에 `{kind,text}`로 전달한다. 가린 내용은 생성 근거로 인정하지 않는다. 전송할 자료가 남지 않으면 `EMPTY_NOTE`를 반환한다. 블록 수정은 생성 당시 설정을 사용하며 원문 유지 구간 훼손이나 제외 문구 재전송을 차단한다.

## 초안 검수

`drafts.get` 및 저장·복원 등 초안 전체 응답에 `constraintResults`를 반환한다. 각 항목은 원래 `{id,kind,text,range}`에 `{state,blockIds,reviewRevision}`을 더한다. 비어 있지 않은 기존 `mustInclude`와 `exclude`도 각각 `legacy-include`와 `legacy-exclude`로 표시한다. 작성 조건은 초안 스냅샷에 고정하며 검수 기준은 저장된 초안이다.

- 의미 유지는 `needs_confirmation`으로 시작한다. 문장이 일치하면 후보 블록을 보여 주고 작성자가 반영 문단을 선택해 확인한다. 키워드 일치로 충족 판정하지 않는다.
- 원문 유지는 본문에서 원문 전체의 연속 일치로 `fulfilled` 또는 `missing`을 판정한다. 여러 블록에 걸친 범위도 연결한다.
- 제외 문구가 본문, 제목, 태그 또는 주장·인용에 남으면 `conflict`다. 본문에 있으면 위치를 연결한다. 없으면 명시한 문구는 `fulfilled`, 자연어 제외 지시는 `needs_confirmation`이다.
- `drafts.reviewConstraint({id,expectedRevision,constraintId,expectedReviewRevision,action,blockId})`는 최신 초안 전체를 반환한다. `confirm`은 의미 유지에 실제 블록 ID를 요구한다. 자연어 제외 지시 확인은 null이다. `waive`는 필수 해제이며 제외에 허용하지 않는다. 결과는 `waived_by_user`다. `reset`은 작성자의 확인과 해제를 취소한다. 해제와 취소 시 blockId는 null이다.
- 확인·해제 이력을 남기고 항목별 reviewRevision을 0부터 증가시킨다. 경합 시 `CONFLICT`로 거절한다. 검수만으로 본문·이력 버전과 사용량은 바뀌지 않는다. 편집 후에는 상태를 다시 판정하고 과거 판정을 변경된 본문에 그대로 적용하지 않는다.
