import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

import draft_autosave
import drafts
import main
from errors import RequestError


MARKDOWN = "# 한글 합성 제목\r\n\r\n가운데 문단\r\n\r\n끝 문단"


class DraftAutosaveTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "autosave.sqlite3"
        self.database = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.database)

    def call(self, method, **params):
        return main.invoke(self.database, method, params)

    def assert_error(self, code, method, **params):
        with self.assertRaises(RequestError) as error:
            self.call(method, **params)
        self.assertEqual(error.exception.code, code)

    def seed(self):
        snapshot = self.call("requests.snapshot", noteId="legacy", noteRevision=0, requestRevision=0)
        with self.database:
            identifier = drafts.create(self.database, "legacy", snapshot["snapshotId"], "openai", "fixture", MARKDOWN)
        return self.call("drafts.get", id=identifier)

    def save_copy(self, draft, markdown, version=0, block_id=None):
        return self.call("drafts.autosave", id=draft["id"], expectedRevision=draft["revision"],
                         expectedAutosaveVersion=version, markdown=markdown, blockId=block_id)

    def test_reopen_preserves_blank_copy_and_unchanged_draft_history(self):
        draft = self.seed()
        identifier = draft["id"]
        history = self.call("drafts.versions", id=identifier)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), {"version": 0, "copy": None})
        original_list, = self.call("drafts.list", noteId="legacy")
        with patch.object(draft_autosave, "time", return_value=123.4):
            blank = self.save_copy(draft, "")
        self.assertEqual(blank, {"version": 1, "copy": {
            "baseRevision": 1, "markdown": "", "blockId": None, "savedAt": 123,
        }})
        self.assertEqual(self.call("drafts.list", noteId="legacy"), [{**original_list, "hasAutosave": True}])
        self.assertEqual(self.call("drafts.get", id=identifier), draft)
        self.assertEqual(self.call("drafts.versions", id=identifier), history)
        self.assertEqual(self.call("ai.usage"), [])
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "drafts.getAutosave", {"id": identifier}), blank)
            self.assertEqual(main.invoke(reopened, "drafts.get", {"id": identifier}), draft)
        cleared = self.save_copy(draft, MARKDOWN, version=1)
        self.assertEqual(cleared, {"version": 2, "copy": None})
        self.assertEqual(self.call("drafts.list", noteId="legacy"), [original_list])

    def test_rejects_neighbor_changes_and_allows_unfinished_markdown_in_locked_block(self):
        draft = self.seed()
        identifier = draft["id"]
        block_id = draft["blocks"][1]["id"]
        draft = self.call("drafts.lock", id=identifier, blockId=block_id, locked=True, expectedRevision=1)
        unfinished = MARKDOWN.replace("가운데 문단", "```미완성")
        state = self.save_copy(draft, unfinished, block_id=block_id)
        self.assertEqual(state["copy"]["blockId"], block_id)
        self.assertEqual(state["copy"]["markdown"], unfinished)
        params = {"id": identifier, "expectedRevision": 2, "expectedAutosaveVersion": 1, "blockId": block_id}
        for text in (unfinished.replace("끝 문단", "변경"), unfinished.replace("\r\n", "\n"), ""):
            self.assert_error("INVALID_PARAMS", "drafts.autosave", **params, markdown=text)
        self.assert_error("NOT_FOUND", "drafts.autosave", **{**params, "blockId": "다른 블록"}, markdown=unfinished)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), state)
        self.assertEqual(self.call("drafts.get", id=identifier), draft)

    def test_stale_requests_and_legacy_save_leave_copy_intact(self):
        draft = self.seed()
        identifier = draft["id"]
        result = self.save_copy(draft, "충돌한 편집")
        updated = self.call("drafts.save", id=identifier, expectedRevision=1, markdown="다른 창에서 저장")
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), result)
        stale = {"id": identifier, "expectedRevision": 1, "expectedAutosaveVersion": 1, "blockId": None, "markdown": "늦은 본문"}
        self.assert_error("CONFLICT", "drafts.autosave", **stale)
        self.assert_error("CONFLICT", "drafts.save", id=identifier, expectedRevision=2, expectedAutosaveVersion=0, markdown="늦은 본문")
        self.assert_error("CONFLICT", "drafts.clearAutosave", id=identifier, expectedAutosaveVersion=0)
        self.assertEqual(self.call("drafts.get", id=identifier), updated)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), result)
        self.assertEqual(self.call("drafts.clearAutosave", id=identifier, expectedAutosaveVersion=1),
                         {"version": 2, "copy": None})
        self.assert_error("CONFLICT", "drafts.autosave", **{**stale, "expectedRevision": 2})
        self.assertEqual(self.save_copy(updated, "현재 창의 편집", version=2)["version"], 3)

    def test_save_and_save_block_explicitly_clear_copy_in_same_transaction(self):
        draft = self.seed()
        identifier = draft["id"]
        self.save_copy(draft, "이전 복구본")
        first = self.call("drafts.save", id=identifier, expectedRevision=1, expectedAutosaveVersion=1, markdown=MARKDOWN)
        self.assertEqual(first["revision"], 2)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), {"version": 2, "copy": None})
        block = first["blocks"][1]
        text = "바꾼 가운데 문단\r\n\r\n"
        full_text = MARKDOWN.replace(block["text"], text)
        self.save_copy(first, full_text, version=2, block_id=block["id"])
        with self.database:
            self.database.execute("""CREATE TRIGGER fail_autosave_clear AFTER UPDATE ON draft_autosaves
                BEGIN SELECT RAISE(FAIL, 'fixture failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.call("drafts.saveBlock", id=identifier, blockId=block["id"], expectedRevision=2,
                      expectedAutosaveVersion=3, text=text)
        self.assertEqual(self.call("drafts.get", id=identifier), first)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier)["copy"]["markdown"], full_text)
        self.assertEqual(len(self.call("drafts.versions", id=identifier)), 2)
        with self.database:
            self.database.execute("DROP TRIGGER fail_autosave_clear")
        second = self.call("drafts.saveBlock", id=identifier, blockId=block["id"], expectedRevision=2,
                           expectedAutosaveVersion=3, text=text)
        self.assertEqual((second["revision"], second["markdown"], second["blocks"][1]["id"]), (3, full_text, block["id"]))
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), {"version": 4, "copy": None})
        self.assertEqual(self.database.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_competing_connections_use_the_same_compare_and_swap_version(self):
        draft = self.seed()
        identifier = draft["id"]
        ready = Barrier(2)

        def write(text):
            with closing(sqlite3.connect(self.path)) as connection:
                connection.execute("PRAGMA foreign_keys = ON")
                ready.wait(timeout=5)
                try:
                    return main.invoke(connection, "drafts.autosave", {
                        "id": identifier, "expectedRevision": 1, "expectedAutosaveVersion": 0,
                        "markdown": text, "blockId": None,
                    })
                except RequestError as error:
                    return error.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(write, ("첫 번째 창", "두 번째 창")))
        self.assertIn("CONFLICT", results)
        winner, = (result for result in results if isinstance(result, dict))
        self.assertEqual(winner["version"], 1)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), winner)
        self.assertEqual(self.call("drafts.get", id=identifier), draft)

    def test_invalid_and_out_of_range_values_are_rejected(self):
        draft = self.seed()
        identifier = draft["id"]
        valid = {"id": identifier, "expectedRevision": 1, "expectedAutosaveVersion": 0, "blockId": None, "markdown": "합성 편집"}
        for version in (-1, True, 0.0, None, draft_autosave.MAX_SAFE_INTEGER + 1):
            self.assert_error("INVALID_PARAMS", "drafts.autosave", **{**valid, "expectedAutosaveVersion": version})
        for markdown in ("길" * (drafts.MAX_MARKDOWN_LENGTH + 1), "\ud800"):
            self.assert_error("INVALID_PARAMS", "drafts.autosave", **{**valid, "markdown": markdown})
        self.assert_error("INVALID_PARAMS", "drafts.save", id=identifier, expectedRevision=1,
                          expectedAutosaveVersion=None, markdown="합성 편집")
        self.assert_error("INVALID_PARAMS", "drafts.autosave", **{key: value for key, value in valid.items() if key != "blockId"})
        self.assert_error("NOT_FOUND", "drafts.getAutosave", id="없는 초안")
        self.assert_error("NOT_FOUND", "drafts.clearAutosave", id="없는 초안", expectedAutosaveVersion=0)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), {"version": 0, "copy": None})
        self.save_copy(draft, "합성 편집")
        with self.database:
            self.database.execute("UPDATE draft_autosaves SET version = ?", (draft_autosave.MAX_SAFE_INTEGER,))
        self.assert_error("CONFLICT", "drafts.clearAutosave", id=identifier,
                          expectedAutosaveVersion=draft_autosave.MAX_SAFE_INTEGER)

    def test_upgrade_v12_preserves_draft_and_preset_history_with_atomic_rollback(self):
        draft = self.seed()
        identifier = draft["id"]
        old_history = self.call("drafts.versions", id=identifier)
        with self.database:
            self.database.execute("DROP TABLE draft_autosaves")
            self.database.execute("DROP TABLE draft_experience_reviews")
            self.database.execute("PRAGMA user_version = 12")
        initialize = draft_autosave.initialize

        def fail_after_create(database):
            initialize(database)
            raise sqlite3.OperationalError("fixture migration error")

        with patch.object(draft_autosave, "initialize", side_effect=fail_after_create):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.database)
        self.assertEqual(self.database.execute("PRAGMA user_version").fetchone(), (12,))
        self.assertIsNone(self.database.execute("SELECT name FROM sqlite_master WHERE name = 'draft_autosaves'").fetchone())
        main.initialize_database(self.database)
        self.assertEqual(self.database.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), {"version": 0, "copy": None})
        self.assertEqual(self.call("drafts.get", id=identifier), draft)
        self.assertEqual(self.call("drafts.versions", id=identifier), old_history)
        self.assertEqual(self.database.execute("PRAGMA foreign_key_check").fetchall(), [])


if __name__ == "__main__":
    unittest.main()
