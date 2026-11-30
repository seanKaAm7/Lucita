import { useCallback, useEffect, useRef, useState } from "react";
import { isConflict, type SavedNote } from "./bridge";

const SAVE_DELAY_MS = 450;
const MAX_NOTE_LENGTH = 100_000;

function exceedsLimit(value: string) {
  if (value.length <= MAX_NOTE_LENGTH) return false;
  if (value.length > MAX_NOTE_LENGTH * 2) return true;

  let count = 0;
  for (const _character of value) {
    count += 1;
    if (count > MAX_NOTE_LENGTH) return true;
  }
  return false;
}

export function useNote() {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<SavedNote | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<"conflict" | "failed" | null>(null);
  const [composing, setComposing] = useState(false);

  const currentText = useRef("");
  const currentSaved = useRef<SavedNote | null>(null);
  const isComposing = useRef(false);
  const hasConflict = useRef(false);
  const pendingSave = useRef<Promise<SavedNote | null> | null>(null);

  const tooLong = exceedsLimit(text);
  const dirty = saved !== null && text !== saved.text;

  const load = useCallback(async () => {
    const textBeforeLoad = currentText.current;
    const savedBeforeLoad = currentSaved.current;
    setLoadFailed(false);
    try {
      const note = await window.devlog.getNote();
      if (isComposing.current || pendingSave.current || currentText.current !== textBeforeLoad ||
          currentSaved.current !== savedBeforeLoad) return;
      currentText.current = note.text;
      currentSaved.current = note;
      hasConflict.current = false;
      setText(note.text);
      setSaved(note);
      setSaveError(null);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const update = useCallback((value: string) => {
    currentText.current = value;
    setText(value);
    setSaveError((error) => (error === "failed" ? null : error));
  }, []);

  const setComposition = useCallback((active: boolean) => {
    isComposing.current = active;
    setComposing(active);
  }, []);

  const markConflict = useCallback(() => {
    hasConflict.current = true;
    setSaveError("conflict");
  }, []);

  const save = useCallback((replaceConflictingNote = false): Promise<SavedNote | null> => {
    if (pendingSave.current) return pendingSave.current;
    const base = currentSaved.current;
    if (!base || isComposing.current || exceedsLimit(currentText.current)) return Promise.resolve(null);
    if (hasConflict.current && !replaceConflictingNote) return Promise.resolve(null);
    if (!replaceConflictingNote && currentText.current === base.text) return Promise.resolve(base);

    setSaving(true);
    setSaveError(null);
    pendingSave.current = Promise.resolve().then(async () => {
      try {
        let note = replaceConflictingNote ? await window.devlog.getNote() : base;
        while (!isComposing.current && currentText.current !== note.text && !exceedsLimit(currentText.current)) {
          note = await window.devlog.saveNote(currentText.current, note.revision);
          currentSaved.current = note;
          setSaved(note);
        }

        if (isComposing.current || currentText.current !== note.text) {
          if (hasConflict.current) setSaveError("conflict");
          return null;
        }
        hasConflict.current = false;
        currentSaved.current = note;
        setSaved(note);
        setLoadFailed(false);
        return note;
      } catch (error) {
        hasConflict.current = hasConflict.current || isConflict(error);
        setSaveError(hasConflict.current ? "conflict" : "failed");
        return null;
      } finally {
        pendingSave.current = null;
        setSaving(false);
      }
    });
    return pendingSave.current;
  }, []);

  useEffect(() => {
    if (!dirty || composing || tooLong || saveError) return;
    const timer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [composing, dirty, save, saveError, text, tooLong]);

  useEffect(() => {
    function handleSaveShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || isComposing.current || event.keyCode === 229) return;
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void save();
    }

    function guardUnsavedChanges(event: BeforeUnloadEvent) {
      if (!pendingSave.current && (!currentSaved.current || currentText.current === currentSaved.current.text)) return;
      event.preventDefault();
      void save();
    }

    window.addEventListener("keydown", handleSaveShortcut);
    window.addEventListener("beforeunload", guardUnsavedChanges);
    return () => {
      window.removeEventListener("keydown", handleSaveShortcut);
      window.removeEventListener("beforeunload", guardUnsavedChanges);
    };
  }, [save]);

  return {
    text, saved, dirty, loadFailed, saving, saveError, composing, tooLong,
    currentText, currentSaved, isComposing, update, setComposition, markConflict, save, load,
  };
}
