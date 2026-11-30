export type ThemeMode = "system" | "light" | "dark";

export interface SavedNote {
  text: string;
  revision: number;
}

export interface DraftPreview {
  markdown: string;
  provider: "mock";
  revision: number;
}

interface DevLogBridge {
  getNote(): Promise<SavedNote>;
  saveNote(text: string, expectedRevision: number): Promise<SavedNote>;
  preview(revision: number): Promise<DraftPreview>;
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
