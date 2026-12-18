import { $defs } from "../../contracts/schemas/writing.json";

export const MAX_CONSTRAINT_TEXT = $defs.constraint.properties.text.maxLength;
export const CONSTRAINT_LABELS = {
  must_include_meaning: "의미 유지",
  preserve_verbatim: "원문 유지",
  exclude: "제외",
};
export type ConstraintKind = keyof typeof CONSTRAINT_LABELS;
export const CONSTRAINT_KINDS = $defs.constraint.properties.kind.enum.filter(
  (kind): kind is ConstraintKind => Object.hasOwn(CONSTRAINT_LABELS, kind));
export type SourceRange = { start: number; end: number };
export type WritingConstraint = {
  id: string;
  kind: ConstraintKind;
  text: string;
  range: SourceRange | null;
};
export type ConstraintSelection = { text: string; range: SourceRange };
export type ConstraintResult = WritingConstraint & {
  state: "pending" | "fulfilled" | "partial" | "missing" | "conflict" | "needs_confirmation" | "waived_by_user";
  blockIds: string[];
  reviewRevision: number;
};
export type ConstraintReviewAction = "confirm" | "waive" | "reset";

function normalizedText(text: string) {
  return text.replace(/\r\n?/g, "\n");
}

export function readConstraintSelection(input: HTMLTextAreaElement): ConstraintSelection | null {
  const { value, selectionStart, selectionEnd } = input;
  const text = normalizedText(value.slice(selectionStart, selectionEnd));
  if (!text.trim()) return null;
  const start = [...normalizedText(value.slice(0, selectionStart))].length;
  return { text, range: { start, end: start + [...text].length } };
}

export function changedConstraintRanges(constraints: WritingConstraint[], text: string) {
  if (!constraints.some(({ range }) => range)) return new Set<string>();
  const characters = [...normalizedText(text)];
  return new Set(constraints.flatMap(({ id, range, text }) =>
    range && characters.slice(range.start, range.end).join("") !== text ? [id] : []));
}
