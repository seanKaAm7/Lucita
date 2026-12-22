import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { aiErrorMessage, providerLabel, type AIProvider, type AISelection } from "./ai-bridge";
import type { DraftPresetPreview, PresetChange, PresetProposal, StoredBlock, StoredDraft } from "./bridge";
import { MarkdownComparison } from "./MarkdownComparison";
import { writing, type Preset } from "./writing-bridge";
import { presetDuplicateLabel } from "./writing-ui";
import "./preset-draft-application.css";

export function canApplyPresetToBlock(block: StoredBlock | undefined) {
  return !!block && !block.locked && Boolean(block.text.trim()) &&
    (block.type === "heading" || block.type === "paragraph");
}

const presetKey = ({ id, version }: Preset) => `${id}:${version}`;

function usePresetPreview(id: string, revision: number, preset: Preset | undefined) {
  const [result, setResult] = useState<{
    id: string; revision: number; preset: Preset; preview?: DraftPresetPreview; error?: string;
  } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!preset) return;
    let current = true;
    window.devlog.drafts.previewPreset({
      id, expectedRevision: revision, presetId: preset.id, presetVersion: preset.version,
    }).then(preview => {
      if (current) setResult({ id, revision, preset, preview });
    }).catch(error => {
      if (current) setResult({ id, revision, preset, error: aiErrorMessage(error, "작성 규칙을 불러오지 못했어요.") });
    });
    return () => { current = false; };
  }, [id, revision, preset]);
  // 다른 프리셋을 선택한 직후에도 직전의 규칙으로 전송하지 않는다.
  return result?.id === id && result.revision === revision && result.preset === preset ? result : null;
}

function scopeLabel(blockId: string | null, blocks: StoredBlock[]) {
  if (!blockId) return "글 전체";
  const index = blocks.findIndex(block => block.id === blockId);
  return index < 0 ? "이전 버전의 블록" : `${index + 1}번 블록`;
}

export function PresetChangeRecord({ change, blocks, providers, title = "이 버전의 프리셋 변경" }: {
  change: PresetChange; blocks: StoredBlock[]; providers?: AIProvider[]; title?: string;
}) {
  return <details className="preset-change-record">
    <summary>{title}</summary>
    <dl className="preset-change-metadata" aria-label={title}>
      <dt>프리셋</dt><dd>{change.presetName} · v{change.presetVersion}</dd>
      <dt>범위</dt><dd>{scopeLabel(change.blockId, blocks)}</dd>
      <dt>글 유형</dt><dd>{change.articleType ?? "지정 없음"}</dd>
      <dt>모델</dt><dd>{providerLabel(providers, change.provider)} · {change.model}</dd>
      {change.presetRules && <><dt>작성 규칙</dt><dd>{change.presetRules}</dd></>}
    </dl>
  </details>;
}

