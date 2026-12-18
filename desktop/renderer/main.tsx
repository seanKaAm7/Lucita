import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type SetStateAction } from "react";
import { createRoot } from "react-dom/client";
import { AISettings } from "./AISettings";
import { useAppearanceProfile } from "./appearance-theme";
import { AttachmentsPanel, MAX_GENERATION_ATTACHMENT_BYTES, useAttachments } from "./AttachmentsPanel";
import { aiErrorMessage, type AISettings as Settings } from "./ai-bridge";
import { isConflict, type DraftPreview, type LibraryNote, type NoteSummary, type SavedNote, type ThemeMode } from "./bridge";
import { BEFORE_NOTE_CHANGE, DraftWorkspace } from "./DraftWorkspace";
import { NoteLibrary } from "./NoteLibrary";
import { StyleSettings } from "./StyleSettings";
import { ThemeSettings } from "./ThemeSettings";
import { useNote } from "./useNote";
import { useTheme } from "./useTheme";
import { VersionHistory } from "./VersionHistory";
import WritingSettings, { type WritingSettingsHandle } from "./WritingSettings";
import { readConstraintSelection } from "./writing-constraints";
import "./writing-constraints.css";
import { writing } from "./writing-bridge";
import "./styles.css";

const ACTIVE_NOTE_KEY = "devlog.activeNoteId";

function canLeaveEditors() {
  return window.dispatchEvent(new CustomEvent(BEFORE_NOTE_CHANGE, { cancelable: true }));
}

function restoredNoteId(notes: NoteSummary[]) {
  try {
    const selected = localStorage.getItem(ACTIVE_NOTE_KEY);
    if (selected && notes.some(({ id }) => id === selected)) return selected;
  } catch {
    // 저장된 메모 목록에서 열 수 있는 항목을 선택한다.
  }
  return notes.find(({ id }) => id === "legacy")?.id ?? notes[0]?.id ?? null;
}

interface NoteEditorHandle {
  saveBeforeSwitch(): Promise<boolean>;
  isSettled(): boolean;
}

