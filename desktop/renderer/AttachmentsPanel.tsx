import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isConflict, type Attachment, type AttachmentPurpose } from "./bridge";
import { BEFORE_NOTE_CHANGE } from "./DraftWorkspace";
import "./attachments.css";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_GENERATION_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_PLACEMENT_LENGTH = 500;
const PREVIEW_TEXT_LENGTH = 8_000;
const PREVIEW_BASE64_LENGTH = 44_000;

const purposeLabel = {
  reference: "참고 자료",
  body: "본문에 사용",
  excluded: "제외",
} satisfies Record<AttachmentPurpose, string>;

interface AttachmentNotice {
  text: string;
  error?: boolean;
  conflict?: boolean;
  itemId?: string;
}

function errorNotice(error: unknown, fallback: string): AttachmentNotice {
  if (isConflict(error)) {
    return { error: true, conflict: true, text: "다른 곳에서 첨부 설정이 바뀌었어요. 변경을 취소하고 최신 설정을 열 수 있어요." };
  }
  const message = error instanceof Error ? error.message : "";
  if (/\bATTACHMENT_TOO_LARGE\b/.test(message)) return { error: true, text: "첨부 파일은 파일당 4 MiB까지 추가할 수 있어요." };
  if (/\bATTACHMENT_READ_FAILED\b/.test(message)) return { error: true, text: "파일을 읽지 못했어요. 접근 권한을 확인하고 다시 선택해 주세요." };
  if (/\b(ATTACHMENT_UNSUPPORTED|UNSUPPORTED_ATTACHMENT|INVALID_PARAMS)\b/.test(message)) {
    return { error: true, text: "PNG, JPEG 또는 UTF-8 텍스트·코드 파일을 선택해 주세요." };
  }
  return { error: true, text: fallback };
}

