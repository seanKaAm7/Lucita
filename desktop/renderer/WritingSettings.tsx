import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { ARTICLE_TYPES, writing, type ArticleType, type Preset, type WritingRequest } from "./writing-bridge";
import { WritingConstraintEditor, type ConstraintEdit } from "./WritingConstraintEditor";
import { MAX_CONSTRAINT_TEXT, changedConstraintRanges, type ConstraintSelection, type WritingConstraint } from "./writing-constraints";
import "./writing-settings.css";

function useLeaveGuard(dirty: boolean, onBlocked: () => void) {
  useEffect(() => {
    if (!dirty) return;
    function guard(event: Event) { event.preventDefault(); onBlocked(); }
    window.addEventListener("devlog:before-note-change", guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener("devlog:before-note-change", guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, [dirty, onBlocked]);
}

function errorText(error: unknown) {
  const message = String(error);
  if (message.includes("CONSTRAINT_STALE")) return "메모가 바뀌었어요. 작성 조건에서 범위를 다시 지정해 주세요.";
  if (message.includes("CONSTRAINT_CONFLICT")) return "포함할 내용과 제외할 내용이 겹쳐요. 작성 조건을 확인해 주세요.";
  return /\bCONFLICT\b/.test(message)
    ? "다른 창에서 변경했습니다. 입력한 내용을 따로 보관한 뒤 저장본을 다시 불러오세요."
    : "저장소에 연결하지 못했습니다. 다시 시도해 주세요.";
}

function PresetManager({presets, reload}: {presets: Preset[]; reload: () => Promise<void>}) {
  const [selection, select] = useState<Preset | null>(null);
  const [name, setName] = useState("");
  const [rules, setRules] = useState("");
  const [articleType, setArticleType] = useState<ArticleType | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const edited = name !== (selection?.name ?? "") || rules !== (selection?.rules ?? "") ||
    articleType !== (selection?.articleType ?? null);
  const dirtyMessage = () => setMessage("프리셋을 저장하거나 변경 취소를 눌러 주세요.");
  useLeaveGuard(edited || busy, dirtyMessage);
  function show(preset: Preset | null) {
    select(preset);
    setName(preset?.name ?? "");
    setRules(preset?.rules ?? "");
    setArticleType(preset?.articleType ?? null);
    setMessage("");
  }
  async function run(action: () => Promise<Preset | null>) {
    setBusy(true); setMessage("");
    try {
      const next = await action();
      show(next); await reload(); setMessage("프리셋을 저장했습니다.");
    } catch (e) { setMessage(errorText(e)); await reload().catch(() => {}); }
    finally { setBusy(false); }
  }
  const options = presets.map(p => <option key={p.id} value={p.id}>{p.name}{p.isDefault ? " · 기본" : ""}{p.archived ? " · 보관됨" : ""}</option>);
  return <details className="preset-manager"><summary>프리셋 관리</summary>
    <fieldset disabled={busy} onChangeCapture={() => setMessage("")}>
      <div className="writing-field">
        <div className="writing-field-label">
          <label htmlFor="manage-preset">관리할 프리셋</label>
          {selection && <span className="writing-field-note">버전 {selection.version}</span>}
        </div>
        <select id="manage-preset" value={selection?.id ?? ""} onChange={e => {
        if (edited) return dirtyMessage();
        show(presets.find(p => p.id === e.target.value) ?? null);
      }}><option value="">새 프리셋</option>{options}</select></div>
      <div className="writing-field-pair">
        <div className="writing-field"><label htmlFor="preset-name">프리셋 이름</label><input id="preset-name" value={name} maxLength={80} onChange={e => setName(e.target.value)} /></div>
        <div className="writing-field">
          <label htmlFor="preset-article-type">기본 글 유형</label>
          <select id="preset-article-type" value={articleType ?? ""} onChange={event => {
            setArticleType(ARTICLE_TYPES.find(type => type === event.target.value) ?? null);
          }}>
            <option value="">자동 선택</option>
            {ARTICLE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </div>
      </div>
      <div className="writing-field"><label htmlFor="preset-rules">작성 규칙</label><textarea id="preset-rules" rows={3} value={rules} onChange={e => setRules(e.target.value)} /></div>
      {[...rules].length > 8000 && <p role="alert">작성 규칙은 8,000자까지 저장할 수 있습니다.</p>}
      <div className="writing-actions">
        <button disabled={!name.trim() || !edited || [...rules].length > 8000} onClick={() => void run(() => selection
          ? writing.editPreset({id:selection.id,expectedVersion:selection.version,name,rules,articleType})
          : writing.createPreset({name,rules,articleType}))}>프리셋 저장</button>
        {edited && <button onClick={() => show(presets.find(p => p.id === selection?.id) ?? null)}>변경 취소</button>}
        {selection && !edited && <>
          <button onClick={() => void run(() => writing.createPreset({name:[...name].slice(0,75).join("") + " 복사본",rules,articleType}))}>복제</button>
          {!selection.archived && <button onClick={() => void run(async () => {
            await writing.defaultPreset({id:selection.isDefault ? null : selection.id});
            return {...selection,isDefault:!selection.isDefault};
          })}>{selection.isDefault ? "기본값 해제" : "기본값 지정"}</button>}
          <button onClick={() => void run(() => writing.archivePreset({id:selection.id,archived:!selection.archived}))}>{selection.archived ? "보관 해제" : "보관"}</button>
        </>}
      </div>
    </fieldset>{message && <p role="status">{message}</p>}
  </details>;
}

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
  const panel = useRef<HTMLDetailsElement>(null);
  const requestSave = useRef(false);
  const conditions = draft?.constraints ?? [];
  const changedRanges = changedConstraintRanges(conditionEdit ? [...conditions.filter(item => item.id !== conditionEdit.item.id), conditionEdit.item] : conditions, noteText);
  const dirty = draft !== null && stored !== null &&
    ((["mustInclude","exclude","instructions","presetId","presetVersion","articleType"] as const).some(key => draft[key] !== stored[key]) ||
      JSON.stringify(draft.constraints) !== JSON.stringify(stored.constraints));
  useLeaveGuard(dirty || busy || conditionEdit !== null, () => {
    if (panel.current) panel.current.open = true;
    if (conditionEdit) {
      setConditionsOpen(true);
      setMessage("작성 조건 편집을 완료하거나 취소해 주세요.");
    } else setMessage("이 메모의 작성 요청을 저장하거나 변경 취소를 눌러 주세요.");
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
      if (!draft || requestSave.current || busy || conflict) {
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
  const keyOf = (id: string | null, version: number | null) => id ? id + ":" + version : "";
  const key = draft ? keyOf(draft.presetId,draft.presetVersion) : "";
  const available = presets.filter(p => !p.archived);
  const pinnedOnly = key && !available.some(p => keyOf(p.id,p.version) === key);
  const tooLong = draft && [draft.mustInclude,draft.exclude,draft.instructions].some(s => [...s].length > 8000);
  return <details ref={panel} className="writing-settings">
    <summary>작성 요청{dirty ? " · 저장 전" : ""}</summary>
    {draft && <fieldset disabled={busy} onChangeCapture={() => { if (!conflict) setMessage(""); }}>
      <div className="writing-field-pair">
        <div className="writing-field">
          <label htmlFor="request-preset">작성 프리셋</label>
          <select id="request-preset" value={key} onChange={event => {
            const preset = available.find(item => keyOf(item.id,item.version) === event.target.value);
            setDraft({
              ...draft,
              presetId: preset?.id ?? null,
              presetVersion: preset?.version ?? null,
              presetName: preset?.name ?? null,
              presetRules: preset?.rules ?? null,
              presetArticleType: preset?.articleType ?? null,
            });
          }}>
            <option value="">프리셋 없음</option>
            {pinnedOnly && <option value={key}>{draft.presetName} · v{draft.presetVersion} (고정됨)</option>}
            {available.map(p => <option key={p.id} value={keyOf(p.id,p.version)}>{p.name} · v{p.version}</option>)}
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
      </div>
      {changedRanges.size > 0 && !conditionsOpen && <p className="panel-error">작성 조건을 열어 바뀐 메모 범위를 확인해 주세요.</p>}
    </fieldset>}
    {message && <p role="status">{message}</p>}
    {(loadFailed || (conflict && !dirty)) && <button disabled={busy} onClick={() => setAttempt(a => a + 1)}>저장본 다시 불러오기</button>}
    {draft && <PresetManager presets={presets} reload={async () => setPresets(await writing.listPresets())}/>}
  </details>;
}
