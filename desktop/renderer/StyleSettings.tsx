import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isConflict, type StyleProfile } from "./bridge";
import "./style-settings.css";

const MAX_RULES = 8000;
const MAX_EXAMPLES = 5;
const MAX_EXAMPLE_LENGTH = 2000;
const SUGGESTED_RULES = [
  "문체는 자연스러운 한국어 해라체를 쓰고, 회고는 서술형 일기체로 쓴다.",
  "궁금했던 점에서 시작해 이해 과정, 핵심 개념, 예시 순으로 설명한다.",
  "문장은 짧거나 중간 길이로 쓰고 불필요한 수식을 줄인다.",
  "전문 용어는 정확히 쓰고 필요한 곳에서 쉽게 풀어 설명한다.",
  "이해에 도움이 되는 비유를 사용하고 비유가 들어맞지 않는 범위도 밝힌다.",
  "‘이번 포스팅에서는’, ‘현대 사회에서 매우 중요한’과 같은 상투어와 반복 요약을 피한다.",
  "개인 경험과 생각은 메모에서 확인할 수 있는 내용만 담는다.",
  "공개 글에 쓸 때 오타와 거친 표현을 자연스럽게 다듬는다.",
  "보통 분량으로 쓰되 메모가 짧으면 결과도 짧게 쓴다.",
].join("\n");

type Example = { id: number; text: string };

function versionName(version: number) {
  return version === 0 ? "기본 문체" : `${version}번째 버전`;
}

