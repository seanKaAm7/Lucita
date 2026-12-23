import type { AIBridge, AISelection } from "./ai-bridge";
import type { MarkdownBlock } from "./markdown-blocks";
import type { ArticleType, ArticleTypeChoice } from "./writing-bridge";
import type { ConstraintResult, ConstraintReviewAction } from "./writing-constraints";
import type { AppearanceSave, AppearanceState } from "../shared/appearance.mjs";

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
  hasAutosave?: true;
}

export interface AutosaveCopy {
  baseRevision: number;
  markdown: string;
  blockId: string | null;
  savedAt: number;
}

export interface AutosaveState {
  version: number;
  copy: AutosaveCopy | null;
}

export interface DraftClaim {
  id: string;
  text: string;
  kind: "user_fact" | "technical_fact" | "opinion" | "illustrative_example";
  source: string | null;
  quote: string | null;
  status: "matched" | "unverified";
}

export type DraftReviewIssue = "missing_claims" | "body_changed";

export interface DraftReviewClaim extends Omit<DraftClaim, "status"> {
  blockIds: string[];
  status: "unlinked" | "needs_confirmation" | "original" | "confirmed" | "needs_source" | "opinion" | "example";
  severity: "BLOCKER" | "WARNING" | "INFO";
}

export interface DraftReviewResult {
  revision: number;
  blocked: boolean;
  issues: DraftReviewIssue[];
  claims: DraftReviewClaim[];
}

export interface DraftGeneration {
  articleType: string;
  title: string;
  tags: string[];
  claims: DraftClaim[];
}

export interface DraftWritingContext {
  articleType: ArticleTypeChoice;
  presetArticleType: ArticleType | null;
  presetName: string | null;
  presetVersion: number | null;
  presetRules: string | null;
  styleVersion: number;
}

export interface StoredDraft extends DraftSummary {
  markdown: string;
  snapshotId: string;
  blocks: StoredBlock[];
  proposals: DraftProposal[];
  presetProposals: PresetProposal[];
  presetChange: PresetChange | null;
  generation: DraftGeneration | null;
  writingContext: DraftWritingContext;
  constraintResults: ConstraintResult[];
}

export interface StoredBlock extends MarkdownBlock {
  id: string;
  locked: boolean;
}

export interface DraftVersionSummary {
  revision: number;
  createdAt: number;
  reason: "baseline" | "generate" | "edit" | "lock" | "accept" | "restore";
  sourceRevision: number | null;
}

export interface DraftVersion extends DraftVersionSummary {
  id: string;
  markdown: string;
  blocks: StoredBlock[];
  presetChange: PresetChange | null;
}

export interface PresetChange extends AISelection {
  presetId: string;
  presetVersion: number;
  presetName: string;
  presetRules: string;
  articleType: ArticleType | null;
  blockId: string | null;
}

export interface PresetProposal extends PresetChange {
  id: string;
  baseRevision: number;
  changes: { blockId: string; before: string; after: string }[];
}

export interface DraftPresetPreview {
  presetRules: string;
  articleType: ArticleType | null;
  requestRevision: number;
}

export interface DraftProposal extends AISelection {
  id: string;
  blockId: string;
  baseRevision: number;
  before: string;
  after: string;
  instruction: string;
}

interface DraftBridge {
  getAutosave(params: { id: string }): Promise<AutosaveState>;
  autosave(params: { id: string; expectedRevision: number; expectedAutosaveVersion: number;
    markdown: string; blockId: string | null }): Promise<AutosaveState>;
  clearAutosave(params: { id: string; expectedAutosaveVersion: number }): Promise<AutosaveState>;
  previewPreset(params: { id: string; expectedRevision: number; presetId: string; presetVersion: number }): Promise<DraftPresetPreview>;
  reviewConstraint(params: { id: string; expectedRevision: number; constraintId: string;
    expectedReviewRevision: number; action: ConstraintReviewAction; blockId: string | null }): Promise<StoredDraft>;
  review(params: { id: string; expectedRevision: number }): Promise<DraftReviewResult>;
  confirmExperience(params: { id: string; expectedRevision: number; claimId: string; confirmed: boolean }): Promise<DraftReviewResult>;
  list(params: { noteId: string }): Promise<DraftSummary[]>;
  get(params: { id: string }): Promise<StoredDraft>;
  save(params: { id: string; expectedRevision: number; expectedAutosaveVersion?: number; markdown: string }): Promise<StoredDraft>;
  saveBlock(params: { id: string; blockId: string; expectedRevision: number; expectedAutosaveVersion?: number; text: string }): Promise<StoredDraft>;
  lock(params: { id: string; blockId: string; expectedRevision: number; locked: boolean }): Promise<StoredDraft>;
  accept(params: { id: string; proposalId: string; expectedRevision: number }): Promise<StoredDraft>;
  reject(params: { id: string; proposalId: string }): Promise<StoredDraft>;
  acceptPreset(params: { id: string; proposalId: string; expectedRevision: number }): Promise<StoredDraft>;
  rejectPreset(params: { id: string; proposalId: string }): Promise<StoredDraft>;
  versions(params: { id: string }): Promise<DraftVersionSummary[]>;
  version(params: { id: string; revision: number }): Promise<DraftVersion>;
  restore(params: { id: string; revision: number; expectedRevision: number }): Promise<StoredDraft>;
}

export type AttachmentPurpose = "body" | "reference" | "excluded";

export interface Attachment {
  id: string;
  noteId: string;
  revision: number;
  kind: "text" | "code" | "image";
  originalName: string;
  contentHash: string;
  byteSize: number;
  mediaType: string;
  purpose: AttachmentPurpose;
  placementHint: string;
  rightsStatus: string;
}

interface AttachmentBridge {
  pick(params: { noteId: string }): Promise<Attachment | null>;
  add(params: { noteId: string; originalName: string; bytes: Uint8Array }): Promise<Attachment>;
  preview(params: { id: string }): Promise<{ mediaType: string; dataBase64: string }>;
  list(params: { noteId: string }): Promise<Attachment[]>;
  update(params: { id: string; expectedRevision: number; purpose: AttachmentPurpose; placementHint: string }): Promise<Attachment>;
  remove(params: { id: string; expectedRevision: number }): Promise<{ ok: true }>;
}

export interface StyleProfile {
  version: number;
  rules: string;
  examples: string[];
}

interface DevLogBridge {
  appearance: {
    get(): Promise<AppearanceState>;
    save(params: AppearanceSave): Promise<AppearanceState>;
  };
  ai: AIBridge;
  style: {
    get(params: { version?: number }): Promise<StyleProfile>;
    versions(): Promise<number[]>;
    save(params: { expectedVersion: number; rules: string; examples: string[] }): Promise<StyleProfile>;
  };
  drafts: DraftBridge;
  attachments: AttachmentBridge;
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
  getSystemAppearance(): Promise<Exclude<ThemeMode, "system">>;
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
