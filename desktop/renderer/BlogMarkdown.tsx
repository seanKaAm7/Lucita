import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const markdownElements: Components = {
  a: ({ children }) => <span className="article-link">{children}</span>,
  img: ({ alt }) => <span className="article-image-alt">이미지 · {alt || "대체 텍스트 없음"}</span>,
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
  table: ({ children }) => (
    <div className="blog-preview-table" role="region" aria-label="표" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),
};

export default memo(function BlogMarkdown({ markdown }: { markdown: string }) {
  return (
    <ReactMarkdown skipHtml urlTransform={() => ""} remarkPlugins={[remarkGfm]} components={markdownElements}>
      {markdown}
    </ReactMarkdown>
  );
});
