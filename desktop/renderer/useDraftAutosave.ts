import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isConflict, type AutosaveState } from "./bridge";

const AUTOSAVE_DELAY = 500;

export type DraftAutosaveBuffer = {
  revision: number;
  markdown: string;
  storedMarkdown: string;
  blockId: string | null;
};

function isCurrent(state: AutosaveState, buffer: DraftAutosaveBuffer) {
  if (buffer.markdown === buffer.storedMarkdown) return state.copy === null;
  return state.copy?.baseRevision === buffer.revision && state.copy.markdown === buffer.markdown &&
    state.copy.blockId === buffer.blockId;
}

export function useDraftAutosave({ id, markdown, revision, enabled, read }: {
  id: string;
  markdown: string;
  revision: number | undefined;
  enabled: boolean;
  read: () => DraftAutosaveBuffer | null;
}) {
  const [state, setState] = useState<AutosaveState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ conflict: boolean; markdown: string } | null>(null);
  const alive = useRef(true);
  const current = useRef<AutosaveState | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const timer = useRef<number | null>(null);
  const readBuffer = useRef(read);
  readBuffer.current = read;

  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const cancelTimer = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const receive = useCallback((next: AutosaveState) => {
    current.current = next;
    if (alive.current) {
      setState(next);
      setFailure(null);
    }
  }, []);

  const flush = useCallback(() => {
    cancelTimer();
    const buffer = readBuffer.current();
    const saved = current.current;
    if (writing.current || !buffer || !saved || isCurrent(saved, buffer)) return;
    setBusy(true);
    writing.current = Promise.resolve().then(async () => {
      try {
        receive(await window.devlog.drafts.autosave({
          id,
          expectedRevision: buffer.revision,
          expectedAutosaveVersion: saved.version,
          markdown: buffer.markdown,
          blockId: buffer.blockId,
        }));
      } catch (error) {
        if (alive.current) setFailure({ conflict: isConflict(error), markdown: buffer.markdown });
      } finally {
        writing.current = null;
        if (alive.current) setBusy(false);
      }
    });
  }, [cancelTimer, id, receive]);

  useEffect(() => {
    if (!enabled || busy || !state || failure?.conflict || failure?.markdown === markdown) return;
    const buffer = readBuffer.current();
    if (!buffer || isCurrent(state, buffer)) return;
    timer.current = window.setTimeout(flush, AUTOSAVE_DELAY);
    return cancelTimer;
  }, [enabled, markdown, revision, state, busy, failure, cancelTimer, flush]);

  async function awaitVersion() {
    cancelTimer();
    await writing.current;
    const saved = current.current;
    if (!saved) throw new Error("AUTOSAVE_UNAVAILABLE");
    return saved;
  }

  async function clear() {
    const saved = await awaitVersion();
    if (saved.copy) receive(await window.devlog.drafts.clearAutosave({ id, expectedAutosaveVersion: saved.version }));
  }

  function hasDurableCopy(buffer: DraftAutosaveBuffer) {
    return !!current.current && writing.current === null && isCurrent(current.current, buffer);
  }

  return { state, busy, failure, receive, flush, clear, awaitVersion, hasDurableCopy };
}
