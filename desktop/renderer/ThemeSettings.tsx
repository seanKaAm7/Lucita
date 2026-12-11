import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EDITORIAL, EDITOR_LIMITS, HEX_PATTERN, MAX_THEMES, MAX_THEME_NAME, themeIssues, type AppearanceState, type AppearanceTheme, type EditorSettings, type Palette } from "../shared/appearance.mjs";
import { applyTheme, themeById, type PaletteMode } from "./appearance-theme";
import { isConflict } from "./bridge";
import "./theme-settings.css";

interface ThemeSettingsProps {
  initial: AppearanceState | null;
  initialPalette: PaletteMode;
  unavailable: boolean;
  onReload: () => void;
  onApply: (settings: AppearanceState) => void;
  onClose: () => void;
}

const colorFields: Array<{ key: keyof Palette; label: string }> = [
  { key: "canvas", label: "배경" }, { key: "chrome", label: "사이드바" },
  { key: "paper", label: "편집 표면" }, { key: "ink", label: "본문 글자" },
  { key: "secondary", label: "보조 글자" }, { key: "line", label: "구분선" },
];

const numberFields = [
  { key: "size", label: "글자 크기" }, { key: "lineHeight", label: "줄간격" }, { key: "width", label: "본문 너비" },
] as const;

function ThemeSample({ theme, palette }: { theme: AppearanceTheme; palette: PaletteMode }) {
  const sample = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!sample.current) return;
    applyTheme(sample.current, theme, palette);
    const configured = theme.editor.width;
    const { min, max } = EDITOR_LIMITS.width;
    const width = Number.isFinite(configured) && configured >= min && configured <= max ? configured : EDITORIAL.editor.width;
    sample.current.style.setProperty("--sample-editor-width", `${Math.round(width / max * 100)}%`);
  }, [theme, palette]);

  return (
    <section className="theme-sample-panel" aria-labelledby="theme-sample-heading">
      <h2 id="theme-sample-heading">실시간 미리보기</h2>
      <div className="theme-sample" ref={sample} data-palette={palette} data-editorial={theme.id === EDITORIAL.id ? "true" : undefined}>
        <div className="theme-sample-sidebar">
          <strong>내 메모</strong>
          <span>리스트 복사</span>
        </div>
        <div className="theme-sample-editor">
          <h3>리스트를 복사한 뒤</h3>
          <p>복사본을 바꾸며 원본에 남는 값을 다시 확인했다.</p>
          <p><mark>선택한 문장</mark> · <code>b.copy()</code></p>
          <p className="theme-sample-link">참고 자료 링크</p>
        </div>
      </div>
    </section>
  );
}

