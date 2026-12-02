import type { AIBridge, AISelection } from "./ai-bridge";

export type ThemeMode = "system" | "light" | "dark";

export interface SavedNote {
  text: string;
  revision: number;
}

export interface LibraryNote extends SavedNote {
  id: string;
}

export interface NoteVersion {
  revision: number;
  title: string;
}

export interface NoteSummary extends NoteVersion {
  id: string;
}

export interface DraftPreview {
  markdown: string;
  provider: "mock";
  revision: number;
}

export interface DraftSummary extends AISelection {
  id: string;
  noteId: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface StoredDraft extends DraftSummary {
  markdown: string;
  snapshotId: string;
}

interface DraftBridge {
  list(params: { noteId: string }): Promise<DraftSummary[]>;
  get(params: { id: string }): Promise<StoredDraft>;
  save(params: { id: string; expectedRevision: number; markdown: string }): Promise<StoredDraft>;
}

interface DevLogBridge {
  ai: AIBridge;
  drafts: DraftBridge;
  getNote(): Promise<SavedNote>;
  saveNote(text: string, expectedRevision: number): Promise<SavedNote>;
  preview(revision: number): Promise<DraftPreview>;
  listNotes(): Promise<NoteSummary[]>;
  createNote(): Promise<LibraryNote>;
  readNote(params: { noteId: string }): Promise<LibraryNote>;
  writeNote(params: { noteId: string; text: string; expectedRevision: number }): Promise<LibraryNote>;
  listVersions(params: { noteId: string }): Promise<NoteVersion[]>;
  readVersion(params: { noteId: string; revision: number }): Promise<LibraryNote>;
  previewNote(params: { noteId: string; revision: number }): Promise<DraftPreview>;
  getTheme(): Promise<ThemeMode>;
  setTheme(mode: ThemeMode): Promise<ThemeMode>;
}

declare global {
  interface Window {
    devlog: DevLogBridge;
  }
}

export function isConflict(error: unknown): boolean {
  return (
    (typeof error === "object" && error !== null && "code" in error && error.code === "CONFLICT") ||
    (error instanceof Error && /\bCONFLICT\b/.test(error.message))
  );
}
