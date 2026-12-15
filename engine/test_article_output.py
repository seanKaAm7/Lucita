import unittest

import article_output
from errors import RequestError
from test_main import article_response


class ArticleOutputTests(unittest.TestCase):
    def test_source_matching_uses_exact_captured_text(self):
        claims = [
            {"text": "원본 근거", "kind": "user_fact", "source": "note", "quote": "합성\r\n실험"},
            {"text": "다른 줄바꿈", "kind": "user_fact", "source": "note", "quote": "합성\n실험"},
            {"text": "첨부 근거", "kind": "technical_fact", "source": "attachment:2", "quote": "print(1)"},
            {"text": "잘못된 출처", "kind": "technical_fact", "source": "attachment:1", "quote": "print(1)"},
            {"text": "출처 없는 예제", "kind": "illustrative_example", "source": None, "quote": None},
        ]
        response = article_response("# 본문\r\n\r\n내용  \r\n", tags=["해시", "Git"], claims=claims)
        markdown, generation = article_output.parse(f"```json\r\n{response}\r\n```", "합성\r\n실험을 수행했다.",
                                                    [{"content": "설명"}, {"content": "print(1)\n"}])
        self.assertEqual(markdown, "# 본문\r\n\r\n내용  \r\n")
        self.assertEqual(generation["tags"], ["해시", "Git"])
        parsed = generation["claims"]
        self.assertEqual(len({claim["id"] for claim in parsed}), len(claims))
        self.assertEqual([(claim["status"], claim["source"], claim["quote"]) for claim in parsed], [
            ("matched", "note", "합성\r\n실험"), ("unverified", None, None),
            ("matched", "attachment:2", "print(1)"), ("unverified", None, None), ("unverified", None, None),
        ])

    def test_rejects_invalid_structures_and_text_limits(self):
        blank_claim = {"text": "합성", "kind": "technical_fact", "source": None, "quote": None}
        responses = [
            None, "설명과 # Markdown", "[]", '{"title": "하나", "title": "둘"}',
            article_response("본문", articleType="미등록 유형"),
            article_response("본문", title="한 줄\n두 줄"),
            article_response("본문", title="가" * 161),
            article_response("본문", tags=["Git", " git "]),
            article_response("본문", tags=[f"태그 {number}" for number in range(13)]),
            article_response("본문", claims=[blank_claim] * 33),
            article_response("본문", claims=[{**blank_claim, "source": True}]),
            article_response("본문", claims=[{**blank_claim, "kind": "미등록 종류"}]),
            article_response("본문", claims=[{**blank_claim, "quote": "나" * 801}]),
            article_response("본문", unknown="허용하지 않는 필드"),
            article_response("\ud800"), article_response(" \r\n"), article_response("\x00"),
        ]
        for index, response in enumerate(responses):
            with self.subTest(index=index), self.assertRaises(RequestError) as error:
                article_output.parse(response, "합성 원본", [])
            self.assertEqual(error.exception.code, "AI_INVALID_RESPONSE")
