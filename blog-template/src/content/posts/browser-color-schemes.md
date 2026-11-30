---
title: 브라우저가 다크 모드를 고르는 순서
description: 시스템 외관을 기본으로 사용하고, 독자가 고른 읽기 테마를 다음 방문에도 유지하는 방법입니다.
pubDate: 2026-11-30
category: CSS
tags: [브라우저, 외관 설정]
---

화면의 바탕색만 바꾸면 본문은 어두워져도 기본 입력란이나 스크롤바는 밝게 남을 수 있습니다. 읽기 테마를 만들 때는 CSS로 정한 색과 브라우저가 그리는 컨트롤을 함께 확인합니다.

## 시스템 외관을 기본으로 두기

`color-scheme`으로 페이지가 지원하는 밝기를 알려 줍니다. 브라우저는 이 정보를 기본 폼 컨트롤에 사용하고, `light-dark()`는 선택된 밝기에 맞춰 두 색 중 하나를 반환합니다.

```css
:root {
  color-scheme: light dark;
  color: light-dark(#252a24, #eceee6);
  background: light-dark(#fbf9f3, #1d201d);
}
```

이 상태에서 시스템 외관을 바꾸면 별도의 스크립트 없이 본문과 브라우저 컨트롤이 함께 바뀝니다.

## 독자가 정한 밝기 적용하기

독자가 테마를 고르면 문서의 `color-scheme`을 그 값으로 고정합니다. `시스템`을 선택했을 때는 고정값을 지우면 됩니다.

```css
:root[data-blog-theme="light"] { color-scheme: light; }
:root[data-blog-theme="dark"] { color-scheme: dark; }
```

선택값을 `localStorage`에 저장하면 같은 브라우저에서 다시 방문할 때 불러올 수 있습니다. 저장소 접근에 실패하면 시스템 외관으로 문서를 표시할 수 있도록 CSS 기본값을 남겨 둡니다.

## 참고 자료

- [MDN의 `color-scheme` 속성 설명](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/color-scheme)
- [MDN의 `prefers-color-scheme` 미디어 특성 설명](https://developer.mozilla.org/ko/docs/Web/CSS/Reference/At-rules/%40media/prefers-color-scheme)
