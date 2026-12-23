import { useEffect, useRef, useState } from "react";
import { isConflict, type DraftReviewClaim, type DraftReviewIssue, type DraftReviewResult, type StoredBlock } from "./bridge";
import { draftClaimSourceLabel } from "./DraftGenerationDetails";
import "./draft-review.css";

const kindLabels: Record<DraftReviewClaim["kind"], string> = {
  user_fact: "작성자 경험",
  technical_fact: "기술 주장",
  opinion: "의견",
  illustrative_example: "설명용 예시",
};

const statusLabels: Record<DraftReviewClaim["status"], string> = {
  unlinked: "본문 연결 필요",
  needs_confirmation: "작성자 확인 필요",
  original: "원문과 문장 일치",
  confirmed: "작성자 확인 완료",
  needs_source: "공식 출처 필요",
  opinion: "의견으로 분류",
  example: "예시로 분류",
};

const issueMessages: Record<DraftReviewIssue, string> = {
  missing_claims: "저장된 주장 기록이 없어요. 본문에서 확인이 필요한 내용을 직접 검토해 주세요.",
  body_changed: "본문이 바뀌었어요. 생성 당시 근거로 확인할 수 없는 문장을 다시 검토해 주세요.",
};

function reviewError(error: unknown, reading: boolean) {
  if (isConflict(error)) return "다른 창에서 초안이 바뀌었어요. 최신 초안을 다시 열고 확인해 주세요.";
  return reading ? "근거를 불러오지 못했어요. 다시 시도해 주세요." : "확인 상태를 저장하지 못했어요. 다시 시도해 주세요.";
}

type ReadState = { revision: number; result: DraftReviewResult } | { revision: number; error: string };

export function DraftEvidenceReview({ id, revision, blocks, disabled, dirty, onJump }: {
  id: string;
  revision: number;
  blocks: StoredBlock[];
  disabled: boolean;
  dirty: boolean;
  onJump: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<ReadState | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<{ id: string; text: string } | null>(null);
  const summary = useRef<HTMLElement>(null);
  const readRequest = useRef(0);
  const writing = useRef(false);

  useEffect(() => {
    setRead(null);
    setChangeError(null);
    if (!open || disabled) return;
    const request = ++readRequest.current;
    void window.devlog.drafts.review({ id, expectedRevision: revision }).then(result => {
      if (readRequest.current === request) setRead({ revision, result });
    }).catch((error: unknown) => {
      if (readRequest.current === request) setRead({ revision, error: reviewError(error, true) });
    });
    return () => { readRequest.current++; };
  }, [attempt, disabled, id, open, revision]);

  async function confirm(claim: DraftReviewClaim) {
    if (disabled || writing.current) return;
    const request = readRequest.current;
    writing.current = true;
    setChanging(claim.id);
    setChangeError(null);
    try {
      const result = await window.devlog.drafts.confirmExperience({
        id, expectedRevision: revision, claimId: claim.id, confirmed: claim.status !== "confirmed",
      });
      if (readRequest.current === request) setRead({ revision, result });
    } catch (error) {
      if (readRequest.current === request) {
        if (isConflict(error)) {
          summary.current?.focus();
          setRead({ revision, error: reviewError(error, false) });
        } else {
          setChangeError({ id: claim.id, text: reviewError(error, false) });
        }
      }
    } finally {
      writing.current = false;
      setChanging(null);
    }
  }

  const loaded = read?.revision === revision ? read : null;
  const result = loaded && "result" in loaded ? loaded.result : null;
  const positions = new Map(blocks.map((block, index) => [block.id, index + 1]));
  const blockedCount = result?.claims.filter(claim => claim.severity === "BLOCKER").length;

  return (
    <details className="draft-review" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary ref={summary}>근거 검수</summary>
      {open && <div className="draft-review-content">
        {disabled ? <p className="panel-status" role="status">{dirty
          ? "편집 내용을 저장하면 근거를 다시 확인할 수 있어요."
          : "현재 작업이 끝나면 저장된 초안의 근거를 확인할 수 있어요."}</p>
          : loaded && "error" in loaded ? (
            <div className="draft-review-read-error">
              <p className="panel-error" role="alert">{loaded.error}</p>
              <button type="button" className="retry" onClick={() => {
                summary.current?.focus();
                setAttempt(value => value + 1);
              }}>다시 시도</button>
            </div>
          ) : result ? (
            <>
              <div className="draft-review-overview">
                <p className="draft-review-status" data-blocked={result.blocked} role="status">
                  {result.blocked ? "검수 보류" : "확인할 항목 없음"}
                  {blockedCount ? <span>확인 필요 {blockedCount}개</span> : null}
                </p>
                {result.claims.length > 0 && <p className="panel-status">
                  저장된 초안 버전 {result.revision}의 주장입니다. 인용은 원문에 해당 문구가 있는지 대조한 결과입니다.
                </p>}
                {result.issues.length > 0 && <ul className="draft-review-issues">
                  {result.issues.map(issue => <li key={issue}>{issueMessages[issue]}</li>)}
                </ul>}
              </div>
              {result.claims.length > 0 && <ul className="draft-review-claims" aria-label="초안의 주장">
                {result.claims.map(claim => {
                  const source = draftClaimSourceLabel(claim.source);
                  const canConfirm = claim.kind === "user_fact"
                    && (claim.status === "needs_confirmation" || claim.status === "confirmed");
                  const linkedIds = claim.blockIds.filter(blockId => positions.has(blockId));
                  return (
                    <li key={claim.id} data-review-claim-id={claim.id} data-review-status={claim.status}>
                      <div className="draft-review-claim-labels">
                        <span>{kindLabels[claim.kind]}</span>
                        <strong data-severity={claim.severity} role="status">{statusLabels[claim.status]}</strong>
                      </div>
                      <p className="draft-review-claim-text">{claim.text}</p>
                      {source && claim.quote && <figure className="draft-review-quote">
                        <figcaption>{source} 인용</figcaption>
                        <blockquote>{claim.quote}</blockquote>
                      </figure>}
                      {(linkedIds.length > 0 || canConfirm) && <div className="draft-review-actions">
                        {linkedIds.map(blockId => <button type="button" className="retry" key={blockId}
                          disabled={changing !== null} onClick={() => onJump(blockId)}>
                          {linkedIds.length === 1 ? "본문에서 보기" : `본문에서 보기 · 블록 ${positions.get(blockId)}`}
                        </button>)}
                        {canConfirm && <button type="button" className="retry" aria-disabled={changing !== null}
                          onClick={() => void confirm(claim)}>
                          {claim.status === "confirmed" ? "확인 취소" : "내 경험으로 확인"}
                        </button>}
                      </div>}
                      {changeError?.id === claim.id && <p className="panel-error" role="alert">{changeError.text}</p>}
                    </li>
                  );
                })}
              </ul>}
            </>
          ) : <p className="panel-status" role="status">근거를 불러오는 중…</p>}
      </div>}
    </details>
  );
}
