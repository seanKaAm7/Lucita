import type { NoteSummary } from "./bridge";

interface LibraryProps {
  notes: NoteSummary[] | null;
  selectedId: string | null;
  busy: boolean;
  error: string;
  onRetry?: () => void;
  onSelect: (noteId: string) => void;
  onCreate: () => void;
}

export function NoteLibrary({ notes, selectedId, busy, error, onRetry, onSelect, onCreate }: LibraryProps) {
  return (
    <nav className="note-library" aria-label="내 메모">
      <div className="library-toolbar">
        <h2>내 메모</h2>
        <select
          className="note-switcher"
          aria-label="메모 선택"
          value={selectedId ?? ""}
          disabled={busy || !notes?.length}
          onChange={(event) => onSelect(event.currentTarget.value)}
        >
          {!notes?.length && <option value="">메모 선택</option>}
          {notes?.map((note) => <option key={note.id} value={note.id}>{note.title}</option>)}
        </select>
        <button type="button" className="retry" disabled={busy || notes === null} onClick={onCreate}>새 글</button>
      </div>

      {error && <p className="panel-error" role="alert">{error}</p>}
      {onRetry && <button type="button" className="retry library-retry" onClick={onRetry}>목록 다시 불러오기</button>}
      {notes === null && !error && <p className="panel-status" role="status">메모 목록을 불러오는 중…</p>}

      {notes && notes.length > 0 && (
        <ul className="library-list">
          {notes.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                className="library-note"
                title={note.title}
                disabled={busy}
                aria-current={selectedId === note.id ? "true" : undefined}
                onClick={() => onSelect(note.id)}
              >
                {note.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
