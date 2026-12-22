import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch
from uuid import uuid4

import ai_service
import attachments
import draft_history
import drafts
import library
import main
import writing
from test_main import ENGINE, article_response, insert_legacy_snapshot, request


TARGET = {"provider": "openai", "model": "sample"}
MARKDOWN = "# 합성 제목\r\n\r\n첫 문단\r\n\r\n마지막 문단\r\n"


class DraftHistoryTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "history.sqlite"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))

    def call(self, method, **params):
        frame = json.dumps(request("test", method, **params)).encode()
        reply = main.handle_line(self.db, frame)
        return reply.get("result", reply.get("error"))

    def call_engine(self, *requests):
        process = subprocess.run(
            [sys.executable, str(ENGINE), "--db", str(self.path)],
            input="".join(json.dumps(value) + "\n" for value in requests).encode(),
            capture_output=True, timeout=10, check=True,
        )
        self.assertEqual(process.stderr, b"")
        messages = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([value["id"] for value in messages], [value["id"] for value in requests])
        return [message.get("result", message.get("error")) for message in messages]

    def configure(self):
        main.initialize_database(self.db)
        self.call("notes.save", text="합성 원문", expectedRevision=0)
        self.call("ai.select", **TARGET)
        self.adapter = Mock(spec=["generate"])
        self.adapter.generate.return_value = {
            "markdown": article_response(MARKDOWN), "model": TARGET["model"],
            "inputTokens": 3, "outputTokens": 4, "totalTokens": 7,
        }
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, {"openai": self.adapter}))
        self.enterContext(patch.object(ai_service.keychain, "get_key", return_value="synthetic-key"))

    def generate(self):
        return self.call("ai.generate", noteId="legacy", revision=1, requestRevision=0, **TARGET)

    def rewrite(self, draft, block):
        self.adapter.generate.return_value = {
            "markdown": "제안된 문단", "model": TARGET["model"], "inputTokens": 1, "outputTokens": 2, "totalTokens": 3,
        }
        return self.call("ai.rewrite", id=draft["id"], blockId=block["id"], expectedRevision=draft["revision"],
                         instruction="문장을 짧게", **TARGET)

    def test_v5_migration_records_current_only_and_rolls_back_if_baseline_fails(self):
        draft_id = str(uuid4())
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            ai_service.initialize(self.db)
            drafts.initialize(self.db)
            attachments.initialize(self.db)
            snapshot_id = insert_legacy_snapshot(self.db, 0)
            self.db.execute("INSERT INTO drafts VALUES (?, 'legacy', ?, 'openai', 'sample', ?, 7, 10, 25)",
                            (draft_id, snapshot_id, MARKDOWN))
            drafts.initialize_blocks(self.db)
            self.db.execute("UPDATE draft_blocks SET locked = 1 WHERE draft_id = ? AND position = 1", (draft_id,))
            self.db.execute("PRAGMA user_version = 5")
        before = self.db.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone()
        blocks = draft_history.block_results(self.db.execute("""
            SELECT id, type, text, locked FROM draft_blocks WHERE draft_id = ? ORDER BY position
        """, (draft_id,)))
        initialize_history = draft_history.initialize

        def fail_after_baseline(database):
            initialize_history(database)
            raise sqlite3.OperationalError("synthetic migration failure")

        with patch.object(draft_history, "initialize", side_effect=fail_after_baseline):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (5,))
        self.assertIsNone(self.db.execute("SELECT 1 FROM sqlite_master WHERE name = 'draft_versions'").fetchone())

        summaries, version, earlier, current = self.call_engine(
            request("history", "drafts.versions", id=draft_id),
            request("version", "drafts.version", id=draft_id, revision=7),
            request("missing", "drafts.version", id=draft_id, revision=6),
            request("current", "drafts.get", id=draft_id),
        )
        summary = {"revision": 7, "createdAt": 25, "reason": "baseline", "sourceRevision": None}
        self.assertEqual(summaries, [summary])
        self.assertEqual(version, {**summary, "id": draft_id, "markdown": MARKDOWN, "blocks": blocks, "presetChange": None})
        self.assertEqual(earlier["code"], "NOT_FOUND")
        self.assertEqual(self.db.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone(), (*before, 1))
        self.assertEqual((current["generation"], current["blocks"]), (None, blocks))
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_edit_history_and_restore_preserve_data_and_pending_proposal_status(self):
        self.configure()
        draft_id = self.generate()["draftId"]
        first = self.call("drafts.get", id=draft_id)
        locked = self.call("drafts.lock", id=draft_id, expectedRevision=1, blockId=first["blocks"][1]["id"], locked=True)
        block_edit = self.call("drafts.saveBlock", id=draft_id, expectedRevision=2, blockId=locked["blocks"][1]["id"],
                               text="고정 후 직접 수정\r\n\r\n")
        edited = self.call("drafts.save", id=draft_id, expectedRevision=3,
                           markdown=block_edit["markdown"].replace("합성 제목", "직접 수정한 제목"))
        accepted_proposal = self.rewrite(edited, edited["blocks"][2])
        accepted = self.call("drafts.accept", id=draft_id, expectedRevision=4, proposalId=accepted_proposal["id"])
        rejected_proposal = self.rewrite(accepted, accepted["blocks"][2])
        self.call("drafts.reject", id=draft_id, proposalId=rejected_proposal["id"])
        pending = self.rewrite(accepted, accepted["blocks"][2])
        usage_before = self.call("ai.usage")
        proposals_before = self.db.execute("SELECT id, status FROM draft_proposals ORDER BY rowid").fetchall()
        self.assertEqual(proposals_before, [(accepted_proposal["id"], "accepted"), (rejected_proposal["id"], "rejected"),
                                           (pending["id"], "pending")])

        restored = self.call("drafts.restore", id=draft_id, revision=2, expectedRevision=5)
        self.assertEqual(restored, {**accepted, "revision": 6, "updatedAt": restored["updatedAt"],
                                    "markdown": locked["markdown"], "blocks": locked["blocks"], "proposals": [pending]})
        self.assertEqual(self.call("drafts.restore", id=draft_id, revision=6, expectedRevision=6), restored)
        self.assertEqual(self.call("drafts.accept", id=draft_id, expectedRevision=6, proposalId=pending["id"])["code"],
                         "CONFLICT")
        self.assertEqual(self.call("ai.usage"), usage_before)
        self.assertEqual(self.call("notes.get"), {"text": "합성 원문", "revision": 1})
        self.assertEqual(self.db.execute("SELECT id, status FROM draft_proposals ORDER BY rowid").fetchall(), proposals_before)

        entries, current, *versions = self.call_engine(
            request("history", "drafts.versions", id=draft_id), request("current", "drafts.get", id=draft_id),
            *(request(f"version-{version}", "drafts.version", id=draft_id, revision=version) for version in range(1, 7)),
        )
        self.assertEqual(current, restored)
        snapshots = [first, locked, block_edit, edited, accepted, restored]
        reasons = ["generate", "lock", "edit", "edit", "accept", "restore"]
        for index, (version, snapshot, reason) in enumerate(zip(versions, snapshots, reasons), 1):
            self.assertEqual(version, {
                "id": draft_id, "revision": index, "createdAt": snapshot["updatedAt"], "reason": reason,
                "sourceRevision": 2 if reason == "restore" else None, "markdown": snapshot["markdown"], "blocks": snapshot["blocks"],
                "presetChange": None,
            })
        self.assertEqual(entries, [{key: version[key] for key in draft_history.SUMMARY_KEYS} for version in reversed(versions)])

    def test_missing_invalid_and_stale_history_requests(self):
        self.configure()
        draft_id = self.generate()["draftId"]
        cases = (
            ("drafts.versions", {"id": "missing"}, "NOT_FOUND"),
            ("drafts.version", {"id": draft_id, "revision": 2**63}, "NOT_FOUND"),
            ("drafts.version", {"id": draft_id, "revision": 0}, "INVALID_PARAMS"),
            ("drafts.version", {"id": draft_id, "revision": True}, "INVALID_PARAMS"),
            ("drafts.version", {"id": draft_id, "revision": 1.0}, "INVALID_PARAMS"),
            ("drafts.restore", {"id": draft_id, "revision": 2, "expectedRevision": 1}, "NOT_FOUND"),
            ("drafts.restore", {"id": draft_id, "revision": 1, "expectedRevision": 2}, "CONFLICT"),
        )
        for method, params, code in cases:
            with self.subTest(method=method, params=params):
                self.assertEqual(self.call(method, **params)["code"], code)
        self.assertEqual(len(self.call("drafts.versions", id=draft_id)), 1)

    def test_racing_restores_append_one_version(self):
        self.configure()
        draft_id = self.generate()["draftId"]
        self.call("drafts.save", id=draft_id, expectedRevision=1, markdown="합성 편집")
        barrier = Barrier(2, timeout=5)

        def restore(request_id):
            barrier.wait()
            result, = self.call_engine(request(request_id, "drafts.restore", id=draft_id, revision=1, expectedRevision=2))
            return result

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(restore, ["first", "second"]))
        self.assertEqual([result["code"] for result in results if "code" in result], ["CONFLICT"])
        self.assertEqual([result["revision"] for result in results if "markdown" in result], [3])
        versions = self.call("drafts.versions", id=draft_id)
        self.assertEqual([version["reason"] for version in versions], ["restore", "edit", "generate"])

    def test_history_write_failure_rolls_back_generation_and_restore(self):
        self.configure()

        def reject_version_blocks():
            with self.db:
                self.db.execute("""CREATE TRIGGER fail_version_block AFTER INSERT ON draft_version_blocks
                    BEGIN SELECT RAISE(FAIL, 'synthetic history failure'); END""")

        reject_version_blocks()
        self.assertEqual(self.generate()["code"], "INTERNAL_ERROR")
        self.assertEqual(self.call("ai.usage"), [])
        self.assertEqual(self.call("drafts.list", noteId="legacy"), [])
        self.assertEqual(self.db.execute("SELECT count(*) FROM draft_versions").fetchone(), (0,))
        with self.db:
            self.db.execute("DROP TRIGGER fail_version_block")

        draft_id = self.generate()["draftId"]
        saved = self.call("drafts.save", id=draft_id, expectedRevision=1, markdown="합성 편집")
        reject_version_blocks()
        self.assertEqual(self.call("drafts.restore", id=draft_id, revision=1, expectedRevision=2)["code"], "INTERNAL_ERROR")
        self.assertEqual(self.call("drafts.get", id=draft_id), saved)
        self.assertEqual([version["revision"] for version in self.call("drafts.versions", id=draft_id)], [2, 1])
        self.assertEqual(self.call("ai.usage")[0]["requests"], 1)


if __name__ == "__main__":
    unittest.main()
