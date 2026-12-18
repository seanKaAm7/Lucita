import { $defs } from "../../contracts/schemas/writing.json";
import type { WritingConstraint } from "./writing-constraints";

export const ARTICLE_TYPES = $defs.articleType.enum;
export type ArticleType = (typeof ARTICLE_TYPES)[number];
export type ArticleTypeChoice = ArticleType | "auto" | null;

export type Preset = {
  id: string; name: string; rules: string; version: number; archived: boolean; isDefault: boolean;
  articleType: ArticleType | null;
  description: string; createdAt: number | null; restoredFrom: number | null;
};
export type PresetVersionSummary = Pick<Preset, "version" | "name" | "articleType" | "createdAt" | "restoredFrom">;
export type PresetVersion = PresetVersionSummary & Pick<Preset, "id" | "description" | "rules">;
export type WritingRequest = {
  noteId: string; revision: number; mustInclude: string; exclude: string; instructions: string;
  presetId: string | null; presetVersion: number | null; presetName: string | null; presetRules: string | null;
  articleType: ArticleTypeChoice;
  presetArticleType: ArticleType | null;
  constraints: WritingConstraint[];
};
type SaveRequest = Omit<WritingRequest, "revision" | "presetName" | "presetRules" | "presetArticleType"> & {expectedRevision: number};
type PresetSettings = Pick<Preset, "name" | "description" | "rules" | "articleType">;
type RequestReference = {noteId: string; expectedRevision: number};
export type PresetReusePreview = Pick<Preset, "rules" | "articleType">;
interface WritingAPI {
  listPresets(): Promise<Preset[]>;
  listPresetVersions(params: {id: string}): Promise<PresetVersionSummary[]>;
  readPresetVersion(params: {id: string; version: number}): Promise<PresetVersion>;
  restorePreset(params: {id: string; version: number; expectedVersion: number}): Promise<Preset>;
  previewFromWritingSettings(params: RequestReference): Promise<PresetReusePreview>;
  saveFromWritingSettings(params: RequestReference & {name: string; includeRules: boolean; includeArticleType: boolean}): Promise<Preset>;
  createPreset(params: PresetSettings): Promise<Preset>;
  editPreset(params: PresetSettings & {id: string; expectedVersion: number}): Promise<Preset>;
  archivePreset(params: {id: string; archived: boolean}): Promise<Preset>;
  defaultPreset(params: {id: string | null}): Promise<{id: string | null}>;
  getRequest(params: {noteId: string}): Promise<WritingRequest>;
  saveRequest(params: SaveRequest): Promise<WritingRequest>;
}
export const writing = window.devlog as typeof window.devlog & WritingAPI;
