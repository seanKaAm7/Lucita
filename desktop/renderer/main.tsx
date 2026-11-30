import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { isConflict, type DraftPreview, type SavedNote, type ThemeMode } from "./bridge";
import { useNote } from "./useNote";
import { useTheme } from "./useTheme";
import "./styles.css";

function Editor() {
  const note = useNote();
  const appearance = useTheme();
  const input = useRef<HTMLTextAreaElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewInFlight = useRef(false);
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");

  function matchesEditor(saved: SavedNote) {
    return !note.isComposing.current && note.currentText.current === saved.text &&
      note.currentSaved.current?.revision === saved.revision;
  }

  async function openPreview() {
    if (previewInFlight.current || note.isComposing.current || !note.currentText.current.trim()) return;
    previewInFlight.current = true;
    setPreviewing(true);
    setPreviewError("");

    let stored: SavedNote | null = null;
    try {
      stored = await note.save();
      if (!stored || !stored.text.trim()) return;
      const result = await window.devlog.preview(stored.revision);
      if (!matchesEditor(stored)) {
        setPreviewError("메모가 바뀌었어요. 미리보기를 다시 열어 주세요.");
        return;
      }
      setPreview(result);
      requestAnimationFrame(() => previewHeading.current?.focus());
    } catch (error) {
      if (stored && !matchesEditor(stored)) setPreviewError("메모가 바뀌었어요. 미리보기를 다시 열어 주세요.");
      else if (isConflict(error)) note.markConflict();
      else setPreviewError("미리보기를 열지 못했어요. 다시 시도해 주세요.");
    } finally {
      previewInFlight.current = false;
      setPreviewing(false);
    }
  }

  function returnToNote() {
    setPreview(null);
    requestAnimationFrame(() => input.current?.focus());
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
  const previewDisabled = !note.saved || note.tooLong || note.composing ||
    note.saveError === "conflict" || !hasNoteText || previewing;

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

      <main className="workspace">
        <section className="document" hidden={preview !== null} aria-labelledby="note-heading">
          <header className="document-header">
            <h1 id="note-heading">{hasNoteText ? "작업 메모" : "새 글"}</h1>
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
              if (previewError) setPreviewError("");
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
      </main>

      <footer className="action-bar">
        <div className="actions">
          <div className="feedback">
            <p className="save-status" role="status" data-tone={statusTone}>{status}</p>
            {previewError && <p className="preview-error" role="alert">{previewError}</p>}
            {note.loadFailed && <button type="button" className="retry" onClick={() => void note.load()}>다시 불러오기</button>}
            {note.saveError === "failed" && note.dirty && !note.tooLong && (
              <button type="button" className="retry" onClick={() => void note.save()}>다시 저장</button>
            )}
            {note.saveError === "conflict" && !note.tooLong && (
              <button type="button" className="retry" onClick={() => void note.save(true)}>현재 메모로 덮어쓰기</button>
            )}
            {note.saveError === "conflict" && !note.dirty && !note.loadFailed && (
              <button type="button" className="retry" onClick={() => void note.load()}>저장본 불러오기</button>
            )}
          </div>

          {preview ? (
            <button type="button" className="primary" onClick={returnToNote}>메모 편집</button>
          ) : (
            <button type="button" className="primary" disabled={previewDisabled} onClick={() => void openPreview()}>
              {previewing ? "미리보기 만드는 중…" : "모의 미리보기"}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Editor />);
