# T00m · 프리셋 재사용과 버전 복원

계획서 5.4~5.6, 7.9, 13.0의 프리셋 관리 범위다. 각 메모와 초안은 생성 시점의 버전을 계속 사용한다.

## 이름, 설명과 이력

SQLite v11의 프리셋 버전에 `description`(기본 빈 문자열, 최대 500자), `createdAt`(Unix 초 또는 null), `restoredFrom`(복원한 원래 버전 또는 null)을 추가한다. 이전 저장본에서 알 수 없는 시각은 null로 둔다. 기존 `Preset` 반환값에도 세 필드를 추가한다. `presets.create`와 `presets.edit`는 선택 필드 `description`을 받는다. 편집할 때 생략하면 기존 값을 보존한다. 설명은 사용자가 프리셋을 찾는 용도이며 AI에 전달하지 않는다.

| 렌더러 호출 | IPC | 결과 |
|---|---|---|
| listPresetVersions({id}) | presets.versions | 최신순 `{version,name,articleType,createdAt,restoredFrom}[]` |
| readPresetVersion({id,version}) | presets.version | 위 요약에 `id,description,rules`를 더한 한 버전 |
| restorePreset({id,version,expectedVersion}) | presets.restore | 선택한 과거의 이름·설명·규칙·유형을 새 버전으로 저장한 Preset |

보관과 기본 지정 상태는 복원으로 바뀌지 않는다. 같은 버전 복원은 INVALID_PARAMS, 사라진 프리셋 또는 버전은 NOT_FOUND, 기대 버전이 맞지 않으면 CONFLICT다. 목록 검색은 이름과 설명을 사용한다. 같은 이름은 화면에서 식별할 수 있게 구분한다. 기본 프리셋을 보관한 경우 기본 지정 해제를 표시한다.

## 현재 글에서 새 프리셋 만들기

1. `previewFromWritingSettings({noteId,expectedRevision})` → `presets.previewFromWritingSettings`는 저장된 작성 요청의 `{rules,articleType}`만 반환한다. 글별 유형이 우선하고 자동은 null이다. 규칙은 연결된 프리셋의 고정 버전에서 읽는다. 글별 제외 문구는 `ai_constraint_inputs.Exclusions`로 가린다. 가린 결과가 8,000자를 넘으면 규칙을 복사할 수 없도록 `rules`에 빈 문자열을 반환한다.
2. 이름은 빈칸으로 시작한다. 사용자가 규칙과 글 유형 중 복사할 항목을 선택하고 실제 저장할 값을 검토한다. 미저장 설정은 먼저 저장할 수 있게 안내한다.
3. `saveFromWritingSettings({noteId,expectedRevision,name,includeRules,includeArticleType})` → `presets.saveFromWritingSettings`는 같은 조건을 엔진에서 다시 읽어 새 Preset을 반환한다. 선택하지 않은 규칙은 빈 문자열, 유형은 null이다. 두 항목을 모두 선택하지 않으면 INVALID_PARAMS다. 현재 요청 버전이 달라졌으면 CONFLICT로 거절한다.
4. 저장 경로는 선택한 규칙과 유형 및 새 이름만 허용한다. 메모, 글 제목, 개인 문체, 글별 추가 요청, 필수·제외 항목과 첨부는 복사하지 않는다. 작성 요청을 자동 변경하지 않으며 새 프리셋을 이 글에 적용할지는 작성자가 정한다. 선택 시 기존 글별 조건은 보존한다. 적용 후 작성 요청을 저장해야 연결이 확정된다.
