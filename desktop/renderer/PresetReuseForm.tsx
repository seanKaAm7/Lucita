import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { writing, type Preset, type PresetReusePreview } from "./writing-bridge";

export function PresetReuseForm({ noteId, expectedRevision, onCreated, onChoose, onClose, onRefresh }: {
  noteId: string;
  expectedRevision: number;
  onCreated: (preset: Preset) => void;
  onChoose: (preset: Preset) => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [preview, setPreview] = useState<PresetReusePreview | null>(null);
  const [saved, setSaved] = useState<Preset | null>(null);
  const [name, setName] = useState("");
  const [includeRules, setIncludeRules] = useState(false);
  const [includeArticleType, setIncludeArticleType] = useState(false);
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<"preview" | "save" | "conflict" | null>(null);
  const pending = useRef(false);
  const nameField = useRef<HTMLInputElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const tooLong = [...name].length > 80;
  const canSave = preview !== null && name.trim() !== "" && !tooLong && !composing &&
    (includeRules || includeArticleType) && error !== "conflict";

  useLayoutEffect(() => { nameField.current?.focus(); }, []);
  useLayoutEffect(() => { if (saved) applyButton.current?.focus(); }, [saved]);

  useEffect(() => {
    let active = true;
    setPreview(null);
    setError(null);
    writing.previewFromWritingSettings({ noteId, expectedRevision }).then(result => {
      if (active) setPreview(result);
    }).catch(error => {
      if (active) setError(/\bCONFLICT\b/.test(String(error)) ? "conflict" : "preview");
    });
    return () => { active = false; };
  }, [noteId, expectedRevision, attempt]);

  async function save() {
    if (!canSave || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await writing.saveFromWritingSettings({ noteId, expectedRevision, name, includeRules, includeArticleType });
      setSaved(result);
      onCreated(result);
    } catch (error) {
      setError(/\bCONFLICT\b/.test(String(error)) ? "conflict" : "save");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="preset-reuse" aria-labelledby="preset-reuse-heading">
    <h3 id="preset-reuse-heading">현재 글에서 새 프리셋 만들기</h3>
    {saved ? <>
      <p role="status"><strong>{saved.name}</strong> 프리셋을 저장했어요. 이 글에도 적용할까요?</p>
      <div className="writing-actions">
        <button ref={applyButton} type="button" onClick={() => onChoose(saved)}>이 글에 적용</button>
        <button type="button" onClick={onClose}>나중에 선택</button>
      </div>
    </> : <fieldset disabled={busy}>
      <p className="writing-field-note">복사할 항목을 선택하세요. 메모, 첨부, 글별 조건은 복사하지 않습니다.</p>
      <div className="writing-field">
        <label htmlFor="reuse-preset-name">새 프리셋 이름</label>
        <input ref={nameField} id="reuse-preset-name" value={name} maxLength={160}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onChange={event => setName(event.currentTarget.value)} />
      </div>
      {tooLong && <p className="panel-error" role="alert">이름은 80자까지 저장할 수 있어요.</p>}
      {!preview && !error && <p className="writing-field-note" role="status">복사할 설정을 불러오는 중…</p>}
      {preview && <div className="preset-copy-options">
        <div className="preset-copy-option">
          <label><input type="checkbox" checked={includeRules} disabled={!preview.rules}
            onChange={event => setIncludeRules(event.currentTarget.checked)} />작성 규칙 복사</label>
          {preview.rules ? <pre className="preset-copy-rules" tabIndex={0} aria-label="복사할 작성 규칙">{preview.rules}</pre>
            : <p className="writing-field-note">복사할 작성 규칙이 없어요.</p>}
        </div>
        <div className="preset-copy-option">
          <label><input type="checkbox" checked={includeArticleType}
            onChange={event => setIncludeArticleType(event.currentTarget.checked)} />글 유형 복사</label>
          <p>{preview.articleType ?? "자동 선택"}</p>
        </div>
      </div>}
      {error && <p className="panel-error" role="alert">
        {error === "conflict" ? "다른 창에서 작성 요청이 바뀌었어요. 이 창에서 저장본을 다시 불러온 뒤 재시도해 주세요."
          : error === "preview" ? "복사할 설정을 불러오지 못했어요." : "새 프리셋을 저장하지 못했어요. 다시 시도해 주세요."}
      </p>}
      <div className="writing-actions">
        {error === "preview" && <button type="button" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button>}
        {error === "conflict" && <button type="button" onClick={onRefresh}>최신 작성 요청 불러오기</button>}
        <button type="button" disabled={!canSave} onClick={() => void save()}>{busy ? "프리셋 저장 중…" : "새 프리셋 저장"}</button>
        <button type="button" disabled={composing} onClick={onClose}>닫기</button>
      </div>
    </fieldset>}
  </section>;
}
