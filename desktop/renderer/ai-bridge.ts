import type { DraftGeneration, DraftProposal, PresetProposal } from "./bridge";

export type AIProviderId = string;

export interface AIProvider {
  id: AIProviderId;
  label: string;
  hasKey: boolean;
}

export interface AISelection {
  provider: AIProviderId;
  model: string;
}

export interface AISettings {
  providers: AIProvider[];
  selection: AISelection | null;
}

export interface AIUsage extends AISelection {
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  missingUsage: number;
}

export interface AIDraft extends AISelection {
  markdown: string;
  generation: DraftGeneration;
  draftId: string;
  noteId: string;
  revision: number;
}

export interface AIBridge {
  settings(): Promise<AISettings>;
  saveKey(params: { provider: AIProviderId; key: string }): Promise<{ ok: true }>;
  removeKey(params: { provider: AIProviderId }): Promise<{ ok: true }>;
  test(params: { provider: AIProviderId }): Promise<{ models: string[] }>;
  select(params: AISelection): Promise<AISelection>;
  usage(): Promise<AIUsage[]>;
  generate(params: AISelection & { noteId: string; revision: number; requestRevision: number }): Promise<AIDraft>;
  rewrite(params: AISelection & { id: string; blockId: string; expectedRevision: number; instruction: string }): Promise<DraftProposal>;
  applyPreset(params: AISelection & { id: string; expectedRevision: number; presetId: string; presetVersion: number;
    requestRevision: number; blockId: string | null }): Promise<PresetProposal>;
}

export function providerLabel(providers: AIProvider[] | undefined, id: AIProviderId) {
  return providers?.find((entry) => entry.id === id)?.label ?? id;
}

const failureMessages: Record<string, string> = {
  AI_AUTH: "제공자가 API 키를 거부했어요. AI 설정에서 키를 확인해 주세요.",
  AI_RATE_LIMIT: "제공자의 요청 한도에 도달했어요. 한도와 잔여 사용량을 확인해 주세요.",
  AI_TIMEOUT: "제공자의 응답 시간이 초과됐어요. 잠시 뒤 다시 시도해 주세요.",
  AI_BUSY: "다른 AI 요청을 처리 중이에요. 완료된 뒤 다시 시도해 주세요.",
  AI_NETWORK: "제공자에 연결하지 못했어요. 네트워크 연결을 확인해 주세요.",
  AI_PROVIDER_ERROR: "제공자가 요청을 처리하지 못했어요. 선택한 모델을 확인해 주세요.",
  AI_SCHEMA_UNSUPPORTED: "선택한 모델이 요청한 글 형식을 지원하지 않아요. 다른 모델을 선택해 주세요.",
  AI_INVALID_RESPONSE: "제공자의 응답을 읽지 못했어요. 다시 시도해 주세요.",
  AI_BLOCKED: "제공자가 요청을 차단했어요. 메모와 작성 조건을 검토해 주세요.",
  AI_INCOMPLETE: "완성된 초안을 받지 못했어요. 작성 조건이나 선택한 모델을 확인해 주세요.",
  KEY_NOT_FOUND: "AI 설정에서 제공자의 API 키를 등록해 주세요.",
  KEY_MISSING: "AI 설정에서 제공자의 API 키를 등록해 주세요.",
  KEYCHAIN_LOCKED: "키체인이 잠겨 있어요. 로그인 키체인을 잠금 해제해 주세요.",
  KEYCHAIN_DENIED: "키체인 접근이 거부됐어요. 키체인의 접근 권한을 확인해 주세요.",
  KEYCHAIN_UNAVAILABLE: "키체인에 연결하지 못했어요. 로그인 키체인을 확인해 주세요.",
  INVALID_PARAMS: "입력한 값과 저장된 모델 설정을 확인해 주세요.",
  CONFLICT: "메모, 작성 조건 또는 모델 설정이 바뀌었어요. 저장 상태를 확인하고 다시 시도해 주세요.",
  CONSTRAINT_STALE: "메모가 바뀌었어요. 작성 조건에서 범위를 다시 지정해 주세요.",
  CONSTRAINT_CONFLICT: "포함할 내용과 제외할 내용이 겹쳐요. 작성 조건을 확인해 주세요.",
  EMPTY_NOTE: "전송할 메모나 텍스트 첨부가 없어요. 제외 조건과 첨부 용도를 확인해 주세요.",
  BLOCK_LOCKED: "이 블록은 고정되어 있어요. 고정을 해제한 뒤 AI 수정을 요청할 수 있어요.",
  BLOCK_UNSUPPORTED: "AI 수정은 제목과 문단 블록에 사용할 수 있어요.",
  NO_CHANGES: "프리셋을 적용한 결과 수정할 내용이 없어요.",
};

export function aiErrorMessage(error: unknown, fallback: string) {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  const message = error instanceof Error ? error.message : (typeof error === "string" ? error : "");
  const entry = Object.entries(failureMessages).find(([knownCode]) =>
    code === knownCode || new RegExp(`\\b${knownCode}\\b`).test(message));
  return entry?.[1] ?? fallback;
}
