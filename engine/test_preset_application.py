import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

import ai_service
import constraints
import draft_preset_changes
import drafts
import main
import writing
from errors import RequestError


TARGET = {"provider": "openai", "model": "fixture-model"}
MARKDOWN = "# 합성 제목\r\n\r\n첫 합성 문단\r\n\r\n원문 유지 문구\r\n\r\n```py\r\nprint('자료 전용 코드')\r\n```"
CHANGE_KEYS = ("presetId", "presetVersion", "presetName", "presetRules", "articleType", "blockId", "provider", "model")


def condition(identifier, kind, text):
    return {"id": identifier, "kind": kind, "text": text, "range": None}


class PresetApplicationTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "preset-application.sqlite3"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.db)
        self.adapter = Mock()
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, {TARGET["provider"]: self.adapter}))
        self.key = self.enterContext(patch.object(ai_service.keychain, "get_key", return_value="fixture-key"))
        self.call("ai.select", **TARGET)
        self.call("notes.save", text="원본 합성 메모", expectedRevision=0)

    def call(self, method, **params):
        return main.invoke(self.db, method, params)

    def assert_error(self, code, method, **params):
        with self.assertRaises(RequestError) as error:
            self.call(method, **params)
        self.assertEqual(error.exception.code, code)

    def save_request(self, expected_revision, **fields):
        return self.call("requests.save", **{
            "noteId": "legacy", "expectedRevision": expected_revision, "mustInclude": "", "exclude": "",
            "instructions": "이번 글의 규칙", "presetId": None, "presetVersion": None, **fields,
        })

    def seed(self, markdown=MARKDOWN, *, article_type=None, new_type="개발일지", items=()):
        preset = self.call("presets.create", name="이전 프리셋", rules="이전 작성 규칙", articleType="TIL")
        request = self.save_request(0, presetId=preset["id"], presetVersion=1,
                                    articleType=article_type, constraints=list(items))
        style = self.call("style.save", expectedVersion=0, rules="개인 문체",
                          examples=["전송하지 않는 문체 자료"])
        new = self.call("presets.create", name="새 프리셋", description="로컬 전용 프리셋 설명",
                        rules="새 작성 규칙 / 가릴 합성 문구", articleType=new_type)
        with self.db:
            snap = writing.snapshot_request(self.db, "legacy", 1, request["revision"],
                                            style_version=style["version"])
            generation = {"articleType": "TIL", "title": "합성 제목", "tags": [], "claims": []}
            draft_id = drafts.create(self.db, "legacy", snap["snapshotId"], **TARGET,
                                     markdown=markdown, generation=generation)
        draft = self.call("drafts.get", id=draft_id)
        return draft, new

    def params(self, draft, preset, block=None, **fields):
        return {
            "id": draft["id"], "expectedRevision": draft["revision"], "presetId": preset["id"],
            "presetVersion": preset["version"], "blockId": None if block is None else block["id"],
            "requestRevision": self.call("requests.get", noteId=draft["noteId"])["revision"],
            **TARGET, **fields,
        }

    def preview_params(self, draft, preset):
        return {"id": draft["id"], "expectedRevision": draft["revision"],
                "presetId": preset["id"], "presetVersion": preset["version"]}

    def response(self, *texts):
        markdown = json.dumps({"blocks": [{"index": index, "text": text} for index, text in enumerate(texts)]})
        self.fixture_response(markdown)

    def fixture_response(self, markdown):
        self.adapter.generate.return_value = {
            "model": TARGET["model"], "markdown": markdown,
            "inputTokens": 2, "outputTokens": 3, "totalTokens": 5,
        }

    def request_count(self):
        return sum(row["requests"] for row in self.call("ai.usage"))

    def test_full_proposal_scoped_input_and_atomic_accept_after_preset_changes(self):
        literal = condition("verbatim", constraints.VERBATIM, "원문 유지 문구")
        excluded = condition("excluded", constraints.EXCLUDE, "가릴 합성 문구")
        draft, preset = self.seed(items=(literal, excluded))
        identifier = draft["id"]
        draft = self.call("drafts.lock", id=identifier, expectedRevision=1, blockId=draft["blocks"][0]["id"], locked=True)
        history = self.call("drafts.versions", id=identifier)
        request = self.call("requests.get", noteId="legacy")
        self.response("고친 합성 문단", "원문 유지 문구는 그대로 둔다.")
        proposal = self.call("ai.applyPreset", **self.params(draft, preset))
        _, _, instructions, text = self.adapter.generate.call_args.args
        self.assertEqual(json.loads(text), {"blocks": [
            {"index": 0, "type": "paragraph", "text": "첫 합성 문단"},
            {"index": 1, "type": "paragraph", "text": "원문 유지 문구"},
        ]})
        rules = json.loads(instructions.splitlines()[-1])["request"]
        self.assertEqual(rules["presetRules"], "새 작성 규칙 / [비공개]")
        self.assertEqual(rules["articleType"], "개발일지")
        self.assertEqual(rules["styleRules"], "개인 문체")
        for private in (identifier, preset["id"], preset["name"], preset["description"], "합성 제목", "자료 전용 코드",
                        "이전 작성 규칙", "원본 합성 메모", "가릴 합성 문구", "전송하지 않는 문체 자료"):
            self.assertNotIn(private, instructions + text)
        self.assertEqual(proposal["baseRevision"], 2)
        self.assertEqual(proposal["changes"], [
            {"blockId": draft["blocks"][1]["id"], "before": "첫 합성 문단\r\n\r\n", "after": "고친 합성 문단\r\n\r\n"},
            {"blockId": draft["blocks"][2]["id"], "before": "원문 유지 문구\r\n\r\n", "after": "원문 유지 문구는 그대로 둔다.\r\n\r\n"},
        ])
        self.assertEqual(self.call("drafts.versions", id=identifier), history)
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "drafts.get", {"id": identifier}), {**draft, "presetProposals": [proposal]})
        self.call("presets.edit", id=preset["id"], name="다른 이름", rules="다른 작성 규칙", expectedVersion=1)
        self.call("presets.archive", id=preset["id"], archived=True)
        accepted = self.call("drafts.acceptPreset", id=identifier, expectedRevision=2, proposalId=proposal["id"])
        self.assertEqual(accepted["revision"], 3)
        self.assertEqual(accepted["writingContext"], draft["writingContext"])
        self.assertEqual(accepted["generation"], draft["generation"])
        self.assertEqual(accepted["presetChange"], {key: proposal[key] for key in CHANGE_KEYS})
        self.assertEqual(self.call("drafts.version", id=identifier, revision=3)["presetChange"], accepted["presetChange"])
        self.assertEqual(self.call("drafts.version", id=identifier, revision=2)["presetChange"], None)
        self.assertEqual(self.call("drafts.versions", id=identifier)[0]["reason"], "accept")
        self.assertEqual(self.call("requests.get", noteId="legacy"), request)
        self.assertEqual(accepted["presetProposals"], [])
        self.assertEqual(accepted["blocks"][::3], draft["blocks"][::3])
        self.assertEqual([block["id"] for block in accepted["blocks"]], [block["id"] for block in draft["blocks"]])
        self.assertEqual(self.request_count(), 1)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assert_error("NOT_FOUND", "drafts.acceptPreset", id=identifier, expectedRevision=3, proposalId=proposal["id"])

    def test_single_proposal_and_cancel_after_draft_lock_change(self):
        draft, preset = self.seed(article_type="TIL")
        identifier, block = draft["id"], draft["blocks"][1]
        self.response("한 문단만 수정")
        proposal = self.call("ai.applyPreset", **self.params(draft, preset, block))
        self.assertEqual(proposal["blockId"], block["id"])
        self.assertEqual(proposal["articleType"], "TIL")
        self.assertEqual(len(json.loads(self.adapter.generate.call_args.args[-1])["blocks"]), 1)
        self.assertEqual(len(proposal["changes"]), 1)
        locked = self.call("drafts.lock", id=identifier, blockId=block["id"], locked=True, expectedRevision=1)
        self.assert_error("CONFLICT", "drafts.acceptPreset", id=identifier, expectedRevision=2, proposalId=proposal["id"])
        self.assert_error("BLOCK_LOCKED", "ai.applyPreset", **self.params(locked, preset, block))
        self.assert_error("BLOCK_UNSUPPORTED", "ai.applyPreset", **self.params(locked, preset, draft["blocks"][3]))
        rejected = self.call("drafts.rejectPreset", id=identifier, proposalId=proposal["id"])
        self.assertEqual(rejected, {**locked, "presetProposals": []})
        self.adapter.generate.assert_called_once()

    def test_private_phrase_across_blocks_blocks_transmission_and_new_exclusion_blocks_accept(self):
        draft, preset = self.seed()
        identifier, target = draft["id"], draft["blocks"][1]
        self.response("가릴 합성 문구")
        proposal = self.call("ai.applyPreset", **self.params(draft, preset, target))
        excluded = condition("boundary", constraints.EXCLUDE, "제목\n\n첫 합성")
        late = condition("late", constraints.EXCLUDE, "가릴 합성 문구")
        self.save_request(1, constraints=[excluded, late])
        self.assert_error("CONSTRAINT_CONFLICT", "ai.applyPreset", **self.params(draft, preset, target))
        self.assert_error("CONSTRAINT_CONFLICT", "drafts.acceptPreset", id=identifier, expectedRevision=1, proposalId=proposal["id"])
        self.key.assert_called_once()
        self.assertEqual(self.request_count(), 1)

    def test_incorrect_and_unchanged_outputs_count_usage_without_proposals(self):
        literal = condition("verbatim", constraints.VERBATIM, "원문 유지 문구")
        draft, preset = self.seed(items=(literal,))
        target = draft["blocks"][2]
        invalid = [
            '{"blocks":[{"index":false,"text":"본문"}]}',
            '{"blocks":[{"index":0,"index":0,"text":"본문"}]}',
            '{"blocks":[{"index":2,"text":"본문"}]}',
            '{"blocks":[{"index":0,"text":"한 문단\\n\\n두 문단"}]}',
            '{"blocks":[{"index":0,"text":"# 타입 다름"}]}',
            '{"blocks":[{"index":0,"text":"\\ud800"}]}',
            '{"blocks":[{"index":0,"text":"\\u0000"}]}',
            json.dumps({"blocks": [{"index": 0, "text": "원문 유지 문구" + "길" * drafts.MAX_MARKDOWN_LENGTH}]}),
        ]
        for payload in invalid:
            with self.subTest(payload=payload[:80]):
                self.fixture_response(payload)
                self.assert_error("AI_INVALID_RESPONSE", "ai.applyPreset", **self.params(draft, preset, target))
        self.response("원문 유지 문구")
        self.assert_error("NO_CHANGES", "ai.applyPreset", **self.params(draft, preset, target))
        self.response("원문을 지운 응답")
        self.assert_error("CONSTRAINT_CONFLICT", "ai.applyPreset", **self.params(draft, preset, target))
        self.assertEqual(self.request_count(), len(invalid) + 2)
        self.assertEqual(self.call("drafts.get", id=draft["id"]), draft)
        self.assertEqual(len(self.call("drafts.versions", id=draft["id"])), 1)

    def test_check_during_response_and_changed_review_afterwards(self):
        meaning = condition("meaning", constraints.MEANING, "확인할 합성 의미")
        draft, preset = self.seed(items=(meaning,), article_type="auto")
        identifier, target = draft["id"], draft["blocks"][1]
        self.response("정리한 합성 문단")

        def change_request_while_waiting(*_):
            self.save_request(1, instructions="바뀐 작성 요청")
            return self.adapter.generate.return_value

        self.adapter.generate.side_effect = change_request_while_waiting
        self.assert_error("CONFLICT", "ai.applyPreset", **self.params(draft, preset, target))
        self.adapter.generate.side_effect = None
        proposal = self.call("ai.applyPreset", **self.params(draft, preset, target))
        self.assertEqual(proposal["articleType"], "TIL")
        reviewed = self.call("drafts.reviewConstraint", id=identifier, expectedRevision=1, constraintId="meaning",
                             expectedReviewRevision=0, action="confirm", blockId=target["id"])
        self.assertEqual(reviewed["revision"], 1)
        self.assert_error("CONFLICT", "drafts.acceptPreset", id=identifier, expectedRevision=1, proposalId=proposal["id"])
        self.assertEqual(self.request_count(), 2)

    def test_stale_preset_and_request_changed_during_keychain_read_stop_transmission(self):
        draft, preset = self.seed()
        target = draft["blocks"][1]
        self.call("presets.edit", id=preset["id"], name="다른 이름", rules="다른 규칙", expectedVersion=1)
        self.assert_error("CONFLICT", "ai.applyPreset", **self.params(draft, preset, target))
        self.key.assert_not_called()

        def set_exclusion_while_reading_key(_):
            self.save_request(1, constraints=[condition("late", constraints.EXCLUDE, "첫 합성 문단")])
            return "fixture-key"

        self.key.side_effect = set_exclusion_while_reading_key
        self.assert_error("CONFLICT", "ai.applyPreset", **self.params(draft, {**preset, "version": 2}, target))
        self.adapter.generate.assert_not_called()
        self.assertEqual(self.request_count(), 0)

    def test_preview_uses_effective_type_and_masks_frozen_and_current_exclusions(self):
        excluded = condition("frozen", constraints.EXCLUDE, "가릴 합성 문구")
        draft, preset = self.seed(article_type="TIL", items=(excluded,))
        current = condition("current", constraints.EXCLUDE, "새 작성 규칙")
        self.save_request(1, constraints=[current])
        preview = self.call("drafts.previewPreset", **self.preview_params(draft, preset))
        self.assertEqual(preview, {"presetRules": "[비공개] / [비공개]", "articleType": "TIL", "requestRevision": 2})
        self.key.assert_not_called()
        self.adapter.generate.assert_not_called()
        self.assertEqual(self.request_count(), 0)

        self.response("고친 합성 문단")
        proposal = self.call("ai.applyPreset", **self.params(draft, preset, draft["blocks"][1],
                                                            requestRevision=preview["requestRevision"]))
        sent_rules = json.loads(self.adapter.generate.call_args.args[2].splitlines()[-1])["request"]
        for key in ("presetRules", "articleType"):
            self.assertEqual(proposal[key], preview[key])
            self.assertEqual(sent_rules[key], preview[key])

    def test_preview_update_and_archived_preset_require_refresh_without_model_access(self):
        draft, preset = self.seed(article_type="auto")
        preview_params = self.preview_params(draft, preset)
        preview = self.call("drafts.previewPreset", **preview_params)
        self.assertEqual(preview["articleType"], "TIL")
        self.save_request(1, constraints=[condition("current", constraints.EXCLUDE, "새 작성 규칙")])
        self.assert_error("CONFLICT", "ai.applyPreset", **self.params(
            draft, preset, draft["blocks"][1], requestRevision=preview["requestRevision"],
        ))
        self.assert_error("INVALID_PARAMS", "ai.applyPreset", **self.params(
            draft, preset, draft["blocks"][1], requestRevision=False,
        ))
        self.assert_error("CONFLICT", "drafts.previewPreset", **{**preview_params, "expectedRevision": 2})
        self.assert_error("CONFLICT", "drafts.previewPreset", **{**preview_params, "presetVersion": 2})
        self.call("presets.archive", id=preset["id"], archived=True)
        self.assert_error("CONFLICT", "drafts.previewPreset", **preview_params)
        self.key.assert_not_called()
        self.adapter.generate.assert_not_called()
        self.assertEqual(self.request_count(), 0)

    def test_migration_from_v11_is_transactional_and_reopens_older_draft(self):
        draft, _ = self.seed()
        with self.db:
            self.db.execute("DROP TABLE draft_preset_proposals")
            self.db.execute("DROP TABLE draft_autosaves")
            self.db.execute("DROP TABLE draft_experience_reviews")
            self.db.execute("PRAGMA user_version = 11")
        initialize = draft_preset_changes.initialize

        def fail_after_create(database):
            initialize(database)
            raise sqlite3.OperationalError("fixture migration failure")

        with patch.object(draft_preset_changes, "initialize", side_effect=fail_after_create):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (11,))
        self.assertIsNone(self.db.execute("SELECT name FROM sqlite_master WHERE name = 'draft_preset_proposals'").fetchone())
        main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.call("drafts.get", id=draft["id"]), draft)
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


if __name__ == "__main__":
    unittest.main()
