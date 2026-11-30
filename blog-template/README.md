# DevLog 블로그 템플릿

한국어 Markdown 샘플을 담은 독립 Astro 정적 사이트입니다. Node.js 22.12 이상에서 `blog-template/` 디렉터리를 열고 실행합니다.

```sh
npm ci
npm run dev
npm run build
npm run preview
```

일반 사이트와 사용자 GitHub Pages 사이트는 기본 경로 `/`를 사용합니다. 프로젝트 사이트는 빌드와 미리보기에 같은 `BLOG_BASE`를 지정합니다. `BLOG_SITE`를 실제 사이트의 출처로 지정하면 canonical URL이 생성됩니다.

```sh
BLOG_BASE=/example BLOG_SITE=https://example.github.io npm run build
BLOG_BASE=/example npm run preview
```

게시글은 `src/content/posts/`에 Markdown 파일로 넣습니다. 파일 이름으로 글 주소를 만들고 `title`, `description`, `pubDate`, `category`, `tags`를 빌드 시 검증합니다. 수정 날짜가 있는 글에는 `updatedDate`를 적을 수 있습니다.

방문자 테마는 시스템 외관을 기본으로 사용하며 선택값은 브라우저에 저장합니다. 브라우저에서 JavaScript를 끈 경우 시스템 외관과 함께 글을 읽을 수 있습니다.

[Astro GitHub Pages 경로 설정](https://docs.astro.build/en/guides/deploy/github/)
