import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier

import main
import writing
from errors import RequestError


class WritingTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(folder) / "작성 설정.sqlite3"
        self.database = self.enterContext(closing(sqlite3.connect(self.path)))
        main.initialize_database(self.database)

    def call(self, method, **params):
        return main.invoke(self.database, method, params)

    def assert_error(self, code, method, **params):
        with self.assertRaises(RequestError) as result:
            self.call(method, **params)
        self.assertEqual(result.exception.code, code)

    def create_preset(self, name="학습 메모", rules="설명 다음에 코드 예시를 둔다."):
        return self.call("presets.create", name=name, rules=rules)

    def create_note(self):
        return self.call("library.create")["id"]

    def request_params(self, note_id, **changes):
        return {
            "noteId": note_id, "expectedRevision": 0, "mustInclude": "", "exclude": "",
            "instructions": "", "presetId": None, "presetVersion": None, **changes,
        }

    def test_defaults_pin_the_version_each_note_started_with(self):
        self.assertEqual(self.call("presets.list"), [])
        self.assertEqual(self.call("requests.get", noteId="legacy"), {
            "noteId": "legacy", "revision": 0, "mustInclude": "", "exclude": "", "instructions": "",
            "presetId": None, "presetVersion": None, "presetName": None, "presetRules": None,
            "articleType": None, "presetArticleType": None, "constraints": [],
        })
        first = self.create_preset()
        second = self.create_preset("프로젝트 메모", "변경 사항을 먼저 적는다.")
        self.assertEqual(self.call("presets.default", id=first["id"]), {"id": first["id"]})
        first_note = self.create_note()
        version_two = self.call(
            "presets.edit", id=first["id"], name="학습 정리", rules="실행 결과를 먼저 설명한다.", expectedVersion=1,
        )
        self.assertEqual(version_two["version"], 2)
        second_note = self.create_note()
        self.call("presets.default", id=second["id"])
        third_note = self.create_note()
        self.assertEqual([row["isDefault"] for row in self.call("presets.list")], [False, True])
        archived = self.call("presets.archive", id=second["id"], archived=True)
        self.assertTrue(archived["archived"])
        self.assertFalse(archived["isDefault"])
        self.assert_error("INVALID_PARAMS", "presets.default", id=second["id"])
        self.assertIsNone(self.call("requests.get", noteId=self.create_note())["presetId"])
        restored = self.call("presets.archive", id=second["id"], archived=False)
        self.assertFalse(restored["archived"])
        self.assertFalse(restored["isDefault"])

        for note_id, expected in [(first_note, first), (second_note, version_two), (third_note, second)]:
            with self.subTest(note_id=note_id):
                request = self.call("requests.get", noteId=note_id)
                self.assertEqual(request["revision"], 0)
                self.assertEqual(request["presetId"], expected["id"])
                self.assertEqual(request["presetVersion"], expected["version"])
                self.assertEqual(request["presetName"], expected["name"])
                self.assertEqual(request["presetRules"], expected["rules"])

        self.call("presets.default", id=first["id"])
        self.assertEqual(self.call("presets.default", id=None), {"id": None})
        self.assertIsNone(self.call("requests.get", noteId=self.create_note())["presetId"])

    def test_snapshots_keep_exact_versions_and_retry_after_new_edits(self):
        note_id = self.create_note()
        source = "스냅샷에 복사하지 않을 합성 원문"
        self.call("library.save", noteId=note_id, text=source, expectedRevision=0)
        preset = self.create_preset()
        params = self.request_params(
            note_id, mustInclude="첫 절에 예시", exclude="합성 회고",
            instructions="설명을 한 문단으로", presetId=preset["id"], presetVersion=1,
        )
        self.call("requests.save", **params)
        identity = {"noteId": note_id, "noteRevision": 1, "requestRevision": 1}
        first = self.call("requests.snapshot", **identity)
        self.assertEqual(first, {
            "snapshotId": first["snapshotId"], **identity, "mustInclude": params["mustInclude"],
            "exclude": params["exclude"], "instructions": params["instructions"],
            "presetId": preset["id"], "presetVersion": 1, "presetName": preset["name"], "presetRules": preset["rules"],
            "articleType": None, "presetArticleType": None, "constraints": [],
        })
        self.assertNotIn(source, first.values())
        self.call("presets.edit", id=preset["id"], name="새 이름", rules="새 규칙", expectedVersion=1)
        self.call("presets.archive", id=preset["id"], archived=True)
        self.call("library.save", noteId=note_id, text="두 번째 합성 원문", expectedRevision=1)
        self.call("requests.save", **self.request_params(note_id, expectedRevision=1, exclude="수정 후 제외 조건"))
        self.assert_error("CONFLICT", "requests.snapshot", noteId=note_id, noteRevision=1, requestRevision=2)
        self.assert_error("CONFLICT", "requests.snapshot", noteId=note_id, noteRevision=2, requestRevision=1)
        with closing(sqlite3.connect(self.path)) as reopened:
            main.initialize_database(reopened)
            self.assertEqual(main.invoke(reopened, "requests.snapshot", identity), first)

        current = self.call("requests.snapshot", noteId=note_id, noteRevision=2, requestRevision=2)
        self.assertNotEqual(first["snapshotId"], current["snapshotId"])
        self.assertIsNone(current["presetId"])
        self.assertEqual(current["exclude"], "수정 후 제외 조건")

    def test_duplicate_copies_selected_rules_without_request_or_note_data(self):
        preset = self.create_preset()
        note_id = self.create_note()
        self.call("library.save", noteId=note_id, text="합성 원문", expectedRevision=0)
        request = self.call("requests.save", **self.request_params(
            note_id, presetId=preset["id"], presetVersion=1, mustInclude="글별 합성 요청",
        ))
        self.call("presets.edit", id=preset["id"], name="두 번째 버전", rules="수정된 규칙", expectedVersion=1)
        copied = self.create_preset(request["presetName"], request["presetRules"])
        self.assertNotEqual(copied["id"], preset["id"])
        self.assertEqual(copied, {**preset, "id": copied["id"], "createdAt": copied["createdAt"]})
        self.assert_error("INVALID_PARAMS", "presets.create", name=preset["name"], rules=preset["rules"], text="합성 원문")
        self.assert_error("INVALID_PARAMS", "presets.create", name=preset["name"], rules=preset["rules"], mustInclude="글별 요청")

    def test_old_saves_keep_article_types_and_null_clears_the_selection(self):
        preset = self.call("presets.create", name="학습 메모", rules="예시를 든다.", articleType="튜토리얼")
        edits = {"id": preset["id"], "name": preset["name"], "rules": preset["rules"]}
        self.call("presets.default", id=preset["id"])
        note_id = self.create_note()
        self.assertEqual(self.call("presets.edit", **edits, expectedVersion=1)["articleType"], "튜토리얼")
        self.assertIsNone(self.call("presets.edit", **edits, expectedVersion=2, articleType=None)["articleType"])
        pinned = self.call("requests.get", noteId=note_id)
        self.assertEqual((pinned["articleType"], pinned["presetArticleType"]), (None, "튜토리얼"))

        arguments = self.request_params(note_id, presetId=preset["id"], presetVersion=1)
        self.call("requests.save", **arguments, articleType="auto")
        arguments["expectedRevision"] = 1
        self.assertEqual(self.call("requests.save", **arguments)["articleType"], "auto")
        arguments["expectedRevision"] = 2
        reset = self.call("requests.save", **arguments, articleType=None)
        self.assertEqual(reset["presetArticleType"], "튜토리얼")
        self.assertEqual(writing.effective_article_type(reset), "튜토리얼")

    def test_invalid_inputs_do_not_change_the_current_rows(self):
        note_id = self.create_note()
        name, rules = "𐐀" * 80, "𐐀" * 8_000
        preset = self.create_preset(name, rules)
        self.assertEqual((preset["name"], preset["rules"]), (name, rules))
        for method, params in [
            ("presets.create", {"name": name + "가", "rules": ""}),
            ("presets.create", {"name": "　 \t", "rules": ""}),
            ("presets.create", {"name": name, "rules": rules + "가"}),
            ("presets.create", {"name": name, "rules": "\ud800"}),
            ("presets.create", {"name": name, "rules": "", "articleType": "auto"}),
            ("presets.archive", {"id": preset["id"], "archived": 1}),
            ("presets.edit", {"id": preset["id"], "name": name, "rules": "", "expectedVersion": True}),
            ("presets.edit", {"id": preset["id"], "name": name, "rules": "", "expectedVersion": 1, "articleType": True}),
            ("requests.get", {"noteId": "가" * 65}),
            ("requests.save", self.request_params(note_id, presetId=preset["id"])),
            ("requests.save", self.request_params(note_id, presetVersion=1)),
            ("requests.save", self.request_params(note_id, exclude=rules + "가")),
            ("requests.save", self.request_params(note_id, articleType="없는 유형")),
            ("requests.snapshot", {"noteId": note_id, "noteRevision": False, "requestRevision": 0}),
        ]:
            with self.subTest(method=method):
                self.assert_error("INVALID_PARAMS", method, **params)
        self.assert_error("NOT_FOUND", "presets.default", id="없는 프리셋")
        self.assert_error("NOT_FOUND", "requests.get", noteId="없는 메모")
        self.assert_error("NOT_FOUND", "requests.save", **self.request_params(note_id, presetId=preset["id"], presetVersion=2**63))
        self.assert_error("CONFLICT", "requests.snapshot", noteId=note_id, noteRevision=2**63, requestRevision=0)
        self.assertEqual(self.call("presets.list"), [preset])
        self.assertEqual(self.call("requests.get", noteId=note_id)["revision"], 0)

    def race(self, method, values):
        ready = Barrier(2, timeout=5)

        def invoke(params):
            with closing(sqlite3.connect(self.path)) as database:
                database.execute("PRAGMA foreign_keys = ON")
                ready.wait()
                try:
                    return main.invoke(database, method, params)
                except RequestError as error:
                    return error.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            return list(executor.map(invoke, values))

    def test_concurrent_edits_and_requests_reject_stale_writes(self):
        preset = self.create_preset()
        edits = [
            {"id": preset["id"], "name": f"동시 편집 {index}", "rules": "", "expectedVersion": 1}
            for index in (1, 2)
        ]
        results = self.race("presets.edit", edits)
        self.assertEqual(results.count("CONFLICT"), 1)
        winner = next(result for result in results if result != "CONFLICT")
        self.assertEqual(winner["version"], 2)
        self.assertEqual(self.call("presets.list"), [winner])

        note_id = self.create_note()
        saves = [self.request_params(note_id, instructions=f"동시 요청 {index}") for index in (1, 2)]
        results = self.race("requests.save", saves)
        self.assertEqual(results.count("CONFLICT"), 1)
        winner = next(result for result in results if result != "CONFLICT")
        self.assertEqual(winner["revision"], 1)
        self.assertEqual(self.call("requests.get", noteId=note_id), winner)

        snapshot = {"noteId": note_id, "noteRevision": 0, "requestRevision": 1}
        first, second = self.race("requests.snapshot", [snapshot, snapshot])
        self.assertIsInstance(first, dict)
        self.assertEqual(first, second)
        count, = self.database.execute("SELECT COUNT(*) FROM writing_request_snapshots").fetchone()
        self.assertEqual(count, 1)

    def test_storage_failure_rolls_back_partial_preset(self):
        self.database.execute("""
            CREATE TRIGGER fail_preset_version AFTER INSERT ON writing_preset_versions
            BEGIN SELECT RAISE(FAIL, 'synthetic preset failure'); END
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.create_preset()
        count, = self.database.execute("SELECT COUNT(*) FROM writing_presets").fetchone()
        self.assertEqual(count, 0)
        self.assertFalse(self.database.in_transaction)

    def test_initialization_and_preview_helpers_leave_transaction_control_with_caller(self):
        with closing(sqlite3.connect(":memory:")) as empty:
            empty.execute("BEGIN")
            writing.initialize(empty)
            empty.rollback()
            self.assertIsNone(empty.execute("SELECT name FROM sqlite_schema WHERE name = 'writing_requests'").fetchone())

        self.database.execute("BEGIN")
        self.database.execute("INSERT INTO library_notes (id, text, revision) VALUES ('temporary', '', 0)")
        writing.init_request(self.database, "temporary")
        self.assertTrue(self.database.in_transaction)
        self.database.rollback()
        self.assert_error("NOT_FOUND", "requests.get", noteId="temporary")

        note_id = self.create_note()
        self.database.execute("BEGIN")
        snapshot = writing.snapshot_current_request(self.database, note_id, 0)
        self.assertTrue(self.database.in_transaction)
        self.database.rollback()
        after = self.call("requests.snapshot", noteId=note_id, noteRevision=0, requestRevision=0)
        self.assertNotEqual(snapshot["snapshotId"], after["snapshotId"])
