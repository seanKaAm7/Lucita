export interface MarkdownBlock {
  type: "heading" | "code" | "image" | "paragraph" | "raw";
  text: string;
}

// 줄바꿈과 문단 사이 공백을 원래 블록에 보관해 전환만으로 원문이 바뀌지 않게 한다.
export function splitMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  const blocks: MarkdownBlock[] = [];
  let start = 0;
  const fence = /^ {0,3}(`{3,}|~{3,})/;
  const heading = /^ {0,3}#{1,6}(?:\s|$)/;
  const image = /^ {0,3}!\[[^\]]*\]\([^)]+\)\s*$/;
  const blank = (line: string) => /^\s*$/.test(line);
  while (start < lines.length) {
    const first = lines[start];
    const opening = fence.exec(first);
    let end = start + 1;
    let type: MarkdownBlock["type"];
    if (opening) {
      type = "code";
      while (end < lines.length) {
        const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(lines[end++].replace(/[\r\n]+$/, ""));
        if (closing && closing[1][0] === opening[1][0] && closing[1].length >= opening[1].length) break;
      }
    } else if (heading.test(first)) {
      type = "heading";
    } else if (image.test(first)) {
      type = "image";
    } else if (blank(first)) {
      type = "raw";
    } else {
      type = /^(?: {4}|\t| {0,3}(?:[>*_#<|~-]|\d+[.)]\s|\[))/.test(first) ? "raw" : "paragraph";
      while (end < lines.length && !blank(lines[end]) && !heading.test(lines[end]) &&
             !image.test(lines[end]) && !fence.test(lines[end])) end++;
    }
    while (end < lines.length && blank(lines[end])) end++;
    blocks.push({type, text:lines.slice(start, end).join("")});
    start = end;
  }
  return blocks.length ? blocks : [{type:"paragraph", text:""}];
}
