import type { DraftClaim, DraftGeneration, DraftWritingContext } from "./bridge";
import "./draft-generation.css";

const claimKinds: Record<DraftClaim["kind"], string> = {
  user_fact: "작성자 경험",
  technical_fact: "기술 사실",
  opinion: "의견",
  illustrative_example: "설명용 예시",
};

export function draftClaimSourceLabel(source: string | null) {
  if (source === "note") return "원본 메모";
  const attachment = source?.match(/^attachment:([1-9]\d*)$/);
  return attachment ? `생성에 사용한 첨부 ${attachment[1]}` : null;
}

function articleTypeSetting({ articleType, presetArticleType }: DraftWritingContext) {
  if (articleType === "auto") return "이 글만 자동";
  if (articleType) return `이 글에서 지정 · ${articleType}`;
  if (presetArticleType) return `프리셋에서 지정 · ${presetArticleType}`;
  return "자동 선택";
}

function GenerationWritingDetails({ context }: { context: DraftWritingContext }) {
  return (
    <details className="generation-writing">
      <summary>적용한 작성 설정</summary>
      <dl className="generation-metadata" aria-label="생성 당시 작성 설정">
        <dt>작성 프리셋</dt>
        <dd>{context.presetName ? `${context.presetName} · v${context.presetVersion}` : "프리셋 없음"}</dd>
        <dt>글 유형 설정</dt>
        <dd>{articleTypeSetting(context)}</dd>
        <dt>개인 문체</dt>
        <dd>{context.styleVersion > 0 ? `v${context.styleVersion}` : "기본 문체"}</dd>
        {context.presetRules?.trim() && (
          <>
            <dt>작성 규칙</dt>
            <dd className="generation-writing-rules">{context.presetRules}</dd>
          </>
        )}
      </dl>
    </details>
  );
}

export function DraftGenerationDetails({ generation, writingContext }: {
  generation: DraftGeneration;
  writingContext: DraftWritingContext;
}) {
  return (
    <details className="draft-generation">
      <summary>생성 정보</summary>
      <div className="generation-content">
        <dl className="generation-metadata" aria-label="생성 당시 글 정보">
          <dt>제목</dt>
          <dd className="generation-title">{generation.title}</dd>
          <dt>글 유형</dt>
          <dd>{generation.articleType}</dd>
          <dt>태그</dt>
          <dd>{generation.tags.length ? generation.tags.join(", ") : "태그 없음"}</dd>
        </dl>
        {writingContext && <GenerationWritingDetails context={writingContext} />}
        <section className="generation-evidence" aria-labelledby="generation-evidence-heading">
          <h2 id="generation-evidence-heading">주장과 근거</h2>
          {generation.claims.length ? (
            <>
              <p className="panel-status">생성 당시의 주장입니다. 인용 일치는 입력 자료와 대조한 결과입니다.</p>
              <ul className="generation-claims">
                {generation.claims.map((claim) => {
                  const matched = claim.status === "matched";
                  const source = matched ? draftClaimSourceLabel(claim.source) : null;
                  return (
                    <li key={claim.id} data-claim-id={claim.id}>
                      <div className="generation-claim-labels">
                        <span>{claimKinds[claim.kind]}</span>
                        <strong>{matched ? "인용 일치" : "근거 확인 필요"}</strong>
                      </div>
                      <p>{claim.text}</p>
                      {source && claim.quote && (
                        <figure>
                          <figcaption>{source}</figcaption>
                          <blockquote>{claim.quote}</blockquote>
                        </figure>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : <p className="panel-status">생성 응답에 기록된 주장이 없습니다.</p>}
        </section>
      </div>
    </details>
  );
}
