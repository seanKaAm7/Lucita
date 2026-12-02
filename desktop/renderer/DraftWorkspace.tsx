import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { providerLabel, type AIProvider } from "./ai-bridge";
import { isConflict, type DraftSummary, type StoredDraft } from "./bridge";

export const BEFORE_NOTE_CHANGE = "devlog:before-note-change";

interface DraftWorkspaceProps {
  noteId: string;
  initialId: string | null;
  providers: AIProvider[] | undefined;
  shortcutEnabled: boolean;
  onClose: () => void;
}

const MAX_MARKDOWN_LENGTH = 200_000;
const formatDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

function exceedsMarkdownLimit(markdown: string) {
  if (markdown.length <= MAX_MARKDOWN_LENGTH) return false;
  if (markdown.length > MAX_MARKDOWN_LENGTH * 2) return true;
  let count = 0;
  for (const _character of markdown) {
    if (++count > MAX_MARKDOWN_LENGTH) return true;
  }
  return false;
}

export function DraftWorkspace(props: DraftWorkspaceProps) {
  const [draftId, setDraftId] = useState(props.initialId);
  return draftId ? (
    <DraftEditor key={draftId} {...props} id={draftId} onList={() => setDraftId(null)} />
  ) : (
    <DraftList noteId={props.noteId} providers={props.providers} onClose={props.onClose} onOpen={setDraftId} />
  );
}

