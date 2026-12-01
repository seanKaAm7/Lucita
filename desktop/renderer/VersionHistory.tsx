import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryNote, NoteVersion } from "./bridge";

interface HistoryProps {
  noteId: string;
  currentRevision: number;
  saving: boolean;
  conflict: boolean;
  onRestore: (version: LibraryNote) => Promise<boolean>;
}

export function VersionHistory({ noteId, currentRevision, saving, conflict, onRestore }: HistoryProps) {
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [selection, setSelection] = useState<number | null>(null);
  const [version, setVersion] = useState<LibraryNote | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  const loadVersions = useCallback(async () => {
    setListFailed(false);
    try {
      const result = await window.devlog.listVersions({ noteId });
      setVersions(result);
      setSelection(result[0]?.revision ?? null);
    } catch {
      setListFailed(true);
    }
  }, [noteId]);

  useEffect(() => {
    void loadVersions();
    heading.current?.focus();
  }, [loadVersions]);

  useEffect(() => {
    if (selection === null) return;
    let active = true;
    async function read() {
      setVersion(null);
      setReadFailed(false);
      setRestoreFailed(false);
      try {
        const result = await window.devlog.readVersion({ noteId, revision: selection! });
        if (active) setVersion(result);
      } catch {
        if (active) setReadFailed(true);
      }
    }
    void read();
    return () => { active = false; };
  }, [noteId, retryCount, selection]);

  const shownVersion = version?.revision === selection ? version : null;

  async function restoreSelected() {
    if (!shownVersion) return;
    setRestoreFailed(false);
    if (!await onRestore(shownVersion)) setRestoreFailed(true);
  }

  return (
    <section className="document" aria-labelledby="history-heading">
      <header className="document-header">
        <h1 id="history-heading" ref={heading} tabIndex={-1}>메모 이력</h1>
        <p>이전 내용을 복원하면 새 버전으로 저장됩니다.</p>
      </header>

      {listFailed && (
        <div className="history-controls">
          <p className="panel-error" role="alert">메모 이력을 불러오지 못했어요.</p>
          <button type="button" className="retry" onClick={() => void loadVersions()}>다시 불러오기</button>
        </div>
      )}
      {versions === null && !listFailed && <p className="panel-status" role="status">메모 이력을 불러오는 중…</p>}
      {versions?.length === 0 && <p className="panel-status">아직 이력이 없습니다. 메모를 수정하고 저장하면 여기에 표시됩니다.</p>}

      {versions && versions.length > 0 && (
        <>
          <div className="history-controls">
            <label htmlFor="version-selection">저장 버전</label>
            <select
              className="version-selection"
              id="version-selection"
              value={selection ?? ""}
              disabled={saving}
              onChange={(event) => setSelection(Number(event.currentTarget.value))}
            >
              {versions.map(({ revision, title }) => (
                <option key={revision} value={revision}>
                  {`버전 ${revision}${revision === currentRevision ? " (현재)" : ""} · ${title}`}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="retry"
              disabled={saving || conflict || !shownVersion || shownVersion.revision >= currentRevision}
              onClick={() => void restoreSelected()}
            >
              이 버전 복원
            </button>
          </div>

          {restoreFailed && (
            <p className="panel-error" role="alert">
              {conflict ? "다른 곳에서 메모가 바뀌었어요. 편집 화면에서 저장본을 먼저 확인해 주세요." : "이 버전을 복원하지 못했어요. 다시 시도해 주세요."}
            </p>
          )}
          {readFailed ? (
            <div className="history-controls">
              <p className="panel-error" role="alert">이 버전을 불러오지 못했어요.</p>
              <button type="button" className="retry" onClick={() => setRetryCount((count) => count + 1)}>다시 불러오기</button>
            </div>
          ) : shownVersion ? (
            <pre className="markdown" tabIndex={0} aria-label="저장된 메모 원문">{shownVersion.text || "이 버전에 저장된 내용이 없습니다."}</pre>
          ) : (
            <p className="panel-status" role="status">선택한 버전을 불러오는 중…</p>
          )}
        </>
      )}
    </section>
  );
}