export function ThemeSettings({ initial, initialPalette, unavailable, onReload, onApply, onClose }: ThemeSettingsProps) {
  const [themes, setThemes] = useState(initial?.themes ?? []);
  const [activeId, setActiveId] = useState(initial?.activeId ?? EDITORIAL.id);
  const [palette, setPalette] = useState<PaletteMode>(initialPalette);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const applying = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusName = useRef(false);
  const theme = themeById(themes, activeId);
  const builtIn = theme.id === EDITORIAL.id;
  const full = themes.length >= MAX_THEMES;
  const changed = initial !== null && (activeId !== initial.activeId || JSON.stringify(themes) !== JSON.stringify(initial.themes));
  const issues = useMemo(() => themes.flatMap((entry) => themeIssues(entry).map((issue) => ({ name: entry.name, issue }))), [themes]);

  useLayoutEffect(() => { heading.current?.focus(); }, []);

  useLayoutEffect(() => {
    if (focusName.current && nameInput.current) {
      focusName.current = false;
      nameInput.current.focus();
      nameInput.current.select();
    }
  }, [activeId]);

  useEffect(() => {
    if (!changed && !busy) return;
    function guard(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [changed, busy]);

  function choose(id: string) {
    setActiveId(id);
    setConfirmDelete(false);
  }

  function edit(next: AppearanceTheme) {
    if (builtIn || busy) return;
    setThemes((list) => list.map((entry) => entry.id === next.id ? next : entry));
    if (!conflict) setError("");
  }

  function create(duplicate: boolean) {
    if (full || busy) return;
    const source = duplicate ? theme : EDITORIAL;
    const name = duplicate ? `${[...source.name.trim()].slice(0, MAX_THEME_NAME - 4).join("")} 복사본` : "새 테마";
    const copy = { ...source, id: crypto.randomUUID(), name };
    focusName.current = true;
    setThemes((list) => [...list, copy]);
    choose(copy.id);
  }

  function remove() {
    if (builtIn || busy) return;
    setThemes((list) => list.filter((entry) => entry.id !== theme.id));
    choose(EDITORIAL.id);
  }

  function modifyColor(key: keyof Palette, value: string) {
    edit({ ...theme, [palette]: { ...theme[palette], [key]: value } });
  }

  function modifyEditor<K extends keyof EditorSettings>(key: K, value: EditorSettings[K]) {
    edit({ ...theme, editor: { ...theme.editor, [key]: value } });
  }

  async function apply() {
    if (!initial || !changed || issues.length || applying.current || conflict) return;
    applying.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await window.devlog.appearance.save({
        expectedRevision: initial.revision,
        activeId,
        themes: themes.map((entry) => ({ ...entry, name: entry.name.trim() })),
      });
      onApply(result);
    } catch (failure) {
      const stale = isConflict(failure);
      setConflict(stale);
      setError(stale ? "다른 창에서 테마 설정이 바뀌었어요. 최신 설정을 다시 확인해 주세요." : "테마 설정을 저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      applying.current = false;
      setBusy(false);
    }
  }

  function colorInput(key: keyof Palette, label: string) {
    const value = theme[palette][key];
    const valid = HEX_PATTERN.test(value);
    return (
      <div className="theme-color-row" key={key}>
        <label htmlFor={`theme-hex-${key}`}>{label}</label>
        <input type="color" aria-label={`${label} 색상`} value={valid ? value : EDITORIAL[palette][key]} onInput={(event) => modifyColor(key, event.currentTarget.value)} />
        <input
          id={`theme-hex-${key}`}
          className="theme-hex"
          aria-label={`${label} HEX`}
          aria-invalid={!valid}
          value={value}
          spellCheck={false}
          onChange={(event) => modifyColor(key, event.currentTarget.value)}
        />
      </div>
    );
  }

  return (
    <div className="theme-settings-shell">
      <main className="workspace theme-settings-workspace">
        <section className="document theme-settings-document" aria-labelledby="theme-settings-heading">
          <header className="document-header">
            <h1 id="theme-settings-heading" ref={heading} tabIndex={-1}>테마 설정</h1>
          </header>
          {!initial && !unavailable && <p className="panel-status" role="status">테마 설정을 불러오는 중…</p>}
          {unavailable && (
            <div className="history-controls">
              <p className="panel-error" role="alert">저장된 테마 설정을 불러오지 못했어요.</p>
              <button type="button" className="retry" onClick={onReload}>테마 다시 불러오기</button>
            </div>
          )}
          {initial && (
            <div className="theme-settings-grid">
              <div className="theme-controls">
                <div className="theme-field">
                  <label htmlFor="theme-choice">테마</label>
                  <select id="theme-choice" value={activeId} disabled={busy} onChange={(event) => choose(event.currentTarget.value)}>
                    {[EDITORIAL, ...themes].map((entry) => <option key={entry.id} value={entry.id}>{entry.name || "이름 없는 테마"}</option>)}
                  </select>
                </div>
                <div className="theme-actions">
                  <button type="button" className="retry" disabled={busy || full} onClick={() => create(false)}>새 테마</button>
                  <button type="button" className="retry" disabled={busy || full || themeIssues(theme).length > 0} onClick={() => create(true)}>테마 복제</button>
                </div>
                {full && <p className="panel-status">사용자 테마는 {MAX_THEMES}개까지 저장할 수 있어요.</p>}
                {builtIn && <p className="panel-status">Editorial을 복제해 나만의 테마를 편집할 수 있어요.</p>}
                {!builtIn && (
                  <div className="theme-field">
                    <label htmlFor="theme-name">테마 이름</label>
                    <input id="theme-name" ref={nameInput} disabled={busy} value={theme.name} onChange={(event) => edit({ ...theme, name: event.currentTarget.value })} />
                  </div>
                )}

                <div className="theme-field">
                  <label htmlFor="theme-palette">팔레트</label>
                  <select id="theme-palette" value={palette} disabled={busy} onChange={(event) => setPalette(event.currentTarget.value as PaletteMode)}>
                    <option value="light">라이트</option>
                    <option value="dark">다크</option>
                  </select>
                </div>
                <fieldset className="theme-fieldset" disabled={builtIn || busy}>
                  <legend className="theme-legend">팔레트 색상</legend>
                  {colorInput("accent", "강조색")}
                  <details className="theme-color-details">
                    <summary>세부 색상</summary>
                    {colorFields.map(({ key, label }) => colorInput(key, label))}
                  </details>
                </fieldset>

                <fieldset className="theme-fieldset" disabled={builtIn || busy}>
                  <legend className="theme-legend">편집 환경</legend>
                  <div className="theme-field">
                    <label htmlFor="theme-font">편집기 글꼴</label>
                    <select id="theme-font" value={theme.editor.font} onChange={(event) => modifyEditor("font", event.currentTarget.value as EditorSettings["font"])}>
                      <option value="system">시스템</option><option value="serif">명조</option><option value="mono">고정폭</option>
                    </select>
                  </div>
                  {numberFields.map(({ key, label }) => (
                    <div className="theme-field" key={key}>
                      <label htmlFor={`theme-editor-${key}`}>{label}</label>
                      <input id={`theme-editor-${key}`} type="number" {...EDITOR_LIMITS[key]} value={Number.isFinite(theme.editor[key]) ? theme.editor[key] : ""} onChange={(event) => modifyEditor(key, event.currentTarget.valueAsNumber)} />
                    </div>
                  ))}
                  <div className="theme-field">
                    <label htmlFor="theme-density">UI 밀도</label>
                    <select id="theme-density" value={theme.editor.density} onChange={(event) => modifyEditor("density", event.currentTarget.value as EditorSettings["density"])}>
                      <option value="normal">보통</option><option value="compact">촘촘하게</option>
                    </select>
                  </div>
                </fieldset>
                {!builtIn && (
                  <div className="theme-actions">
                    <button type="button" className="retry" disabled={busy} onClick={() => edit({ ...EDITORIAL, id: theme.id, name: theme.name })}>초기화</button>
                    {confirmDelete ? (
                      <>
                        <p className="panel-status">이 테마를 삭제하고 Editorial로 전환할까요?</p>
                        <button type="button" className="retry" disabled={busy} onClick={remove}>삭제 확인</button>
                        <button type="button" className="retry" disabled={busy} onClick={() => setConfirmDelete(false)}>삭제 취소</button>
                      </>
                    ) : <button type="button" className="retry" disabled={busy} onClick={() => setConfirmDelete(true)}>테마 삭제</button>}
                  </div>
                )}
              </div>
              <div className="theme-preview-column">
                <ThemeSample theme={theme} palette={palette} />
                {issues.length > 0 && (
                  <section className="theme-issues" aria-labelledby="theme-issues-heading">
                    <h2 id="theme-issues-heading">대비와 입력값을 확인해 주세요.</h2>
                    <ul aria-label="테마 검증 결과">
                      {issues.map(({ name, issue }, index) => <li key={index}>{name.trim() || "이름 없는 테마"} · {issue}</li>)}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          )}
        </section>
      </main>
      <footer className="action-bar">
        <div className="actions">
          <div className="feedback">
            {error && <p className="preview-error" role="alert">{error}</p>}
            {conflict && <button type="button" className="retry" disabled={busy} onClick={onReload}>최신 설정 불러오기</button>}
            {busy && <p className="save-status" role="status">테마 설정을 저장 중이에요…</p>}
          </div>
          <div className="editor-buttons">
            <button type="button" className="retry" disabled={busy} onClick={onClose}>취소</button>
            <button type="button" className="primary" disabled={busy || !changed || issues.length > 0 || conflict} onClick={() => void apply()}>적용</button>
          </div>
        </div>
      </footer>
    </div>
  );
}
