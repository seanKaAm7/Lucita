import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { EDITORIAL, EDITOR_LIMITS, resolvePalette, type AppearanceState, type AppearanceTheme, type EditorSettings } from "../shared/appearance.mjs";
import type { ThemeMode } from "./bridge";

export type PaletteMode = Exclude<ThemeMode, "system">;

const editorFonts: Record<EditorSettings["font"], string> = {
  system: '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", system-ui, sans-serif',
  serif: 'Georgia, "AppleMyungjo", "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, "Apple SD Gothic Neo", monospace',
};
const editorTokens = ["--editor-font", "--editor-size", "--editor-line-height", "--editor-width"];
const paletteTokens = Object.keys(resolvePalette(EDITORIAL.light));

export function themeById(themes: AppearanceTheme[], id: string) {
  return themes.find((entry) => entry.id === id) ?? EDITORIAL;
}

export function applyTheme(target: HTMLElement, theme: AppearanceTheme, palette: PaletteMode) {
  if (theme.id === EDITORIAL.id) {
    for (const name of [...paletteTokens, ...editorTokens]) target.style.removeProperty(name);
    delete target.dataset.uiDensity;
    return;
  }
  for (const [name, value] of Object.entries(resolvePalette(theme[palette], EDITORIAL[palette]))) {
    target.style.setProperty(name, value);
  }
  const editor = theme.editor;
  function numeric(key: "size" | "width" | "lineHeight") {
    const { min, max } = EDITOR_LIMITS[key];
    const value = editor[key];
    return Number.isFinite(value) && value >= min && value <= max ? value : EDITORIAL.editor[key];
  }
  target.style.setProperty("--editor-font", editorFonts[editor.font] ?? editorFonts.system);
  target.style.setProperty("--editor-size", `${numeric("size")}px`);
  target.style.setProperty("--editor-line-height", String(numeric("lineHeight")));
  target.style.setProperty("--editor-width", `${numeric("width")}px`);
  target.dataset.uiDensity = editor.density === "compact" ? "compact" : "normal";
}

export function currentPalette(mode: ThemeMode): PaletteMode {
  if (mode !== "system") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function useAppearanceProfile(mode: ThemeMode) {
  const [state, setState] = useState<AppearanceState | null>(null);
  const [failed, setFailed] = useState(false);
  const [palette, setPalette] = useState<PaletteMode>(() => currentPalette(mode));
  const theme = state ? themeById(state.themes, state.activeId) : EDITORIAL;

  const reload = useCallback(async () => {
    setFailed(false);
    try {
      setState(await window.devlog.appearance.get());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    function refresh() { setPalette(currentPalette(mode)); }
    refresh();
    media.addEventListener("change", refresh);
    return () => media.removeEventListener("change", refresh);
  }, [mode]);

  useLayoutEffect(() => {
    applyTheme(document.documentElement, theme, palette);
  }, [theme, palette]);

  return { state, setState, failed, reload, palette };
}
