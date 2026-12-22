import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DraftVersion, DraftVersionSummary, StoredBlock } from "./bridge";
import { MarkdownComparison } from "./MarkdownComparison";
import { PresetChangeRecord } from "./PresetDraftApplication";

interface DraftVersionHistoryProps {
  id: string;
  restoring: boolean;
  conflict: boolean;
  onRestore: (revision: number, expectedRevision: number) => Promise<boolean>;
}

const reasonLabel: Record<DraftVersionSummary["reason"], string> = {
  baseline: "기존 초안 이전",
  generate: "AI 초안 생성",
  edit: "직접 편집",
  lock: "고정 상태 변경",
  accept: "AI 수정안 수락",
  restore: "이전 버전 복원",
};

const versionDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

async function readVersion(id: string, revision: number) {
  const version = await window.devlog.drafts.version({ id, revision });
  if (version.id !== id || version.revision !== revision) throw new Error("INVALID_DRAFT_VERSION");
  return version;
}

function lockChanges(before: StoredBlock[], after: StoredBlock[]) {
  const existing = new Map(before.map((block, index) => [block.id, { block, index }]));
  const current = new Map(after.map((block, index) => [block.id, { block, index }]));
  const keys = new Set([...existing.keys(), ...current.keys()]);
  const lockState = (block?: StoredBlock) => block ? (block.locked ? "고정됨" : "고정 해제") : "블록 없음";

  return Array.from(keys).flatMap((id) => {
    const from = existing.get(id);
    const to = current.get(id);
    if (Boolean(from?.block.locked) === Boolean(to?.block.locked)) return [];
    const position = to ? `현재 블록 ${to.index + 1}` : `선택 버전 블록 ${from!.index + 1}`;
    return [{ id, position, before: lockState(from?.block), after: lockState(to?.block) }];
  });
}

function VersionComparison({ selected, current }: { selected: DraftVersion; current: DraftVersion }) {
  const changes = useMemo(() => lockChanges(selected.blocks, current.blocks), [selected.blocks, current.blocks]);
  const blocks = useMemo(() => ({ before: selected.blocks, after: current.blocks }), [selected.blocks, current.blocks]);
  return (
    <div className="draft-version-comparison">
      {selected.presetChange && <PresetChangeRecord change={selected.presetChange} blocks={selected.blocks}
        title={`선택 버전 ${selected.revision}의 프리셋 변경`} />}
      {current.presetChange && current.revision !== selected.revision &&
        <PresetChangeRecord change={current.presetChange} blocks={current.blocks}
          title={`현재 버전 ${current.revision}의 프리셋 변경`} />}
      <MarkdownComparison
        before={selected.markdown}
        after={current.markdown}
        beforeTitle={`선택 버전 ${selected.revision}`}
        afterTitle={`현재 저장본 ${current.revision}`}
        beforeLabel="선택 버전 원문"
        afterLabel="현재 저장본 원문"
        blocks={blocks}
      />
      <section className="draft-lock-comparison" aria-labelledby="draft-lock-comparison-heading">
        <h2 id="draft-lock-comparison-heading">고정 상태</h2>
        {changes.length > 0 ? (
          <ul aria-label="고정 상태 변경">
            {changes.map((change) => (
              <li key={change.id}>
                <strong>{change.position}</strong>
                <span>{change.before} → {change.after}</span>
              </li>
            ))}
          </ul>
        ) : <p className="panel-status">고정 상태 변경 없음</p>}
      </section>
    </div>
  );
}

