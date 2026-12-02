import { useCallback, useEffect, useRef, useState } from "react";
import { isConflict, type LibraryNote } from "./bridge";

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

export function useNote(noteId: string, onStored: () => void, shortcutEnabled: boolean) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<LibraryNote | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<"conflict" | "failed" | null>(null);
  const [composing, setComposing] = useState(false);

  const currentText = useRef("");
  const currentSaved = useRef<LibraryNote | null>(null);
  const isComposing = useRef(false);
  const hasConflict = useRef(false);
  const pendingSave = useRef<Promise<LibraryNote | null> | null>(null);

  const tooLong = exceedsLimit(text);
  const dirty = saved !== null && text !== saved.text;

  const load = useCallback(async () => {
    const textBeforeLoad = currentText.current;
    const savedBeforeLoad = currentSaved.current;
    setLoadFailed(false);
    try {
      const note = await window.devlog.readNote({ noteId });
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
  }, [noteId]);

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

  const runSave = useCallback((write: () => Promise<LibraryNote | null>) => {
    setSaving(true);
    setSaveError(null);
    pendingSave.current = Promise.resolve().then(async () => {
      try {
        const result = await write();
        if (result) {
          hasConflict.current = false;
          currentSaved.current = result;
          setSaved(result);
          setLoadFailed(false);
        } else if (hasConflict.current) {
          setSaveError("conflict");
        }
        return result;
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

  const save = useCallback((replaceConflictingNote = false): Promise<LibraryNote | null> => {
    if (pendingSave.current) return pendingSave.current;
    const base = currentSaved.current;
    if (!base || isComposing.current || exceedsLimit(currentText.current)) return Promise.resolve(null);
    if (hasConflict.current && !replaceConflictingNote) return Promise.resolve(null);
    if (!replaceConflictingNote && currentText.current === base.text) return Promise.resolve(base);

    return runSave(async () => {
      let note = replaceConflictingNote ? await window.devlog.readNote({ noteId }) : base;
      try {
        while (!isComposing.current && currentText.current !== note.text && !exceedsLimit(currentText.current)) {
          note = await window.devlog.writeNote({ noteId, text: currentText.current, expectedRevision: note.revision });
          currentSaved.current = note;
          setSaved(note);
        }
        return isComposing.current || currentText.current !== note.text ? null : note;
      } finally {
        if (note.revision !== base.revision) onStored();
      }
    });
  }, [noteId, onStored, runSave]);

  const isSettled = useCallback(() => !isComposing.current && !hasConflict.current &&
    !pendingSave.current && currentText.current === (currentSaved.current?.text ?? ""), []);

  const restore = useCallback((version: LibraryNote) => {
    const base = currentSaved.current;
    if (!base || !isSettled() || version.id !== noteId || version.revision >= base.revision) return Promise.resolve(null);

    return runSave(async () => {
      const restored = await window.devlog.writeNote({ noteId, text: version.text, expectedRevision: base.revision });
      currentText.current = restored.text;
      setText(restored.text);
      onStored();
      return restored;
    });
  }, [isSettled, noteId, onStored, runSave]);

  useEffect(() => {
    if (!dirty || composing || tooLong || saveError) return;
    const timer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [composing, dirty, save, saveError, text, tooLong]);

  useEffect(() => {
    function handleSaveShortcut(event: KeyboardEvent) {
      if (!shortcutEnabled || event.defaultPrevented || event.isComposing || isComposing.current || event.keyCode === 229) return;
      if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void save();
    }

    function guardUnsavedChanges(event: BeforeUnloadEvent) {
      if (isSettled()) return;
      event.preventDefault();
      void save();
    }

    window.addEventListener("keydown", handleSaveShortcut);
    window.addEventListener("beforeunload", guardUnsavedChanges);
    return () => {
      window.removeEventListener("keydown", handleSaveShortcut);
      window.removeEventListener("beforeunload", guardUnsavedChanges);
    };
  }, [isSettled, save, shortcutEnabled]);

  return {
    text, saved, dirty, loadFailed, saving, saveError, composing, tooLong,
    currentText, currentSaved, isComposing, isSettled, update, setComposition, markConflict, save, load, restore,
  };
}
