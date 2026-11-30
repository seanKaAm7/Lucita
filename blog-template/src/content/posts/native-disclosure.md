---
title: HTML만으로 접고 펼치는 설명 만들기
description: 기본 HTML 요소를 사용해 필요한 독자만 참고 설명을 펼쳐 볼 수 있도록 구성합니다.
pubDate: 2026-11-28
category: HTML
tags: [브라우저, 접근성]
---

오류를 해결하는 글에서는 독자가 먼저 해결 방법을 보고 나중에 용어를 확인할 수 있습니다. 용어 설명을 따로 둘 때는 `details`와 `summary`로 본문 안에 접고 펼치는 영역을 만들 수 있습니다.

## 접힌 상태에서도 제목 보여 주기

`summary`에는 닫혀 있어도 이해할 수 있는 제목을 씁니다. 예를 들어 명령어 설명에서는 어떤 정보를 확인할 수 있는지 제목으로 적습니다.

```html
<details>
  <summary>명령어의 옵션 확인하기</summary>
  <p>명령어 뒤에 --help를 붙이면 지원하는 옵션을 볼 수 있습니다.</p>
</details>
```

초기에 내용을 보여 주려면 `details`에 `open` 속성을 추가합니다. `open="false"`도 속성이 존재하기 때문에 열린 상태를 만듭니다. 닫아 두려면 속성을 제거합니다.

## 키보드로 확인하기

페이지를 열고 Tab 키를 눌러 `summary`로 이동합니다. Enter 키를 눌렀을 때 내용이 펼쳐지는지 확인하고 같은 키를 한 번 더 눌러 접습니다. 키보드로 이동하는 동안 현재 위치가 보이도록 포커스 윤곽선을 유지합니다.

## 참고 자료

- [MDN의 `details` 요소 설명](https://developer.mozilla.org/ko/docs/Web/HTML/Reference/Elements/details)
