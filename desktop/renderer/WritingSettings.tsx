import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { ARTICLE_TYPES, writing, type Preset, type WritingRequest } from "./writing-bridge";
import { PresetManager } from "./PresetManager";
import { PresetReuseForm } from "./PresetReuseForm";
import { WritingConstraintEditor, type ConstraintEdit } from "./WritingConstraintEditor";
import { MAX_CONSTRAINT_TEXT, changedConstraintRanges, type ConstraintSelection, type WritingConstraint } from "./writing-constraints";
import { presetDuplicateLabel, useLeaveGuard, writingErrorText as errorText } from "./writing-ui";
import "./writing-settings.css";

export type WritingSettingsHandle = { addSelected: () => boolean; showConditions: () => void };

export default function WritingSettings({ noteId, noteText, readSelection, saveNote, ref }: {
  noteId: string;
  noteText: string;
  readSelection: () => ConstraintSelection | null;
  saveNote: () => Promise<boolean>;
  ref: Ref<WritingSettingsHandle>;
}) {
  const [stored, setStored] = useState<WritingRequest | null>(null);
  const [draft, setDraft] = useState<WritingRequest | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [conditionEdit, setConditionEdit] = useState<ConstraintEdit | null>(null);
  const [conditionsOpen, setConditionsOpen] = useState(true);
  const [reuseOpen, setReuseOpen] = useState(false);
  const panel = useRef<HTMLDetailsElement>(null);
  const reuseButton = useRef<HTMLButtonElement>(null);
  const requestPicker = useRef<HTMLSelectElement>(null);
  const requestSave = useRef(false);
  const conditions = draft?.constraints ?? [];
  const changedRanges = changedConstraintRanges(conditionEdit ? [...conditions.filter(item => item.id !== conditionEdit.item.id), conditionEdit.item] : conditions, noteText);
  const dirty = draft !== null && stored !== null &&
    ((["mustInclude","exclude","instructions","presetId","presetVersion","articleType"] as const).some(key => draft[key] !== stored[key]) ||
      JSON.stringify(draft.constraints) !== JSON.stringify(stored.constraints));
  function showWriting() {
    if (panel.current) panel.current.open = true;
  }
  useLeaveGuard(dirty || busy || conditionEdit !== null || reuseOpen, () => {
    showWriting();
    if (conditionEdit) {
      setConditionsOpen(true);
      setMessage("작성 조건 편집을 완료하거나 취소해 주세요.");
    } else setMessage(reuseOpen ? "새 프리셋 만들기를 완료하거나 닫아 주세요."
      : "이 메모의 작성 요청을 저장하거나 변경 취소를 눌러 주세요.");
  });
  useImperativeHandle(ref, () => ({
    showConditions() {
      if (panel.current) panel.current.open = true;
      setConditionsOpen(true);
    },
    addSelected() {
      const selection = readSelection();
      if (!selection) return false;
      if (panel.current) panel.current.open = true;
      setConditionsOpen(true);
      if (!draft || requestSave.current || busy || conflict || reuseOpen) {
        setMessage("작성 요청의 저장 상태를 확인해 주세요.");
      } else if (conditionEdit) {
        setMessage("열려 있는 작성 조건을 완료하거나 취소해 주세요.");
      } else if (conditions.length >= 32) {
        setMessage("작성 조건은 32개까지 저장할 수 있어요.");
      } else {
        setConditionEdit({ item: { id: crypto.randomUUID(), kind: "must_include_meaning", ...selection }, editing: false });
        setMessage("");
      }
      return true;
    },
  }));
  useEffect(() => {
    let current = true;
    setBusy(true); setLoadFailed(false);
    Promise.all([writing.getRequest({noteId}), writing.listPresets()]).then(([request, list]) => {
      if (current) { setStored(request); setDraft(request); setPresets(list); setMessage(""); setConflict(false); }
    }).catch(e => { if (current) { setMessage(errorText(e)); setLoadFailed(true); } })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [noteId, attempt]);
  async function save() {
    if (!draft || !stored || conditionEdit || requestSave.current) return;
    requestSave.current = true;
    setBusy(true); setMessage("");
    try {
      const {mustInclude,exclude,instructions,presetId,presetVersion,articleType,constraints} = draft;
      if (constraints.some(item => item.range) && !await saveNote()) {
        setMessage("메모를 저장한 뒤 작성 요청을 다시 저장해 주세요.");
        return;
      }
      const result = await writing.saveRequest({noteId,expectedRevision:stored.revision,mustInclude,exclude,instructions,presetId,presetVersion,articleType,constraints});
      setStored(result); setDraft(result); setMessage("작성 요청을 저장했습니다.");
    } catch (e) { setMessage(errorText(e)); setConflict(/\bCONFLICT\b/.test(String(e))); }
    finally { setBusy(false); requestSave.current = false; }
  }
  function startConstraint(item?: WritingConstraint) {
    setMessage("");
    setConditionEdit(item ? { item, editing: true } : {
      item: { id: crypto.randomUUID(), kind: "must_include_meaning", text: "", range: null },
      editing: false,
    });
  }
  function applyConstraint() {
    if (!draft || !conditionEdit || changedRanges.has(conditionEdit.item.id)) return;
    const { item, editing } = conditionEdit;
    if (!item.text.trim() || [...item.text].length > MAX_CONSTRAINT_TEXT) return;
    setDraft({ ...draft, constraints: editing ? conditions.map(entry => entry.id === item.id ? item : entry) : [...conditions, item] });
    setConditionEdit(null);
    setMessage("");
  }
  function applyPreset(preset: Preset | null) {
    setDraft(current => current && {
      ...current,
      presetId: preset?.id ?? null,
      presetVersion: preset?.version ?? null,
      presetName: preset?.name ?? null,
      presetRules: preset?.rules ?? null,
      presetArticleType: preset?.articleType ?? null,
    });
  }
  function openReuse() {
    if (conditionEdit) {
      setMessage("작성 조건 편집을 완료하거나 취소해 주세요.");
      return;
    }
    if (dirty || conflict) {
      setMessage(conflict ? "저장본을 다시 불러온 뒤 시도해 주세요." : "작성 요청을 먼저 저장해 주세요.");
      return;
    }
    setMessage("");
    setReuseOpen(true);
  }
  function closeReuse(focus: "opener" | "picker" = "opener") {
    setReuseOpen(false);
    requestAnimationFrame(() => (focus === "opener" ? reuseButton.current : requestPicker.current)?.focus());
  }
  function updatePreset(changed: Preset) {
    setPresets(current => {
      const rows = current.map(preset => preset.id === changed.id ? changed
        : changed.isDefault && preset.isDefault ? { ...preset, isDefault: false } : preset);
      return rows.some(preset => preset.id === changed.id) ? rows : [...rows, changed];
    });
  }
  const keyOf = (id: string | null, version: number | null) => id ? id + ":" + version : "";
  const key = draft ? keyOf(draft.presetId,draft.presetVersion) : "";
  const available = presets.filter(p => !p.archived);
  const pinnedOnly = key && !available.some(p => keyOf(p.id,p.version) === key);
  const tooLong = draft && [draft.mustInclude,draft.exclude,draft.instructions].some(s => [...s].length > 8000);
  return <details ref={panel} className="writing-settings">
    <summary>작성 요청{dirty ? " · 저장 전" : ""}</summary>
    {draft && <fieldset disabled={busy || reuseOpen} onChangeCapture={() => { if (!conflict) setMessage(""); }}>
      <div className="writing-field-pair">
        <div className="writing-field">
          <label htmlFor="request-preset">작성 프리셋</label>
          <select ref={requestPicker} id="request-preset" value={key} onChange={event => {
            const preset = available.find(item => keyOf(item.id,item.version) === event.target.value);
            applyPreset(preset ?? null);
          }}>
            <option value="">프리셋 없음</option>
            {pinnedOnly && draft.presetId && <option value={key}>
              {draft.presetName} · v{draft.presetVersion} (고정됨)
              {presetDuplicateLabel({ id: draft.presetId, name: draft.presetName ?? "" }, presets)}
            </option>}
            {available.map(p => <option key={p.id} value={keyOf(p.id,p.version)}>{p.name} · v{p.version}{presetDuplicateLabel(p, presets)}</option>)}
          </select>
        </div>
        <div className="writing-field">
          <label htmlFor="request-article-type">글 유형</label>
          <select
            id="request-article-type"
            value={draft.articleType ?? ""}
            aria-describedby={draft.articleType == null ? "request-article-type-note" : undefined}
            onChange={event => {
              const value = event.target.value;
              const articleType = value === "auto" ? value : ARTICLE_TYPES.find(type => type === value) ?? null;
              setDraft({...draft, articleType});
            }}
          >
            <option value="">프리셋 따르기</option>
            <option value="auto">이 글만 자동</option>
            {ARTICLE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
          {draft.articleType == null && (
            <span className="writing-field-note" id="request-article-type-note">
              {draft.presetId ? `프리셋 기본값 · ${draft.presetArticleType ?? "자동 선택"}` : "프리셋을 지정하지 않으면 자동 선택합니다."}
            </span>
          )}
        </div>
      </div>
      {draft.presetRules && <p className="pinned-rules">{draft.presetRules}</p>}
      {([["mustInclude","꼭 담을 내용"],["exclude","제외할 내용"],["instructions","이 글의 추가 요청"]] as const).map(([field,label]) =>
        <div className="writing-field" key={field}>
          <label htmlFor={field}>{label}</label>
          <textarea id={field} rows={2} value={draft[field]} aria-describedby={field === "exclude" ? "exclude-request-note" : undefined}
            onChange={e => setDraft({...draft,[field]:e.target.value})} />
          {field === "exclude" && <span className="writing-field-note" id="exclude-request-note">이 지시는 AI에 전달합니다. 보낼 수 없는 문구는 작성 조건에서 ‘제외’로 지정하세요.</span>}
        </div>)}
      <WritingConstraintEditor items={conditions} changedRanges={changedRanges}
        edit={conditionEdit} disabled={busy || conflict} readSelection={readSelection}
        onStart={startConstraint} onChange={item => setConditionEdit(current => current && { ...current, item })}
        onApply={applyConstraint} onRemove={id => { setDraft({ ...draft, constraints: conditions.filter(item => item.id !== id) }); setMessage(""); }}
        onCancel={() => { setConditionEdit(null); setMessage(""); }}
        open={conditionsOpen} onToggle={setConditionsOpen} />
      <div className="writing-actions">
        {tooLong && <p role="alert">각 요청은 8,000자까지 저장할 수 있습니다.</p>}
        <button disabled={!dirty || !!tooLong || conflict || !!conditionEdit || changedRanges.size > 0} onClick={() => void save()}>작성 요청 저장</button>
        {dirty && <button disabled={!!conditionEdit} onClick={() => { setDraft(stored); setMessage(""); }}>변경 취소</button>}
        <button type="button" ref={reuseButton} onClick={openReuse}>새 프리셋으로 저장</button>
      </div>
      {changedRanges.size > 0 && !conditionsOpen && <p className="panel-error">작성 조건을 열어 바뀐 메모 범위를 확인해 주세요.</p>}
    </fieldset>}
    {reuseOpen && stored && <PresetReuseForm noteId={noteId} expectedRevision={stored.revision} onCreated={updatePreset}
      onChoose={preset => {
        applyPreset(preset);
        setMessage("이 글에 새 프리셋을 선택했어요. 작성 요청을 저장하면 적용됩니다.");
        closeReuse("picker");
      }} onClose={() => closeReuse()}
      onRefresh={() => { setReuseOpen(false); setAttempt(value => value + 1); }} />}
    {message && <p role="status">{message}</p>}
    {(loadFailed || (conflict && !dirty)) && <button disabled={busy} onClick={() => setAttempt(a => a + 1)}>저장본 다시 불러오기</button>}
    {draft && <PresetManager presets={presets} onChanged={updatePreset} showWriting={showWriting} disabled={busy || reuseOpen}
      reload={async () => {
        const rows = await writing.listPresets();
        setPresets(rows);
        return rows;
      }} />}
  </details>;
}
