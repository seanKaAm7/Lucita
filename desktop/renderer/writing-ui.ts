import { useEffect } from "react";
import type { Preset } from "./writing-bridge";

export function useLeaveGuard(dirty: boolean, onBlocked: () => void) {
  useEffect(() => {
    if (!dirty) return;
    function guard(event: Event) { event.preventDefault(); onBlocked(); }
    window.addEventListener("devlog:before-note-change", guard);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener("devlog:before-note-change", guard);
      window.removeEventListener("beforeunload", guard);
    };
  }, [dirty, onBlocked]);
}

export function writingErrorText(error: unknown) {
  const message = String(error);
  if (message.includes("CONSTRAINT_STALE")) return "메모가 바뀌었어요. 작성 조건에서 범위를 다시 지정해 주세요.";
  if (message.includes("CONSTRAINT_CONFLICT")) return "포함할 내용과 제외할 내용이 겹쳐요. 작성 조건을 확인해 주세요.";
  return /\bCONFLICT\b/.test(message)
    ? "다른 창에서 변경했습니다. 입력한 내용을 따로 보관한 뒤 저장본을 다시 불러오세요."
    : "저장소에 연결하지 못했습니다. 다시 시도해 주세요.";
}

const presetTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

export function presetDateLabel(timestamp: number | null) {
  return timestamp === null ? "수정 시각 기록 없음" : presetTime.format(timestamp * 1000);
}

export function presetDuplicateLabel(preset: Pick<Preset, "id" | "name"> & Partial<Pick<Preset, "createdAt">>, presets: Preset[]) {
  const name = preset.name.normalize("NFKC").trim().toLocaleLowerCase("ko-KR");
  const duplicate = presets.some(other => other.id !== preset.id &&
    other.name.normalize("NFKC").trim().toLocaleLowerCase("ko-KR") === name);
  if (!duplicate) return "";
  return ` · ${preset.createdAt != null ? presetDateLabel(preset.createdAt) + " · " : ""}${preset.id.slice(0, 8)}`;
}
