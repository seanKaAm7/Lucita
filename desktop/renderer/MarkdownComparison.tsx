import { useMemo } from "react";
import type { StoredBlock } from "./bridge";

interface ComparisonProps {
  before: string;
  after: string;
  beforeTitle: string;
  afterTitle: string;
  beforeLabel?: string;
  afterLabel?: string;
  blocks?: { before: StoredBlock[]; after: StoredBlock[] };
}

type TextSegment = { text: string; changed: boolean };

function changedText(before: string, after: string) {
  const left = [...before];
  const right = [...after];
  const commonLength = Math.min(left.length, right.length);
  let prefix = 0;
  while (prefix < commonLength && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (prefix + suffix < commonLength && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  return {
    prefix: left.slice(0, prefix).join(""),
    suffix: left.slice(left.length - suffix).join(""),
    removed: left.slice(prefix, left.length - suffix).join(""),
    added: right.slice(prefix, right.length - suffix).join(""),
  };
}

function markBlocks(rows: StoredBlock[], comparison: StoredBlock[]) {
  const otherText = new Map(comparison.map(({ id, text }) => [id, text]));
  const segments: TextSegment[] = [];

  function append(text: string, changed: boolean) {
    if (!text) return;
    const last = segments.at(-1);
    if (last?.changed === changed) last.text += text;
    else segments.push({ text, changed });
  }

  for (const row of rows) {
    const other = otherText.get(row.id);
    if (other === undefined) append(row.text, true);
    else if (row.text === other) append(row.text, false);
    else {
      const { prefix, suffix, removed } = changedText(row.text, other);
      append(prefix, false);
      append(removed, true);
      append(suffix, false);
    }
  }
  return segments;
}

function compare(before: string, after: string, blocks: ComparisonProps["blocks"]) {
  if (blocks) return { before: markBlocks(blocks.before, blocks.after), after: markBlocks(blocks.after, blocks.before) };
  const { prefix, suffix, removed, added } = changedText(before, after);
  function segments(change: string) {
    return [{ text: prefix, changed: false }, { text: change, changed: true }, { text: suffix, changed: false }];
  }
  return { before: segments(removed), after: segments(added) };
}

export function MarkdownComparison({ before, after, beforeTitle, afterTitle, beforeLabel, afterLabel, blocks }: ComparisonProps) {
  const changes = useMemo(() => compare(before, after, blocks), [before, after, blocks]);

  return (
    <div className="proposal-diff">
      <figure>
        <figcaption>{beforeTitle}</figcaption>
        <pre tabIndex={0} aria-label={beforeLabel ?? beforeTitle}>{changes.before.map(({ text, changed }, index) => changed && text ? <del key={index}>{text}</del> : text)}</pre>
      </figure>
      <figure>
        <figcaption>{afterTitle}</figcaption>
        <pre tabIndex={0} aria-label={afterLabel ?? afterTitle}>{changes.after.map(({ text, changed }, index) => changed && text ? <ins key={index}>{text}</ins> : text)}</pre>
      </figure>
    </div>
  );
}
