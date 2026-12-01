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
from unittest.mock import patch
from uuid import UUID

import main
from test_main import ENGINE, request


class LibraryTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.database = Path(directory) / "library.sqlite3"

    def run_engine(self, *requests):
        return subprocess.run(
            [sys.executable, str(ENGINE), "--db", str(self.database)],
            input="".join(json.dumps(value) + "\n" for value in requests).encode("utf-8"),
            capture_output=True,
            timeout=10,
        )

    def call_engine(self, *requests):
        process = self.run_engine(*requests)
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(process.stderr, b"")
        responses = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([response["id"] for response in responses], [value["id"] for value in requests])
        return [response.get("result", response.get("error")) for response in responses]

    def old_database(self, text, revision):
        with closing(sqlite3.connect(self.database)) as database, database:
            database.execute("""
                CREATE TABLE working_note (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    text TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 0)
                )
            """)
            database.execute("INSERT INTO working_note VALUES (1, ?, ?)", (text, revision))

    def test_v1_migration_preserves_current_revision_without_inventing_history(self):
        text = "\n 저장한 합성 메모 \n두 번째 줄"
        self.old_database(text, 3)
        note, versions, missing, v1_note, draft, writing = self.call_engine(
            request("read", "library.get", noteId="legacy"),
            request("versions", "library.versions", noteId="legacy"),
            request("missing", "library.version", noteId="legacy", revision=2),
            request("old", "notes.get"),
            request("draft", "drafts.preview", revision=3),
            request("writing", "requests.get", noteId="legacy"),
        )
        self.assertEqual(note, {"id": "legacy", "text": text, "revision": 3})
        self.assertEqual(versions, [{"revision": 3, "title": "저장한 합성 메모"}])
        self.assertEqual(missing["code"], "NOT_FOUND")
        self.assertEqual(v1_note, {"text": text, "revision": 3})
        self.assertEqual(draft, {"markdown": f"# 메모 미리보기\n\n{text}", "provider": "mock", "revision": 3})
        self.assertEqual(writing["revision"], 0)
        self.assertIsNone(writing["presetId"])
        with closing(sqlite3.connect(self.database)) as database:
            self.assertEqual(database.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
            self.assertEqual(database.execute("SELECT text, revision FROM working_note").fetchone(), (text, 3))
            self.assertEqual(database.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_legacy_reads_and_history_follow_a_v1_writer_after_upgrade(self):
        self.old_database("마이그레이션한 원문", 3)
        self.call_engine(request("migrate", "system.health"))
        with closing(sqlite3.connect(self.database)) as old_app, old_app:
            old_app.execute("""
                UPDATE working_note SET text = ?, revision = revision + 1 WHERE id = 1 AND revision = ?
            """, ("이전 앱에서 저장", 3))
        current, listed, stale, saved, history, historical = self.call_engine(
            request("read", "library.get", noteId="legacy"),
            request("list", "library.list"),
            request("conflict", "library.save", noteId="legacy", text="충돌하는 원문", expectedRevision=3),
            request("save-old", "notes.save", text="호환 API에서 저장", expectedRevision=4),
            request("history", "library.versions", noteId="legacy"),
            request("historical", "library.version", noteId="legacy", revision=3),
        )
        self.assertEqual(current, {"id": "legacy", "text": "이전 앱에서 저장", "revision": 4})
        self.assertEqual(listed, [{"id": "legacy", "title": "이전 앱에서 저장", "revision": 4}])
        self.assertEqual(stale["code"], "CONFLICT")
        self.assertEqual(saved, {"text": "호환 API에서 저장", "revision": 5})
        self.assertEqual(history, [
            {"revision": 5, "title": "호환 API에서 저장"},
            {"revision": 4, "title": "이전 앱에서 저장"},
            {"revision": 3, "title": "마이그레이션한 원문"},
        ])
        self.assertEqual(historical, {"id": "legacy", "text": "마이그레이션한 원문", "revision": 3})

    def test_independent_notes_and_read_only_history(self):
        first, second = self.call_engine(request("create-first", "library.create"), request("create-second", "library.create"))
        first_id, second_id = first["id"], second["id"]
        self.assertEqual(UUID(first_id).version, 4)
        self.assertEqual(UUID(second_id).version, 4)
        self.assertNotEqual(first_id, second_id)
        self.assertEqual(first, {"id": first_id, "text": "", "revision": 0})
        title = "𐐀" * 65
        text = f"\n\t \n  {title} \n원문 보존"
        saved, read, version, listed, versions, restored, reread = self.call_engine(
            request("save", "library.save", noteId=first_id, text=text, expectedRevision=0),
            request("other", "library.get", noteId=second_id),
            request("version", "library.version", noteId=first_id, revision=0),
            request("list", "library.list"),
            request("versions", "library.versions", noteId=first_id),
            request("restore", "library.save", noteId=first_id, text=first["text"], expectedRevision=1),
            request("reread", "library.version", noteId=first_id, revision=1),
        )
        self.assertEqual(saved, {"id": first_id, "text": text, "revision": 1})
        self.assertEqual(read, second)
        self.assertEqual(version, first)
        self.assertEqual(listed, [
            {"id": "legacy", "title": "새 메모", "revision": 0},
            {"id": first_id, "title": title[:60], "revision": 1},
            {"id": second_id, "title": "새 메모", "revision": 0},
        ])
        self.assertEqual(versions, [{"revision": 1, "title": title[:60]}, {"revision": 0, "title": "새 메모"}])
        self.assertEqual(restored, {"id": first_id, "text": "", "revision": 2})
        self.assertEqual(reread, saved)

    def test_invalid_parameters_and_unknown_ids_do_not_write_history(self):
        examples = [
            (request("method", "library.unknown"), "METHOD_NOT_FOUND"),
            (request("unknown-id", "library.get", noteId="한" * 64), "NOT_FOUND"),
            (request("long-id", "library.get", noteId="한" * 65), "INVALID_PARAMS"),
            (request("empty-id", "library.get", noteId=""), "INVALID_PARAMS"),
            (request("surrogate", "library.get", noteId="\ud800"), "INVALID_PARAMS"),
            (request("create-extra", "library.create", noteId="legacy"), "INVALID_PARAMS"),
            (request("old-extra", "notes.get", noteId="legacy"), "INVALID_PARAMS"),
            (request("bool", "library.save", noteId="legacy", expectedRevision=True, text="합성 원문"), "INVALID_PARAMS"),
            (request("version", "library.version", noteId="legacy", revision=2**63), "NOT_FOUND"),
            (request("large", "library.save", noteId="legacy", expectedRevision=0, text="한" * 100_001), "INVALID_PARAMS"),
            (request("missing", "library.save", noteId="missing", expectedRevision=0, text="합성 원문"), "NOT_FOUND"),
        ]
        *failures, versions = self.call_engine(
            *(value for value, _ in examples), request("versions", "library.versions", noteId="legacy"),
        )
        self.assertEqual([failure["code"] for failure in failures], [code for _, code in examples])
        self.assertEqual(versions, [{"revision": 0, "title": "새 메모"}])

    def test_library_preview_creates_an_idempotent_snapshot_for_the_current_request(self):
        draft_text = "미리보기 합성 원문"
        empty, _, stale, old_preview = self.call_engine(
            request("empty", "library.preview", noteId="legacy", revision=0),
            request("save", "notes.save", text=draft_text, expectedRevision=0),
            request("stale", "library.preview", noteId="legacy", revision=0),
            request("old", "drafts.preview", revision=1),
        )
        self.assertEqual(empty["code"], "EMPTY_NOTE")
        self.assertEqual(stale["code"], "CONFLICT")
        with closing(sqlite3.connect(self.database)) as database:
            self.assertEqual(database.execute("SELECT count(*) FROM writing_request_snapshots").fetchone(), (0,))

        preview, repeated, _, updated = self.call_engine(
            request("new", "library.preview", noteId="legacy", revision=1),
            request("repeat", "library.preview", noteId="legacy", revision=1),
            request(
                "request", "requests.save", noteId="legacy", expectedRevision=0,
                mustInclude="포함할 합성 조건", exclude="", instructions="", presetId=None, presetVersion=None,
            ),
            request("updated", "library.preview", noteId="legacy", revision=1),
        )
        self.assertEqual(preview, old_preview)
        self.assertEqual(repeated, preview)
        self.assertEqual(updated, preview)
        with closing(sqlite3.connect(self.database)) as database:
            snapshots = database.execute("""
                SELECT note_id, note_revision, request_revision
                FROM writing_request_snapshots ORDER BY request_revision
            """).fetchall()
        self.assertEqual(snapshots, [("legacy", 1, 0), ("legacy", 1, 1)])

    def test_initialization_and_note_creation_roll_back_if_request_init_fails(self):
        self.old_database("보존할 합성 원문", 7)
        with closing(sqlite3.connect(self.database)) as database:
            with patch.object(main.writing, "init_request", side_effect=sqlite3.OperationalError("synthetic failure")):
                with self.assertRaises(sqlite3.OperationalError):
                    main.initialize_database(database)
            self.assertEqual(database.execute("PRAGMA user_version").fetchone(), (0,))
            self.assertEqual(database.execute("SELECT name FROM sqlite_master").fetchall(), [("working_note",)])
            self.assertEqual(database.execute("SELECT text, revision FROM working_note").fetchone(), ("보존할 합성 원문", 7))

            main.initialize_database(database)
            with patch.object(main.writing, "init_request", side_effect=sqlite3.OperationalError("synthetic failure")):
                reply = main.handle_line(database, b'{"id":"fail","method":"library.create","params":{}}')
            self.assertEqual(reply["error"]["code"], "INTERNAL_ERROR")
            self.assertEqual(database.execute("SELECT id FROM library_notes").fetchall(), [("legacy",)])
            self.assertEqual(database.execute("SELECT note_id FROM library_note_versions").fetchall(), [("legacy",)])
        note, = self.call_engine(request("restart", "library.get", noteId="legacy"))
        self.assertEqual(note, {"id": "legacy", "text": "보존할 합성 원문", "revision": 7})

    def test_future_database_is_rejected_without_changes(self):
        self.old_database("미래 버전 합성 원문", 2)
        with closing(sqlite3.connect(self.database)) as database, database:
            database.execute(f"PRAGMA user_version = {main.SCHEMA_VERSION + 1}")
        previous = self.database.read_bytes()

        process = self.run_engine(request("health", "system.health"))
        self.assertEqual(process.returncode, 1)
        self.assertEqual(process.stdout, b"")
        self.assertNotIn(str(self.database).encode(), process.stderr)
        self.assertEqual(self.database.read_bytes(), previous)

    def test_concurrent_start_migrates_once_and_allows_both_creates(self):
        self.old_database("첫 번째 리비전", 4)
        ready = Barrier(2, timeout=5)

        def create(request_id):
            ready.wait()
            return self.call_engine(request(request_id, "library.create"))[0]

        with ThreadPoolExecutor(max_workers=2) as executor:
            first, second = executor.map(create, ["first", "second"])
        listed, versions = self.call_engine(
            request("list", "library.list"), request("versions", "library.versions", noteId="legacy"),
        )
        self.assertEqual(len(listed), 3)
        self.assertEqual({note["id"] for note in listed}, {"legacy", first["id"], second["id"]})
        self.assertEqual(versions, [{"revision": 4, "title": "첫 번째 리비전"}])


if __name__ == "__main__":
    unittest.main()
