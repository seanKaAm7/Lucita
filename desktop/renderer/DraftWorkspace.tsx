import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { aiErrorMessage, providerLabel, type AIProvider, type AISelection } from "./ai-bridge";
import { BlogDraftPreview } from "./BlogDraftPreview";
import { isConflict, type DraftProposal, type DraftSummary, type PresetProposal, type StoredDraft } from "./bridge";
import { DraftConstraintReview } from "./DraftConstraintReview";
import { DraftEvidenceReview } from "./DraftEvidenceReview";
import { DraftGenerationDetails } from "./DraftGenerationDetails";
import { DraftRecovery } from "./DraftRecovery";
import { DraftVersionHistory } from "./DraftVersionHistory";
import { splitMarkdown, type MarkdownBlock } from "./markdown-blocks";
import { ProposalReview } from "./ProposalReview";
import { canApplyPresetToBlock, PresetChangeRecord, PresetDraftApplication } from "./PresetDraftApplication";
import type { Preset } from "./writing-bridge";
import type { ConstraintResult, ConstraintReviewAction } from "./writing-constraints";
import { useDraftAutosave, type DraftAutosaveBuffer } from "./useDraftAutosave";

export const BEFORE_NOTE_CHANGE = "devlog:before-note-change";

interface DraftWorkspaceProps {
  noteId: string;
  initialId: string | null;
  providers: AIProvider[] | undefined;
  selection: AISelection | null | undefined;
  shortcutEnabled: boolean;
  onClose: () => void;
}

const MAX_MARKDOWN_LENGTH = 200_000;
const MAX_INSTRUCTION_LENGTH = 8_000;
const formatDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const blockLabels: Record<MarkdownBlock["type"], string> = {
  heading: "제목",
  code: "코드",
  image: "이미지",
  paragraph: "문단",
  raw: "원문",
};

type EditableBlock = MarkdownBlock & { id: string | null; locked: boolean };
type StoredDraftAction = "lock" | "accept" | "reject" | "restore" | "review" | "acceptPreset" | "rejectPreset";
type DraftAction = StoredDraftAction | "load" | "save" | "discard" | "rewrite" | "applyPreset";
type BlockEdit = { id: string; text: string };

interface DraftEditorPosition {
  workspaceTop: number;
  inputTop: number;
  inputLeft: number;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection: "forward" | "backward" | "none";
}

function editorBlocks(draft: StoredDraft | null, markdown: string): EditableBlock[] {
  if (draft?.markdown === markdown && draft.blocks.length) return draft.blocks;
  return splitMarkdown(markdown).map((block) => ({ ...block, id: null, locked: false }));
}

function exceedsMarkdownLimit(markdown: string) {
  if (markdown.length <= MAX_MARKDOWN_LENGTH) return false;
  if (markdown.length > MAX_MARKDOWN_LENGTH * 2) return true;
  let count = 0;
  for (const _character of markdown) {
    if (++count > MAX_MARKDOWN_LENGTH) return true;
  }
  return false;
}

