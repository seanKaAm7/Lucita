import { useId, useLayoutEffect, useRef, useState } from "react";
import type { StoredBlock } from "./bridge";
import { CONSTRAINT_LABELS, type ConstraintResult, type ConstraintReviewAction } from "./writing-constraints";

const stateLabels: Record<ConstraintResult["state"], string> = {
  pending: "검토 대기",
  needs_confirmation: "확인 필요",
  partial: "일부 반영",
  missing: "미충족",
  conflict: "제외 문구 발견",
  fulfilled: "반영됨",
  waived_by_user: "필수 해제됨",
};

type ReviewHandler = (item: ConstraintResult, action: ConstraintReviewAction, blockId: string | null) => void;
type BlockChoice = StoredBlock & { position: number };

export function DraftConstraintReview({ revision, results, blocks, blockLabels, disabled, dirty, onJump, onReview }: {
  revision: number;
  results: ConstraintResult[];
  blocks: StoredBlock[];
  blockLabels: Record<StoredBlock["type"], string>;
  disabled: boolean;
  dirty: boolean;
  onJump: (blockId: string) => void;
  onReview: ReviewHandler;
}) {
  const unresolved = results.filter(({ state }) => state !== "fulfilled" && state !== "waived_by_user").length;
  const choices = blocks.map((block, index) => ({ ...block, position: index + 1 }));
  return (
    <details className="draft-constraint-review">
      <summary>작성 조건 검토{unresolved > 0 && ` · 확인할 항목 ${unresolved}개`}</summary>
      <p className="panel-status">{dirty
        ? "편집 중인 초안을 저장하면 반영 여부를 다시 확인할 수 있어요."
        : "저장된 초안을 기준으로 표시합니다. 의미가 반영된 블록은 직접 읽고 확인해 주세요."}</p>
      <ul className="condition-list" aria-label="초안 작성 조건">
        {results.map(item => <ConstraintReviewRow key={`${revision}:${item.id}`}
          item={item} choices={choices} blockLabels={blockLabels} disabled={disabled} onJump={onJump} onReview={onReview} />)}
      </ul>
    </details>
  );
}

function ConstraintReviewRow({ item, choices, blockLabels, disabled, onJump, onReview }: {
  item: ConstraintResult;
  choices: BlockChoice[];
  blockLabels: Record<StoredBlock["type"], string>;
  disabled: boolean;
  onJump: (blockId: string) => void;
  onReview: ReviewHandler;
}) {
  const labelId = useId();
  const status = useRef<HTMLSpanElement>(null);
  const revisionToFocus = useRef<number | null>(null);
  const [blockId, setBlockId] = useState("");
  const linked = choices.filter(block => item.blockIds.includes(block.id));
  const initialChoice = linked.length === 1 ? linked[0].id : "";
  const selected = choices.some(block => block.id === blockId) ? blockId : initialChoice;
  const needsMeaningReview = item.kind === "must_include_meaning" && item.state === "needs_confirmation";
  const needsExcludeReview = item.id === "legacy-exclude" && item.state === "needs_confirmation";
  const canReset = item.state === "waived_by_user" || (
    item.state === "fulfilled" && (item.kind === "must_include_meaning" || item.id === "legacy-exclude"));
  const canWaive = item.kind !== "exclude" && item.state !== "waived_by_user" && item.state !== "fulfilled";

  useLayoutEffect(() => {
    if (revisionToFocus.current !== null && item.reviewRevision > revisionToFocus.current) {
      status.current?.focus();
      revisionToFocus.current = null;
    }
  }, [item.reviewRevision]);

  function review(action: ConstraintReviewAction, selection: string | null) {
    revisionToFocus.current = item.reviewRevision;
    onReview(item, action, selection);
  }

  return (
    <li>
      <div className="condition-heading">
        <strong>{CONSTRAINT_LABELS[item.kind]}</strong>
        <span ref={status} tabIndex={-1} className="condition-status" role="status" data-state={item.state}>
          {item.kind === "exclude" && item.state === "fulfilled" ? "제외됨" : stateLabels[item.state]}
        </span>
      </div>
      <p className="condition-text">{item.text}</p>
      {item.state === "conflict" && linked.length === 0 && <p className="panel-status">생성 정보의 제목, 태그 또는 근거에 남아 있어요.</p>}
      {linked.length > 0 && <div className="writing-actions">
        {linked.map(block => <button key={block.id} type="button" className="retry" disabled={disabled}
          onClick={() => onJump(block.id)}>{`${block.position}번 블록으로 이동`}</button>)}
      </div>}
      <div className="condition-review-actions">
        {needsMeaningReview && <div className="condition-block-choice">
          <label htmlFor={labelId}>반영 블록</label>
          <select id={labelId} value={selected} disabled={disabled} onChange={event => setBlockId(event.currentTarget.value)}>
            <option value="">블록 선택</option>
            {choices.map(block => {
              const firstLine = block.text.split(/\r?\n/).find(line => line.trim())?.trim() ?? "";
              const preview = [...firstLine].slice(0, 40).join("");
              return <option key={block.id} value={block.id}>{`블록 ${block.position} · ${blockLabels[block.type]}${preview ? ` · ${preview}` : ""}`}</option>;
            })}
          </select>
        </div>}
        <div className="writing-actions">
          {needsMeaningReview && <>
            <button type="button" className="retry" disabled={disabled || !selected} onClick={() => onJump(selected)}>선택한 블록 보기</button>
            <button type="button" className="retry" disabled={disabled || !selected} onClick={() => review("confirm", selected)}>반영 확인</button>
          </>}
          {needsExcludeReview && <button type="button" className="retry" disabled={disabled} onClick={() => review("confirm", null)}>제외 확인</button>}
          {canWaive && <button type="button" className="retry" disabled={disabled} onClick={() => review("waive", null)}>필수 해제</button>}
          {canReset && <button type="button" className="retry" disabled={disabled} onClick={() => review("reset", null)}>검토 취소</button>}
        </div>
      </div>
    </li>
  );
}
