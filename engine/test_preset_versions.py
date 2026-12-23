import base64
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

import drafts
import main
import writing
from errors import RequestError


FIXTURE = Path(__file__).parent.parent / "contracts" / "fixtures" / "preset-reuse.json"
PREVIEW = "presets.previewFromWritingSettings"
SAVE_COPY = "presets.saveFromWritingSettings"


class PresetVersionTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "preset-versions.sqlite3"
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.db)
        self.fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def call(self, method, **params):
        return main.invoke(self.db, method, params)

    def assert_error(self, code, method, **params):
        with self.assertRaises(RequestError) as error:
            self.call(method, **params)
        self.assertEqual(error.exception.code, code)

    def request_params(self, preset, **overrides):
        return {
            "noteId": "legacy", "expectedRevision": 0, "mustInclude": "", "exclude": "",
            "instructions": "", "presetId": preset["id"], "presetVersion": preset["version"], **overrides,
        }

    def test_description_is_versioned_and_preserved_for_older_clients(self):
        with patch.object(writing, "time", side_effect=[100, 101, 102]):
            first = self.call("presets.create", **self.fixture["original"])
            second = self.call(
                "presets.edit", id=first["id"], expectedVersion=1, name="편집한 프리셋", rules="새 규칙",
            )
            third = self.call(
                "presets.edit", id=first["id"], expectedVersion=2, name=second["name"], rules=second["rules"],
                description="", articleType=None,
            )
        original = self.fixture["original"]
        self.assertEqual((first["description"], first["createdAt"], first["restoredFrom"]),
                         (original["description"], 100, None))
        self.assertEqual((second["description"], second["articleType"], second["createdAt"]),
                         (original["description"], original["articleType"], 101))
        self.assertEqual((third["description"], third["articleType"], third["createdAt"]), ("", None, 102))
        summaries = self.call("presets.versions", id=first["id"])
        self.assertEqual(summaries, [
            {key: preset[key] for key in ("version", "name", "articleType", "createdAt", "restoredFrom")}
            for preset in (third, second, first)
        ])
        detail = self.call("presets.version", id=first["id"], version=1)
        self.assertEqual(detail, {**summaries[-1], "id": first["id"], "description": first["description"], "rules": first["rules"]})

    def test_restore_creates_version_and_preserves_archive_default_and_pinned_draft(self):
        first = self.call("presets.create", **self.fixture["original"])
        identifier = first["id"]
        self.call("presets.default", id=identifier)
        second = self.call("presets.edit", id=identifier, expectedVersion=1, **self.fixture["edited"])
        initial = self.call("requests.save", **self.request_params(second))
        snapshot = self.call("requests.snapshot", noteId="legacy", noteRevision=0, requestRevision=1)
        with self.db:
            draft_id = drafts.create(self.db, "legacy", snapshot["snapshotId"], "openai", "fixture", "합성 초안")
        prior_draft = self.call("drafts.get", id=draft_id)

        restore_params = {"id": identifier, "version": 1, "expectedVersion": 2}
        restored = self.call("presets.restore", **restore_params)
        self.assertEqual(restored, {**first, "isDefault": True, "version": 3,
                                    "createdAt": restored["createdAt"], "restoredFrom": 1})
        self.assertEqual(self.call("requests.get", noteId="legacy"), initial)
        self.assertEqual(self.call("drafts.get", id=draft_id), prior_draft)
        new_note = self.call("library.create")
        new_request = self.call("requests.get", noteId=new_note["id"])
        self.assertEqual((new_request["presetId"], new_request["presetVersion"]), (identifier, 3))
        self.assert_error("CONFLICT", "presets.restore", **restore_params)
        self.assert_error("INVALID_PARAMS", "presets.restore", id=identifier, version=3, expectedVersion=3)
        self.assert_error("NOT_FOUND", "presets.restore", id=identifier, version=99, expectedVersion=3)

        self.call("presets.archive", id=identifier, archived=True)
        archived = self.call("presets.restore", id=identifier, version=2, expectedVersion=3)
        self.assertEqual((archived["archived"], archived["isDefault"], archived["restoredFrom"]), (True, False, 2))
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "presets.list", {}), [archived])
            versions = main.invoke(reopened, "presets.versions", {"id": identifier})
        self.assertEqual([version["version"] for version in versions], [4, 3, 2, 1])

    def test_reuse_reads_saved_rules_and_resolved_type_without_copying_private_data(self):
        first = self.call("presets.create", **self.fixture["original"])
        narrative = self.call("notes.save", text="본문에 남아야 할 메모", expectedRevision=0)
        profile = self.call("style.save", expectedVersion=0, rules="개인 문체", examples=["개인 문체 예시"])
        content = base64.b64encode("별도 합성 첨부 원문".encode("utf-8")).decode("ascii")
        attachment = self.call("attachments.import", noteId="legacy", originalName="비공개.txt", dataBase64=content)
        exclude = {"id": "private", "kind": "exclude", "text": self.fixture["privateText"], "range": None}
        original_request = self.call("requests.save", **self.request_params(
            first, mustInclude="이 글의 필수 사항", exclude="이 글의 자연어 제외 조건", instructions="이 글의 추가 요청",
            articleType=self.fixture["oneOffType"], constraints=[exclude],
        ))
        self.call("presets.edit", id=first["id"], expectedVersion=1, **self.fixture["edited"])
        expected = {"noteId": "legacy", "expectedRevision": 1}
        preview = self.call(PREVIEW, **expected)
        self.assertEqual(preview, self.fixture["preview"])
        copied = self.call(SAVE_COPY, **expected, **self.fixture["copy"])
        self.assertEqual(copied, {
            "id": copied["id"], "name": self.fixture["copy"]["name"], **preview,
            "description": "", "version": 1, "createdAt": copied["createdAt"],
            "restoredFrom": None, "archived": False, "isDefault": False,
        })
        self.assertNotEqual(copied["id"], first["id"])
        self.assertEqual(self.call("notes.get"), narrative)
        self.assertEqual(self.call("style.get"), profile)
        self.assertEqual(self.call("attachments.list", noteId="legacy"), [attachment])
        self.assertEqual(self.call("attachments.preview", id=attachment["id"])["dataBase64"], content)
        self.assertEqual(self.call("requests.get", noteId="legacy"), original_request)
        self.assertIn(self.fixture["privateText"], self.call("presets.version", id=first["id"], version=1)["rules"])
        self.assertEqual(self.call("ai.usage"), [])

    def test_reuse_checks_revision_and_honors_selection_and_automatic_type(self):
        first = self.call("presets.create", **self.fixture["original"])
        self.call("requests.save", **self.request_params(first))
        params = {"noteId": "legacy", "expectedRevision": 1}
        self.assertEqual(self.call(PREVIEW, **params), {key: first[key] for key in ("rules", "articleType")})
        only_type = self.call(SAVE_COPY, **params, name="유형", includeRules=False, includeArticleType=True)
        self.assertEqual((only_type["rules"], only_type["articleType"]), ("", first["articleType"]))
        self.call("requests.save", **self.request_params(first, expectedRevision=1, articleType="auto"))
        self.assert_error("CONFLICT", PREVIEW, **params)
        self.assert_error("CONFLICT", SAVE_COPY, **params, **self.fixture["copy"])
        params["expectedRevision"] = 2
        self.assertIsNone(self.call(PREVIEW, **params)["articleType"])
        only_rules = self.call(SAVE_COPY, **params, name="규칙", includeRules=True, includeArticleType=False)
        self.assertEqual((only_rules["rules"], only_rules["articleType"]), (first["rules"], None))
        self.assert_error("INVALID_PARAMS", SAVE_COPY, **params, name="선택 없음", includeRules=False, includeArticleType=False)
        self.assertEqual(len(self.call("presets.list")), 3)

    def test_unavailable_rules_are_not_copied(self):
        examples = [
            ("가" * 7_999 + "비", ("비",)),
            ("앞비밀뒤", ("비밀", "앞[비공개]뒤")),
        ]
        for index, (rules, exclusions) in enumerate(examples):
            with self.subTest(index=index):
                original = self.call("presets.create", name="합성 프리셋", rules=rules, articleType="TIL")
                constraints = [
                    {"id": str(i), "kind": "exclude", "text": text, "range": None} for i, text in enumerate(exclusions)
                ]
                self.call("requests.save", **self.request_params(original, expectedRevision=index, constraints=constraints))
                params = {"noteId": "legacy", "expectedRevision": index + 1}
                self.assertEqual(self.call(PREVIEW, **params), {"rules": "", "articleType": "TIL"})
                copy = self.call(SAVE_COPY, **params, **self.fixture["copy"])
                self.assertEqual((copy["rules"], copy["articleType"]), ("", "TIL"))

    def test_strict_parameters_and_missing_versions(self):
        first = self.call("presets.create", name="프리셋", rules="", description="𐐀" * 500)
        invalid_calls = [
            ("presets.create", {"name": "새 프리셋", "rules": "", "description": "𐐀" * 501}),
            ("presets.edit", {"id": first["id"], "expectedVersion": 1, "name": "변경", "rules": "", "description": None}),
            ("presets.versions", {"id": first["id"], "extra": True}),
            ("presets.version", {"id": first["id"], "version": True}),
            ("presets.version", {"id": first["id"], "version": 2**53}),
            ("presets.restore", {"id": first["id"], "version": 1, "expectedVersion": 2**53}),
            (PREVIEW, {"noteId": "legacy", "expectedRevision": 0, "rules": "추가 규칙"}),
            (SAVE_COPY, {"noteId": "legacy", "expectedRevision": 0, **self.fixture["copy"], "instructions": "이 글의 요청"}),
            (SAVE_COPY, {"noteId": "legacy", "expectedRevision": 0, **self.fixture["copy"], "includeRules": 1}),
        ]
        for method, params in invalid_calls:
            with self.subTest(method=method):
                self.assert_error("INVALID_PARAMS", method, **params)
        self.assert_error("NOT_FOUND", "presets.versions", id="missing")
        self.assert_error("NOT_FOUND", "presets.version", id=first["id"], version=2)
        self.assert_error("NOT_FOUND", PREVIEW, noteId="missing", expectedRevision=0)
        self.assertEqual(self.call("presets.list"), [first])

    def test_competing_restores_commit_only_one_version(self):
        first = self.call("presets.create", **self.fixture["original"])
        self.call("presets.edit", id=first["id"], expectedVersion=1, **self.fixture["edited"])
        self.call("presets.edit", id=first["id"], expectedVersion=2, name="현재 설정", rules="공통 규칙")
        ready = Barrier(2, timeout=5)

        def restore(version):
            with closing(sqlite3.connect(self.path)) as connection:
                connection.execute("PRAGMA foreign_keys = ON")
                ready.wait()
                try:
                    return main.invoke(connection, "presets.restore", {
                        "id": first["id"], "version": version, "expectedVersion": 3,
                    })
                except RequestError as error:
                    return error.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(restore, (1, 2)))
        self.assertEqual(results.count("CONFLICT"), 1)
        winner = next(result for result in results if result != "CONFLICT")
        self.assertEqual(self.call("presets.list"), [winner])
        self.assertEqual(winner["version"], 4)

    def test_v10_migration_reopens_without_manufacturing_timestamps(self):
        first = self.call("presets.create", name="기존 프리셋", rules="기존 규칙", articleType="개발일지")
        identifier = first["id"]
        request = self.call("requests.save", **self.request_params(first))
        second = self.call("presets.edit", id=identifier, expectedVersion=1, name="다른 이름", rules="다른 규칙")
        with self.db:
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN description")
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN created_at")
            self.db.execute("ALTER TABLE writing_preset_versions DROP COLUMN restored_from")
            self.db.execute("DROP TABLE draft_preset_proposals")
            self.db.execute("DROP TABLE draft_autosaves")
            self.db.execute("DROP TABLE draft_experience_reviews")
            self.db.execute("PRAGMA user_version = 10")
        migrate = writing.initialize_preset_metadata

        def fail_migration(database):
            migrate(database)
            raise sqlite3.OperationalError("synthetic v11 migration failure")

        with patch.object(writing, "initialize_preset_metadata", side_effect=fail_migration):
            with self.assertRaises(sqlite3.OperationalError):
                main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (10,))
        columns = [column[1] for column in self.db.execute("PRAGMA table_info(writing_preset_versions)")]
        self.assertEqual(columns, ["preset_id", "version", "name", "rules", "article_type"])

        main.initialize_database(self.db)
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(self.call("presets.list"), [{**second, "createdAt": None}])
        self.assertEqual(self.call("requests.get", noteId="legacy"), request)
        old = self.call("presets.version", id=identifier, version=1)
        self.assertEqual((old["description"], old["createdAt"], old["restoredFrom"]), ("", None, None))
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "presets.version", {"id": identifier, "version": 1}), old)


if __name__ == "__main__":
    unittest.main()
