import { $defs } from "../../contracts/schemas/writing.json";
import type { WritingConstraint } from "./writing-constraints";

export const ARTICLE_TYPES = $defs.articleType.enum;
export type ArticleType = (typeof ARTICLE_TYPES)[number];
export type ArticleTypeChoice = ArticleType | "auto" | null;

export type Preset = {
  id: string; name: string; rules: string; version: number; archived: boolean; isDefault: boolean;
  articleType: ArticleType | null;
};
export type WritingRequest = {
  noteId: string; revision: number; mustInclude: string; exclude: string; instructions: string;
  presetId: string | null; presetVersion: number | null; presetName: string | null; presetRules: string | null;
  articleType: ArticleTypeChoice;
  presetArticleType: ArticleType | null;
  constraints: WritingConstraint[];
};
type SaveRequest = Omit<WritingRequest, "revision" | "presetName" | "presetRules" | "presetArticleType"> & {expectedRevision: number};
type PresetSettings = Pick<Preset, "name" | "rules" | "articleType">;
interface WritingAPI {
  listPresets(): Promise<Preset[]>;
  createPreset(params: PresetSettings): Promise<Preset>;
  editPreset(params: PresetSettings & {id: string; expectedVersion: number}): Promise<Preset>;
  archivePreset(params: {id: string; archived: boolean}): Promise<Preset>;
  defaultPreset(params: {id: string | null}): Promise<{id: string | null}>;
  getRequest(params: {noteId: string}): Promise<WritingRequest>;
  saveRequest(params: SaveRequest): Promise<WritingRequest>;
}
export const writing = window.devlog as typeof window.devlog & WritingAPI;