function singleBlockEdit(rows: EditableBlock[] | null, draft: StoredDraft | null): BlockEdit | null {
  if (!rows || !draft || rows.length !== draft.blocks.length) return null;
  let modified: BlockEdit | null = null;
  for (const [index, row] of rows.entries()) {
    const base = draft.blocks[index];
    if (row.id !== base.id) return null;
    if (row.text === base.text) continue;
    if (modified) return null;
    modified = { id: base.id, text: row.text };
  }
  return modified;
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
                    {draft.hasAutosave && <span>자동 저장본 있음</span>}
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

function DraftEditor({ id, noteId, providers, selection, shortcutEnabled, onClose, onList }: DraftWorkspaceProps & {
  id: string;
  onList: () => void;
}) {
  const [stored, setStored] = useState<StoredDraft | null>(null);
  const [markdown, setMarkdown] = useState("");
  const [blocks, setBlocks] = useState<EditableBlock[] | null>(null);
  const [selectedBlock, setSelectedBlock] = useState(0);
  const [pending, setPending] = useState<DraftAction | null>("load");
  const [composing, setComposing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [instructionComposing, setInstructionComposing] = useState(false);
  const [activeProposalId, setActiveProposalId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [blogMarkdown, setBlogMarkdown] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [discardConflict, setDiscardConflict] = useState(false);
  const currentStored = useRef<StoredDraft | null>(null);
  const currentMarkdown = useRef("");
  const currentBlocks = useRef<EditableBlock[] | null>(null);
  const directBlockEdit = useRef<BlockEdit | null>(null);
  const pendingRecovery = useRef(false);
  const blockIndex = useRef(0);
  const activeAction = useRef<DraftAction | null>(null);
  const isComposing = useRef(false);
  const isInstructionComposing = useRef(false);
  const mounted = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const workspace = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const proposalHeading = useRef<HTMLHeadingElement>(null);
  const proposalToFocus = useRef<string | null>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const restoreHistoryFocus = useRef(false);
  const blogPreviewButton = useRef<HTMLButtonElement>(null);
  const editorPosition = useRef<DraftEditorPosition | null>(null);
  const focusBlock = useRef(false);

  const dirty = stored !== null && markdown !== stored.markdown;
  const tooLong = exceedsMarkdownLimit(markdown);
  const block = blocks?.[selectedBlock];
  const storedBlocks = stored?.blocks ?? [];
  const proposals = stored?.proposals ?? [];
  const proposal = proposals.find((item) => item.id === activeProposalId) ??
    proposals.find((item) => item.blockId === block?.id) ?? proposals[0];
  const proposalBlock = storedBlocks.find((item) => item.id === proposal?.blockId);
  const target = providers?.find((provider) => provider.id === selection?.provider);
  const canUseAI = Boolean(target?.hasKey && selection);
  const supportedBlock = block?.type === "heading" || block?.type === "paragraph";
  const instructionTooLong = [...instruction].length > MAX_INSTRUCTION_LENGTH;
  const actionBlocked = dirty || pending !== null || composing || instructionComposing || conflict;
  const blogOpen = blogMarkdown !== null;

  function readAutosaveBuffer(): DraftAutosaveBuffer | null {
    const base = currentStored.current;
    const body = currentMarkdown.current;
    if (!base || activeAction.current || pendingRecovery.current || isComposing.current || exceedsMarkdownLimit(body)) return null;
    return { revision: base.revision, storedMarkdown: base.markdown, markdown: body, blockId: directBlockEdit.current?.id ?? null };
  }

  const autosave = useDraftAutosave({
    id, markdown, revision: stored?.revision,
    enabled: !pending && !recoveryOpen && !composing && !conflict && !tooLong,
    read: readAutosaveBuffer,
  });
  const recoveryCopy = recoveryOpen ? autosave.state?.copy ?? null : null;

  function showRecovery(open: boolean) {
    pendingRecovery.current = open;
    setRecoveryOpen(open);
  }

  useLayoutEffect(() => {
    if (!proposal?.id || proposalToFocus.current !== proposal.id || !proposalHeading.current) return;
    proposalToFocus.current = null;
    proposalHeading.current.focus();
  }, [proposal?.id]);

  useLayoutEffect(() => {
    if (!focusBlock.current) return;
    focusBlock.current = false;
    input.current?.focus();
    input.current?.setSelectionRange(0, 0);
  });

  useLayoutEffect(() => {
    if (historyOpen || !restoreHistoryFocus.current || pending !== null) return;
    restoreHistoryFocus.current = false;
    historyButton.current?.focus();
  }, [historyOpen, pending]);

  useLayoutEffect(() => {
    const position = editorPosition.current;
    if (blogOpen || !position) return;
    editorPosition.current = null;
    const editor = input.current;
    if (editor) {
      editor.setSelectionRange(position.selectionStart, position.selectionEnd, position.selectionDirection);
      editor.scrollTop = position.inputTop;
      editor.scrollLeft = position.inputLeft;
    }
    blogPreviewButton.current?.focus({ preventScroll: true });
    if (workspace.current) workspace.current.scrollTop = position.workspaceTop;
  }, [blogOpen]);

  function setBlockView(rows: EditableBlock[] | null, index: number) {
    currentBlocks.current = rows;
    blockIndex.current = index;
    setBlocks(rows);
    setSelectedBlock(index);
  }

  function update(value: string) {
    currentMarkdown.current = value;
    setMarkdown(value);
    setMessage("");
  }

  function replaceMarkdown(value: string) {
    directBlockEdit.current = null;
    update(value);
    if (currentBlocks.current) {
      const selected = currentBlocks.current[blockIndex.current]?.id;
      const rows = editorBlocks(currentStored.current, value);
      const sameBlock = selected ? rows.findIndex((row) => row.id === selected) : -1;
      setBlockView(rows, sameBlock >= 0 ? sameBlock : Math.min(blockIndex.current, rows.length - 1));
    }
  }

  function reflectStored(result: StoredDraft, replaceBody: boolean) {
    if (result.id !== id || result.noteId !== noteId) throw new Error("INVALID_DRAFT");
    currentStored.current = result;
    setStored(result);
    if (replaceBody) replaceMarkdown(result.markdown);
  }

  function updateEditor(value: string) {
    if (!blocks) {
      directBlockEdit.current = null;
      update(value);
      return;
    }

    const original = blocks[selectedBlock].text;
    if (value === original.replace(/\r\n?|\n/g, "\n")) return;
    const endings = original.match(/\r\n|\r|\n/g) ?? [];
    let line = 0;
    const text = value.replace(/\n/g, () => endings[line++] ?? endings.at(-1) ?? "\n");
    const revised = blocks.map((block, index) => index === selectedBlock ? { ...block, text } : block);
    directBlockEdit.current = singleBlockEdit(revised, currentStored.current);
    setBlockView(revised, selectedBlock);
    update(revised.map((block) => block.text).join(""));
  }

  function toggleBlocks() {
    if (isComposing.current || activeAction.current) return;
    setBlockView(blocks ? null : editorBlocks(currentStored.current, currentMarkdown.current), 0);
    closeRewrite();
  }

  function closeRewrite() {
    setRewriteOpen(false);
    setInstruction("");
    isInstructionComposing.current = false;
    setInstructionComposing(false);
  }

  function selectBlock(index: number) {
    setBlockView(currentBlocks.current, index);
    setActiveProposalId(null);
    closeRewrite();
  }

  function jumpToBlock(id: string) {
    const draft = currentStored.current;
    if (actionBlocked || !draft) return;
    const index = draft.blocks.findIndex(block => block.id === id);
    if (index < 0) return;
    focusBlock.current = true;
    setBlockView(draft.blocks, index);
    closeRewrite();
    setActiveProposalId(null);
    if (draft.blocks === blocks && index === selectedBlock) {
      focusBlock.current = false;
      input.current?.focus();
      input.current?.setSelectionRange(0, 0);
    }
  }

  function reviewConstraint(item: ConstraintResult, action: ConstraintReviewAction, blockId: string | null) {
    if (actionBlocked) return;
    void changeDraft("review", base => window.devlog.drafts.reviewConstraint({
      id, expectedRevision: base.revision, constraintId: item.id, expectedReviewRevision: item.reviewRevision, action, blockId,
    }));
  }

  async function load() {
    if (activeAction.current) return;
    activeAction.current = "load";
    const before = currentMarkdown.current;
    setPending("load");
    setLoadFailed(false);
    setDiscardConflict(false);
    setMessage("");
    try {
      const [latest, recovery] = await Promise.all([window.devlog.drafts.get({ id }), window.devlog.drafts.getAutosave({ id })]);
      if (!mounted.current) return;
      if (isComposing.current || before !== currentMarkdown.current) return;
      reflectStored(latest, true);
      autosave.receive(recovery);
      showRecovery(recovery.copy !== null);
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
    if (!base || activeAction.current || pendingRecovery.current || isComposing.current || conflict || body === base.markdown || exceedsMarkdownLimit(body)) return;
    const single = directBlockEdit.current;
    activeAction.current = "save";
    setPending("save");
    setMessage("");
    try {
      const { version: expectedAutosaveVersion } = await autosave.awaitVersion();
      const result = single
        ? await window.devlog.drafts.saveBlock({ id, blockId: single.id, expectedRevision: base.revision, expectedAutosaveVersion, text: single.text })
        : await window.devlog.drafts.save({ id, expectedRevision: base.revision, expectedAutosaveVersion, markdown: body });
      if (!mounted.current) return;
      autosave.receive({ version: expectedAutosaveVersion + 1, copy: null });
      const replaceBody = !isComposing.current && currentMarkdown.current === body;
      reflectStored(result, replaceBody);
      if (!replaceBody) directBlockEdit.current = singleBlockEdit(currentBlocks.current, result);
    } catch (error) {
      if (!mounted.current) return;
      if (isConflict(error)) setConflict(true);
      else setMessage(aiErrorMessage(error, "초안을 저장하지 못했어요. 다시 시도해 주세요."));
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  async function changeDraft(action: StoredDraftAction, change: (draft: StoredDraft) => Promise<StoredDraft>) {
    const base = currentStored.current;
    if (!base || activeAction.current || pendingRecovery.current || (conflict && action !== "restore" && action !== "rejectPreset") ||
        isComposing.current || isInstructionComposing.current || currentMarkdown.current !== base.markdown) return false;
    activeAction.current = action;
    setPending(action);
    setMessage("");
    try {
      await autosave.clear();
      const result = await change(base);
      if (!mounted.current) return false;
      reflectStored(result, action !== "review");
      setConflict(false);
      return true;
    } catch (error) {
      if (!mounted.current) return false;
      if (isConflict(error)) setConflict(true);
      else setMessage(aiErrorMessage(error, action === "review"
        ? "작성 조건 검토를 저장하지 못했어요. 다시 시도해 주세요."
        : "초안 변경을 저장하지 못했어요. 다시 시도해 주세요."));
      return false;
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  async function requestRewrite() {
    const base = currentStored.current;
    const selected = currentBlocks.current?.[blockIndex.current];
    const instructionText = instruction.trim();
    if (!base || !selected?.id || selected.locked || !supportedBlock || !canUseAI || !selection || activeAction.current ||
        conflict || isComposing.current || isInstructionComposing.current || currentMarkdown.current !== base.markdown ||
        !instructionText || instructionTooLong) return;

    activeAction.current = "rewrite";
    setPending("rewrite");
    setMessage("");
    try {
      const result = await window.devlog.ai.rewrite({ id, blockId: selected.id, expectedRevision: base.revision, instruction: instructionText, ...selection });
      if (!mounted.current) return;
      if (result.blockId !== selected.id || result.baseRevision !== base.revision) throw new Error("INVALID_PROPOSAL");
      proposalToFocus.current = result.id;
      reflectStored({ ...base, proposals: [...base.proposals.filter(({ id }) => id !== result.id), result] }, false);
      setActiveProposalId(result.id);
      closeRewrite();
    } catch (error) {
      if (!mounted.current) return;
      if (isConflict(error)) setConflict(true);
      else setMessage(aiErrorMessage(error, "AI 수정안을 받지 못했어요. 다시 시도해 주세요."));
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  function resolveProposal(selected: DraftProposal, accept: boolean) {
    if (accept && (selected.baseRevision !== stored?.revision || !proposalBlock || proposalBlock.locked)) return;
    void changeDraft(accept ? "accept" : "reject", (base) => accept
      ? window.devlog.drafts.accept({ id, proposalId: selected.id, expectedRevision: base.revision })
      : window.devlog.drafts.reject({ id, proposalId: selected.id }));
  }

  async function requestPresetApplication(preset: Preset, blockId: string | null, requestRevision: number) {
    const base = currentStored.current;
    const candidates = base?.blocks ?? [];
    if (!base || !selection || !canUseAI || preset.archived || activeAction.current || conflict ||
        isComposing.current || isInstructionComposing.current || currentMarkdown.current !== base.markdown) return null;
    if (blockId ? !canApplyPresetToBlock(candidates.find(block => block.id === blockId))
      : !candidates.some(canApplyPresetToBlock)) return null;
    activeAction.current = "applyPreset";
    setPending("applyPreset");
    setMessage("");
    try {
      const result = await window.devlog.ai.applyPreset({
        id, expectedRevision: base.revision, presetId: preset.id, presetVersion: preset.version, requestRevision, blockId, ...selection,
      });
      if (!mounted.current) return null;
      if (result.baseRevision !== base.revision || result.presetId !== preset.id ||
          result.presetVersion !== preset.version || result.blockId !== blockId) throw new Error("INVALID_PROPOSAL");
      const others = (base.presetProposals ?? []).filter(proposal => proposal.id !== result.id);
      reflectStored({ ...base, presetProposals: [result, ...others] }, false);
      return result;
    } catch (error) {
      if (mounted.current) {
        if (isConflict(error)) {
          // 프리셋 갱신 충돌은 변경된 초안과 구분한다.
          try {
            const latest = await window.devlog.drafts.get({ id });
            if (mounted.current) reflectStored(latest, currentMarkdown.current === base.markdown);
          } catch {
            if (mounted.current) setConflict(true);
          }
          if (mounted.current) setMessage("프리셋, 초안 또는 작성 조건이 바뀌었어요. 저장된 설정을 확인하고 다시 요청해 주세요.");
        } else setMessage(aiErrorMessage(error, "프리셋 변경 제안을 받지 못했어요. 다시 시도해 주세요."));
      }
      return null;
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  async function resolvePresetApplication(proposal: PresetProposal, accept: boolean) {
    if (accept && proposal.baseRevision !== stored?.revision) return false;
    const resolved = await changeDraft(accept ? "acceptPreset" : "rejectPreset", base => accept
      ? window.devlog.drafts.acceptPreset({ id, proposalId: proposal.id, expectedRevision: base.revision })
      : window.devlog.drafts.rejectPreset({ id, proposalId: proposal.id }));
    if (resolved) setMessage(accept ? "프리셋 변경을 초안에 저장했어요." : "프리셋 변경을 취소했어요.");
    return resolved;
  }

  function canLeave(closingApp = false) {
    if (activeAction.current && activeAction.current !== "load" && activeAction.current !== "rewrite") {
      setMessage("초안 저장이 끝나면 이동할 수 있어요.");
      return false;
    }
    if (isInstructionComposing.current) {
      setMessage("수정 요청의 입력이 끝나면 이동할 수 있어요.");
      return false;
    }
    if (isComposing.current || (currentStored.current && currentMarkdown.current !== currentStored.current.markdown)) {
      if (closingApp) {
        const buffer = readAutosaveBuffer();
        if (buffer && autosave.hasDurableCopy(buffer)) return true;
        if (buffer) autosave.flush();
      }
      setMessage("초안을 저장하거나 변경을 취소해 주세요.");
      return false;
    }
    return true;
  }

  function openHistory() {
    if (!currentStored.current || activeAction.current || pendingRecovery.current || !canLeave()) return;
    setMessage("");
    setHistoryOpen(true);
  }

  function closeHistory() {
    restoreHistoryFocus.current = true;
    setHistoryOpen(false);
  }

  function openBlogPreview() {
    if (!currentStored.current || activeAction.current || pendingRecovery.current || isComposing.current || isInstructionComposing.current) return;
    const editor = input.current;
    if (editor) {
      editorPosition.current = {
        workspaceTop: workspace.current?.scrollTop ?? 0,
        inputTop: editor.scrollTop,
        inputLeft: editor.scrollLeft,
        selectionStart: editor.selectionStart,
        selectionEnd: editor.selectionEnd,
        selectionDirection: editor.selectionDirection,
      };
    }
    setMessage("");
    setBlogMarkdown(currentMarkdown.current);
    if (workspace.current) workspace.current.scrollTop = 0;
  }

  async function restoreVersion(revision: number, expectedRevision: number) {
    if (!await changeDraft("restore", () => window.devlog.drafts.restore({ id, revision, expectedRevision }))) return false;
    closeHistory();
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
      if (!canLeave(event.type === "beforeunload")) event.preventDefault();
    }
    window.addEventListener(BEFORE_NOTE_CHANGE, guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener(BEFORE_NOTE_CHANGE, guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, []);

  useEffect(() => {
    if (!shortcutEnabled || historyOpen || blogOpen) return;
    function handleSave(event: KeyboardEvent) {
      if (event.defaultPrevented || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== "s" || event.isComposing || isComposing.current || event.keyCode === 229) return;
      event.preventDefault();
      void save();
    }
    window.addEventListener("keydown", handleSave, true);
    return () => window.removeEventListener("keydown", handleSave, true);
  }, [shortcutEnabled, conflict, historyOpen, blogOpen]);

  function continueFromAutosave() {
    const base = currentStored.current;
    const copy = recoveryCopy;
    if (!base || !copy || activeAction.current || copy.baseRevision !== base.revision) return;
    if (copy.blockId !== null) {
      const index = base.blocks.findIndex(block => block.id === copy.blockId);
      if (index < 0) {
        setMessage("자동 저장본의 블록을 찾지 못했어요. 내용을 복사해 보관할 수 있어요.");
        return;
      }
      const prefix = base.blocks.slice(0, index).map(block => block.text).join("");
      const suffix = base.blocks.slice(index + 1).map(block => block.text).join("");
      if (!copy.markdown.startsWith(prefix) || !copy.markdown.endsWith(suffix) ||
          copy.markdown.length < prefix.length + suffix.length) {
        setMessage("자동 저장본을 블록에 연결하지 못했어요. 내용을 복사해 보관할 수 있어요.");
        return;
      }
      const text = copy.markdown.slice(prefix.length, copy.markdown.length - suffix.length);
      setBlockView(base.blocks.map((block, position) => position === index ? { ...block, text } : block), index);
      directBlockEdit.current = { id: copy.blockId, text };
    } else {
      setBlockView(null, 0);
      directBlockEdit.current = null;
    }
    focusBlock.current = true;
    update(copy.markdown);
    showRecovery(false);
  }

  async function discardChanges() {
    const base = currentStored.current;
    if (!base || activeAction.current || isComposing.current) return;
    activeAction.current = "discard";
    setPending("discard");
    setDiscardConflict(false);
    setMessage("");
    let loadLatest = false;
    try {
      await autosave.clear();
      if (!mounted.current) return;
      if (conflict) loadLatest = true;
      else {
        replaceMarkdown(base.markdown);
        showRecovery(false);
        focusBlock.current = true;
      }
    } catch (error) {
      if (!mounted.current) return;
      setDiscardConflict(isConflict(error));
      setMessage(isConflict(error) ? "다른 창에서 자동 저장본이 바뀌었어요. 현재 내용을 보관한 뒤 최신 저장본을 열 수 있어요."
        : "자동 저장본을 지우지 못했어요. 편집 내용은 그대로 열려 있어요.");
    } finally {
      activeAction.current = null;
      if (mounted.current) setPending(null);
    }
    if (loadLatest) void load();
  }

  const currentRecovery = autosave.state?.copy;
  const recoverySaved = currentRecovery?.baseRevision === stored?.revision && currentRecovery?.markdown === markdown;
  let status = "초안이 로컬에 저장됨";
  if (pending === "rewrite") status = "AI 수정안을 만드는 중…";
  else if (pending === "applyPreset") status = "프리셋 변경 제안을 만드는 중…";
  else if (pending === "review") status = "작성 조건 검토를 저장 중…";
  else if (pending === "discard") status = "자동 저장본을 지우는 중…";
  else if (pending && pending !== "load") status = "초안을 로컬에 저장 중…";
  else if (!recoveryCopy && autosave.busy) status = "복구용으로 자동 저장 중…";
  else if (!recoveryCopy && dirty && recoverySaved) status = "복구용으로 자동 저장됨";
  else if (dirty) status = "저장되지 않은 초안 변경 사항";
  const autosaveIssue = !recoveryCopy && autosave.failure && (autosave.failure.conflict || autosave.failure.markdown === markdown)
    ? autosave.failure : null;

  return (
    <>
      <main className="workspace" ref={workspace}>
        <section className="document editable-document" hidden={historyOpen || blogOpen || recoveryCopy !== null} aria-labelledby="ai-draft-heading">
          <header className="document-header note-heading">
            <div>
              <h1 id="ai-draft-heading" ref={heading} tabIndex={-1}>AI 초안</h1>
              {stored && <p className="draft-metadata">{providerLabel(providers, stored.provider)} · {stored.model} · 초안 버전 {stored.revision}</p>}
            </div>
            {stored && (
              <div className="editor-buttons">
                <button type="button" className="retry" ref={blogPreviewButton} disabled={composing || instructionComposing || pending !== null} onClick={openBlogPreview}>블로그 미리보기</button>
                <button type="button" className="retry" ref={historyButton} disabled={pending !== null} onClick={openHistory}>초안 이력</button>
                <button type="button" className="retry" disabled={composing || instructionComposing || pending !== null} onClick={toggleBlocks}>
                  {blocks ? "Markdown 편집" : "블록 편집"}
                </button>
              </div>
            )}
          </header>

          {!stored && pending === "load" && <p className="panel-status" role="status">저장된 초안을 불러오는 중…</p>}
          {loadFailed && (
            <div className="history-controls">
              <p className="panel-error" role="alert">저장된 초안을 불러오지 못했어요.</p>
              {!stored && <button type="button" className="retry" onClick={() => void load()}>다시 불러오기</button>}
            </div>
          )}
          {stored?.generation && <DraftGenerationDetails generation={stored.generation} writingContext={stored.writingContext} />}
          {stored?.presetChange && <PresetChangeRecord change={stored.presetChange} blocks={stored.blocks} providers={providers} />}
          {stored?.constraintResults?.length ? <DraftConstraintReview
            revision={stored.revision}
            results={stored.constraintResults}
            blocks={stored.blocks}
            blockLabels={blockLabels}
            disabled={actionBlocked}
            dirty={dirty}
            onJump={jumpToBlock}
            onReview={reviewConstraint}
          /> : null}
          {stored && <DraftEvidenceReview
            id={stored.id}
            revision={stored.revision}
            blocks={stored.blocks}
            disabled={actionBlocked || historyOpen || blogOpen || recoveryCopy !== null}
            dirty={dirty}
            onJump={jumpToBlock}
          />}
          {blocks && (
            <div className="history-controls">
              <label htmlFor="block-selection">편집할 블록</label>
              <select
                id="block-selection"
                className="version-selection"
                value={selectedBlock}
                disabled={composing || instructionComposing || pending !== null}
                onChange={(event) => selectBlock(Number(event.currentTarget.value))}
              >
                {blocks.map((item, index) => (
                  <option key={item.id ?? index} value={index}>{`블록 ${index + 1} · ${blockLabels[item.type]}${item.locked ? " · 고정됨" : ""}`}</option>
                ))}
              </select>
            </div>
          )}
          {block && (
            <div className="block-actions">
              {block.locked && <span className="panel-status block-lock-state">고정됨</span>}
              <button type="button" className="retry" disabled={actionBlocked || !block.id} onClick={() => {
                if (block.id) void changeDraft("lock", (base) => window.devlog.drafts.lock({ id, blockId: block.id!, expectedRevision: base.revision, locked: !block.locked }));
              }}>{block.locked ? "블록 고정 해제" : "블록 고정"}</button>
              {supportedBlock && (
                <button type="button" className="retry" aria-expanded={rewriteOpen} disabled={actionBlocked || !block.id || block.locked || !canUseAI} onClick={() => {
                  if (rewriteOpen) closeRewrite();
                  else setRewriteOpen(true);
                }}>AI로 수정</button>
              )}
              {block.locked && <p className="panel-status block-note">고정한 블록은 직접 편집하고 저장할 수 있어요.</p>}
              {dirty && <p className="panel-status block-note">초안을 저장하면 블록 고정과 AI 수정에 저장된 버전을 사용할 수 있어요.</p>}
              {supportedBlock && !canUseAI && <p className="panel-status block-note">AI 설정에서 API 키를 등록하고 모델을 선택하세요.</p>}
            </div>
          )}
          {stored && <PresetDraftApplication draft={stored} blockId={block?.id ?? null}
            dirty={dirty} busy={pending !== null || composing || instructionComposing}
            disabled={actionBlocked} requesting={pending === "applyPreset"} providers={providers} selection={selection}
            onRequest={requestPresetApplication} onResolve={resolvePresetApplication} />}
          {stored && (
            <textarea
              ref={input}
              className="markdown draft-input"
              aria-label={blocks ? "블록 Markdown 원문" : "AI 초안 Markdown 원문"}
              aria-keyshortcuts="Meta+S Control+S"
              placeholder="Markdown으로 초안을 편집하세요."
              spellCheck={false}
              readOnly={pending === "load" || pending === "discard" || pending === "lock" || pending === "accept" || pending === "reject" || pending === "review" ||
                pending === "applyPreset" || pending === "acceptPreset" || pending === "rejectPreset"}
              value={blocks ? blocks[selectedBlock].text : markdown}
              onChange={(event) => updateEditor(event.currentTarget.value)}
              onCompositionStart={() => {
                isComposing.current = true;
                setComposing(true);
              }}
              onCompositionEnd={(event) => {
                updateEditor(event.currentTarget.value);
                isComposing.current = false;
                setComposing(false);
              }}
            />
          )}
          {rewriteOpen && block && (
            <div className="rewrite-form">
              <label htmlFor="rewrite-instruction">수정 요청</label>
              <textarea
                id="rewrite-instruction"
                autoFocus
                value={instruction}
                placeholder="예: 첫 문장에서 배운 점을 설명해 주세요."
                disabled={pending === "rewrite"}
                onChange={(event) => setInstruction(event.currentTarget.value)}
                onCompositionStart={() => { isInstructionComposing.current = true; setInstructionComposing(true); }}
                onCompositionEnd={(event) => {
                  setInstruction(event.currentTarget.value);
                  isInstructionComposing.current = false;
                  setInstructionComposing(false);
                }}
              />
              {selection && target && <p className="panel-status" id="rewrite-target">선택한 블록, 수정 요청과 초안에 고정된 작성 조건을 {target.label} · {selection.model}에 전송합니다.</p>}
              {instructionTooLong && <p className="panel-error" role="alert">수정 요청은 8,000자까지 입력할 수 있어요.</p>}
              <div className="editor-buttons">
                <button type="button" className="retry" disabled={pending === "rewrite" || instructionComposing} onClick={closeRewrite}>수정 요청 닫기</button>
                <button type="button" className="primary" aria-describedby="rewrite-target" disabled={actionBlocked || instructionComposing || !instruction.trim() || instructionTooLong || !canUseAI || block.locked} onClick={() => void requestRewrite()}>수정안 요청</button>
              </div>
            </div>
          )}
          {blocks && proposal && (
            <ProposalReview
              proposals={proposals}
              selected={proposal}
              blocks={storedBlocks}
              providers={providers}
              headingRef={proposalHeading}
              busy={actionBlocked}
              stale={!proposalBlock || proposal.baseRevision !== stored?.revision}
              locked={Boolean(proposalBlock?.locked)}
              onSelect={setActiveProposalId}
              onAccept={() => resolveProposal(proposal, true)}
              onReject={() => resolveProposal(proposal, false)}
            />
          )}
        </section>
        {stored && recoveryCopy && <DraftRecovery draft={stored} copy={recoveryCopy} busy={pending !== null}
          onContinue={continueFromAutosave} onDiscard={() => void discardChanges()} />}
        {historyOpen && <DraftVersionHistory id={id} restoring={pending === "restore"} conflict={conflict} onRestore={restoreVersion} />}
        {blogMarkdown !== null && <BlogDraftPreview markdown={blogMarkdown} overLimit={exceedsMarkdownLimit(blogMarkdown)} />}
      </main>

      {blogOpen ? (
        <footer className="action-bar draft-action-bar">
          <div className="actions">
            <div className="feedback">
              {dirty && <p className="save-status" role="status">저장되지 않은 초안의 미리보기</p>}
              {message && <p className="preview-error" role="alert">{message}</p>}
            </div>
            <button type="button" className="retry" onClick={() => setBlogMarkdown(null)}>초안 편집</button>
          </div>
        </footer>
      ) : historyOpen ? (
        <footer className="action-bar draft-action-bar">
          <div className="actions draft-list-actions">
            <button type="button" className="retry" disabled={pending === "restore"} onClick={closeHistory}>초안 편집</button>
          </div>
        </footer>
      ) : <footer className="action-bar draft-action-bar">
        <div className="actions">
          <div className="feedback">
            {stored && !recoveryCopy && <p className="save-status" role="status" data-tone={pending || (dirty && !recoverySaved) ? "idle" : "saved"}>{status}</p>}
            {autosaveIssue && <p className="preview-error" role="alert">{autosaveIssue.conflict
              ? "초안이나 자동 저장본이 다른 창에서 바뀌었어요. 입력 내용은 이 창에 남아 있어요."
              : "복구용 자동 저장에 실패했어요."}</p>}
            {conflict && <p className="preview-error" role="alert">다른 곳에서 초안이 수정됐어요. 변경 내용을 복사해 보관하거나 취소한 뒤 최신 저장본을 열 수 있어요.</p>}
            {tooLong && <p className="preview-error" role="alert">초안을 200,000자 이하로 줄이면 저장할 수 있어요.</p>}
            {message && <p className="preview-error" role="alert">{message}</p>}
          </div>
          <div className="editor-buttons">
            <button type="button" className="retry" onClick={() => { if (canLeave()) onList(); }}>저장된 초안</button>
            <button type="button" className="retry" onClick={() => { if (canLeave()) onClose(); }}>메모 편집</button>
            {autosaveIssue && !autosaveIssue.conflict && <button type="button" className="retry"
              disabled={pending !== null || composing || tooLong || autosave.busy} onClick={autosave.flush}>자동 저장 재시도</button>}
            {discardConflict && <button type="button" className="retry" disabled={pending !== null || composing} onClick={() => void load()}>
              {recoveryCopy ? "최신 복구본 보기" : "현재 편집 버리고 최신본 열기"}
            </button>}
            {stored && !recoveryCopy && (dirty || conflict) && (
              <button type="button" className="retry" disabled={pending !== null || composing} onClick={() => void discardChanges()}>
                {conflict ? "변경 취소 후 최신본 열기" : "변경 취소"}
              </button>
            )}
            {stored && !recoveryCopy && (
              <button type="button" className="primary" disabled={!dirty || pending !== null || composing || tooLong || conflict} onClick={() => void save()}>
                초안 저장
              </button>
            )}
          </div>
        </div>
      </footer>}
    </>
  );
}
