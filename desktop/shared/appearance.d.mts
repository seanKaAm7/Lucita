export interface Palette {
  canvas: string;
  chrome: string;
  paper: string;
  ink: string;
  secondary: string;
  accent: string;
  line: string;
}

export interface EditorSettings {
  font: 'system' | 'serif' | 'mono';
  size: number;
  lineHeight: number;
  width: number;
  density: 'normal' | 'compact';
}

export interface AppearanceTheme {
  id: string;
  name: string;
  light: Palette;
  dark: Palette;
  editor: EditorSettings;
}

export interface AppearanceState {
  version: 1;
  revision: number;
  activeId: string;
  themes: AppearanceTheme[];
  recovered: boolean;
}

export interface AppearanceSave {
  expectedRevision: number;
  activeId: string;
  themes: AppearanceTheme[];
}

export const HEX_PATTERN: RegExp;
export const MAX_THEME_NAME: number;
export const MAX_THEMES: number;
export const EDITOR_LIMITS: Readonly<Record<'size' | 'lineHeight' | 'width', Readonly<{ min: number; max: number; step: number }>>>;
export const EDITORIAL: Readonly<AppearanceTheme>;
export function themeIssues(theme: unknown): string[];
export function resolvePalette(palette: Palette, fallback?: Palette): Record<string, string>;
