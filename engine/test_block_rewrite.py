import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

import ai_service
import attachments
import drafts
import library
import main
import markdown_blocks
import writing
from errors import RequestError
from test_main import ENGINE, insert_legacy_snapshot, request


MARKDOWN = "# 합성 제목\r\n\r\n첫 선택 문단  \r\n\r\n남겨 둘 문단\r\n\r\n~~~py\r\nprint('예시')\r\n~~~\r\n\r\n> 원문 인용\r\n"
TARGET = {"provider": "openai", "model": "sample"}
RESULT = {"model": "sample", "markdown": "바꾼 합성 문단\n", "inputTokens": 2, "outputTokens": 3, "totalTokens": 5}


class BlockRewriteTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(temporary) / "blocks.sqlite"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))

    def call(self, method, **params):
        reply = main.handle_line(self.db, json.dumps(request("run", method, **params)).encode())
        return reply.get("result", reply.get("error"))

    def reopen(self, draft_id):
        value = request("read", "drafts.get", id=draft_id)
        process = subprocess.run([sys.executable, str(ENGINE), "--db", str(self.path)],
                                 input=json.dumps(value).encode() + b"\n", capture_output=True, check=True, timeout=10)
        self.assertEqual(process.stderr, b"")
        return json.loads(process.stdout)["result"]

    def seed(self, markdown=MARKDOWN):
        main.initialize_database(self.db)
        self.call("notes.save", text="전송하면 안 되는 합성 메모", expectedRevision=0)
        self.call("requests.save", noteId="legacy", expectedRevision=0, mustInclude="동결된 조건", exclude="",
                  instructions="", presetId=None, presetVersion=None)
        self.call("ai.select", **TARGET)
        with self.db:
            snapshot = writing.snapshot_request(self.db, "legacy", 1, 1)
            draft_id = drafts.create(self.db, "legacy", snapshot["snapshotId"], "openai", "sample", markdown)
        adapter = Mock()
        adapter.generate.return_value = RESULT.copy()
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, {"openai": adapter}))
        self.enterContext(patch.object(ai_service.keychain, "get_key", return_value="synthetic-key"))
        return self.call("drafts.get", id=draft_id), adapter

    def rewrite(self, draft, block=None, instruction="쉽게 설명"):
        block = draft["blocks"][1] if block is None else block
        return self.call("ai.rewrite", id=draft["id"], blockId=block["id"], expectedRevision=draft["revision"],
                         instruction=instruction, **TARGET)

    def test_v4_migration_preserves_markdown_and_stable_block_ids(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            ai_service.initialize(self.db)
            drafts.initialize(self.db)
            attachments.initialize(self.db)
            snapshot_id = insert_legacy_snapshot(self.db, 0)
            draft_id = str(uuid4())
            self.db.execute("INSERT INTO drafts VALUES (?, 'legacy', ?, 'openai', 'sample', ?, 7, 1, 1)",
                            (draft_id, snapshot_id, MARKDOWN))
            self.db.execute("PRAGMA user_version = 4")
        migrated = self.reopen(draft_id)
        self.assertEqual(migrated["markdown"], MARKDOWN)
        self.assertEqual(migrated["revision"], 7)
        self.assertEqual(migrated["proposals"], [])
        self.assertEqual([block["type"] for block in migrated["blocks"]], ["heading", "paragraph", "paragraph", "code", "raw"])
        self.assertEqual("".join(block["text"] for block in migrated["blocks"]), MARKDOWN)
        self.assertEqual(migrated, self.reopen(draft_id))
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_round_trip_and_boundaries_with_fixture(self):
        fixture = Path(__file__).parent.parent / "contracts" / "fixtures" / "attachment-blocks.json"
        for example in json.loads(fixture.read_text(encoding="utf-8"))["roundTrips"]:
            blocks = markdown_blocks.split(example["markdown"])
            self.assertEqual([block["type"] for block in blocks], example["types"])
            self.assertEqual("".join(block["text"] for block in blocks), example["markdown"])
        self.assertEqual(markdown_blocks.body_and_boundary("행 끝  \r\n\t\r\n"), ("행 끝  ", "\r\n\t\r\n"))
        complex_raw = "본문 뒤\n- 목록\n\n다음\n===\n"
        self.assertEqual([block["type"] for block in markdown_blocks.split(complex_raw)], ["raw", "raw"])

    def test_rewrite_only_sends_target_and_frozen_settings_and_accept_keeps_neighbor_bytes(self):
        current, adapter = self.seed()
        self.call("requests.save", noteId="legacy", expectedRevision=1, mustInclude="나중에 추가한 조건", exclude="",
                  instructions="", presetId=None, presetVersion=None)
        target = current["blocks"][1]
        proposal = self.rewrite(current)
        key, model, instructions, text = adapter.generate.call_args.args
        self.assertEqual((key, model, text), ("synthetic-key", "sample", "첫 선택 문단  "))
        self.assertIn("동결된 조건", instructions)
        self.assertIn("쉽게 설명", instructions)
        for private in ("나중에 추가한 조건", "전송하면 안 되는 합성 메모", "남겨 둘 문단", "synthetic-key"):
            self.assertNotIn(private, instructions + text)
        self.assertEqual(proposal, {
            "id": proposal["id"], "blockId": target["id"], "baseRevision": 1, "before": target["text"],
            "after": "바꾼 합성 문단\r\n\r\n", **TARGET, "instruction": "쉽게 설명",
        })
        self.assertEqual(self.reopen(current["id"]), {**current, "proposals": [proposal]})
        accepted = self.call("drafts.accept", id=current["id"], proposalId=proposal["id"], expectedRevision=1)
        self.assertEqual(accepted["markdown"], MARKDOWN.replace(target["text"], proposal["after"]))
        self.assertEqual(accepted["blocks"], [current["blocks"][0], {**target, "text": proposal["after"]}, *current["blocks"][2:]])
        self.assertEqual((accepted["revision"], accepted["proposals"]), (2, []))
        self.assertEqual(self.call("ai.usage")[0]["requests"], 1)

    def test_lock_manual_edit_and_stale_rejection(self):
        current, adapter = self.seed()
        draft_id = current["id"]
        target = current["blocks"][1]
        self.assertEqual(self.rewrite(current, current["blocks"][3])["code"], "BLOCK_UNSUPPORTED")
        adapter.generate.assert_not_called()
        first = self.rewrite(current)
        second = self.rewrite(current)
        locked = self.call("drafts.lock", id=draft_id, blockId=target["id"], locked=True, expectedRevision=1)
        self.assertEqual((locked["markdown"], locked["revision"]), (MARKDOWN, 2))
        self.assertEqual(self.rewrite(locked)["code"], "BLOCK_LOCKED")
        self.assertEqual(self.call("drafts.accept", id=draft_id, proposalId=first["id"], expectedRevision=2)["code"], "BLOCK_LOCKED")
        rejected = self.call("drafts.reject", id=draft_id, proposalId=first["id"])
        self.assertEqual((rejected["revision"], rejected["proposals"]), (2, [second]))
        markdown = MARKDOWN.replace("첫 선택 문단", "수동으로 바꾼 고정 문단")
        edited = self.call("drafts.save", id=draft_id, markdown=markdown, expectedRevision=2)
        self.assertEqual(edited["markdown"], markdown)
        self.assertEqual(edited["blocks"][1]["id"], target["id"])
        self.assertTrue(edited["blocks"][1]["locked"])
        unlocked = self.call("drafts.lock", id=draft_id, blockId=target["id"], locked=False, expectedRevision=3)
        self.assertEqual(unlocked["revision"], 4)
        self.assertEqual(self.call("drafts.accept", id=draft_id, proposalId=second["id"], expectedRevision=4)["code"], "CONFLICT")
        self.assertEqual(self.call("ai.usage")[0]["requests"], 2)

    def test_whole_save_does_not_guess_which_identical_block_is_locked(self):
        current, _ = self.seed("같은 문단\n\n같은 문단\n")
        target = current["blocks"][1]
        locked = self.call("drafts.lock", id=current["id"], blockId=target["id"], locked=True, expectedRevision=1)
        self.assertEqual(self.call("drafts.save", id=current["id"], markdown="같은 문단\n", expectedRevision=2)
                         ["code"], "BLOCK_LOCKED")
        self.assertEqual(self.reopen(current["id"]), locked)

    def test_selected_block_can_be_edited_while_locked_and_keeps_neighbors(self):
        current, _ = self.seed("동일 문단\r\n\r\n동일 문단\r\n\r\n마지막 문단\r\n")
        target = current["blocks"][1]
        locked = self.call("drafts.lock", id=current["id"], blockId=target["id"], locked=True, expectedRevision=1)
        invalid = self.call("drafts.saveBlock", id=locked["id"], blockId=target["id"], expectedRevision=2,
                            text="```\r\n닫지 않은 코드")
        self.assertEqual(invalid["code"], "BLOCK_UNSUPPORTED")
        self.assertEqual(self.reopen(current["id"]), locked)
        saved = self.call("drafts.saveBlock", id=locked["id"], blockId=target["id"], expectedRevision=2,
                          text="수동 편집한 고정 문단")
        self.assertEqual(saved["revision"], 3)
        self.assertEqual(saved["blocks"], [current["blocks"][0], {
            **target, "locked": True, "text": "수동 편집한 고정 문단\r\n\r\n",
        }, current["blocks"][2]])
        self.assertEqual(saved["markdown"], "".join(block["text"] for block in saved["blocks"]))
        self.assertEqual(self.call("drafts.saveBlock", id=locked["id"], blockId=target["id"], expectedRevision=2,
                                  text="오래된 편집")["code"], "CONFLICT")
        self.assertEqual(self.reopen(current["id"]), saved)

    def test_response_race_keeps_observed_usage_without_stale_proposal(self):
        current, adapter = self.seed()

        def lock_during_call(*_):
            with closing(sqlite3.connect(self.path)) as other:
                drafts.lock_block(other, current["id"], current["blocks"][1]["id"], 1, True)
            return RESULT

        adapter.generate.side_effect = lock_during_call
        self.assertEqual(self.rewrite(current)["code"], "CONFLICT")
        after = self.reopen(current["id"])
        self.assertEqual((after["markdown"], after["proposals"]), (MARKDOWN, []))
        self.assertTrue(after["blocks"][1]["locked"])
        self.assertEqual(self.call("ai.usage")[0]["totalTokens"], 5)

    def test_invalid_output_and_usage_sqlite_failure_do_not_persist_a_proposal(self):
        current, adapter = self.seed()
        adapter.generate.return_value["markdown"] = "변경 문단\n\n원래 범위를 넘는 문단"
        self.assertEqual(self.rewrite(current)["code"], "AI_INVALID_RESPONSE")
        usage = self.call("ai.usage")
        self.assertEqual((usage[0]["requests"], usage[0]["totalTokens"]), (1, 5))
        adapter.generate.side_effect = RequestError("AI_NETWORK", "합성 연결 오류")
        self.assertEqual(self.rewrite(current)["code"], "AI_NETWORK")
        self.assertEqual(self.call("ai.usage"), usage)
        adapter.generate.side_effect = None
        adapter.generate.return_value = RESULT
        with self.db:
            self.db.execute("""CREATE TRIGGER reject_rewrite_usage AFTER INSERT ON ai_usage
                BEGIN SELECT RAISE(FAIL, 'synthetic failure'); END""")
        self.assertEqual(self.rewrite(current)["code"], "INTERNAL_ERROR")
        self.assertEqual(self.call("ai.usage"), usage)
        self.assertEqual(self.reopen(current["id"]), current)


if __name__ == "__main__":
    unittest.main()
