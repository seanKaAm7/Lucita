import { Component, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ThemeMode } from "./bridge";
import "../../blog-template/src/styles/article-prose.css";
import "./blog-draft-preview.css";

type LightOrDark = Exclude<ThemeMode, "system">;
const PREVIEW_THEME_STORAGE = "devlog.blogPreviewTheme";

function initialPreviewTheme(): ThemeMode {
  try {
    const value = localStorage.getItem(PREVIEW_THEME_STORAGE);
    if (value === "light" || value === "dark") return value;
  } catch {
    // 저장값을 읽을 수 없는 창에서는 시스템 외관을 사용한다.
  }
  return "system";
}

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

class BlogMarkdownBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed
      ? <p className="blog-preview-error" role="alert">이 Markdown을 미리보기로 표시하지 못했어요.</p>
      : this.props.children;
  }
}

const BlogMarkdown = memo(function BlogMarkdown({ markdown }: { markdown: string }) {
  return (
    <ReactMarkdown skipHtml urlTransform={() => ""} remarkPlugins={[remarkGfm]} components={markdownElements}>
      {markdown}
    </ReactMarkdown>
  );
});

export function BlogDraftPreview({ markdown, overLimit }: { markdown: string; overLimit: boolean }) {
  const [theme, setTheme] = useState(initialPreviewTheme);
  const [systemTheme, setSystemTheme] = useState<LightOrDark | null>(null);
  const [systemFailed, setSystemFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => { heading.current?.focus(); }, []);

  useEffect(() => {
    if (theme !== "system") return;
    let active = true;
    let request = 0;
    async function refresh() {
      const sequence = ++request;
      try {
        const actual = await window.devlog.getSystemAppearance();
        if (active && sequence === request) {
          setSystemTheme(actual);
          setSystemFailed(false);
        }
      } catch {
        if (active && sequence === request) setSystemFailed(true);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [theme]);

  function changeTheme(value: ThemeMode) {
    setTheme(value);
    try {
      localStorage.setItem(PREVIEW_THEME_STORAGE, value);
    } catch {
      // 이 미리보기에서 선택한 외관은 계속 표시한다.
    }
  }

  const effectiveTheme = theme === "system" ? (systemFailed ? "light" : systemTheme) : theme;
  const empty = !markdown.trim();

  return (
    <section className="document blog-draft-preview" aria-labelledby="blog-draft-preview-heading">
      <header className="document-header note-heading">
        <h1 id="blog-draft-preview-heading" ref={heading} tabIndex={-1}>블로그 미리보기</h1>
        <div className="history-controls blog-preview-theme-control">
          <label htmlFor="blog-preview-theme">미리보기 외관</label>
          <select id="blog-preview-theme" value={theme} onChange={(event) => changeTheme(event.currentTarget.value as ThemeMode)}>
            <option value="system">시스템 연동</option>
            <option value="light">라이트</option>
            <option value="dark">다크</option>
          </select>
        </div>
      </header>

      {!effectiveTheme && <p className="panel-status" role="status">시스템 외관을 확인하는 중…</p>}
      {theme === "system" && systemFailed && <p className="panel-status" role="status">시스템 외관을 읽지 못해 라이트로 표시합니다.</p>}
      {effectiveTheme && (
        <div className="blog-preview-page blog-reading-theme" data-blog-theme={effectiveTheme}>
          <article className="article-prose" aria-label="블로그 본문">
            {overLimit ? (
              <p className="blog-preview-error" role="alert">미리보기는 200,000자 이하의 원문을 지원합니다.</p>
            ) : empty ? (
              <p className="blog-preview-empty">초안에 내용을 입력하면 여기에 표시됩니다.</p>
            ) : (
              <BlogMarkdownBoundary>
                <BlogMarkdown markdown={markdown} />
              </BlogMarkdownBoundary>
            )}
          </article>
        </div>
      )}
    </section>
  );
}
