import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import ai_service
import attachments
import draft_history
import drafts
import library
import main
import writing
from errors import RequestError
from test_main import insert_legacy_snapshot


DEFAULT = {"version": 0, "rules": "", "examples": []}


class StyleProfileTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "style.sqlite"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))

    def call(self, method, **params):
        return main.invoke(self.db, "style." + method, params)

    def test_save_restore_and_restart(self):
        main.initialize_database(self.db)
        self.assertEqual(self.call("get"), DEFAULT)
        profile = self.call("save", expectedVersion=0, rules="짧게 시작한다.\r\n예시를 덧붙인다.",
                            examples=[" 작은 예시\r\n"])
        self.assertEqual(profile["version"], 1)
        self.assertEqual(self.call("save", expectedVersion=1, rules="", examples=[]), {**DEFAULT, "version": 2})
        previous = self.call("get", version=1)
        self.assertEqual(previous, profile)
        restored = self.call("save", expectedVersion=2, rules=previous["rules"], examples=previous["examples"])
        self.assertEqual(restored, {**profile, "version": 3})
        self.assertEqual(self.call("get", version=0), DEFAULT)
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "style.versions", {}), [3, 2, 1, 0])
            self.assertEqual(main.invoke(reopened, "style.get", {}), restored)

    def test_stale_and_invalid_updates_leave_history_intact(self):
        main.initialize_database(self.db)
        saved = self.call("save", expectedVersion=0, rules="가" * 8000, examples=["나" * 2000] * 5)
        changes = (
            {"expectedVersion": True}, {"rules": "가" * 8001}, {"rules": "\ud800"},
            {"examples": "예시"}, {"examples": ["예시"] * 6}, {"examples": ["가" * 2001]},
            {"examples": [" \t"]}, {"examples": [1]}, {"unexpected": True},
        )
        for change in changes:
            with self.subTest(field=next(iter(change))):
                params = {"expectedVersion": 1, "rules": "", "examples": [], **change}
                with self.assertRaises(RequestError) as error:
                    self.call("save", **params)
                self.assertEqual(error.exception.code, "INVALID_PARAMS")
        with self.assertRaises(RequestError) as stale:
            self.call("save", expectedVersion=0, rules="", examples=[])
        self.assertEqual(stale.exception.code, "CONFLICT")
        self.assertEqual(self.call("get"), saved)
        self.assertEqual(self.call("versions"), [1, 0])

    def test_v6_migration_preserves_draft_history_and_usage_references(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            ai_service.initialize(self.db)
            drafts.initialize(self.db)
            attachments.initialize(self.db)
            drafts.initialize_blocks(self.db)
            draft_history.initialize(self.db)
            self.db.execute("UPDATE working_note SET text = '기존 합성 원문', revision = 1 WHERE id = 1")
            snapshot_id = insert_legacy_snapshot(self.db, 1)
            draft_id = drafts.create(self.db, "legacy", snapshot_id, "openai", "sample", "# 합성 초안\n")
            self.db.execute("INSERT INTO ai_usage VALUES (1, 'openai', 'sample', 1, 2, 3, ?, 100)", (snapshot_id,))
            self.db.execute("PRAGMA user_version = 6")
        prior = self.db.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone()
        prior_history = draft_history.list_versions(self.db, draft_id)
        prior_usage = ai_service.usage(self.db)
        migrate = writing.initialize_style_snapshots

        def fail_after_snapshot_rebuild(database):
            migrate(database)
            raise sqlite3.OperationalError("synthetic migration failure")

        with patch.object(writing, "initialize_style_snapshots", side_effect=fail_after_snapshot_rebuild):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (6,))
        self.assertEqual(self.db.execute("PRAGMA foreign_keys").fetchone(), (1,))
        self.assertIsNone(self.db.execute("SELECT 1 FROM sqlite_schema WHERE name = 'writing_style_versions'").fetchone())

        main.initialize_database(self.db)
        self.assertEqual(self.call("get"), DEFAULT)
        self.assertEqual(self.db.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone(), (*prior, 1))
        self.assertIsNone(drafts.get_draft(self.db, draft_id)["generation"])
        self.assertEqual(draft_history.list_versions(self.db, draft_id), prior_history)
        self.assertEqual(ai_service.usage(self.db), prior_usage)
        self.assertEqual(library.get_note(self.db, "legacy")["text"], "기존 합성 원문")
        self.assertEqual(self.db.execute("SELECT snapshot_id, style_version FROM writing_request_snapshots").fetchall(),
                         [(snapshot_id, 0)])
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
