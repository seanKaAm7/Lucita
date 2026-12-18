"""합성 제공자 경계에서 원문 보호, 근거 및 재시도 사용량을 검증한다."""
import base64
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

import ai_service
import main
from ai_constraint_inputs import Exclusions, check_replacement
from errors import RequestError
from test_main import article_response


PRIVATE = "합성 비공개 구절"
REQUIRED = "값을 복사했다."
MATERIAL = f"첫 줄\n{REQUIRED}\n{PRIVATE}"


def item(identifier, kind, text, start=None):
    span = {"start": start, "end": start + len(text)} if start is not None else None
    return {"id": identifier, "kind": kind, "text": text, "range": span}


def response(markdown):
    return {"model": "fixture", "markdown": markdown, "inputTokens": 5, "outputTokens": 3, "totalTokens": 8}


class ConstraintInputs(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.db = self.enterContext(closing(sqlite3.connect(Path(directory) / "test.sqlite")))
        main.initialize_database(self.db)
        self.vault = self.enterContext(patch.object(ai_service, "keychain"))
        self.vault.get_key.return_value = "fixture"
        self.adapter = Mock(spec=["generate_article", "generate"])
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS,
                                     {"openai": self.adapter, "gemini": self.adapter}, clear=True))
        self.target = {"provider": "openai", "model": "fixture"}
        self.call("ai.select", **self.target)
        self.call("notes.save", expectedRevision=0, text=MATERIAL)
        self.items = [
            item("private", "exclude", PRIVATE, MATERIAL.index(PRIVATE)),
            item("literal", "preserve_verbatim", REQUIRED, MATERIAL.index(REQUIRED)),
            item("meaning", "must_include_meaning", "관찰한 것만 설명한다."),
        ]

    def call(self, method, **params):
        return main.invoke(self.db, method, params)

    def save(self, revision=0, **changes):
        params = {"noteId": "legacy", "expectedRevision": revision, "presetId": None, "presetVersion": None,
                  "mustInclude": "", "exclude": "", "instructions": "", "constraints": self.items}
        return self.call("requests.save", **{**params, **changes})

    def generate(self, revision=1):
        return self.call("ai.generate", **self.target, noteId="legacy", revision=revision, requestRevision=1)

    def rewrite(self, draft, instruction="간결하게"):
        return self.call("ai.rewrite", **self.target, id=draft["id"], expectedRevision=draft["revision"],
                         blockId=draft["blocks"][0]["id"], instruction=instruction)

    def draft(self, markdown=REQUIRED):
        self.save()
        self.adapter.generate_article.return_value = response(article_response(markdown))
        return self.call("drafts.get", id=self.generate()["draftId"])

    def assert_error(self, code, action, *args, **kwargs):
        with self.assertRaises(RequestError) as raised:
            action(*args, **kwargs)
        self.assertEqual(raised.exception.code, code)
        self.assertNotIn(PRIVATE, str(raised.exception))

    def test_overlapping_exclusions_crlf_marker_and_unmodified_sources(self):
        exclusions = Exclusions({"constraints": [item(str(i), "exclude", text) for i, text in enumerate(
            ["가나다", "다라마", "마\n바", "비공개", "abab"])]})
        self.assertEqual(exclusions.source("원 가나다라마\r\n바 뒤"), ("원 [생략] 뒤", "원 \0 뒤"))
        self.assertEqual(exclusions.mask("ababab 유지"), "[생략] 유지")
        self.assertEqual(exclusions.source("그대로\r\n"), ("그대로\r\n", "그대로\r\n"))

    def test_exact_source_newlines_and_multiblock_exclusion_are_protected_on_rewrite(self):
        literal = item("verbatim", "preserve_verbatim", "첫 줄\n둘째")
        excluded = item("private", "exclude", "다음\n\n문단")
        draft = {"markdown": literal["text"],
                 "constraintResults": [{**rule, "state": "fulfilled"} for rule in (literal, excluded)]}
        self.assert_error("CONSTRAINT_CONFLICT", check_replacement, draft, "첫 줄\r\n둘째")
        self.assert_error("CONSTRAINT_CONFLICT", check_replacement, draft, "첫 줄\n둘째 다음\r\n\r\n문단")
        check_replacement(draft, "첫 줄\n둘째 다음\n\n단락")

    def test_both_providers_mask_all_user_inputs_and_do_not_cite_redactions(self):
        preset = self.call("presets.create", name="합성", rules=f"{PRIVATE} 지시")
        self.call("style.save", expectedVersion=0, rules=PRIVATE, examples=[f"{PRIVATE} 예시"])
        attached = self.call("attachments.import", noteId="legacy", originalName="합성.txt",
                             dataBase64=base64.b64encode(f"{PRIVATE} 근거".encode()).decode())
        self.call("attachments.update", id=attached["id"], expectedRevision=1, purpose="body", placementHint=PRIVATE)
        self.save(presetId=preset["id"], presetVersion=1, instructions=f"{PRIVATE} 문장", exclude=PRIVATE)
        claims = [{"text": "설명", "kind": "user_fact", "source": source, "quote": quote} for source, quote in (
            ("note", PRIVATE), ("note", "[비공개]"), ("note", REQUIRED), ("attachment:1", "근거"),
            ("attachment:1", "[비공개] 근거"))]
        valid = response(article_response(REQUIRED, claims=claims))
        for provider in ("openai", "gemini"):
            self.target["provider"] = provider
            self.call("ai.select", **self.target)
            self.adapter.generate_article.side_effect = [response("형식 오류"), valid]
            generated = self.generate()
            self.assertEqual([claim["status"] for claim in generated["generation"]["claims"]],
                             ["unverified", "unverified", "matched", "matched", "unverified"])
        self.assertEqual(self.adapter.generate_article.call_count, 4)
        for call in self.adapter.generate_article.call_args_list:
            _, _, instructions, text = call.args
            self.assertNotIn(PRIVATE, instructions + text)
            rules = json.loads(instructions.splitlines()[1])
            self.assertEqual(rules["constraints"], [{"kind": i["kind"], "text": i["text"]} for i in self.items[1:]])
            self.assertEqual(rules["styleExamples"], ["[비공개] 예시"])
            self.assertEqual(json.loads(text)["note"], MATERIAL.replace(PRIVATE, "[비공개]"))
            self.assertEqual(json.loads(text)["attachments"][0]["content"], "[비공개] 근거")
        self.assertEqual([row["totalTokens"] for row in self.call("ai.usage")], [16, 16])
        self.assertEqual(self.call("notes.get")["text"], MATERIAL)
        self.assertEqual(self.call("style.get")["rules"], PRIVATE)
        self.assertEqual(self.call("attachments.list", noteId="legacy")[0]["placementHint"], PRIVATE)

    def test_changed_source_and_empty_after_mask_never_read_key(self):
        self.save()
        self.call("notes.save", expectedRevision=1, text=f"바뀜 {MATERIAL}")
        self.assert_error("CONSTRAINT_STALE", self.generate, 2)
        self.save(1, constraints=[item("all", "exclude", f"바뀜 {MATERIAL}")])
        self.assert_error("EMPTY_NOTE", self.call, "ai.generate", **self.target,
                          noteId="legacy", revision=2, requestRevision=2)
        self.vault.get_key.assert_not_called()
        self.adapter.generate_article.assert_not_called()
        self.assertEqual(self.call("ai.usage"), [])

    def test_rewrite_checks_old_and_new_private_values_and_refuses_removed_literal(self):
        draft = self.draft()
        self.save(1, constraints=[item("later", "exclude", "새 비공개 표식")])
        for phrase in (PRIVATE, "새 비공개 표식"):
            self.assert_error("CONSTRAINT_CONFLICT", self.rewrite, draft, f"{phrase}을 첨부한다.")
        self.adapter.generate.assert_not_called()
        self.adapter.generate.return_value = response("원문을 지웠다.")
        self.assert_error("CONSTRAINT_CONFLICT", self.rewrite, draft)
        self.adapter.generate.return_value = response(f"{REQUIRED} {PRIVATE}")
        self.assert_error("CONSTRAINT_CONFLICT", self.rewrite, draft)
        self.assertEqual(self.call("drafts.get", id=draft["id"]), draft)
        self.assertEqual(self.call("ai.usage")[0]["requests"], 3)
        self.adapter.generate.return_value = response(f"직접 {REQUIRED}")
        proposal = self.rewrite(draft)
        self.assertNotIn(PRIVATE, str(self.adapter.generate.call_args))
        after = self.call("drafts.accept", id=draft["id"], proposalId=proposal["id"], expectedRevision=1)
        self.assertEqual(after["markdown"], f"직접 {REQUIRED}")

    def test_user_reinstating_literal_prevents_applying_previously_allowed_proposal(self):
        draft = self.draft()
        def review(action, revision):
            return self.call("drafts.reviewConstraint", id=draft["id"], expectedRevision=1, constraintId="literal",
                             expectedReviewRevision=revision, action=action, blockId=None)
        waived = review("waive", 0)
        self.adapter.generate.return_value = response("바꾼 문장")
        proposal = self.rewrite(waived)
        self.assertNotIn(REQUIRED, self.adapter.generate.call_args.args[2])
        current = review("reset", 1)
        self.assert_error("CONSTRAINT_CONFLICT", self.call, "drafts.accept", id=draft["id"],
                          proposalId=proposal["id"], expectedRevision=1)
        self.assertEqual(self.call("drafts.get", id=draft["id"]), current)

    def test_review_changes_while_waiting_retain_usage_but_no_proposal(self):
        draft = self.draft()
        def during_review(*_):
            self.call("drafts.reviewConstraint", id=draft["id"], expectedRevision=1, constraintId="literal",
                      expectedReviewRevision=0, action="waive", blockId=None)
            return response("바뀐 문장")
        self.adapter.generate.side_effect = during_review
        self.assert_error("CONFLICT", self.rewrite, draft)
        self.assertEqual(self.call("drafts.get", id=draft["id"])["proposals"], [])
        self.assertEqual(self.call("ai.usage")[0]["requests"], 2)
