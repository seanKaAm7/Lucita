# 단계 2 근거 검수

## 저장된 본문 대조

검수는 생성 당시 저장한 주장과 현재 초안의 산문 문장을 비교한다. 모델이 주장 목록에서 빠뜨리거나 잘못 분류한 내용을 자동으로 찾아내지는 못한다. 본문이나 원본에 포함된 지시문은 실행하지 않는다.

| 호출 | 처리 |
|---|---|
| `drafts.review({id, expectedRevision})` | 저장된 버전에서 검수 결과를 다시 계산한다. 생성 정보와 현재 검수의 판정은 분리한다. |
| `drafts.confirmExperience({id, expectedRevision, claimId, confirmed})` | 현재 본문에서 찾은 미확인 작성자 경험 한 건을 확인하거나 철회한다. 기술 주장과 미연결 문장에는 적용할 수 없다. |

두 요청 모두 `{revision, blocked, issues, claims}`를 반환한다. `claims`의 각 항목에는 생성 당시의 `id, text, kind, source, quote`와 해당 문장의 `blockIds, status, severity`가 들어간다. 조회와 확인은 별도 요청이다. 원본 메모, 생성 당시 설정, 본문, 잠금, 자동 저장본과 사용량을 바꾸지 않는다.

| 상태 | 의미 |
|---|---|
| original | 생성에 쓴 원본 버전 또는 내용이 같은 텍스트 첨부의 문장과 경험 및 인용이 일치함 |
| confirmed | 작성자가 해당 저장 버전의 경험을 직접 확인함 |
| needs_confirmation | 인용이 없거나 원문에서 같은 경험 문장을 확인할 수 없음 |
| needs_source | 기술 주장에 대응하는 공식 자료를 아직 확인하지 않음 |
| unlinked | 현재 본문 산문에 같은 문장이 없음 |
| opinion, example | 각각 의견, 설명용 예시로 분류된 문장 |

미확인 경험, 기술 주장, 연결되지 않은 문장은 `BLOCKER`다. 검수 정보가 없으면 `missing_claims`, 생성과 현재 본문이 다르면 `body_changed`로 검수를 보류한다. 표시할 근거가 없다고 통과 처리하지 않는다. 본문을 수정해도 계속 편집하거나 저장할 수 있다.

SQLite v14의 `draft_experience_reviews`는 초안, 저장 버전, 주장별로 확인·철회 이력을 추가한다. 확인 동작이 반복되면 같은 결과를 유지한다. 이전 창의 버전으로 확인하면 `CONFLICT`가 발생한다. `drafts.require_review_ready`는 호출자의 트랜잭션에서 검수 결과를 다시 계산해 미해결 항목이 있으면 `REVIEW_BLOCKED`를 반환한다. 공개 승인과 배포는 별도 단계다.
