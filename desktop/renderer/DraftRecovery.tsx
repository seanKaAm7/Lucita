import { useLayoutEffect, useRef, useState } from "react";
import type { AutosaveCopy, StoredDraft } from "./bridge";
import { MarkdownComparison } from "./MarkdownComparison";
import "./draft-recovery.css";

const savedDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

export function DraftRecovery({ draft, copy, busy, onContinue, onDiscard }: {
  draft: StoredDraft;
  copy: AutosaveCopy;
  busy: boolean;
  onContinue: () => void;
  onDiscard: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [selectCopy, setSelectCopy] = useState(false);
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const copyField = useRef<HTMLTextAreaElement>(null);
  const stale = copy.baseRevision !== draft.revision;
  const target = copy.blockId ? draft.blocks.findIndex(block => block.id === copy.blockId) : -1;

  useLayoutEffect(() => {
    heading.current?.focus();
    const panes = heading.current?.closest("section")?.querySelectorAll<HTMLPreElement>(".proposal-diff pre");
    if (!panes) return;
    // 긴 본문에서도 문서 스크롤을 움직이지 않고 첫 변경 위치를 먼저 보여 준다.
    let offset = 0;
    for (const pane of panes) {
      const mark = pane.querySelector("del, ins");
      if (!mark) continue;
      const top = mark.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      offset = Math.max(offset, top - pane.clientHeight / 3);
    }
    for (const pane of panes) {
      if (pane.scrollHeight > pane.clientHeight) pane.scrollTop = offset;
    }
  }, [copy, draft]);
  useLayoutEffect(() => { if (confirm) cancel.current?.focus(); }, [confirm]);
  useLayoutEffect(() => {
    if (selectCopy) {
      copyField.current?.focus();
      copyField.current?.select();
    }
  }, [selectCopy]);

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(copy.markdown);
      setCopied(true);
    } catch {
      setSelectCopy(true);
      copyField.current?.select();
    }
  }

  return <section className="document draft-recovery" aria-labelledby="draft-recovery-heading">
    <header className="document-header">
      <h1 id="draft-recovery-heading" ref={heading} tabIndex={-1}>자동 저장본 복구</h1>
      <p>{savedDate.format(copy.savedAt * 1000)} 자동 저장 · 초안 버전 {copy.baseRevision} 기준
        {!stale && target >= 0 ? ` · ${target + 1}번 블록 편집` : ""}</p>
    </header>
    {stale && <p className="panel-error" role="status">초안 버전이 바뀌었어요. 현재 버전 {draft.revision}과 비교하거나 자동 저장본을 복사할 수 있어요.</p>}
    <MarkdownComparison before={draft.markdown} after={copy.markdown}
      beforeTitle={draft.markdown === "" ? "저장한 초안 · 빈 초안" : "저장한 초안"}
      afterTitle={copy.markdown === "" ? "자동 저장본 · 내용을 모두 지움" : "자동 저장본"}
      beforeLabel="저장한 초안" afterLabel="자동 저장본" />
    {selectCopy && <div className="recovery-copy">
      <label htmlFor="recovery-copy">복사할 자동 저장본</label>
      <textarea id="recovery-copy" className="markdown" ref={copyField} readOnly value={copy.markdown} />
      <p className="panel-status">선택한 내용을 Command+C로 복사하세요.</p>
    </div>}
    {copied && <p className="panel-status" role="status">자동 저장본을 클립보드에 복사했어요.</p>}
    <div className="editor-buttons">
      <button type="button" className="retry" onClick={() => void copyMarkdown()}>자동 저장본 복사</button>
      <button type="button" className="retry" ref={discard} disabled={busy || confirm}
        onClick={() => setConfirm(true)}>자동 저장본 버리기</button>
      <button type="button" className="primary" disabled={busy || stale || confirm}
        onClick={onContinue}>편집 이어가기</button>
    </div>
    {confirm && <div className="recovery-confirm">
      <p className="panel-status">자동 저장본에만 남아 있는 편집 내용이 삭제됩니다.</p>
      <div className="editor-buttons">
        <button type="button" className="retry" ref={cancel} disabled={busy} onClick={() => {
          setConfirm(false);
          requestAnimationFrame(() => discard.current?.focus());
        }}>삭제 취소</button>
        <button type="button" className="primary" disabled={busy} onClick={onDiscard}>자동 저장본 삭제 확인</button>
      </div>
    </div>}
  </section>;
}