export function StyleSettings({ onClose }: { onClose: () => void }) {
  const [saved, setSaved] = useState<StyleProfile | null>(null);
  const [versions, setVersions] = useState<number[]>([]);
  const [rules, setRules] = useState("");
  const [examples, setExamples] = useState<Example[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [past, setPast] = useState<StyleProfile | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const rulesInput = useRef<HTMLTextAreaElement>(null);
  const addExampleButton = useRef<HTMLButtonElement>(null);
  const nextExampleId = useRef(0);
  const exampleFocus = useRef<number | "add" | null>(null);
  const saving = useRef(false);
  const composing = useRef(false);
  const exampleTexts = examples.map((example) => example.text);
  const changed = saved !== null && (rules !== saved.rules ||
    exampleTexts.length !== saved.examples.length ||
    exampleTexts.some((value, index) => value !== saved.examples[index]));
  const rulesTooLong = [...rules].length > MAX_RULES;
  const examplesInvalid = exampleTexts.some((value) => !value.trim() || [...value].length > MAX_EXAMPLE_LENGTH);
  const canSave = saved !== null && changed && !rulesTooLong && !examplesInvalid && !busy && !conflict;
  const pastVersions = versions.filter((version) => version !== saved?.version);

  function fillEditor(profile: Pick<StyleProfile, "rules" | "examples">) {
    setRules(profile.rules);
    setExamples(profile.examples.map((value) => ({ id: nextExampleId.current++, text: value })));
  }

  async function load() {
    setLoadError(false);
    setBusy(true);
    try {
      const [profile, history] = await Promise.all([window.devlog.style.get({}), window.devlog.style.versions()]);
      setSaved(profile);
      setVersions(history);
      setSelectedVersion(null);
      setPast(null);
      setConflict(false);
      setSaveError("");
      fillEditor(profile);
    } catch {
      setLoadError(true);
    } finally {
      setBusy(false);
    }
  }

  useLayoutEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { void load(); }, []);

  useLayoutEffect(() => {
    const target = exampleFocus.current;
    exampleFocus.current = null;
    if (target === "add") addExampleButton.current?.focus();
    else if (target !== null) document.getElementById(`style-example-${target}`)?.focus();
  }, [examples]);

  useEffect(() => {
    if (!changed && !saving.current) return;
    function guard(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [changed]);

  useEffect(() => {
    if (selectedVersion === null) return;
    let active = true;
    window.devlog.style.get({ version: selectedVersion }).then((profile) => {
      if (active) setPast(profile);
    }, () => {
      if (active) setHistoryError(true);
    });
    return () => { active = false; };
  }, [selectedVersion]);

  function addExample() {
    const id = nextExampleId.current++;
    exampleFocus.current = id;
    setExamples((items) => [...items, { id, text: "" }]);
  }

  function removeExample(index: number) {
    exampleFocus.current = (examples[index + 1] ?? examples[index - 1])?.id ?? "add";
    setExamples((items) => items.filter((_, position) => position !== index));
  }

  async function save() {
    if (!canSave || !saved || saving.current || composing.current) return;
    saving.current = true;
    setBusy(true);
    setSaveError("");
    try {
      await window.devlog.style.save({ expectedVersion: saved.version, rules, examples: exampleTexts });
      onClose();
    } catch (error) {
      const stale = isConflict(error);
      setConflict(stale);
      setSaveError(stale
        ? "저장본이 변경됐어요. 최신 저장본을 열면 이 화면의 편집 내용이 바뀝니다."
        : "문체를 저장하지 못했어요. 다시 저장해 주세요.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const currentPast = past?.version === selectedVersion ? past : null;

  return (
    <form
      className="style-settings"
      aria-labelledby="style-heading"
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void save();
      }}
    >
      <main className="workspace">
        <div className="document style-document">
          <header className="document-header">
            <h1 id="style-heading" ref={heading} tabIndex={-1}>개인 문체</h1>
            <p>저장한 규칙과 예시를 다음 AI 초안에 사용합니다.</p>
          </header>
          {!saved && !loadError && <p className="panel-status" role="status">문체를 불러오는 중…</p>}
          {loadError && (
            <div className="history-controls">
              <p className="panel-error" role="alert">문체를 불러오지 못했어요.</p>
              <button type="button" className="retry" onClick={() => void load()}>다시 불러오기</button>
            </div>
          )}
          {saved && (
            <fieldset className="style-fields" disabled={busy}>
              <div className="style-rules">
                <div className="style-section-header">
                  <label htmlFor="style-rules">문체 규칙</label>
                  <button type="button" className="retry" onClick={() => {
                    setRules(SUGGESTED_RULES);
                    rulesInput.current?.focus();
                  }}>기본 제안 불러오기</button>
                </div>
                <textarea
                  ref={rulesInput}
                  id="style-rules"
                  value={rules}
                  placeholder="예를 들어 가장 궁금했던 점을 첫 문장에 적고, 짧은 예시로 설명한다."
                  aria-invalid={rulesTooLong}
                  aria-describedby={rulesTooLong ? "style-rules-error" : undefined}
                  onChange={(event) => setRules(event.currentTarget.value)}
                />
                {rulesTooLong && <p className="panel-error" id="style-rules-error" role="alert">문체 규칙을 8,000자 이내로 줄여 주세요.</p>}
              </div>
              <section className="style-examples" aria-labelledby="style-examples-heading">
                <div className="style-section-header">
                  <h2 id="style-examples-heading">문체 예시</h2>
                  <button type="button" className="retry" ref={addExampleButton} disabled={examples.length >= MAX_EXAMPLES} onClick={addExample}>예시 추가</button>
                </div>
                {examples.length === 0 && <p className="panel-status">평소 직접 쓴 문단을 최대 5개 붙여 넣을 수 있어요.</p>}
                {examples.map(({ id, text }, index) => {
                  const invalid = [...text].length > MAX_EXAMPLE_LENGTH;
                  return (
                    <div className="style-example" key={id}>
                      <div className="style-section-header">
                        <label htmlFor={`style-example-${id}`}>문체 예시 {index + 1}</label>
                        <button type="button" className="retry" onClick={() => removeExample(index)}>예시 {index + 1} 삭제</button>
                      </div>
                      <textarea
                        id={`style-example-${id}`}
                        value={text}
                        rows={3}
                        aria-invalid={invalid}
                        aria-describedby={invalid ? `style-example-error-${id}` : undefined}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setExamples((items) => items.map((item) => item.id === id ? { id, text: value } : item));
                        }}
                      />
                      {invalid && <p className="panel-error" id={`style-example-error-${id}`} role="alert">예시를 2,000자 이내로 줄여 주세요.</p>}
                    </div>
                  );
                })}
                {exampleTexts.some((value) => !value.trim()) && <p className="panel-status">빈 예시는 내용을 입력하거나 삭제해 주세요.</p>}
              </section>
              <div className="style-history">
                <div className="style-section-header">
                  <label htmlFor="style-history">문체 이력</label>
                  <span className="panel-status">현재 {versionName(saved.version)}</span>
                </div>
                <div className="history-controls">
                  <select
                    id="style-history"
                    disabled={!pastVersions.length}
                    value={selectedVersion ?? ""}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setPast(null);
                      setHistoryError(false);
                      setSelectedVersion(value === "" ? null : Number(value));
                    }}
                  >
                    <option value="">{pastVersions.length ? "이전 버전 선택" : "이전 버전 없음"}</option>
                    {pastVersions.map((version) => <option key={version} value={version}>{versionName(version)}</option>)}
                  </select>
                  <button type="button" className="retry" disabled={!currentPast} onClick={() => {
                    if (!currentPast) return;
                    fillEditor(currentPast);
                    rulesInput.current?.focus();
                  }}>이 버전 불러오기</button>
                </div>
                {historyError && <p className="panel-error" role="alert">이 버전을 열지 못했어요. 다시 선택해 주세요.</p>}
                {selectedVersion !== null && !historyError && !currentPast && (
                  <p className="panel-status" role="status">이전 문체를 불러오는 중…</p>
                )}
                {currentPast && (
                  <details className="style-history-preview">
                    <summary>이전 규칙과 예시 보기</summary>
                    <p>{currentPast.rules || "저장한 규칙이 없어요."}</p>
                    {!!currentPast.examples.length && (
                      <ol>{currentPast.examples.map((value, index) => <li key={index}>{value}</li>)}</ol>
                    )}
                  </details>
                )}
              </div>
            </fieldset>
          )}
        </div>
      </main>
      <footer className="action-bar">
        <div className="actions">
          <div className="feedback">
            {saveError && <p className="preview-error" role="alert">{saveError}</p>}
            {conflict && <button type="button" className="retry" disabled={busy} onClick={() => void load()}>최신 저장본 열기</button>}
            {saving.current && <p className="save-status" role="status">문체 저장 중…</p>}
            {changed && !busy && !saveError && <p className="save-status" role="status">저장하지 않은 변경 사항</p>}
          </div>
          <div className="editor-buttons">
            {saved && (
              <button type="button" className="retry" disabled={busy || (!rules && !examples.length)} onClick={() => {
                fillEditor({ rules: "", examples: [] });
                rulesInput.current?.focus();
              }}>초기화</button>
            )}
            <button type="button" className="retry" disabled={saving.current} onClick={onClose}>취소</button>
            <button type="submit" className="primary" disabled={!canSave} aria-keyshortcuts="Meta+S Control+S">문체 저장</button>
          </div>
        </div>
      </footer>
    </form>
  );
}
