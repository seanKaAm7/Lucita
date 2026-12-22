import { useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { aiErrorMessage, providerLabel, type AIProvider, type AISelection, type AISettings as Settings, type AIUsage } from "./ai-bridge";
import "./ai-settings.css";

interface SettingsProps {
  settings: Settings | null;
  error: string;
  onRefresh: () => void;
  onChange: Dispatch<SetStateAction<Settings | null>>;
  onClose: () => void;
}

type Notice = { text: string; error?: boolean };

export function AISettings({ settings, error, onRefresh, onChange, onClose }: SettingsProps) {
  const [providerId, setProviderId] = useState<AIProvider["id"] | null>(null);
  const [writing, setWriting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const provider = settings?.providers.find(({ id }) => id === (providerId ?? settings.selection?.provider)) ?? settings?.providers[0];

  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <main className="workspace ai-settings">
      <div className="document">
        <header className="document-header ai-settings-heading">
          <h1 ref={heading} tabIndex={-1}>AI 설정</h1>
          <button type="button" className="retry" disabled={writing} onClick={onClose}>편집 화면으로</button>
        </header>

        {error && (
          <div className="ai-settings-line">
            <p className="panel-error" role="alert">{error}</p>
            <button type="button" className="retry" onClick={onRefresh}>AI 설정 다시 불러오기</button>
          </div>
        )}
        {!settings && !error && <p className="panel-status" role="status">AI 설정 불러오는 중…</p>}
        {settings && !provider && <p className="panel-status">사용할 수 있는 AI 제공자가 없습니다.</p>}
        {settings && provider && (
          <section className="ai-section" aria-labelledby="ai-connection-heading">
            <h2 id="ai-connection-heading">연결 및 모델</h2>
            <div className="ai-setting-row">
              <label htmlFor="ai-provider">제공자</label>
              <div className="ai-settings-line">
                <select
                  id="ai-provider"
                  value={provider.id}
                  disabled={writing}
                  onChange={(event) => setProviderId(event.currentTarget.value)}
                >
                  {settings.providers.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                <span className="ai-current-model">
                  {settings.selection ? `사용 중인 모델 ${providerLabel(settings.providers, settings.selection.provider)} · ${settings.selection.model}` : "선택된 모델이 없습니다."}
                </span>
              </div>
            </div>
            <ProviderSettings key={provider.id} provider={provider} selection={settings.selection} onChange={onChange} onWriting={setWriting} />
          </section>
        )}
        <UsageTable providers={settings?.providers} />
      </div>
    </main>
  );
}

interface ProviderProps {
  provider: AIProvider;
  selection: AISelection | null;
  onChange: SettingsProps["onChange"];
  onWriting: (writing: boolean) => void;
}

function ProviderSettings({ provider, selection, onChange, onWriting }: ProviderProps) {
  const [model, setModel] = useState(selection?.provider === provider.id ? selection.model : "");
  const [models, setModels] = useState<string[]>([]);
  const [keyReady, setKeyReady] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<"key" | "remove" | "model" | "test" | null>(null);
  const apiKey = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const busy = useRef(false);

  useEffect(() => () => { mounted.current = false; }, []);

  async function run(action: NonNullable<typeof pending>, runAction: () => Promise<string>, failure: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(action);
    setNotice(null);
    const writesSettings = action !== "test";
    if (writesSettings) onWriting(true);
    try {
      const text = await runAction();
      if (mounted.current) setNotice({ text });
    } catch (error) {
      if (mounted.current) setNotice({ text: aiErrorMessage(error, failure), error: true });
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
      if (writesSettings) onWriting(false);
    }
  }

  function reportKeyState(hasKey: boolean) {
    onChange((settings) => settings && ({
      ...settings,
      providers: settings.providers.map((entry) => entry.id === provider.id ? { ...entry, hasKey } : entry),
    }));
    setModels([]);
  }

  function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !apiKey.current) return;
    const key = apiKey.current.value.trim();
    if (!key) return;
    apiKey.current.value = "";
    setKeyReady(false);
    setConfirmRemove(false);
    void run("key", async () => {
      await window.devlog.ai.saveKey({ provider: provider.id, key });
      reportKeyState(true);
      return "API 키를 키체인에 저장했어요.";
    }, "API 키를 저장하지 못했어요. 키를 다시 입력해 주세요.");
  }

  function removeKey() {
    setConfirmRemove(false);
    if (apiKey.current) apiKey.current.value = "";
    setKeyReady(false);
    void run("remove", async () => {
      await window.devlog.ai.removeKey({ provider: provider.id });
      reportKeyState(false);
      return "API 키를 키체인에서 삭제했어요.";
    }, "API 키를 삭제하지 못했어요. 다시 시도해 주세요.");
  }

  function testConnection() {
    void run("test", async () => {
      const result = await window.devlog.ai.test({ provider: provider.id });
      if (mounted.current) setModels(result.models);
      return result.models.length
        ? `키 인증에 성공했어요. 모델 ${result.models.length}개를 조회했어요.`
        : "키 인증에 성공했어요. 제공자가 반환한 모델 목록은 비어 있어요.";
    }, "연결을 확인하지 못했어요. 다시 시도해 주세요.");
  }

  function saveModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!model.trim()) return;
    void run("model", async () => {
      const selected = await window.devlog.ai.select({ provider: provider.id, model: model.trim() });
      onChange((settings) => settings && { ...settings, selection: selected });
      setModel(selected.model);
      return "초안 생성에 사용할 모델을 저장했어요.";
    }, "모델 설정을 저장하지 못했어요. 다시 시도해 주세요.");
  }

  return (
    <>
      <div className="ai-setting-row">
        <label htmlFor="ai-key">API 키</label>
        <div className="ai-control-group">
          <form className="ai-settings-line" onSubmit={saveKey} autoComplete="off">
            <input
              id="ai-key"
              ref={apiKey}
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="ai-key-status"
              placeholder={provider.hasKey ? "교체할 키 입력" : "API 키 입력"}
              disabled={pending !== null}
              onInput={(event) => setKeyReady(Boolean(event.currentTarget.value.trim()))}
            />
            <button type="submit" className="retry" disabled={!keyReady || pending !== null}>
              {provider.hasKey ? "키 교체" : "키 등록"}
            </button>
          </form>
          <p className="panel-status" id="ai-key-status">{provider.hasKey ? "macOS 키체인에 등록됨" : "등록된 키 없음"}</p>
          {provider.hasKey && !confirmRemove && (
            <div className="ai-settings-line">
              <button type="button" className="retry" disabled={pending !== null} onClick={testConnection}>연결 확인</button>
              <button type="button" className="retry" disabled={pending !== null} onClick={() => setConfirmRemove(true)}>키 삭제</button>
            </div>
          )}
          {confirmRemove && (
            <div className="ai-settings-line ai-remove-key">
              <p className="panel-status">{provider.label} 키를 키체인에서 삭제할까요?</p>
              <button type="button" className="retry" disabled={pending !== null} onClick={removeKey}>키 삭제 확인</button>
              <button type="button" className="retry" onClick={() => setConfirmRemove(false)}>취소</button>
            </div>
          )}
        </div>
      </div>

      <div className="ai-setting-row">
        <label htmlFor="ai-model">모델</label>
        <div className="ai-control-group">
          <form className="ai-settings-line" onSubmit={saveModel}>
            <input
              id="ai-model"
              list={models.length ? "ai-model-options" : undefined}
              value={model}
              onChange={(event) => setModel(event.currentTarget.value)}
              disabled={pending !== null}
              autoCapitalize="none"
              spellCheck={false}
              placeholder="모델 ID 입력"
            />
            <datalist id="ai-model-options">{models.map((id) => <option key={id} value={id} />)}</datalist>
            <button
              type="submit"
              className="primary"
              disabled={pending !== null || !model.trim() || (selection?.provider === provider.id && selection.model === model.trim())}
            >
              모델 저장
            </button>
          </form>
          {models.length > 0 && <p className="panel-status">조회한 모델을 선택하거나 모델 ID를 직접 입력하세요.</p>}
        </div>
      </div>

      {pending && <p className="panel-status" role="status">{pending === "test" ? "제공자 연결을 확인하는 중…" : "키와 모델 설정을 반영하는 중…"}</p>}
      {notice && <p className={notice.error ? "panel-error" : "panel-status"} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    </>
  );
}

