import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { isConflict, type DraftPreview, type LibraryNote, type NoteSummary, type SavedNote, type ThemeMode } from "./bridge";
import { NoteLibrary } from "./NoteLibrary";
import { useNote } from "./useNote";
import { useTheme } from "./useTheme";
import { VersionHistory } from "./VersionHistory";
import WritingSettings from "./WritingSettings";
import "./styles.css";

const ACTIVE_NOTE_KEY = "devlog.activeNoteId";

function canLeaveWritingSettings() {
  return window.dispatchEvent(new CustomEvent("devlog:before-note-change", { cancelable: true }));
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
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [libraryFailed, setLibraryFailed] = useState(false);
  const [changeError, setChangeError] = useState("");
  const [changing, setChanging] = useState(false);
  const editor = useRef<NoteEditorHandle>(null);
  const transition = useRef(false);
  const libraryRequest = useRef(0);
  const focusNextNote = useRef(false);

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

  async function changeNote(targetId?: string) {
    if (transition.current || targetId === noteId) return;
    setChangeError("");
    if (!canLeaveWritingSettings()) return;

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

      if (!canLeaveWritingSettings()) return;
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
        </div>
      </header>

      {appearance.failed && (
        <p className="appearance-error" role="alert">외관 설정을 읽거나 저장하지 못했어요. 다시 선택해 주세요.</p>
      )}

      <div className="app-body">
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
          <NoteEditor key={noteId} ref={editor} noteId={noteId} focusOnLoad={focusNextNote.current} onStored={refresh} />
        ) : (
          <main className="workspace">
            {notes?.length === 0 && <p className="panel-status">새 글을 만들면 메모를 작성할 수 있어요.</p>}
          </main>
        )}
      </div>
    </div>
  );
}

interface NoteEditorProps {
  noteId: string;
  focusOnLoad: boolean;
  onStored: () => void;
  ref: Ref<NoteEditorHandle>;
}

function NoteEditor({ noteId, focusOnLoad, onStored, ref }: NoteEditorProps) {
  const note = useNote(noteId, onStored);
  const input = useRef<HTMLTextAreaElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewInFlight = useRef(false);
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [viewError, setViewError] = useState("");
  const [history, setHistory] = useState(false);
  const [openingHistory, setOpeningHistory] = useState(false);
  const didFocus = useRef(false);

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
    if (previewInFlight.current || openingHistory || note.isComposing.current || !note.currentText.current.trim()) return;
    if (!canLeaveWritingSettings()) return;
    previewInFlight.current = true;
    setPreviewing(true);
    setViewError("");

    let stored: SavedNote | null = null;
    try {
      stored = await note.save();
      if (!stored || !stored.text.trim()) return;
      if (!canLeaveWritingSettings()) return;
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
    if (openingHistory || previewInFlight.current || note.isComposing.current) return;
    setOpeningHistory(true);
    setViewError("");
    const stored = await note.save();
    if (stored && matchesEditor(stored)) setHistory(true);
    setOpeningHistory(false);
  }

  function returnToNote() {
    setPreview(null);
    setHistory(false);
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
    note.saveError === "conflict" || previewing || openingHistory;

  return (
    <div className="editor-shell">
      <main className="workspace">
        <section className="document" hidden={preview !== null || history} aria-labelledby="note-heading">
          <header className="document-header note-heading">
            <h1 id="note-heading">{hasNoteText ? "작업 메모" : "새 글"}</h1>
            <button type="button" className="retry" disabled={viewDisabled} onClick={() => void openHistory()}>메모 이력</button>
          </header>

          <textarea
            ref={input}
            aria-label="메모"
            aria-keyshortcuts="Meta+S Control+S"
            placeholder="메모를 적거나 코드를 붙여넣으세요."
            value={note.text}
            readOnly={note.saved === null}
            spellCheck={false}
            onChange={(event) => {
              note.update(event.currentTarget.value);
              if (viewError) setViewError("");
            }}
            onCompositionStart={() => note.setComposition(true)}
            onCompositionEnd={(event) => {
              note.update(event.currentTarget.value);
              note.setComposition(false);
            }}
            onBlur={() => {
              if (!note.saveError) void note.save();
            }}
          />
          <WritingSettings key={noteId} noteId={noteId} />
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

      <footer className="action-bar">
        <div className="actions">
          <div className="feedback">
            <p className="save-status" role="status" data-tone={statusTone}>{status}</p>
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

          {preview || history ? (
            <button type="button" className="primary" disabled={note.saving} onClick={returnToNote}>메모 편집</button>
          ) : (
            <button type="button" className="primary" disabled={viewDisabled || !hasNoteText} onClick={() => void openPreview()}>
              {previewing ? "미리보기 만드는 중…" : "모의 미리보기"}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