function DraftList({ noteId, providers, onClose, onOpen }: Pick<DraftWorkspaceProps, "noteId" | "providers" | "onClose"> & {
  onOpen: (id: string) => void;
}) {
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    let current = true;
    async function load() {
      setFailed(false);
      try {
        const rows = await window.devlog.drafts.list({ noteId });
        if (current) setDrafts(rows);
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [noteId, attempt]);

  return (
    <>
      <main className="workspace">
        <section className="document" aria-labelledby="draft-list-heading">
          <header className="document-header">
            <h1 id="draft-list-heading" ref={heading} tabIndex={-1}>저장된 초안</h1>
          </header>
          {failed && (
            <div className="history-controls">
              <p className="panel-error" role="alert">저장된 초안 목록을 불러오지 못했어요.</p>
              <button type="button" className="retry" onClick={() => setAttempt((value) => value + 1)}>다시 불러오기</button>
            </div>
          )}
          {drafts === null && !failed && <p className="panel-status" role="status">초안 목록을 불러오는 중…</p>}
          {drafts?.length === 0 && <p className="panel-status">이 메모로 AI 초안을 만들면 여기에 저장됩니다.</p>}
          {!!drafts?.length && (
            <ul className="draft-list" aria-label="저장된 초안 목록">
              {drafts.map((draft) => (
                <li key={draft.id}>
                  <button type="button" className="draft-row" onClick={() => onOpen(draft.id)}>
                    <strong>{providerLabel(providers, draft.provider)} · {draft.model}</strong>
                    <span>버전 {draft.revision} · {formatDate.format(draft.updatedAt * 1000)} 수정</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
      <footer className="action-bar">
        <div className="actions draft-list-actions">
          <button type="button" className="retry" onClick={onClose}>메모 편집</button>
        </div>
      </footer>
    </>
  );
}

function DraftEditor({ id, noteId, providers, shortcutEnabled, onClose, onList }: DraftWorkspaceProps & {
  id: string;
  onList: () => void;
}) {
  const [stored, setStored] = useState<StoredDraft | null>(null);
  const [markdown, setMarkdown] = useState("");
  const [pending, setPending] = useState<"load" | "save" | null>("load");
  const [composing, setComposing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState("");
  const currentStored = useRef<StoredDraft | null>(null);
  const currentMarkdown = useRef("");
  const activeAction = useRef<"load" | "save" | null>(null);
  const isComposing = useRef(false);
  const mounted = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const dirty = stored !== null && markdown !== stored.markdown;
  const tooLong = exceedsMarkdownLimit(markdown);

  function update(value: string) {
    currentMarkdown.current = value;
    setMarkdown(value);
    setMessage("");
  }

  async function load() {
    if (activeAction.current) return;
    activeAction.current = "load";
    const before = currentMarkdown.current;
    setPending("load");
    setLoadFailed(false);
    setMessage("");
    try {
      const latest = await window.devlog.drafts.get({ id });
      if (!mounted.current) return;
      if (latest.id !== id || latest.noteId !== noteId) throw new Error("INVALID_DRAFT");
      if (isComposing.current || before !== currentMarkdown.current) return;
      currentStored.current = latest;
      setStored(latest);
      update(latest.markdown);
      setConflict(false);
    } catch {
      if (mounted.current) setLoadFailed(true);
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  async function save() {
    const base = currentStored.current;
    const body = currentMarkdown.current;
    if (!base || activeAction.current || isComposing.current || conflict || body === base.markdown || exceedsMarkdownLimit(body)) return;
    activeAction.current = "save";
    setPending("save");
    setMessage("");
    try {
      const result = await window.devlog.drafts.save({ id, expectedRevision: base.revision, markdown: body });
      if (!mounted.current) return;
      if (result.id !== id || result.noteId !== noteId) throw new Error("INVALID_DRAFT");
      currentStored.current = result;
      setStored(result);
    } catch (error) {
      if (!mounted.current) return;
      if (isConflict(error)) setConflict(true);
      else setMessage("초안을 저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  function canLeave() {
    if (activeAction.current === "save") {
      setMessage("초안 저장이 끝나면 이동할 수 있어요.");
      return false;
    }
    if (isComposing.current || (currentStored.current && currentMarkdown.current !== currentStored.current.markdown)) {
      setMessage("초안을 저장하거나 변경을 취소해 주세요.");
      return false;
    }
    return true;
  }

  useLayoutEffect(() => {
    mounted.current = true;
    heading.current?.focus();
    void load();
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    function guard(event: Event) {
      if (!canLeave()) event.preventDefault();
    }
    window.addEventListener(BEFORE_NOTE_CHANGE, guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener(BEFORE_NOTE_CHANGE, guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, []);

  useEffect(() => {
    if (!shortcutEnabled) return;
    function handleSave(event: KeyboardEvent) {
      if (event.defaultPrevented || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== "s" || event.isComposing || isComposing.current || event.keyCode === 229) return;
      event.preventDefault();
      void save();
    }
    window.addEventListener("keydown", handleSave, true);
    return () => window.removeEventListener("keydown", handleSave, true);
  }, [shortcutEnabled, conflict]);

  function discardChanges() {
    const base = currentStored.current;
    if (!base || activeAction.current || isComposing.current) return;
    if (conflict) void load();
    else update(base.markdown);
    input.current?.focus();
  }

  let status = "초안이 로컬에 저장됨";
  if (pending === "save") status = "초안을 로컬에 저장 중…";
  else if (dirty) status = "저장되지 않은 초안 변경 사항";

  return (
    <>
      <main className="workspace">
        <section className="document" aria-labelledby="ai-draft-heading">
          <header className="document-header">
            <h1 id="ai-draft-heading" ref={heading} tabIndex={-1}>AI 초안</h1>
            {stored && <p className="draft-metadata">{providerLabel(providers, stored.provider)} · {stored.model} · 초안 버전 {stored.revision}</p>}
          </header>

          {!stored && pending === "load" && <p className="panel-status" role="status">저장된 초안을 불러오는 중…</p>}
          {loadFailed && (
            <div className="history-controls">
              <p className="panel-error" role="alert">저장된 초안을 불러오지 못했어요.</p>
              {!stored && <button type="button" className="retry" onClick={() => void load()}>다시 불러오기</button>}
            </div>
          )}
          {stored && (
            <textarea
              ref={input}
              className="markdown draft-input"
              aria-label="AI 초안 Markdown 원문"
              aria-keyshortcuts="Meta+S Control+S"
              placeholder="Markdown으로 초안을 편집하세요."
              spellCheck={false}
              value={markdown}
              onChange={(event) => update(event.currentTarget.value)}
              onCompositionStart={() => {
                isComposing.current = true;
                setComposing(true);
              }}
              onCompositionEnd={(event) => {
                update(event.currentTarget.value);
                isComposing.current = false;
                setComposing(false);
              }}
            />
          )}
        </section>
      </main>

      <footer className="action-bar draft-action-bar">
        <div className="actions">
          <div className="feedback">
            {stored && <p className="save-status" role="status" data-tone={dirty || pending ? "idle" : "saved"}>{status}</p>}
            {conflict && <p className="preview-error" role="alert">다른 곳에서 초안이 수정됐어요. 변경 내용을 복사해 보관하거나 취소한 뒤 최신 저장본을 열 수 있어요.</p>}
            {tooLong && <p className="preview-error" role="alert">초안을 200,000자 이하로 줄이면 저장할 수 있어요.</p>}
            {message && <p className="preview-error" role="alert">{message}</p>}
          </div>
          <div className="editor-buttons">
            <button type="button" className="retry" onClick={() => { if (canLeave()) onList(); }}>저장된 초안</button>
            <button type="button" className="retry" onClick={() => { if (canLeave()) onClose(); }}>메모 편집</button>
            {stored && (dirty || conflict) && (
              <button type="button" className="retry" disabled={pending !== null || composing} onClick={discardChanges}>
                {conflict ? "변경 취소 후 최신본 열기" : "변경 취소"}
              </button>
            )}
            {stored && (
              <button type="button" className="primary" disabled={!dirty || pending !== null || composing || tooLong || conflict} onClick={() => void save()}>
                초안 저장
              </button>
            )}
          </div>
        </div>
      </footer>
    </>
  );
}
