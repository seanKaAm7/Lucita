import { useRef, useState } from "react";
import { PresetVersionHistory } from "./PresetVersionHistory";
import { ARTICLE_TYPES, writing, type ArticleType, type Preset } from "./writing-bridge";
import { presetDateLabel, presetDuplicateLabel, useLeaveGuard, writingErrorText } from "./writing-ui";

function settingsFor(preset: Preset | null) {
  return {
    name: preset?.name ?? "",
    description: preset?.description ?? "",
    rules: preset?.rules ?? "",
    articleType: preset?.articleType ?? null,
  };
}

function searchKey(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("ko-KR");
}

export function PresetManager({ presets, onChanged, reload, showWriting, disabled }: {
  presets: Preset[];
  onChanged: (preset: Preset) => void;
  reload: () => Promise<Preset[]>;
  showWriting: () => void;
  disabled: boolean;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const pending = useRef(false);
  const [selection, select] = useState<Preset | null>(null);
  const [settings, setSettings] = useState(settingsFor(null));
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const { name, description, rules, articleType } = settings;
  const previous = settingsFor(selection);
  const edited = name !== previous.name || description !== previous.description || rules !== previous.rules || articleType !== previous.articleType;
  const invalid = [...name].length > 80 || [...description].length > 500 || [...rules].length > 8000;
  const normalizedSearch = searchKey(search.trim());
  const matches = presets.filter(preset => searchKey(preset.name).includes(normalizedSearch) ||
    searchKey(preset.description).includes(normalizedSearch));
  const visible = selection && !matches.some(preset => preset.id === selection.id) ? [selection, ...matches] : matches;

  function show(preset: Preset | null) {
    select(preset);
    setSettings(settingsFor(preset));
    setFeedback(null);
  }

  function dirtyMessage() {
    showWriting();
    if (panel.current) panel.current.open = true;
    setFeedback({ text: "프리셋을 저장하거나 변경 취소를 눌러 주세요." });
  }

  useLeaveGuard(edited || busy || composing, dirtyMessage);

  async function run(action: () => Promise<Preset>, success = "프리셋을 저장했습니다.") {
    if (pending.current || composing || disabled) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const next = await action();
      show(next);
      onChanged(next);
      setFeedback({ text: success });
    } catch (error) {
      setFeedback({ text: writingErrorText(error), error: true });
      await reload().catch(() => {});
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function loadLatest() {
    if (pending.current || edited || !selection) return;
    pending.current = true;
    setBusy(true);
    try {
      const list = await reload();
      show(list.find(preset => preset.id === selection.id) ?? null);
    } catch (error) {
      setFeedback({ text: writingErrorText(error), error: true });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function archive() {
    if (!selection) return;
    const message = selection.archived ? "프리셋의 보관을 해제했습니다." : selection.isDefault
      ? "프리셋을 보관하고 기본 지정을 해제했습니다." : "프리셋을 보관했습니다.";
    void run(() => writing.archivePreset({ id: selection.id, archived: !selection.archived }), message);
  }

  return <details ref={panel} className="preset-manager">
    <summary>프리셋 관리</summary>
    <fieldset disabled={busy || disabled} onChangeCapture={() => setFeedback(null)}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
      <div className="writing-field-pair">
        <div className="writing-field">
          <label htmlFor="preset-filter">프리셋 검색</label>
          <input type="search" id="preset-filter" value={search} placeholder="이름 또는 설명" onChange={event => setSearch(event.currentTarget.value)} />
        </div>
        <div className="writing-field">
          <div className="writing-field-label">
            <label htmlFor="manage-preset">관리할 프리셋</label>
            {selection && <span className="writing-field-note">버전 {selection.version}</span>}
          </div>
          <select id="manage-preset" value={selection?.id ?? ""} onChange={event => {
            if (edited || composing) return dirtyMessage();
            show(presets.find(preset => preset.id === event.currentTarget.value) ?? null);
          }}>
            <option value="">새 프리셋</option>
            {visible.map(preset => <option key={preset.id} value={preset.id}>
              {preset.name}{preset.isDefault ? " · 기본" : ""}{preset.archived ? " · 보관됨" : ""}
              {presetDuplicateLabel(preset, presets) && ` · v${preset.version}${presetDuplicateLabel(preset, presets)}`}
            </option>)}
          </select>
          {selection && <span className="writing-field-note">
            {presetDateLabel(selection.createdAt)}
            {selection.restoredFrom !== null && ` · 버전 ${selection.restoredFrom}에서 복원`}
          </span>}
        </div>
      </div>
      {normalizedSearch && matches.length === 0 && <p className="writing-field-note" role="status">검색과 일치하는 프리셋이 없어요.</p>}
      {presets.length === 0 && <p className="writing-field-note">첫 프리셋에 자주 쓰는 작성 방식을 저장하세요.</p>}
      <div className="writing-field-pair">
        <div className="writing-field">
          <label htmlFor="preset-name">프리셋 이름</label>
          <input id="preset-name" value={name} maxLength={160} onChange={event => setSettings({ ...settings, name: event.currentTarget.value })} />
        </div>
        <div className="writing-field">
          <label htmlFor="preset-article-type">기본 글 유형</label>
          <select id="preset-article-type" value={articleType ?? ""} onChange={event => {
            setSettings({ ...settings, articleType: ARTICLE_TYPES.find(type => type === event.currentTarget.value) as ArticleType | undefined ?? null });
          }}>
            <option value="">자동 선택</option>
            {ARTICLE_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </div>
      </div>
      <div className="writing-field">
        <label htmlFor="preset-description">프리셋 설명</label>
        <textarea id="preset-description" rows={2} value={description} maxLength={1000}
          onChange={event => setSettings({ ...settings, description: event.currentTarget.value })} />
      </div>
      <div className="writing-field">
        <label htmlFor="preset-rules">작성 규칙</label>
        <textarea id="preset-rules" rows={3} value={rules} onChange={event => setSettings({ ...settings, rules: event.currentTarget.value })} />
      </div>
      {invalid && <p className="panel-error" role="alert">이름은 80자, 설명은 500자, 작성 규칙은 8,000자까지 저장할 수 있어요.</p>}
      <div className="writing-actions">
        <button type="button" disabled={!name.trim() || !edited || invalid || composing} onClick={() => void run(() => selection
          ? writing.editPreset({ id: selection.id, expectedVersion: selection.version, ...settings })
          : writing.createPreset(settings))}>프리셋 저장</button>
        {edited && <button type="button" disabled={composing} onClick={() => show(presets.find(preset => preset.id === selection?.id) ?? null)}>변경 취소</button>}
        {selection && !edited && <>
          <button type="button" onClick={() => void run(() => writing.createPreset({ ...settings, name: [...name].slice(0, 75).join("") + " 복사본" }))}>복제</button>
          {!selection.archived && <button type="button" onClick={() => void run(async () => {
            await writing.defaultPreset({ id: selection.isDefault ? null : selection.id });
            return { ...selection, isDefault: !selection.isDefault };
          })}>{selection.isDefault ? "기본값 해제" : "기본값 지정"}</button>}
          <button type="button" onClick={archive}>{selection.archived ? "보관 해제" : "보관"}</button>
        </>}
      </div>
      {feedback && <p className={feedback.error ? "panel-error" : undefined} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
      {selection && !edited && <PresetVersionHistory current={selection} disabled={busy || composing || disabled}
        onRefresh={() => void loadLatest()} onRestore={version => {
          void run(() => writing.restorePreset({ id: selection.id, version, expectedVersion: selection.version }),
            `버전 ${version}을 새 버전 ${selection.version + 1}으로 복원했습니다.`);
        }} />}
    </fieldset>
  </details>;
}