export function PresetDraftApplication({ draft, blockId, dirty, busy, disabled, requesting, providers, selection, onRequest, onResolve }: {
  draft: StoredDraft;
  blockId: string | null;
  dirty: boolean;
  busy: boolean;
  disabled: boolean;
  requesting: boolean;
  providers: AIProvider[] | undefined;
  selection: AISelection | null | undefined;
  onRequest: (preset: Preset, blockId: string | null, requestRevision: number) => Promise<PresetProposal | null>;
  onResolve: (proposal: PresetProposal, accept: boolean) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [key, setKey] = useState("");
  const [proposalId, setProposalId] = useState("");
  const [focusId, setFocusId] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLElement>(null);
  const choices = presets?.filter(preset => !preset.archived) ?? [];
  const preset = choices.find(entry => presetKey(entry) === key);
  const previewState = usePresetPreview(draft.id, draft.revision, open ? preset : undefined);
  const preview = previewState?.preview;
  const candidates = draft.blocks.filter(canApplyPresetToBlock);
  const selectedBlock = draft.blocks.find(block => block.id === blockId);
  const target = providers?.find(provider => provider.id === selection?.provider && provider.hasKey);
  const proposals = draft.presetProposals ?? [];
  const active = proposals.find(proposal => proposal.id === proposalId) ?? proposals[0];
  const stale = active && (active.baseRevision !== draft.revision ||
    active.changes.some(change => !canApplyPresetToBlock(draft.blocks.find(block => block.id === change.blockId))));
  const alreadyProposed = (scope: string | null) => preset != null && proposals.some(proposal =>
    proposal.baseRevision === draft.revision && proposal.blockId === scope &&
    proposal.presetId === preset.id && proposal.presetVersion === preset.version);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoadFailed(false);
    setPresets(null);
    writing.listPresets().then(list => {
      if (active) setPresets(list);
    }).catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [open, attempt]);

  useLayoutEffect(() => {
    if (focusId && active?.id === focusId && heading.current) {
      heading.current.focus({ preventScroll: true });
      heading.current.closest("section")?.scrollIntoView({ block: "nearest" });
      setFocusId("");
    }
  }, [focusId, active?.id, open]);

  async function request(scope: string | null) {
    if (!preset || !preview || disabled || !target || alreadyProposed(scope)) return;
    const result = await onRequest(preset, scope, preview.requestRevision);
    if (result) {
      setOpen(true);
      setProposalId(result.id);
      setFocusId(result.id);
    } else setAttempt(value => value + 1);
  }

  async function resolve(proposal: PresetProposal, accept: boolean) {
    if (await onResolve(proposal, accept)) summary.current?.focus();
  }

  return <details className="draft-preset-application" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summary}>프리셋 변경{proposals.length > 0 && ` · 제안 ${proposals.length}개`}</summary>
    {open && <div className="draft-preset-application-body">
      {loadFailed && <p className="panel-error" role="alert">프리셋을 불러오지 못했어요. <button type="button" className="retry" disabled={busy}
        onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></p>}
      {!presets && !loadFailed && <p className="panel-status" role="status">프리셋을 불러오는 중…</p>}
      {presets && choices.length === 0 && <p className="panel-status">사용할 프리셋이 없어요. 메모 편집에서 프리셋을 만들어 주세요.</p>}
      {choices.length > 0 && <>
        <label htmlFor="draft-preset-picker">수정용 프리셋</label>
        <select id="draft-preset-picker" value={preset ? key : ""} disabled={busy} onChange={event => setKey(event.currentTarget.value)}>
          <option value="">프리셋 선택</option>
          {choices.map(entry => <option key={entry.id} value={presetKey(entry)}>
            {entry.name} · v{entry.version}{presetDuplicateLabel(entry, choices)}
          </option>)}
        </select>
        {!preset && key && <p className="panel-status">이전에 선택한 프리셋이 바뀌었어요. 목록에서 다시 선택해 주세요.</p>}
        {preset && !previewState && <p className="panel-status" role="status">적용할 규칙을 확인하는 중…</p>}
        {previewState?.error && <p className="panel-error" role="alert">{previewState.error}{" "}
          <button type="button" className="retry" disabled={busy}
            onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button></p>}
        {preview && <div className="draft-preset-rules">
          <p className="panel-status">적용할 글 유형 · {preview.articleType ?? "지정 없음"}</p>
          {preview.presetRules ? <pre tabIndex={0} aria-label="수정용 프리셋 작성 규칙">{preview.presetRules}</pre>
            : <p className="panel-status">이 프리셋에 저장한 작성 규칙이 없어요.</p>}
        </div>}
        <p className="panel-status" id="preset-application-target">
          {!target || !selection ? "AI 설정에서 API 키를 등록하고 모델을 선택하세요."
            : `대상 블록과 작성 조건을 ${target.label} · ${selection.model}에 전송합니다. 글 전체는 고정하지 않은 제목과 문단 ${candidates.length}개에 적용합니다.`}
        </p>
        <p className="panel-status">{selectedBlock
          ? `선택 범위 · ${scopeLabel(blockId, draft.blocks)}${canApplyPresetToBlock(selectedBlock) ? "" : " (적용 대상 아님)"}`
          : "문단 하나를 바꾸려면 블록 편집에서 제목이나 문단을 선택하세요."}</p>
        {dirty && <p className="panel-status">초안을 저장한 뒤 새 프리셋을 적용할 수 있어요.</p>}
        {preset && (alreadyProposed(null) || Boolean(blockId && alreadyProposed(blockId))) &&
          <p className="panel-status">아래에서 제안을 검토할 수 있어요.</p>}
        <div className="editor-buttons">
          <button type="button" className="retry" aria-describedby="preset-application-target"
            disabled={disabled || !target || !preview || !canApplyPresetToBlock(selectedBlock) || alreadyProposed(blockId)}
            onClick={() => void request(blockId)}>선택 문단에 적용</button>
          <button type="button" className="retry" aria-describedby="preset-application-target"
            disabled={disabled || !target || !preview || candidates.length === 0 || alreadyProposed(null)}
            onClick={() => void request(null)}>글 전체에 적용</button>
        </div>
        {requesting && <p className="panel-status" role="status">프리셋 변경 제안을 만드는 중…</p>}
      </>}
      {active && <section className="proposal-panel" aria-labelledby="preset-proposal-heading">
        <h2 id="preset-proposal-heading" ref={heading} tabIndex={-1}>프리셋 변경 제안</h2>
        {proposals.length > 1 && <div className="history-controls">
          <label htmlFor="preset-proposal-picker">검토할 프리셋 제안</label>
          <select className="version-selection" id="preset-proposal-picker" value={active.id} disabled={busy}
            onChange={event => setProposalId(event.currentTarget.value)}>
            {proposals.map(proposal => <option key={proposal.id} value={proposal.id}>
              {proposal.presetName} · v{proposal.presetVersion} · {scopeLabel(proposal.blockId, draft.blocks)} · 초안 v{proposal.baseRevision}
            </option>)}
          </select>
        </div>}
        <PresetProposalComparison key={active.id} proposal={active} blocks={draft.blocks} providers={providers} />
        {stale && <p className="panel-status">초안이 바뀌었어요. 이 제안을 취소한 뒤 다시 요청할 수 있어요.</p>}
        {!stale && dirty && <p className="panel-status">검토를 끝내려면 편집 중인 변경을 저장하거나 취소해 주세요.</p>}
        <div className="editor-buttons">
          <button type="button" className="retry" disabled={busy || dirty} onClick={() => void resolve(active, false)}>프리셋 변경 취소</button>
          <button type="button" className="primary" disabled={disabled || Boolean(stale)} onClick={() => void resolve(active, true)}>프리셋 변경 수락</button>
        </div>
      </section>}
    </div>}
  </details>;
}

