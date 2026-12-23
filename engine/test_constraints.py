import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

import constraints
import drafts
import main
import writing
from errors import RequestError


FIXTURE = Path(__file__).parent.parent / "contracts" / "fixtures" / "writing-constraints.json"


def item(identifier, kind, text, range_=None):
    return {"id": identifier, "kind": kind, "text": text, "range": range_}


def constraint_result(draft, identifier):
    return next(result for result in draft["constraintResults"] if result["id"] == identifier)


class ConstraintTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "constraints.sqlite3"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.db)

    def call(self, method, **params):
        return main.invoke(self.db, method, params)

    def request_params(self, **changes):
        return {
            "noteId": "legacy", "expectedRevision": 0, "mustInclude": "", "exclude": "",
            "instructions": "", "presetId": None, "presetVersion": None, **changes,
        }

    def assert_error(self, code, method, **params):
        with self.assertRaises(RequestError) as error:
            self.call(method, **params)
        self.assertEqual(error.exception.code, code)

    def create_draft(self, markdown, generation=None, note_revision=0):
        request = self.call("requests.get", noteId="legacy")
        snapshot = self.call(
            "requests.snapshot", noteId="legacy", noteRevision=note_revision, requestRevision=request["revision"],
        )
        with self.db:
            draft_id = drafts.create(
                self.db, "legacy", snapshot["snapshotId"], "openai", "fixture", markdown, generation=generation,
            )
        return self.call("drafts.get", id=draft_id)

    def review_params(self, draft, identifier, action, block_id=None):
        return {
            "id": draft["id"], "expectedRevision": draft["revision"], "constraintId": identifier,
            "expectedReviewRevision": constraint_result(draft, identifier)["reviewRevision"],
            "action": action, "blockId": block_id,
        }

    def review(self, draft, identifier, action, block_id=None):
        return self.call("drafts.reviewConstraint", **self.review_params(draft, identifier, action, block_id))

    def test_request_versions_preserve_exact_ranges_and_omitted_settings(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        original = fixture["text"].replace("\n", "\r\n")
        self.call("notes.save", text=original, expectedRevision=0)
        first = self.call("requests.save", **self.request_params(
            constraints=fixture["constraints"], articleType="TIL",
        ))
        self.assertEqual(first["constraints"], fixture["constraints"])
        selected = next(entry for entry in first["constraints"] if entry["id"] == "literal")
        digest, = self.db.execute(
            "SELECT source_hash FROM writing_constraints WHERE id = ? AND request_revision = 1", (selected["id"],)
        ).fetchone()
        self.assertEqual(digest, sha256(selected["text"].encode()).hexdigest())

        second = self.call("requests.save", **self.request_params(expectedRevision=1, instructions="합성 추가 설명"))
        self.assertEqual(second["constraints"], first["constraints"])
        self.assertEqual(second["articleType"], "TIL")
        old = self.call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=2)
        self.call("requests.save", **self.request_params(expectedRevision=2, constraints=[]))
        self.assertEqual(self.call("requests.get", noteId="legacy")["constraints"], [])
        self.assertEqual(self.call("notes.get")["text"], original)
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "requests.snapshot", {
                "noteId": "legacy", "noteRevision": 1, "requestRevision": 2,
            }), old)
            self.assertEqual(old["constraints"], first["constraints"])

    def test_changed_range_and_overlapping_conditions_leave_request_unmodified(self):
        self.call("notes.save", text="공개 내용 / 비공개 문장", expectedRevision=0)
        public = item("public", constraints.VERBATIM, "공개 내용", {"start": 0, "end": 5})
        saved = self.call("requests.save", **self.request_params(constraints=[public]))
        self.assert_error(
            "CONSTRAINT_CONFLICT", "requests.save", **self.request_params(
                expectedRevision=1, constraints=[public, item("excluded", constraints.EXCLUDE, "내용 / 비공개")],
            )
        )
        self.assert_error(
            "CONSTRAINT_CONFLICT", "requests.save", **self.request_params(
                expectedRevision=1,
                constraints=[public, item("excluded", constraints.EXCLUDE, "공개 내용 /")],
            )
        )
        self.call("notes.save", text="다른 내용 / 비공개 문장", expectedRevision=1)
        self.assert_error("CONSTRAINT_STALE", "requests.save", **self.request_params(expectedRevision=1))
        with self.assertRaises(RequestError) as stale:
            constraints.validate_request(saved, self.call("notes.get")["text"])
        self.assertEqual(stale.exception.code, "CONSTRAINT_STALE")
        self.assertEqual(self.call("requests.get", noteId="legacy"), saved)
        repaired = self.call("requests.save", **self.request_params(expectedRevision=1, constraints=[]))
        self.assertEqual(repaired["constraints"], [])

    def test_rejects_bad_constraint_shape_without_saving(self):
        valid = item("required", constraints.VERBATIM, "허용된 합성 문장")
        invalid_values = [
            None, {}, [valid, valid], [{**valid, "id": "legacy-include"}],
            [{**valid, "kind": "weak_include"}], [{**valid, "text": "　 \t"}],
            [{**valid, "text": "\ud800"}], [{**valid, "text": "글" * 8_001}],
            [{**valid, "range": {"start": True, "end": 2}}],
            [{**valid, "range": {"start": 2, "end": 2}}],
            [{**valid, "range": {"start": 0, "end": 100_001}}],
            [{**valid, "id": str(number)} for number in range(33)],
        ]
        for invalid in invalid_values:
            with self.subTest(value=repr(invalid)[:120]):
                self.assert_error("INVALID_PARAMS", "requests.save", **self.request_params(constraints=invalid))
        self.assertEqual(self.call("requests.get", noteId="legacy")["revision"], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM writing_constraints").fetchone(), (0,))

    def test_generation_metadata_and_multiple_blocks_affect_review(self):
        items = [
            item("meaning", constraints.MEANING, "설명한 절차"),
            item("literal", constraints.VERBATIM, "# 합성 제목\n\n설명한 절차"),
            item("missing", constraints.VERBATIM, "없는 필수 문장"),
            item("body", constraints.EXCLUDE, "검수할\n\n정보"),
            item("title", constraints.EXCLUDE, "제목 속 제외"),
            item("tag", constraints.EXCLUDE, "태그 속 제외"),
            item("claim", constraints.EXCLUDE, "주장 속 제외"),
            item("quote", constraints.EXCLUDE, "인용 속 제외"),
            item("absent", constraints.EXCLUDE, "없어야 할 정보"),
        ]
        self.call("requests.save", **self.request_params(constraints=items, mustInclude="직접 작성한 핵심", exclude="자연어 제외"))
        markdown = "# 합성 제목\n\n설명한 절차\n\n검수할\r\n\r\n정보"
        generation = {
            "title": "제목 속 제외", "tags": ["태그 속 제외"],
            "claims": [{"text": "주장 속 제외", "quote": "인용 속 제외"}],
        }
        draft = self.create_draft(markdown, generation)
        headings = [block["id"] for block in draft["blocks"]]
        expected = {
            "meaning": ("needs_confirmation", headings[1:2]),
            "literal": ("fulfilled", headings[:2]), "missing": ("missing", []),
            "body": ("conflict", headings[2:4]), "title": ("conflict", []),
            "tag": ("conflict", []), "claim": ("conflict", []), "quote": ("conflict", []),
            "absent": ("fulfilled", []),
            "legacy-include": ("needs_confirmation", []), "legacy-exclude": ("needs_confirmation", []),
        }
        self.assertEqual({
            row["id"]: (row["state"], row["blockIds"]) for row in draft["constraintResults"]
        }, expected)

        self.call("requests.save", **self.request_params(expectedRevision=1, constraints=[]))
        self.assertEqual(self.call("drafts.get", id=draft["id"]), draft)

    def test_review_confirmation_survives_locks_and_resets_after_edits_and_restore(self):
        self.call("requests.save", **self.request_params(
            constraints=[item("meaning", constraints.MEANING, "실습 순서")], exclude="자연어 제외",
        ))
        initial = self.create_draft("첫 번째 작업을 진행했다.\n\n두 번째 작업을 확인했다.")
        first, second = [block["id"] for block in initial["blocks"]]
        invalid_block = self.review_params(initial, "meaning", "confirm", "missing-block")
        self.assert_error("INVALID_PARAMS", "drafts.reviewConstraint", **invalid_block)
        confirmed = self.review(initial, "meaning", "confirm", first)
        self.assertEqual(constraint_result(confirmed, "meaning"), {
            **constraint_result(initial, "meaning"), "state": "fulfilled", "blockIds": [first], "reviewRevision": 1,
        })
        self.assert_error("CONFLICT", "drafts.reviewConstraint", **self.review_params(initial, "meaning", "confirm", first))
        confirmed = self.review(confirmed, "legacy-exclude", "confirm")
        self.assertEqual(constraint_result(confirmed, "legacy-exclude")["state"], "fulfilled")
        self.assertEqual(confirmed["revision"], initial["revision"])
        self.assertEqual(self.call("ai.usage"), [])
        self.assertEqual(len(self.call("drafts.versions", id=initial["id"])), 1)

        locked = self.call("drafts.lock", id=confirmed["id"], blockId=second, expectedRevision=1, locked=True)
        self.assertEqual(locked["constraintResults"], confirmed["constraintResults"])
        edited = self.call("drafts.saveBlock", id=locked["id"], blockId=first, expectedRevision=2, text="수정한 내용.\n\n")
        self.assertEqual(constraint_result(edited, "meaning")["state"], "needs_confirmation")
        self.assertEqual(constraint_result(edited, "legacy-exclude")["state"], "needs_confirmation")
        restored = self.call("drafts.restore", id=edited["id"], revision=2, expectedRevision=3)
        self.assertEqual(restored["markdown"], initial["markdown"])
        self.assertEqual(constraint_result(restored, "meaning")["state"], "needs_confirmation")
        waived = self.review(restored, "meaning", "waive")
        self.assertEqual(constraint_result(waived, "meaning")["state"], "waived_by_user")
        reset = self.review(waived, "meaning", "reset")
        self.assertEqual(constraint_result(reset, "meaning")["reviewRevision"], 3)
        self.assertEqual(constraint_result(reset, "meaning")["state"], "needs_confirmation")
        self.assert_error("INVALID_PARAMS", "drafts.reviewConstraint", **self.review_params(reset, "legacy-exclude", "waive"))
        self.assertEqual(self.db.execute("""
            SELECT action, draft_revision FROM draft_constraint_reviews
            WHERE constraint_id = 'meaning' ORDER BY review_revision
        """).fetchall(), [("confirm", 1), ("waive", 4), ("reset", 4)])

    def test_review_concurrency_preserves_single_initial_decision(self):
        self.call("requests.save", **self.request_params(constraints=[
            item("semantics", constraints.MEANING, "검수할 순서"),
        ]))
        draft = self.create_draft("원하는 단락")
        choices = [
            self.review_params(draft, "semantics", "confirm", draft["blocks"][0]["id"]),
            self.review_params(draft, "semantics", "waive"),
        ]
        ready = Barrier(2, timeout=5)

        def submit(params):
            with closing(sqlite3.connect(self.path)) as connection:
                connection.execute("PRAGMA foreign_keys = ON")
                ready.wait()
                try:
                    return main.invoke(connection, "drafts.reviewConstraint", params)
                except RequestError as error:
                    return error.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(submit, choices))
        self.assertIn("CONFLICT", results)
        winner = next(result for result in results if result != "CONFLICT")
        self.assertEqual(self.call("drafts.get", id=draft["id"]), winner)
        self.assertEqual(constraint_result(winner, "semantics")["reviewRevision"], 1)

    def test_v9_migration_rollback_and_reopen_preserve_existing_content(self):
        note = self.call("notes.save", text="합성 이전 메모", expectedRevision=0)
        self.call("requests.save", **self.request_params(mustInclude="원래의 핵심", articleType="TIL"))
        draft = self.create_draft("기존 초안", note_revision=note["revision"])
        baseline = self.call("drafts.versions", id=draft["id"])
        with self.db:
            self.db.execute("DROP TABLE draft_constraint_reviews")
            self.db.execute("DROP TABLE writing_constraints")
            self.db.execute("ALTER TABLE drafts DROP COLUMN review_basis_revision")
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN description")
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN created_at")
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN restored_from")
            self.db.execute("DROP TABLE draft_preset_proposals")
            self.db.execute("DROP TABLE draft_autosaves")
            self.db.execute("DROP TABLE draft_experience_reviews")
            self.db.execute("PRAGMA user_version = 9")

        initialize = constraints.initialize

        def migration_failure(database):
            initialize(database)
            raise sqlite3.OperationalError("synthetic migration failure")

        with patch.object(constraints, "initialize", side_effect=migration_failure):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (9,))
        self.assertEqual(self.db.execute("PRAGMA foreign_keys").fetchone(), (1,))
        self.assertIsNone(self.db.execute("SELECT 1 FROM sqlite_schema WHERE name = 'writing_constraints'").fetchone())

        main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.call("notes.get")["text"], note["text"])
        self.assertEqual(self.call("drafts.get", id=draft["id"]), draft)
        self.assertEqual(self.call("drafts.versions", id=draft["id"]), baseline)
        request = self.call("requests.get", noteId="legacy")
        self.assertEqual((request["mustInclude"], request["articleType"], request["constraints"]), ("원래의 핵심", "TIL", []))


if __name__ == "__main__":
    unittest.main()