export function useAttachments(noteId: string) {
  const [items, setItems] = useState<Attachment[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AttachmentNotice | null>(null);
  const running = useRef(false);

  async function load() {
    setLoadFailed(false);
    try {
      setItems(await window.devlog.attachments.list({ noteId }));
    } catch {
      setLoadFailed(true);
    }
  }

  useEffect(() => { void load(); }, [noteId]);

  useLayoutEffect(() => {
    function guard(event: Event) {
      if (!running.current) return;
      event.preventDefault();
      setNotice({ text: "첨부 작업이 끝난 뒤 다시 시도해 주세요.", error: true });
    }
    window.addEventListener(BEFORE_NOTE_CHANGE, guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener(BEFORE_NOTE_CHANGE, guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, []);

  async function run(action: () => Promise<void>, fallback: string, itemId?: string) {
    if (running.current || items === null) return;
    running.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setNotice({ ...errorNotice(error, fallback), itemId });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function upsert(item: Attachment) {
    setItems((rows) => rows?.some((row) => row.id === item.id)
      ? rows.map((row) => row.id === item.id ? item : row)
      : [...(rows ?? []), item]);
  }

  function pick() {
    return run(async () => {
      const item = await window.devlog.attachments.pick({ noteId });
      if (item) {
        upsert(item);
        setNotice({ text: "파일을 첨부했어요." });
      }
    }, "파일을 첨부하지 못했어요. 다시 선택해 주세요.");
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    if (items === null || running.current) {
      setNotice({ error: true, text: "첨부 목록이 준비된 뒤 파일을 다시 추가해 주세요." });
      return;
    }

    return run(async () => {
      let added = 0;
      let lastError: AttachmentNotice | null = null;
      for (const file of files) {
        try {
          if (file.size > MAX_FILE_BYTES) throw new Error("ATTACHMENT_TOO_LARGE");
          let bytes: Uint8Array;
          try {
            bytes = new Uint8Array(await file.arrayBuffer());
          } catch {
            throw new Error("ATTACHMENT_READ_FAILED");
          }
          upsert(await window.devlog.attachments.add({ noteId, originalName: file.name, bytes }));
          added += 1;
        } catch (error) {
          lastError = errorNotice(error, "첨부하지 못한 파일이 있어요. 파일 형식을 확인해 주세요.");
        }
      }
      if (lastError) setNotice({ ...lastError, text: added ? `파일 ${added}개를 첨부했어요. ${lastError.text}` : lastError.text });
      else if (added) setNotice({ text: `파일 ${added}개를 첨부했어요.` });
    }, "파일을 첨부하지 못했어요.");
  }

  function update(item: Attachment, purpose: AttachmentPurpose, placementHint: string) {
    return run(async () => {
      upsert(await window.devlog.attachments.update({ id: item.id, expectedRevision: item.revision, purpose, placementHint }));
      setNotice({ text: "첨부 설정을 저장했어요." });
    }, "첨부 설정을 저장하지 못했어요. 다시 시도해 주세요.", item.id);
  }

  function remove(item: Attachment) {
    return run(async () => {
      await window.devlog.attachments.remove({ id: item.id, expectedRevision: item.revision });
      setItems((rows) => rows?.filter((row) => row.id !== item.id) ?? []);
      setNotice({ text: "첨부를 제거했어요." });
    }, "첨부를 제거하지 못했어요. 다시 시도해 주세요.", item.id);
  }

  function reloadItem(id: string) {
    return run(async () => {
      const latest = (await window.devlog.attachments.list({ noteId })).find((row) => row.id === id);
      if (latest) upsert(latest);
      else setItems((rows) => rows?.filter((row) => row.id !== id) ?? []);
      setNotice({ text: latest ? "최신 첨부 설정을 열었어요." : "이미 제거된 첨부입니다." });
    }, "최신 첨부 설정을 불러오지 못했어요. 다시 시도해 주세요.", id);
  }

  const sendable = items?.filter((item) => item.purpose !== "excluded" && (item.kind === "text" || item.kind === "code")) ?? [];
  const sendableBytes = sendable.reduce((total, item) => total + item.byteSize, 0);
  return { items, loadFailed, busy, notice, setNotice, load, pick, addFiles, update, remove, reloadItem, sendableCount: sendable.length, sendableBytes };
}

type Attachments = ReturnType<typeof useAttachments>;

export function AttachmentsPanel({ attachments, locked }: { attachments: Attachments; locked: boolean }) {
  const { items, loadFailed, busy, notice, load, pick } = attachments;
  return (
    <section className="attachments" aria-labelledby="attachments-heading">
      <header className="attachments-header">
        <h2 id="attachments-heading">첨부 자료</h2>
        <button type="button" className="retry" disabled={locked || busy || items === null} onClick={() => void pick()}>파일 추가</button>
      </header>
      <p className="panel-status">파일을 끌어 놓거나 이미지를 붙여넣으세요. PNG, JPEG, UTF-8 텍스트·코드 파일을 각 4 MiB까지 첨부할 수 있어요.</p>
      {loadFailed && (
        <div className="attachment-actions">
          <p className="panel-error" role="alert">첨부 목록을 불러오지 못했어요.</p>
          <button type="button" className="retry" onClick={() => void load()}>첨부 목록 다시 불러오기</button>
        </div>
      )}
      {items === null && !loadFailed && <p className="panel-status" role="status">첨부 목록을 불러오는 중…</p>}
      {busy && <p className="panel-status" role="status">첨부 작업 중…</p>}
      {notice && <p className={notice.error ? "panel-error" : "panel-status"} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {!!items?.length && (
        <ul className="attachment-list" aria-label="첨부 자료 목록">
          {items.map((item) => <AttachmentRow key={item.id} item={item} attachments={attachments} locked={locked} />)}
        </ul>
      )}
    </section>
  );
}

function AttachmentRow({ item, attachments, locked }: { item: Attachment; attachments: Attachments; locked: boolean }) {
  const [purpose, setPurpose] = useState(item.purpose);
  const [placement, setPlacement] = useState(item.placementHint);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const dirty = item.purpose !== purpose || item.placementHint !== placement;
  const tooLong = [...placement].length > MAX_PLACEMENT_LENGTH;
  const conflict = attachments.notice?.conflict && attachments.notice.itemId === item.id;
  const busy = locked || attachments.busy;

  useLayoutEffect(() => {
    setPurpose(item.purpose);
    setPlacement(item.placementHint);
  }, [item.purpose, item.placementHint, item.revision]);

  useLayoutEffect(() => {
    if (!dirty) return;
    function guard(event: Event) {
      event.preventDefault();
      if (details.current) details.current.open = true;
      attachments.setNotice((previous) => previous?.conflict ? previous : {
        error: true, text: "첨부 설정을 저장하거나 변경을 취소해 주세요.",
      });
    }
    window.addEventListener(BEFORE_NOTE_CHANGE, guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener(BEFORE_NOTE_CHANGE, guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, [attachments.setNotice, dirty]);

  function discard() {
    if (conflict) void attachments.reloadItem(item.id);
    else {
      setPurpose(item.purpose);
      setPlacement(item.placementHint);
      attachments.setNotice(null);
    }
  }

  return (
    <li>
      <details className="attachment-item" ref={details} onToggle={(event) => {
        if (!event.currentTarget.open) {
          setShowPreview(false);
          setConfirmRemove(false);
        }
      }}>
        <summary>
          <strong>{item.originalName}</strong>
          <span className="attachment-summary-state">{purposeLabel[item.purpose]}{dirty ? " · 저장 전" : ""}</span>
        </summary>
        <div className="attachment-actions attachment-file-info">
          <p className="panel-status">
            {item.mediaType.startsWith("image/") ? "이미지 · 이 Mac에 보관" : "텍스트·코드"} · {item.byteSize.toLocaleString("ko-KR")}바이트
          </p>
          <button type="button" className="retry" aria-expanded={showPreview} onClick={() => setShowPreview((open) => !open)}>
            {showPreview ? "미리보기 닫기" : "첨부 미리보기"}
          </button>
        </div>
        {showPreview && <AttachmentPreview item={item} />}
        <fieldset className="attachment-fields" disabled={busy}>
          <label><span id={`purpose-label-${item.id}`}>용도</span>
            <select aria-labelledby={`purpose-label-${item.id}`} value={purpose} onChange={(event) => setPurpose(event.currentTarget.value as AttachmentPurpose)}>
              {Object.entries(purposeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>배치 요청
            <input value={placement} onChange={(event) => setPlacement(event.currentTarget.value)} placeholder="예: 예제 코드 바로 뒤" />
          </label>
        </fieldset>
        {tooLong && <p className="panel-error" role="alert">배치 요청은 500자까지 저장할 수 있어요.</p>}
        <div className="attachment-actions">
          <button type="button" className="retry" disabled={!dirty || !!conflict || tooLong || busy} onClick={() => void attachments.update(item, purpose, placement)}>
            첨부 설정 저장
          </button>
          {(dirty || conflict) && (
            <button type="button" className="retry" disabled={busy} onClick={discard}>
              {conflict ? "변경 취소 후 최신 설정 열기" : "첨부 변경 취소"}
            </button>
          )}
          {confirmRemove ? (
            <>
              <p className="panel-status">이 메모에서 {item.originalName} 첨부를 제거할까요?</p>
              <button type="button" className="retry" disabled={dirty || busy || !!conflict} onClick={() => {
                setConfirmRemove(false);
                void attachments.remove(item);
              }}>제거 확인</button>
              <button type="button" className="retry" onClick={() => setConfirmRemove(false)}>취소</button>
            </>
          ) : (
            <button type="button" className="retry" disabled={dirty || !!conflict || busy} onClick={() => setConfirmRemove(true)}>첨부 제거</button>
          )}
        </div>
      </details>
    </li>
  );
}

type AttachmentContent = { src: string } | { text: string; truncated: boolean };

function AttachmentPreview({ item }: { item: Attachment }) {
  const [preview, setPreview] = useState<AttachmentContent | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setFailed(false);
    setPreview(null);

    async function load() {
      try {
        const { mediaType, dataBase64 } = await window.devlog.attachments.preview({ id: item.id });
        if (!current) return;
        if (mediaType === "image/png" || mediaType === "image/jpeg") {
          setPreview({ src: `data:${mediaType};base64,${dataBase64}` });
        } else if (mediaType === "text/plain" && (item.kind === "text" || item.kind === "code")) {
          const prefix = dataBase64.slice(0, PREVIEW_BASE64_LENGTH);
          const clippedBytes = prefix.length < dataBase64.length;
          const bytes = Uint8Array.from(atob(prefix), (character) => character.charCodeAt(0));
          const characters = [...new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: clippedBytes })];
          setPreview({ text: characters.slice(0, PREVIEW_TEXT_LENGTH).join(""), truncated: clippedBytes || characters.length > PREVIEW_TEXT_LENGTH });
        } else {
          setFailed(true);
        }
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [item.id, item.kind, attempt]);

  if (failed) {
    return (
      <div className="attachment-actions">
        <p className="panel-error" role="alert">첨부 미리보기를 열지 못했어요.</p>
        <button type="button" className="retry" onClick={() => setAttempt((count) => count + 1)}>미리보기 다시 불러오기</button>
      </div>
    );
  }
  if (!preview) return <p className="panel-status" role="status">첨부 미리보기 불러오는 중…</p>;

  return (
    <div className="attachment-preview">
      {"src" in preview ? (
        <img src={preview.src} alt={`${item.originalName} 미리보기`} onError={() => setFailed(true)} />
      ) : (
        <>
          <pre aria-label="첨부 원문 미리보기" tabIndex={0}>{preview.text || "빈 파일입니다."}</pre>
          {preview.truncated && <p className="panel-status">미리보기에는 처음 8,000자만 표시됩니다.</p>}
        </>
      )}
    </div>
  );
}
