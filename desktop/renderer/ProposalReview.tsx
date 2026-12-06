import type { Ref } from "react";
import { providerLabel, type AIProvider } from "./ai-bridge";
import type { DraftProposal, StoredBlock } from "./bridge";
import { MarkdownComparison } from "./MarkdownComparison";
import "./proposals.css";

interface ProposalReviewProps {
  proposals: DraftProposal[];
  selected: DraftProposal;
  blocks: StoredBlock[];
  providers: AIProvider[] | undefined;
  headingRef: Ref<HTMLHeadingElement>;
  busy: boolean;
  stale: boolean;
  locked: boolean;
  onSelect: (id: string) => void;
  onAccept: () => void;
  onReject: () => void;
}

export function ProposalReview({ proposals, selected, blocks, providers, headingRef, busy, stale, locked, onSelect, onAccept, onReject }: ProposalReviewProps) {
  function targetLabel(proposal: DraftProposal) {
    const index = blocks.findIndex((block) => block.id === proposal.blockId);
    return index < 0 ? "삭제된 블록" : `블록 ${index + 1}`;
  }

  return (
    <section className="proposal-panel" aria-labelledby="proposal-heading">
      <header className="proposal-header">
        <h2 id="proposal-heading" ref={headingRef} tabIndex={-1}>AI 수정 제안</h2>
        <p className="panel-status">{targetLabel(selected)} · {providerLabel(providers, selected.provider)} · {selected.model}</p>
      </header>

      {proposals.length > 1 && (
        <div className="history-controls">
          <label htmlFor="proposal-selection">검토할 수정안</label>
          <select id="proposal-selection" className="version-selection" value={selected.id} disabled={busy} onChange={(event) => onSelect(event.currentTarget.value)}>
            {proposals.map((proposal, index) => (
              <option key={proposal.id} value={proposal.id}>{index + 1}번째 제안 · {targetLabel(proposal)} · {proposal.instruction}</option>
            ))}
          </select>
        </div>
      )}

      <MarkdownComparison before={selected.before} after={selected.after} beforeTitle="원문" afterTitle="수정안" />

      {stale && <p className="panel-status">초안 버전이 바뀌었어요. 이 수정안을 취소하고 현재 블록에서 다시 요청할 수 있어요.</p>}
      {!stale && locked && <p className="panel-status">이 제안의 대상 블록이 고정되어 있어요.</p>}
      <div className="editor-buttons">
        <button type="button" className="retry" disabled={busy} onClick={onReject}>수정안 취소</button>
        <button type="button" className="primary" disabled={busy || stale || locked} onClick={onAccept}>수정안 수락</button>
      </div>
    </section>
  );
}