function App() {
  const appearance = useTheme();
  const profile = useAppearanceProfile(appearance.theme);
  const [themeSettingsOpen, setThemeSettingsOpen] = useState(false);
  const [themeNotice, setThemeNotice] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsError, setSettingsError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [styleSettingsOpen, setStyleSettingsOpen] = useState(false);
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [libraryFailed, setLibraryFailed] = useState(false);
  const [changeError, setChangeError] = useState("");
  const [changing, setChanging] = useState(false);
  const editor = useRef<NoteEditorHandle>(null);
  const transition = useRef(false);
  const libraryRequest = useRef(0);
  const focusNextNote = useRef(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsRequest = useRef(0);
  const themeSettingsButton = useRef<HTMLButtonElement>(null);
  const restoreThemeFocus = useRef(false);
  const styleSettingsButton = useRef<HTMLButtonElement>(null);
  const restoreStyleFocus = useRef(false);
  const editorHidden = settingsOpen || themeSettingsOpen || styleSettingsOpen;

  const refresh = useCallback(async () => {
    const request = ++libraryRequest.current;
    try {
      const rows = await window.devlog.listNotes();
      if (request !== libraryRequest.current) return;
      setNotes(rows);
      setNoteId((selected) => selected ?? restoredNoteId(rows));
      setLibraryFailed(false);
    } catch {
      if (request === libraryRequest.current) setLibraryFailed(true);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const refreshSettings = useCallback(async () => {
    const request = ++settingsRequest.current;
    setSettingsError("");
    try {
      const summary = await window.devlog.ai.settings();
      if (request === settingsRequest.current) setSettings(summary);
    } catch (error) {
      if (request === settingsRequest.current) setSettingsError(aiErrorMessage(error, "AI 설정을 불러오지 못했어요."));
    }
  }, []);

  useEffect(() => { void refreshSettings(); }, [refreshSettings]);

  useLayoutEffect(() => {
    if (themeSettingsOpen || !restoreThemeFocus.current) return;
    restoreThemeFocus.current = false;
    themeSettingsButton.current?.focus();
  }, [themeSettingsOpen]);

  function closeThemeSettings() {
    restoreThemeFocus.current = true;
    setThemeSettingsOpen(false);
  }

  useLayoutEffect(() => {
    if (styleSettingsOpen || !restoreStyleFocus.current) return;
    restoreStyleFocus.current = false;
    styleSettingsButton.current?.focus();
  }, [styleSettingsOpen]);

  function updateSettings(next: SetStateAction<Settings | null>) {
    settingsRequest.current += 1;
    setSettings(next);
    setSettingsError("");
  }

  async function changeNote(targetId?: string) {
    if (transition.current || targetId === noteId) return;
    setChangeError("");
    if (!canLeaveEditors()) return;

    const opened = editor.current;
    transition.current = true;
    setChanging(true);
    try {
      if (opened && !await opened.saveBeforeSwitch()) {
        setChangeError("현재 메모를 저장한 뒤 다시 선택해 주세요.");
        return;
      }

      let nextId = targetId;
      if (!nextId) {
        const created = await window.devlog.createNote();
        nextId = created.id;
        // 먼저 시작된 목록 조회가 새 메모를 누락하지 않도록 한다.
        libraryRequest.current += 1;
        setNotes((rows) => [{ id: created.id, revision: created.revision, title: "새 메모" }, ...(rows ?? [])]);
        void refresh();
      }

      if (!canLeaveEditors()) return;
      if (opened && !opened.isSettled()) {
        setChangeError("현재 메모를 저장한 뒤 다시 선택해 주세요.");
        return;
      }
      focusNextNote.current = true;
      setNoteId(nextId);
      try {
        localStorage.setItem(ACTIVE_NOTE_KEY, nextId);
      } catch {
        // 현재 창에서 메모 전환은 계속할 수 있다.
      }
    } catch {
      setChangeError("새 메모를 만들지 못했어요. 다시 시도해 주세요.");
    } finally {
      transition.current = false;
      setChanging(false);
    }
  }

  return (
    <div className="app">
      <header className="app-bar">
        <span className="app-name">DevLog</span>
        <div className="appearance">
          <label htmlFor="appearance-mode">외관</label>
          <select
            id="appearance-mode"
            value={appearance.theme}
            disabled={!appearance.loaded}
            onChange={(event) => appearance.select(event.currentTarget.value as ThemeMode)}
          >
            <option value="system">시스템 연동</option>
            <option value="light">라이트</option>
            <option value="dark">다크</option>
          </select>
          <button
            type="button"
            className="retry ai-settings-button"
            ref={styleSettingsButton}
            aria-expanded={styleSettingsOpen}
            disabled={editorHidden}
            onClick={() => setStyleSettingsOpen(true)}
          >
            문체 설정
          </button>
          <button
            type="button"
            className="retry ai-settings-button"
            ref={themeSettingsButton}
            aria-expanded={themeSettingsOpen}
            disabled={editorHidden}
            onClick={() => {
              setThemeNotice(false);
              setThemeSettingsOpen(true);
              if (!profile.state && profile.failed) void profile.reload();
            }}
          >
            테마 설정
          </button>
          <button
            type="button"
            className="retry ai-settings-button"
            ref={settingsButton}
            aria-expanded={settingsOpen}
            onClick={() => {
              setSettingsOpen(true);
              void refreshSettings();
            }}
            disabled={editorHidden}
          >
            AI 설정
          </button>
        </div>
      </header>

      {appearance.failed && (
        <p className="appearance-error" role="alert">외관 설정을 읽거나 저장하지 못했어요. 다시 선택해 주세요.</p>
      )}
      {profile.state?.recovered && (
        <p className="appearance-error" role="alert">손상된 테마 설정을 Editorial 기본값으로 복구했어요.</p>
      )}
      {themeNotice && <p className="theme-applied" role="status">테마를 적용했어요.</p>}

      <div className="app-body" hidden={editorHidden}>
        <NoteLibrary
          notes={notes}
          selectedId={noteId}
          busy={changing}
          error={changeError || (libraryFailed ? "메모 목록을 불러오지 못했어요." : "")}
          onRetry={libraryFailed ? () => void refresh() : undefined}
          onSelect={(id) => void changeNote(id)}
          onCreate={() => void changeNote()}
        />
        {noteId ? (
          <NoteEditor
            key={noteId}
            ref={editor}
            noteId={noteId}
            focusOnLoad={focusNextNote.current}
            onStored={refresh}
            aiSettings={settings}
            settingsOpen={editorHidden}
          />
        ) : (
          <main className="workspace">
            {notes?.length === 0 && <p className="panel-status">새 글을 만들면 메모를 작성할 수 있어요.</p>}
          </main>
        )}
      </div>
      {settingsOpen && (
        <AISettings
          settings={settings}
          error={settingsError}
          onRefresh={() => void refreshSettings()}
          onChange={updateSettings}
          onClose={() => {
            setSettingsOpen(false);
            requestAnimationFrame(() => settingsButton.current?.focus());
          }}
        />
      )}
      {themeSettingsOpen && (
        <ThemeSettings
          key={profile.state?.revision ?? "loading"}
          initial={profile.state}
          initialPalette={profile.palette}
          unavailable={profile.failed}
          onReload={() => void profile.reload()}
          onApply={(value) => {
            profile.setState(value);
            setThemeNotice(true);
            closeThemeSettings();
          }}
          onClose={closeThemeSettings}
        />
      )}
      {styleSettingsOpen && (
        <StyleSettings onClose={() => {
          restoreStyleFocus.current = true;
          setStyleSettingsOpen(false);
        }} />
      )}
    </div>
  );
}

interface NoteEditorProps {
  noteId: string;
  focusOnLoad: boolean;
  onStored: () => void;
  aiSettings: Settings | null;
  settingsOpen: boolean;
  ref: Ref<NoteEditorHandle>;
}

function NoteEditor({ noteId, focusOnLoad, onStored, aiSettings, settingsOpen, ref }: NoteEditorProps) {
  const [draftPage, setDraftPage] = useState<{ id: string | null } | null>(null);
  const note = useNote(noteId, onStored, !draftPage && !settingsOpen);
  const attachments = useAttachments(noteId);
  const input = useRef<HTMLTextAreaElement>(null);
  const writingSettings = useRef<WritingSettingsHandle>(null);
  const [selectionHelp, setSelectionHelp] = useState(false);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewInFlight = useRef(false);
  const generationInFlight = useRef(false);
  const active = useRef(true);
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [viewError, setViewError] = useState("");
  const [history, setHistory] = useState(false);
  const [openingHistory, setOpeningHistory] = useState(false);
  const [generatingTarget, setGeneratingTarget] = useState<string | null>(null);
  const [draftSaved, setDraftSaved] = useState(false);
  const didFocus = useRef(false);
  const selection = aiSettings?.selection;
  const target = aiSettings?.providers.find((entry) => entry.id === selection?.provider);
  const generating = generatingTarget !== null;
  const attachmentLimitExceeded = attachments.sendableBytes > MAX_GENERATION_ATTACHMENT_BYTES;
  const attachmentsReady = attachments.items !== null && !attachments.loadFailed && !attachments.busy && !attachmentLimitExceeded;

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (focusOnLoad && note.saved && !didFocus.current) {
      didFocus.current = true;
      input.current?.focus();
    }
  }, [focusOnLoad, note.saved]);

  useImperativeHandle(ref, () => ({
    async saveBeforeSwitch() {
      if (note.isSettled()) return true;
      await note.save();
      return note.isSettled();
    },
    isSettled: note.isSettled,
  }));

  function matchesEditor(saved: SavedNote) {
    return !note.isComposing.current && note.currentText.current === saved.text &&
      note.currentSaved.current?.revision === saved.revision;
  }

  async function openPreview() {
    if (previewInFlight.current || generationInFlight.current || openingHistory || note.isComposing.current || !note.currentText.current.trim()) return;
    if (!canLeaveEditors()) return;
    previewInFlight.current = true;
    setPreviewing(true);
    setViewError("");

    let stored: SavedNote | null = null;
    try {
      stored = await note.save();
      if (!stored || !stored.text.trim()) return;
      if (!canLeaveEditors()) return;
      const result = await window.devlog.previewNote({ noteId, revision: stored.revision });
      if (!matchesEditor(stored)) {
        setViewError("메모가 바뀌었어요. 미리보기를 다시 열어 주세요.");
        return;
      }
      setPreview(result);
      requestAnimationFrame(() => previewHeading.current?.focus());
    } catch (error) {
      if (stored && !matchesEditor(stored)) setViewError("메모가 바뀌었어요. 미리보기를 다시 열어 주세요.");
      else if (isConflict(error)) note.markConflict();
      else setViewError("미리보기를 열지 못했어요. 다시 시도해 주세요.");
    } finally {
      previewInFlight.current = false;
      setPreviewing(false);
    }
  }

  async function openHistory() {
    if (openingHistory || previewInFlight.current || generationInFlight.current || note.isComposing.current) return;
    setOpeningHistory(true);
    setViewError("");
    const stored = await note.save();
    if (stored && matchesEditor(stored)) setHistory(true);
    setOpeningHistory(false);
  }

  async function generateDraft() {
    if (!selection || !target?.hasKey || generationInFlight.current || previewInFlight.current ||
        openingHistory || note.isComposing.current || !attachmentsReady ||
        (!note.currentText.current.trim() && !attachments.sendableCount)) return;
    if (!canLeaveEditors()) return;
    generationInFlight.current = true;
    setGeneratingTarget(`${target.label} · ${selection.model}`);
    setViewError("");
    setDraftSaved(false);

    try {
      const stored = await note.save();
      if (!active.current || !stored || (!stored.text.trim() && !attachments.sendableCount)) return;
      const request = await writing.getRequest({ noteId });
      if (!active.current) return;
      if (!matchesEditor(stored)) {
        setViewError("메모가 바뀌었어요. 저장된 내용을 확인한 뒤 다시 시도해 주세요.");
        return;
      }
      if (!canLeaveEditors()) return;
      const result = await window.devlog.ai.generate({
        noteId,
        revision: stored.revision,
        requestRevision: request.revision,
        provider: selection.provider,
        model: selection.model,
      });
      if (!active.current) return;
      if (!result.draftId || result.noteId !== noteId) throw new Error("INVALID_DRAFT");
      if (matchesEditor(stored)) setDraftPage({ id: result.draftId });
      else setDraftSaved(true);
    } catch (error) {
      if (active.current) {
        if (/\bCONSTRAINT_(STALE|CONFLICT)\b/.test(String(error))) writingSettings.current?.showConditions();
        setViewError(aiErrorMessage(error, "AI 초안을 만들지 못했어요. 다시 시도해 주세요."));
      }
    } finally {
      generationInFlight.current = false;
      if (active.current) setGeneratingTarget(null);
    }
  }

  function returnToNote() {
    setPreview(null);
    setHistory(false);
    setDraftPage(null);
    requestAnimationFrame(() => input.current?.focus());
  }

  async function restoreVersion(version: LibraryNote) {
    if (!await note.restore(version)) return false;
    returnToNote();
    return true;
  }

  let status = "메모를 입력하면 자동으로 저장됩니다.";
  let statusTone = "idle";
  if (note.loadFailed) {
    status = "저장된 메모를 불러오지 못했어요.";
    statusTone = "error";
  } else if (!note.saved) {
    status = "메모 불러오는 중…";
  } else if (note.tooLong) {
    status = "메모를 100,000자 이하로 줄이면 저장할 수 있어요.";
    statusTone = "error";
  } else if (note.saveError === "conflict") {
    status = "다른 곳에서 저장된 메모가 바뀌었어요.";
    statusTone = "error";
  } else if (note.saveError === "failed" && note.dirty) {
    status = "아직 메모를 저장하지 못했어요.";
    statusTone = "error";
  } else if (note.saving) {
    status = "로컬에 저장 중…";
  } else if (note.dirty) {
    status = "저장 대기 중";
  } else if (note.saved.revision > 0) {
    status = "로컬에 저장됨";
    statusTone = "saved";
  }

  const hasNoteText = Boolean(note.text.trim());
  const viewDisabled = !note.saved || note.tooLong || note.composing ||
    note.saveError === "conflict" || previewing || openingHistory || generating;
  const viewing = preview !== null || history;
  let generationDescription = "AI 설정에서 API 키를 등록하고 모델을 선택하세요.";
  if (generatingTarget) generationDescription = `${generatingTarget}에서 AI 초안을 만드는 중이에요.`;
  else if (selection && target?.hasKey) {
    if (attachmentLimitExceeded) generationDescription = "전송할 텍스트·코드 첨부의 합계를 8 MiB 이하로 줄여 주세요.";
    else if (!attachmentsReady) generationDescription = "첨부 목록을 확인한 뒤 초안을 만들 수 있어요.";
    else if (attachments.sendableCount) {
      generationDescription = `제외 문구를 가린 메모, 작성 조건, 문체와 텍스트·코드 첨부 ${attachments.sendableCount}개를 ${target.label} · ${selection.model}에 전송합니다.`;
    } else generationDescription = `제외 문구를 가린 메모, 작성 조건과 문체를 ${target.label} · ${selection.model}에 전송합니다.`;
  }

  return (
    <div className="editor-shell">
      <main className="workspace" hidden={draftPage !== null}>
        <section
          className="document editable-document"
          hidden={viewing}
          aria-labelledby="note-heading"
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = generationInFlight.current ? "none" : "copy";
          }}
          onDrop={(event) => {
            const files = Array.from(event.dataTransfer.files);
            if (!files.length) return;
            event.preventDefault();
            if (!generationInFlight.current) void attachments.addFiles(files);
          }}
        >
          <header className="document-header note-heading">
            <h1 id="note-heading">{hasNoteText ? "작업 메모" : "새 글"}</h1>
            <div className="editor-buttons">
              <button type="button" className="retry" disabled={viewDisabled} onClick={() => void openHistory()}>메모 이력</button>
              <button
                type="button"
                className="retry"
                disabled={viewDisabled}
                onClick={() => {
                  setDraftSaved(false);
                  setDraftPage({ id: null });
                }}
              >
                저장된 초안
              </button>
            </div>
          </header>

          <textarea
            ref={input}
            aria-label="메모"
            aria-describedby={selectionHelp ? "constraint-selection-help" : undefined}
            aria-keyshortcuts="Meta+S Control+S"
            placeholder="메모를 적거나 코드를 붙여넣으세요."
            value={note.text}
            readOnly={note.saved === null}
            spellCheck={false}
            onChange={(event) => {
              note.update(event.currentTarget.value);
              if (viewError) setViewError("");
              if (selectionHelp) setSelectionHelp(false);
            }}
            onCompositionStart={() => note.setComposition(true)}
            onCompositionEnd={(event) => {
              note.update(event.currentTarget.value);
              note.setComposition(false);
            }}
            onBlur={() => {
              if (!note.saveError) void note.save();
            }}
            onPaste={(event) => {
              const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
              if (!images.length) return;
              if (!event.clipboardData.getData("text/plain")) event.preventDefault();
              if (!generationInFlight.current) void attachments.addFiles(images);
            }}
          />
          {hasNoteText && <div className="note-selection-actions">
            <button type="button" className="retry" disabled={viewDisabled} onClick={() => {
              if (note.isComposing.current) return;
              const added = writingSettings.current?.addSelected();
              setSelectionHelp(!added);
              if (!added) input.current?.focus();
            }}>선택한 메모에 조건 추가</button>
            {selectionHelp && <p className="panel-status" role="status" id="constraint-selection-help">메모에서 문장이나 코드의 범위를 먼저 선택해 주세요.</p>}
          </div>}
          <AttachmentsPanel attachments={attachments} locked={generating} />
          <WritingSettings key={noteId} ref={writingSettings} noteId={noteId} noteText={note.text}
            readSelection={() => !note.isComposing.current && input.current ? readConstraintSelection(input.current) : null}
            saveNote={async () => {
              const saved = await note.save();
              return !!saved && matchesEditor(saved);
            }} />
        </section>

        {preview && (
          <section className="document" aria-labelledby="preview-heading">
            <header className="document-header">
              <h1 id="preview-heading" ref={previewHeading} tabIndex={-1}>모의 미리보기</h1>
              <p>저장된 메모로 만든 Markdown 원문입니다.</p>
            </header>
            <pre className="markdown" tabIndex={0} aria-label="Markdown 원문">{preview.markdown}</pre>
          </section>
        )}
        {history && note.saved && (
          <VersionHistory
            noteId={noteId}
            currentRevision={note.saved.revision}
            saving={note.saving}
            conflict={note.saveError === "conflict"}
            onRestore={restoreVersion}
          />
        )}
      </main>

      <footer className="action-bar" hidden={draftPage !== null}>
        <div className="actions">
          <div className="feedback">
            <p className="save-status" role="status" data-tone={statusTone}>{status}</p>
            {draftSaved && <p className="save-status" role="status" data-tone="saved">AI 초안을 저장했습니다. 저장된 초안에서 열 수 있어요.</p>}
            {viewError && <p className="preview-error" role="alert">{viewError}</p>}
            {note.loadFailed && <button type="button" className="retry" onClick={() => void note.load()}>다시 불러오기</button>}
            {note.saveError === "failed" && note.dirty && !note.tooLong && (
              <button type="button" className="retry" onClick={() => void note.save()}>다시 저장</button>
            )}
            {!history && note.saveError === "conflict" && !note.tooLong && (
              <button type="button" className="retry" onClick={() => void note.save(true)}>현재 메모로 덮어쓰기</button>
            )}
            {!history && note.saveError === "conflict" && !note.dirty && !note.loadFailed && (
              <button type="button" className="retry" onClick={() => void note.load()}>저장본 불러오기</button>
            )}
          </div>

          {viewing ? (
            <button type="button" className="primary" disabled={note.saving} onClick={returnToNote}>메모 편집</button>
          ) : (
            <div className="editor-commands">
              <div className="editor-buttons">
                <button type="button" className="retry" disabled={viewDisabled || !hasNoteText} onClick={() => void openPreview()}>
                  {previewing ? "미리보기 만드는 중…" : "모의 미리보기"}
                </button>
                <button
                  type="button"
                  className="primary"
                  aria-describedby="ai-generation-target"
                  disabled={viewDisabled || (!hasNoteText && !attachments.sendableCount) || !target?.hasKey || !attachmentsReady}
                  onClick={() => void generateDraft()}
                >
                  {generating ? "AI 초안 만드는 중…" : "AI 초안 만들기"}
                </button>
              </div>
              <p className="ai-generation-target" id="ai-generation-target" role="status">
                {generationDescription}
              </p>
            </div>
          )}
        </div>
      </footer>
      {draftPage && (
        <DraftWorkspace
          noteId={noteId}
          initialId={draftPage.id}
          providers={aiSettings?.providers}
          selection={aiSettings?.selection}
          shortcutEnabled={!settingsOpen}
          onClose={returnToNote}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
