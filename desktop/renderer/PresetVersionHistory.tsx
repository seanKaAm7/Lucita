import { useEffect, useId, useState } from "react";
import { MarkdownComparison } from "./MarkdownComparison";
import { writing, type Preset, type PresetVersion, type PresetVersionSummary } from "./writing-bridge";
import { presetDateLabel } from "./writing-ui";

export function PresetVersionHistory({ current, disabled, onRestore, onRefresh }: {
  current: Preset;
  disabled: boolean;
  onRestore: (version: number) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <details className="preset-history" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>프리셋 이력</summary>
    {open && <HistoryComparison key={current.id} current={current} disabled={disabled} onRestore={onRestore} onRefresh={onRefresh} />}
  </details>;
}

function HistoryComparison({ current, disabled, onRestore, onRefresh }: {
  current: Preset;
  disabled: boolean;
  onRestore: (version: number) => void;
  onRefresh: () => void;
}) {
  const { id, version } = current;
  const inputId = useId();
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<PresetVersionSummary[] | null>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const [selected, setSelected] = useState<PresetVersion | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setListFailed(false);
    setRows(null);
    writing.listPresetVersions({ id }).then(result => {
      if (!active) return;
      setRows(result);
      setChoice(previous => result.some(row => row.version === previous) ? previous : result[1]?.version ?? null);
    }).catch(() => { if (active) setListFailed(true); });
    return () => { active = false; };
  }, [id, version, attempt]);

  useEffect(() => {
    let active = true;
    setSelected(null);
    setReadFailed(false);
    if (choice !== null) {
      writing.readPresetVersion({ id, version: choice }).then(result => {
        if (active) setSelected(result);
      }).catch(() => { if (active) setReadFailed(true); });
    }
    return () => { active = false; };
  }, [id, choice, attempt]);

  const past = selected?.version === choice ? selected : null;
  if (listFailed) return <p className="panel-error" role="alert">이력을 불러오지 못했어요. <button type="button" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></p>;
  if (!rows) return <p className="writing-field-note" role="status">프리셋 이력을 불러오는 중…</p>;
  if (rows[0]?.version !== version) return <p className="panel-error" role="alert">다른 창에서 프리셋이 바뀌었어요. <button type="button" onClick={onRefresh}>최신 프리셋 불러오기</button></p>;
  if (rows.length < 2) return <p className="writing-field-note">비교할 이전 버전이 없어요.</p>;
  return <div className="preset-history-body">
    <div className="writing-field">
      <label htmlFor={inputId}>비교할 프리셋 버전</label>
      <select id={inputId} value={choice ?? ""} onChange={event => {
        const value = event.currentTarget.value;
        setChoice(value ? Number(value) : null);
      }}>
        <option value="">이전 버전 선택</option>
        {rows.filter(row => row.version !== version).map(row => <option key={row.version} value={row.version}>
          버전 {row.version} · {row.name} · {presetDateLabel(row.createdAt)}
          {row.restoredFrom !== null && ` · 버전 ${row.restoredFrom}에서 복원`}
        </option>)}
      </select>
    </div>
    {readFailed && <p className="panel-error" role="alert">선택한 버전을 불러오지 못했어요. <button type="button" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></p>}
    {choice !== null && !past && !readFailed && <p className="writing-field-note" role="status">선택한 버전을 불러오는 중…</p>}
    {past && <section aria-label="프리셋 버전 비교" className="preset-comparison">
      <div className="preset-comparison-fields">
        <VersionMetadata title={`선택 버전 ${past.version}`} preset={past} />
        <VersionMetadata title={`현재 버전 ${version}`} preset={current} />
      </div>
      <MarkdownComparison before={past.rules} after={current.rules}
        beforeTitle="선택 버전 작성 규칙" afterTitle="현재 버전 작성 규칙" />
    </section>}
    <div className="writing-actions">
      <button type="button" disabled={disabled || !past || past.version >= version} onClick={() => {
        if (past) onRestore(past.version);
      }}>이 버전 복원</button>
      <span className="writing-field-note">선택한 설정을 새 버전으로 저장합니다.</span>
    </div>
  </div>;
}

function VersionMetadata({ title, preset }: { title: string; preset: PresetVersion }) {
  return <div>
    <h4>{title}</h4>
    <dl>
      <dt>이름</dt><dd>{preset.name}</dd>
      <dt>설명</dt><dd>{preset.description || "설명 없음"}</dd>
      <dt>글 유형</dt><dd>{preset.articleType ?? "자동 선택"}</dd>
    </dl>
  </div>;
}