function UsageTable({ providers }: { providers: AIProvider[] | undefined }) {
  const [rows, setRows] = useState<AIUsage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setFailed(false);
    async function load() {
      try {
        const usage = await window.devlog.ai.usage();
        if (current) setRows(usage);
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [attempt]);

  function format(value: number | null) { return value === null ? "미제공" : value.toLocaleString("ko-KR"); }

  return (
    <section className="ai-section" aria-labelledby="ai-usage-heading">
      <h2 id="ai-usage-heading">모델별 사용량</h2>
      {failed && (
        <div className="ai-settings-line">
          <p className="panel-error" role="alert">사용량을 불러오지 못했어요.</p>
          <button type="button" className="retry" onClick={() => setAttempt((number) => number + 1)}>사용량 다시 불러오기</button>
        </div>
      )}
      {!rows && !failed && <p className="panel-status" role="status">사용량 불러오는 중…</p>}
      {rows?.length === 0 && <p className="panel-status">아직 완료된 AI 초안 또는 수정안 생성이 없습니다.</p>}
      {rows && rows.length > 0 && (
        <>
          <p className="panel-status">초안과 수정안을 만들 때 받은 응답을 집계합니다. 채택하지 않은 제안과 형식 오류가 난 응답도 포함합니다. 누락은 토큰 값이 하나 이상 빠진 응답 수입니다.</p>
          <div className="ai-usage-scroll" tabIndex={0} role="region" aria-label="모델별 사용량 표">
            <table className="ai-usage-table" aria-labelledby="ai-usage-heading">
              <thead><tr>{["모델", "요청", "입력 토큰", "출력 토큰", "합계 토큰", "누락"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.provider}:${row.model}`}>
                    <th scope="row"><span>{row.model}</span><small>{providerLabel(providers, row.provider)}</small></th>
                    {[row.requests, row.inputTokens, row.outputTokens, row.totalTokens, row.missingUsage].map((value, index) => (
                      <td key={index}>{format(value)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
