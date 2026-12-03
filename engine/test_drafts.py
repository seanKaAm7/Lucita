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

import ai_service
import drafts
import library
import main
import writing
from test_main import ENGINE, request


GENERATED_MARKDOWN = "# 합성 초안\n\n합성 본문입니다.\n"
GENERATION_PARAMS = {"noteId": "legacy", "revision": 1, "requestRevision": 0, "provider": "openai", "model": "sample"}


class DraftTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "notes.sqlite"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))

    def call(self, method, **params):
        frame = json.dumps(request("test", method, **params)).encode()
        response = main.handle_line(self.db, frame)
        return response["result"] if "result" in response else response["error"]

    def call_engine(self, *requests):
        process = subprocess.run(
            [sys.executable, str(ENGINE), "--db", str(self.path)],
            input="".join(json.dumps(value) + "\n" for value in requests).encode(),
            capture_output=True,
            timeout=10,
            check=True,
        )
        self.assertEqual(process.stderr, b"")
        responses = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([message["id"] for message in responses], [value["id"] for value in requests])
        return [response.get("result", response.get("error")) for response in responses]

    def initialize_for_generation(self):
        main.initialize_database(self.db)
        self.call("notes.save", text="합성 원문", expectedRevision=0)
        self.call("ai.select", provider="openai", model="sample")
        adapter = Mock(label="모의 제공자")
        adapter.generate.return_value = {
            "model": "sample", "markdown": GENERATED_MARKDOWN, "inputTokens": 3, "outputTokens": 4, "totalTokens": 7,
        }
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, {"openai": adapter}))
        self.enterContext(patch.object(ai_service.keychain, "get_key", return_value="synthetic-test-key"))
        return adapter

    def test_migrate_v2_with_existing_selection_usage_snapshot_and_original(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            ai_service.initialize(self.db)
            self.db.execute("UPDATE working_note SET text='기존 합성 원문', revision=1 WHERE id=1")
            snapshot_id = writing.snapshot_request(self.db, "legacy", 1, 0)["snapshotId"]
            self.db.execute("INSERT INTO ai_selection VALUES (1, 'gemini', 'sample')")
            self.db.execute("INSERT INTO ai_usage VALUES (1, 'gemini', 'sample', 3, 4, 7, ?, 123)", (snapshot_id,))
            self.db.execute("PRAGMA user_version = 2")

        notes, usage, drafts_list, snapshot = self.call_engine(
            request("notes", "notes.get"), request("usage", "ai.usage"), request("drafts", "drafts.list", noteId="legacy"),
            request("snapshot", "requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=0),
        )
        self.assertEqual(notes, {"text": "기존 합성 원문", "revision": 1})
        self.assertEqual(usage, [{
            "provider": "gemini", "model": "sample", "requests": 1, "inputTokens": 3, "outputTokens": 4,
            "totalTokens": 7, "missingUsage": 0,
        }])
        self.assertEqual(drafts_list, [])
        self.assertEqual(snapshot["snapshotId"], snapshot_id)
        self.assertEqual(ai_service.selected(self.db), {"provider": "gemini", "model": "sample"})
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_generate_saves_distinct_drafts_and_preserves_note_and_snapshot(self):
        self.initialize_for_generation()
        with patch.object(drafts, "now_seconds", side_effect=[100, 100, 101]):
            first = self.call("ai.generate", **GENERATION_PARAMS)
            second = self.call("ai.generate", **GENERATION_PARAMS)
            self.assertEqual(first, {
                "provider": "openai", "model": "sample", "markdown": GENERATED_MARKDOWN,
                "draftId": first["draftId"], "noteId": "legacy", "revision": 1,
            })
            self.assertNotEqual(first["draftId"], second["draftId"])
            before = self.call("drafts.list", noteId="legacy")
            self.assertEqual([draft["id"] for draft in before], [second["draftId"], first["draftId"]])
            self.assertEqual(set(before[0]), {"id", "noteId", "provider", "model", "revision", "createdAt", "updatedAt"})
            original = self.call("drafts.get", id=first["draftId"])
            self.assertEqual(original["snapshotId"], self.call("drafts.get", id=second["draftId"])["snapshotId"])
            snapshot_before = self.call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=0)
            edited = self.call("drafts.save", id=first["draftId"], expectedRevision=1, markdown="수정한 합성 본문")

        self.assertEqual(edited, {**original, "markdown": "수정한 합성 본문", "revision": 2, "updatedAt": 101,
                                  "blocks": [{"id": edited["blocks"][0]["id"], "type": "paragraph",
                                              "text": "수정한 합성 본문", "locked": False}]})
        recovered, listed, note, snapshot_after = self.call_engine(
            request("draft", "drafts.get", id=first["draftId"]), request("list", "drafts.list", noteId="legacy"),
            request("note", "notes.get"), request("snapshot", "requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=0),
        )
        self.assertEqual(recovered, edited)
        self.assertEqual([draft["id"] for draft in listed], [first["draftId"], second["draftId"]])
        self.assertEqual(note, {"text": "합성 원문", "revision": 1})
        self.assertEqual(snapshot_after, snapshot_before)
        self.assertEqual(self.call("ai.usage")[0]["requests"], 2)

    def test_revision_conflicts_and_unicode_boundaries(self):
        self.initialize_for_generation()
        draft_id = self.call("ai.generate", **GENERATION_PARAMS)["draftId"]
        for bad in (True, 1.0, "1", 0, -1):
            with self.subTest(revision=bad):
                result = self.call("drafts.save", id=draft_id, expectedRevision=bad, markdown="합성 편집")
                self.assertEqual(result["code"], "INVALID_PARAMS")
        for bad in (None, 32, "\ud800", "𐐀" * 200_001):
            result = self.call("drafts.save", id=draft_id, expectedRevision=1, markdown=bad)
            self.assertEqual(result["code"], "INVALID_PARAMS")
        self.assertEqual(self.call("drafts.save", id=draft_id, expectedRevision=2**63, markdown="합성 편집")["code"], "CONFLICT")
        at_limit = "𐐀" * 200_000
        self.assertEqual(self.call("drafts.save", id=draft_id, expectedRevision=1, markdown=at_limit)["markdown"], at_limit)
        self.assertEqual(self.call("drafts.save", id=draft_id, expectedRevision=1, markdown="충돌하는 값")["code"], "CONFLICT")
        self.assertEqual(self.call("drafts.get", id=draft_id)["markdown"], at_limit)
        empty = self.call("drafts.save", id=draft_id, expectedRevision=2, markdown="")
        self.assertEqual((empty["revision"], empty["markdown"]), (3, ""))
        self.assertEqual(self.call("drafts.list", noteId="missing")["code"], "NOT_FOUND")
        self.assertEqual(self.call("drafts.get", id="missing")["code"], "NOT_FOUND")
        self.assertEqual(self.call("drafts.get", id="")["code"], "INVALID_PARAMS")

    def test_concurrent_writers_only_commit_one_edit(self):
        self.initialize_for_generation()
        draft_id = self.call("ai.generate", **GENERATION_PARAMS)["draftId"]
        ready = Barrier(2, timeout=5)

        def save(markdown):
            ready.wait()
            saved, = self.call_engine(request(markdown, "drafts.save", id=draft_id, expectedRevision=1, markdown=markdown))
            return saved

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(save, ["첫 편집", "둘째 편집"]))
        self.assertEqual([result["code"] for result in results if "code" in result], ["CONFLICT"])
        self.assertEqual([result for result in results if "revision" in result], [self.call("drafts.get", id=draft_id)])
        self.assertEqual(self.call("drafts.get", id=draft_id)["revision"], 2)

    def test_usage_and_draft_writes_roll_back_as_one(self):
        self.initialize_for_generation()
        with self.db:
            self.db.execute("""
                CREATE TRIGGER reject_usage AFTER INSERT ON ai_usage
                BEGIN SELECT RAISE(FAIL, 'synthetic failure'); END
            """)
        self.assertEqual(self.call("ai.generate", **GENERATION_PARAMS)["code"], "INTERNAL_ERROR")
        self.assertEqual(self.call("ai.usage"), [])
        self.assertEqual(self.call("drafts.list", noteId="legacy"), [])

        with self.db:
            self.db.execute("DROP TRIGGER reject_usage")
        generated = self.call("ai.generate", **GENERATION_PARAMS)
        self.assertEqual(self.call("drafts.get", id=generated["draftId"])["markdown"], GENERATED_MARKDOWN)
        self.assertEqual(self.call("ai.usage")[0]["requests"], 1)

    def test_invalid_generated_markdown_never_records_a_draft_or_usage(self):
        adapter = self.initialize_for_generation()
        for bad in ("𐐀" * 200_001, "\ud800", "\n ", None):
            adapter.generate.return_value["markdown"] = bad
            self.assertEqual(self.call("ai.generate", **GENERATION_PARAMS)["code"], "AI_INVALID_RESPONSE")
        self.assertEqual(self.call("ai.usage"), [])
        self.assertEqual(self.call("drafts.list", noteId="legacy"), [])


if __name__ == "__main__":
    unittest.main()
