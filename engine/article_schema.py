"""전체 글 생성에 사용하는 제공자 공통 출력 형식."""

ARTICLE_TYPES = (
    "TIL", "CS 개념 정리", "트러블슈팅", "개발일지", "코드 분석",
    "기술 비교", "기술 탐구", "튜토리얼", "회고/개인 견해",
)
CLAIM_KINDS = ("user_fact", "technical_fact", "opinion", "illustrative_example")


def object_schema(properties):
    return {"type": "object", "properties": properties, "required": list(properties),
            "additionalProperties": False}


ARTICLE_SCHEMA = object_schema({
    "articleType": {"type": "string", "enum": list(ARTICLE_TYPES)},
    "title": {"type": "string"},
    "tags": {"type": "array", "items": {"type": "string"}},
    "markdown": {"type": "string"},
    "claims": {"type": "array", "items": object_schema({
        "text": {"type": "string"},
        "kind": {"type": "string", "enum": list(CLAIM_KINDS)},
        "source": {"type": ["string", "null"]},
        "quote": {"type": ["string", "null"]},
    })},
})


# 패키지에는 Pydantic을 포함한다. 표준 Python으로 구동하는 기존 개발 엔진은
# article_output의 동일한 필드·길이·원문 검사를 계속 사용한다.
try:
    from pydantic import BaseModel, ConfigDict
except ModuleNotFoundError as exc:
    import sys
    if exc.name != "pydantic" or getattr(sys, "frozen", False):
        raise
    ArticleResponse = None
else:
    class StrictResponse(BaseModel):
        model_config = ConfigDict(strict=True, extra="forbid")

    class ClaimResponse(StrictResponse):
        text: str
        kind: str
        source: str | None
        quote: str | None

    class ArticleResponse(StrictResponse):
        articleType: str
        title: str
        tags: list[str]
        markdown: str
        claims: list[ClaimResponse]


def validate_article_shape(article):
    if ArticleResponse is not None:
        ArticleResponse.model_validate(article)