export function DraftVersionHistory({ id, restoring, conflict, onRestore }: DraftVersionHistoryProps) {
  const [history, setHistory] = useState<{ versions: DraftVersionSummary[]; current: DraftVersion | null } | null>(null);
  const [selection, setSelection] = useState<number | null>(null);
  const [version, setVersion] = useState<DraftVersion | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [versionError, setVersionError] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [versionAttempt, setVersionAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    let active = true;
    setHistory(null);
    setLoadError(false);
    setRestoreError(false);
    async function load() {
      try {
        const versions = await window.devlog.drafts.versions({ id });
        const current = versions.length ? await readVersion(id, versions[0].revision) : null;
        if (!active) return;
        setHistory({ versions, current });
        setSelection((previous) => versions.some((entry) => entry.revision === previous)
          ? previous : versions[1]?.revision ?? versions[0]?.revision ?? null);
      } catch {
        if (active) setLoadError(true);
      }
    }
    void load();
    return () => { active = false; };
  }, [id, historyAttempt]);

  const current = history?.current;
  useEffect(() => {
    let active = true;
    setVersion(null);
    setVersionError(false);
    if (selection !== null && current && selection !== current.revision) {
      readVersion(id, selection).then((result) => {
        if (active) setVersion(result);
      }).catch(() => { if (active) setVersionError(true); });
    }
    return () => { active = false; };
  }, [id, selection, current, versionAttempt]);

  const selectedVersion = current?.revision === selection ? current : (version?.revision === selection ? version : null);
  const needsRefresh = restoreError && conflict;

  async function restoreSelected() {
    if (!selectedVersion || !current || restoring || needsRefresh || selectedVersion.revision >= current.revision) return;
    setRestoreError(false);
    if (!await onRestore(selectedVersion.revision, current.revision)) setRestoreError(true);
  }

  return (
    <section className="document draft-version-history" aria-labelledby="draft-history-heading">
      <header className="document-header">
        <h1 id="draft-history-heading" ref={heading} tabIndex={-1}>초안 이력</h1>
        <p>이전 버전을 복원하면 본문과 고정 상태가 새 버전으로 저장됩니다.</p>
      </header>

      {loadError && (
        <div className="history-controls">
          <p className="panel-error" role="alert">초안 이력을 불러오지 못했어요.</p>
          <button type="button" className="retry" onClick={() => setHistoryAttempt((count) => count + 1)}>이력 다시 불러오기</button>
        </div>
      )}
      {!history && !loadError && <p className="panel-status" role="status">초안 이력을 불러오는 중…</p>}
      {history && !current && <p className="panel-status">아직 저장된 초안 버전이 없습니다.</p>}

      {history && current && (
        <>
          <div className="history-controls">
            <label htmlFor="draft-version-selection">비교할 버전</label>
            <select
              id="draft-version-selection"
              className="version-selection"
              value={selection ?? ""}
              disabled={restoring}
              onChange={(event) => setSelection(Number(event.currentTarget.value))}
            >
              {history.versions.map(({ revision, reason, sourceRevision, createdAt }) => (
                <option key={revision} value={revision}>
                  {`버전 ${revision}${revision === current.revision ? " (현재)" : ""} · ${reasonLabel[reason]}${sourceRevision === null ? "" : ` (버전 ${sourceRevision})`} · ${versionDate.format(createdAt * 1000)}`}
                </option>
              ))}
            </select>
          </div>

          {versionError ? (
            <div className="history-controls">
              <p className="panel-error" role="alert">선택한 버전을 불러오지 못했어요.</p>
              <button type="button" className="retry" onClick={() => setVersionAttempt((count) => count + 1)}>버전 다시 불러오기</button>
            </div>
          ) : selectedVersion ? (
            <VersionComparison selected={selectedVersion} current={current} />
          ) : <p className="panel-status" role="status">선택한 버전을 불러오는 중…</p>}

          {restoreError && (
            <div className="history-controls">
              <p className="panel-error" role="alert">{needsRefresh ? "다른 곳에서 초안이 수정됐어요. 최신 버전을 다시 확인해 주세요." : "초안 버전을 복원하지 못했어요. 다시 시도해 주세요."}</p>
              {needsRefresh && <button type="button" className="retry" onClick={() => setHistoryAttempt((count) => count + 1)}>이력 다시 불러오기</button>}
            </div>
          )}
          <div className="editor-buttons">
            <button
              type="button"
              className="primary"
              disabled={restoring || needsRefresh || !selectedVersion || selectedVersion.revision >= current.revision}
              onClick={() => void restoreSelected()}
            >
              {restoring ? "복원 중…" : "이 버전 복원"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
