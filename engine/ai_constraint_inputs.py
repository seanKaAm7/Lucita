"""작성자의 제외 문구를 전송 직전에 가리고 수정 제안의 원문 보존을 검사한다."""
from heapq import merge

from constraints import normalize_newlines
from errors import RequestError


def conflict():
    return RequestError("CONSTRAINT_CONFLICT", "원문 유지 또는 제외 조건과 겹칩니다. 작성 요청을 확인하세요.")


def _occurrences(text, literal):
    start = text.find(literal)
    while start != -1:
        yield start, start + len(literal)
        # 반복 문구와 겹치는 두 범위 모두 빠짐없이 가린다.
        start = text.find(literal, start + 1)


class Exclusions:
    def __init__(self, *requests):
        self.literals = {
            normalize_newlines(item["text"]) for request in requests
            for item in request["constraints"] if item["kind"] == "exclude"
        }
        self.marker = next((marker for marker in ("[비공개]", "[생략]", "…", "□")
                            if not any(literal in marker for literal in self.literals)), "")

    def contains(self, text):
        normalized = normalize_newlines(text)
        return any(literal in normalized for literal in self.literals)

    def source(self, text):
        """제공자용 문자열과 인용 검사용 원본을 분리한다. NUL 문자는 인용에 허용되지 않는다."""
        if not self.literals:
            return text, text
        normalized = normalize_newlines(text)
        ranges = merge(*(_occurrences(normalized, term) for term in self.literals))
        chunks = []
        cursor = 0
        for start, end in ranges:
            if not chunks or start > cursor:
                chunks.append(normalized[cursor:start])
            cursor = max(cursor, end)
        if not chunks:
            return text, text
        chunks.append(normalized[cursor:])
        masked = self.marker.join(chunks)
        if self.contains(masked):
            # 치환 기호와 주변 글자가 다른 제외 문구를 만들면 전송하지 않는다.
            raise conflict()
        return masked, "\0".join(chunks)

    def mask(self, value):
        if value is None:
            return None
        return self.source(value)[0]

    def prepare(self, note_text, sources):
        """원본과 첨부 스냅샷은 그대로 두고 전송 및 인용 검사용 복사본을 만든다."""
        note, evidence = self.source(note_text)
        transmitted, references = [], []
        for source in sources:
            content, reference = self.source(source["content"])
            transmitted.append({**source, "content": content, "placementHint": self.mask(source["placementHint"])})
            references.append({"content": reference})
        if not any(text.replace("\0", "").strip() for text in [evidence, *(s["content"] for s in references)]):
            raise RequestError("EMPTY_NOTE", "제외한 부분 외에 메모나 첨부할 내용을 추가하세요.")
        return note, transmitted, evidence, references


def check_replacement(draft, markdown):
    """AI 제안 생성과 수락 양쪽에서 고정 문구와 블록을 가로지르는 조건을 검사한다."""
    before = draft["markdown"]
    before_lf, after_lf = normalize_newlines(before), normalize_newlines(markdown)
    for item in draft["constraintResults"]:
        if item["state"] == "waived_by_user":
            continue
        phrase = item["text"]
        if item["kind"] == "preserve_verbatim" and before.count(phrase) > markdown.count(phrase):
            raise conflict()
        if item["kind"] == "exclude":
            phrase = normalize_newlines(phrase)
            if after_lf.count(phrase) > before_lf.count(phrase):
                raise conflict()
