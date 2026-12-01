export type Preset = {
  id: string; name: string; rules: string; version: number; archived: boolean; isDefault: boolean;
};
export type WritingRequest = {
  noteId: string; revision: number; mustInclude: string; exclude: string; instructions: string;
  presetId: string | null; presetVersion: number | null; presetName: string | null; presetRules: string | null;
};
type SaveRequest = Omit<WritingRequest, "revision" | "presetName" | "presetRules"> & {expectedRevision: number};
interface WritingAPI {
  listPresets(): Promise<Preset[]>;
  createPreset(params: {name: string; rules: string}): Promise<Preset>;
  editPreset(params: {id: string; name: string; rules: string; expectedVersion: number}): Promise<Preset>;
  archivePreset(params: {id: string; archived: boolean}): Promise<Preset>;
  defaultPreset(params: {id: string | null}): Promise<{id: string | null}>;
  getRequest(params: {noteId: string}): Promise<WritingRequest>;
  saveRequest(params: SaveRequest): Promise<WritingRequest>;
}
export const writing = window.devlog as typeof window.devlog & WritingAPI;
