import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import article_output
import attachments
import draft_review
import drafts
import main
from errors import RequestError


ORIGINAL = "합성 자료의 길이를 측정했다."
EXPERIENCE = "다른 환경에서도 같은 결과를 얻었다."
TECHNICAL = "합성 도구는 정수 길이를 반환한다."


def claim(text, kind="user_fact", source="note", quote=None):
    return {"text": text, "kind": kind, "source": source, "quote": quote}


class DraftReviewTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "review.sqlite3"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.db)

    def call(self, method, **params):
        return main.invoke(self.db, method, params)

    def seed(self, body, claims, *, source=ORIGINAL, legacy=False):
        initial = self.call("notes.get")
        note = self.call("notes.save", text=source, expectedRevision=initial["revision"])
        snapshot = self.call("requests.snapshot", noteId="legacy", noteRevision=note["revision"], requestRevision=0)
        attachment_records, records = attachments.capture_generation_inputs(self.db, "legacy")
        article = {"articleType": "TIL", "title": "합성 검수", "tags": [], "markdown": body, "claims": claims}
        _, generation = article_output.parse(json.dumps(article), source, records)
        with self.db:
            identifier = drafts.create(self.db, "legacy", snapshot["snapshotId"], "openai", "fixture", body,
                                       generation=None if legacy else generation)
            attachments.record_generation_inputs(self.db, identifier, attachment_records)
        return self.call("drafts.get", id=identifier)

    def review(self, draft):
        return self.call("drafts.review", id=draft["id"], expectedRevision=draft["revision"])

    def confirm(self, draft, index=0, confirmed=True):
        return self.call("drafts.confirmExperience", id=draft["id"], expectedRevision=draft["revision"],
                         claimId=draft["generation"]["claims"][index]["id"], confirmed=confirmed)

    def assert_error(self, code, call, *args, **params):
        with self.assertRaises(RequestError) as error:
            call(*args, **params)
        self.assertEqual(error.exception.code, code)

    def ready(self, draft):
        with self.db:
            self.db.execute("BEGIN")
            return drafts.require_review_ready(self.db, draft["id"], draft["revision"])

    def test_links_claims_to_prose_and_keeps_technical_quotes_unverified(self):
        opinion, example = "이 표현이 읽기 쉽다고 생각한다.", "설명에 쓰는 합성 예시다."
        draft = self.seed(f"# 합성 제목\n\n{ORIGINAL} {EXPERIENCE}\n\n{TECHNICAL}\n\n{opinion} {example}", [
            claim(ORIGINAL, quote=ORIGINAL), claim(EXPERIENCE, quote=ORIGINAL),
            claim(TECHNICAL, "technical_fact", quote=TECHNICAL), claim(opinion, "opinion"),
            claim(example, "illustrative_example"),
        ], source=f"{ORIGINAL}\n\n{TECHNICAL}")
        result = self.review(draft)
        self.assertEqual([item["status"] for item in result["claims"]],
                         ["original", "needs_confirmation", "needs_source", "opinion", "example"])
        self.assertEqual([item["severity"] for item in result["claims"]],
                         ["INFO", "BLOCKER", "BLOCKER", "INFO", "INFO"])
        self.assertTrue(result["blocked"])
        self.assertEqual(result["claims"][0]["blockIds"], [draft["blocks"][1]["id"]])
        self.assertEqual(result["claims"][2]["quote"], TECHNICAL)
        self.assert_error("REVIEW_BLOCKED", self.ready, draft)
        self.assert_error("INVALID_PARAMS", self.confirm, draft, 2)
        self.assert_error("INVALID_PARAMS", self.confirm, draft, 3)

    def test_rejects_fragments_and_excludes_code_quotes_and_negation(self):
        not_an_experience = f'수행한 적이 없다는 기록에 "{ORIGINAL}"라는 오답 예문을 적었다.'
        draft = self.seed(f"{ORIGINAL}\n\n> {EXPERIENCE}\n\n```\n{EXPERIENCE}\n```"
                          f"\n\n아래 인용문은 \"예시다. {EXPERIENCE} 가정이다.\"\n\n"
                          f"사실과 다른 설명은 {EXPERIENCE}",
                          [claim(ORIGINAL, quote=ORIGINAL), claim(EXPERIENCE)], source=not_an_experience)
        self.assertEqual([item["status"] for item in self.review(draft)["claims"]],
                         ["needs_confirmation", "unlinked"])
        self.assert_error("INVALID_PARAMS", self.confirm, draft, 1)

    def test_prior_note_and_attachment_sources_remain_tied_to_generation(self):
        first = attachments.import_attachment(self.db, "legacy", "first.txt", ORIGINAL.encode())
        attachments.import_attachment(self.db, "legacy", "second.txt", EXPERIENCE.encode())
        draft = self.seed(f"{ORIGINAL}\n\n{EXPERIENCE}", [
            claim(ORIGINAL, quote=ORIGINAL),
            claim(EXPERIENCE, source="attachment:2", quote=EXPERIENCE),
        ])
        self.call("notes.save", text="이후 변경한 합성 메모", expectedRevision=self.call("notes.get")["revision"])
        attachments.remove_attachment(self.db, first["id"], first["revision"])
        self.assertEqual([item["status"] for item in self.review(draft)["claims"]], ["original", "original"])
        self.assertFalse(self.ready(draft)["blocked"])

    def test_confirm_reopen_revoke_and_invalidate_confirmation_on_new_revision(self):
        draft = self.seed(EXPERIENCE, [claim(EXPERIENCE)])
        self.assertEqual(self.review(draft)["claims"][0]["status"], "needs_confirmation")
        self.assert_error("REVIEW_BLOCKED", self.ready, draft)
        self.assertEqual(self.confirm(draft)["claims"][0]["status"], "confirmed")
        self.assertFalse(self.ready(draft)["blocked"])
        with closing(sqlite3.connect(self.path)) as connection:
            main.initialize_database(connection)
            review = main.invoke(connection, "drafts.review", {"id": draft["id"], "expectedRevision": 1})
        self.assertEqual(review, self.confirm(draft))
        self.assertEqual(self.confirm(draft, confirmed=False)["claims"][0]["status"], "needs_confirmation")
        self.assert_error("REVIEW_BLOCKED", self.ready, draft)
        self.assertEqual(self.db.execute("SELECT confirmed FROM draft_experience_reviews ORDER BY id").fetchall(),
                         [(1,), (0,)])
        self.confirm(draft)
        changed = self.call("drafts.save", id=draft["id"], expectedRevision=1, markdown=EXPERIENCE + "\n\n새 내용.")
        self.assert_error("CONFLICT", self.review, draft)
        self.assert_error("CONFLICT", self.confirm, draft)
        self.assert_error("CONFLICT", self.ready, draft)
        result = self.review(changed)
        self.assertEqual(result["issues"], ["body_changed"])
        self.assertEqual(result["claims"][0]["status"], "needs_confirmation")
        self.assertTrue(self.confirm(changed)["blocked"])
        restored = self.call("drafts.restore", id=draft["id"], expectedRevision=2, revision=1)
        self.assertEqual(self.review(restored)["issues"], [])
        self.assertEqual(self.review(restored)["claims"][0]["status"], "needs_confirmation")

    def test_missing_metadata_and_lock_only_revision(self):
        for legacy in (True, False):
            legacy_draft = self.seed(EXPERIENCE, [], legacy=legacy)
            self.assertEqual(self.review(legacy_draft), {
                "revision": 1, "blocked": True, "issues": ["missing_claims"], "claims": [],
            })
        draft = self.seed(EXPERIENCE, [claim(EXPERIENCE)])
        self.confirm(draft)
        locked = self.call("drafts.lock", id=draft["id"], expectedRevision=1,
                           blockId=draft["blocks"][0]["id"], locked=True)
        self.assertEqual(self.review(locked)["issues"], [])
        self.assertEqual(self.review(locked)["claims"][0]["status"], "needs_confirmation")

    def test_request_validation_and_missing_claim(self):
        draft = self.seed(EXPERIENCE, [claim(EXPERIENCE)])
        params = {"id": draft["id"], "expectedRevision": 1, "claimId": "missing", "confirmed": True}
        self.assert_error("NOT_FOUND", self.call, "drafts.confirmExperience", **params)
        for key, value in (("expectedRevision", True), ("expectedRevision", 0), ("claimId", ""),
                           ("claimId", "a" * 65), ("confirmed", 1), ("confirmed", "true")):
            self.assert_error("INVALID_PARAMS", self.call, "drafts.confirmExperience", **{**params, key: value})
        self.assert_error("INVALID_PARAMS", self.call, "drafts.review", id=draft["id"], expectedRevision=1, extra=True)

    def test_v13_migration_preserves_saved_and_recovery_versions(self):
        draft = self.seed(EXPERIENCE, [claim(EXPERIENCE)])
        identifier = draft["id"]
        recovery = self.call("drafts.autosave", id=identifier, expectedRevision=1, expectedAutosaveVersion=0,
                             markdown="편집 중인 합성 본문", blockId=None)
        history = self.call("drafts.versions", id=identifier)
        with self.db:
            self.db.execute("DROP TABLE draft_experience_reviews")
            self.db.execute("PRAGMA user_version = 13")
        initialize = draft_review.initialize

        def fail_after_create(database):
            initialize(database)
            raise sqlite3.OperationalError("fixture migration error")

        with patch.object(draft_review, "initialize", side_effect=fail_after_create):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (13,))
        self.assertIsNone(self.db.execute("""
            SELECT 1 FROM sqlite_schema WHERE name = 'draft_experience_reviews'
        """).fetchone())
        main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.call("drafts.get", id=identifier), draft)
        self.assertEqual(self.call("drafts.versions", id=identifier), history)
        self.assertEqual(self.call("drafts.getAutosave", id=identifier), recovery)
        self.assertEqual(self.review(draft)["claims"][0]["status"], "needs_confirmation")


if __name__ == "__main__":
    unittest.main()