function PresetProposalComparison({ proposal, blocks, providers }: {
  proposal: PresetProposal; blocks: StoredBlock[]; providers: AIProvider[] | undefined;
}) {
  const [index, setIndex] = useState(0);
  const change = proposal.changes[index];
  return <>
    <p className="panel-status">
      {proposal.presetName} · v{proposal.presetVersion} · {scopeLabel(proposal.blockId, blocks)}
      {" · "}{providerLabel(providers, proposal.provider)} · {proposal.model}
    </p>
    <PresetChangeRecord title="이 제안에 쓴 규칙" change={proposal} blocks={blocks} providers={providers} />
    {proposal.changes.length > 1 && <div className="history-controls">
      <label htmlFor="preset-diff-block">변경된 블록</label>
      <select className="version-selection" id="preset-diff-block" value={index}
        onChange={event => setIndex(Number(event.currentTarget.value))}>
        {proposal.changes.map((row, position) => <option key={row.blockId} value={position}>
          {scopeLabel(row.blockId, blocks)} · 변경 {position + 1}/{proposal.changes.length}
        </option>)}
      </select>
    </div>}
    {change && <MarkdownComparison before={change.before} after={change.after}
      beforeTitle="블록 원문" afterTitle="프리셋 적용안" />}
    <p className="panel-status">수락하면 제안의 변경 {proposal.changes.length}개를 하나의 새 초안 버전에 저장합니다.</p>
  </>;
}
