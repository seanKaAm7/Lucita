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
from uuid import uuid4


ENGINE = Path(__file__).with_name("main.py")
HEALTH_FIXTURE = ENGINE.parent.parent / "contracts" / "fixtures" / "health.json"


def request(request_id, method, **params):
    return {"id": request_id, "method": method, "params": params}


def article_response(markdown, **fields):
    return json.dumps({"articleType": "TIL", "title": "합성 제목", "tags": [], "markdown": markdown, "claims": [],
                       **fields}, ensure_ascii=False)


def insert_legacy_snapshot(database, note_revision, request_revision=0):
    snapshot_id = uuid4().hex
    database.execute("""
        INSERT INTO writing_request_snapshots (snapshot_id, note_id, note_revision, request_revision)
        VALUES (?, 'legacy', ?, ?)
    """, (snapshot_id, note_revision, request_revision))
    return snapshot_id


class EngineTests(unittest.TestCase):
    def setUp(self):
        temporary_dir = self.enterContext(tempfile.TemporaryDirectory())
        self.database = Path(temporary_dir) / "앱 데이터" / "devlog.sqlite3"

    def call_engine(self, *requests):
        lines = [
            value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode("utf-8")
            for value in requests
        ]
        process = subprocess.run(
            [sys.executable, str(ENGINE), "--db", str(self.database)],
            input=b"\n".join(lines) + b"\n",
            capture_output=True,
            timeout=10,
        )
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertEqual(process.stderr, b"")
        responses = process.stdout.splitlines()
        self.assertEqual(len(responses), len(requests))
        return [json.loads(line) for line in responses]

    def assert_error(self, response, request_id, code):
        self.assertEqual(set(response), {"id", "error"})
        self.assertEqual(response["id"], request_id)
        self.assertEqual(set(response["error"]), {"code", "message"})
        self.assertEqual(response["error"]["code"], code)
        self.assertIsInstance(response["error"]["message"], str)
        self.assertTrue(response["error"]["message"])

    def test_health_matches_contract(self):
        fixture = json.loads(HEALTH_FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(self.call_engine(fixture["request"]), [fixture["response"]])

    def test_note_and_preview_survive_restart(self):
        note = "  딕셔너리에서 키로 값을 찾았다.\n\n```python\nprint('합성 예제')\n```\n"
        initial, saved, preview = self.call_engine(
            request("처음", "notes.get"),
            request("저장", "notes.save", text=note, expectedRevision=0),
            request("미리보기", "drafts.preview", revision=1),
        )
        self.assertEqual(initial, {"id": "처음", "result": {"text": "", "revision": 0}})
        self.assertEqual(saved, {"id": "저장", "result": {"text": note, "revision": 1}})
        self.assertEqual(preview, {
            "id": "미리보기",
            "result": {"markdown": f"# 메모 미리보기\n\n{note}", "provider": "mock", "revision": 1},
        })
        recovered, repeated_preview = self.call_engine(
            request("저장", "notes.get"),
            request("미리보기", "drafts.preview", revision=1),
        )
        self.assertEqual(recovered, saved)
        self.assertEqual(repeated_preview, preview)

    def test_blank_note_and_stale_revision(self):
        empty, _, blank, stale_preview, stale_save, future_save, stored = self.call_engine(
            request("empty", "drafts.preview", revision=0),
            request("save-blank", "notes.save", text=" \t\n　", expectedRevision=0),
            request("blank", "drafts.preview", revision=1),
            request("stale-preview", "drafts.preview", revision=0),
            request("stale-save", "notes.save", text="저장 실패", expectedRevision=0),
            request("future-save", "notes.save", text="저장 실패", expectedRevision=2**63),
            request("stored", "notes.get"),
        )
        self.assert_error(empty, "empty", "EMPTY_NOTE")
        self.assert_error(blank, "blank", "EMPTY_NOTE")
        self.assert_error(stale_preview, "stale-preview", "CONFLICT")
        self.assert_error(stale_save, "stale-save", "CONFLICT")
        self.assert_error(future_save, "future-save", "CONFLICT")
        self.assertEqual(stored["result"], {"text": " \t\n　", "revision": 1})

    def test_unicode_code_point_limit(self):
        note = "𐐀" * 100_000
        saved, too_long, stored = self.call_engine(
            request("valid", "notes.save", text=note, expectedRevision=0),
            request("too-long", "notes.save", text=note + "한", expectedRevision=1),
            request("stored", "notes.get"),
        )
        self.assert_error(too_long, "too-long", "INVALID_PARAMS")
        self.assertEqual(saved["result"], {"text": note, "revision": 1})
        self.assertEqual(stored["result"], saved["result"])

    def test_invalid_requests_keep_stream_and_database_available(self):
        examples = [
            (b"{", None, "INVALID_REQUEST"),
            (b"", None, "INVALID_REQUEST"),
            (b"\xff", None, "INVALID_REQUEST"),
            (b"[]", None, "INVALID_REQUEST"),
            (b'{"id":"bad-json","method":"notes.get","params":{"x":NaN}}', None, "INVALID_REQUEST"),
            (request("a" * 65, "notes.get"), None, "INVALID_REQUEST"),
            (request("", "notes.get"), None, "INVALID_REQUEST"),
            ({**request("extra", "notes.get"), "extra": {}}, "extra", "INVALID_REQUEST"),
            ({**request("shape", "notes.get"), "params": []}, "shape", "INVALID_REQUEST"),
            (request("method-type", {}), "method-type", "INVALID_REQUEST"),
            (request("method", "notes.missing"), "method", "METHOD_NOT_FOUND"),
            (request("bool", "notes.save", text="합성 메모", expectedRevision=False), "bool", "INVALID_PARAMS"),
            (request("number", "notes.save", text=0, expectedRevision=0), "number", "INVALID_PARAMS"),
            (request("missing", "notes.save", expectedRevision=0), "missing", "INVALID_PARAMS"),
            (request("extra-params", "notes.get", extra=1), "extra-params", "INVALID_PARAMS"),
            (request("negative", "drafts.preview", revision=-1), "negative", "INVALID_PARAMS"),
            (
                b'{"id":"surrogate","method":"notes.save","params":{"text":"\\ud800","expectedRevision":0}}',
                "surrogate", "INVALID_PARAMS",
            ),
        ]
        responses = self.call_engine(*(value for value, _, _ in examples), request("still-up", "notes.get"))
        for response, (_, request_id, code) in zip(responses, examples):
            with self.subTest(request_id=request_id, code=code):
                self.assert_error(response, request_id, code)
        self.assertEqual(responses[-1], {"id": "still-up", "result": {"text": "", "revision": 0}})

    def test_two_processes_cannot_save_the_same_revision(self):
        self.call_engine(request("init", "notes.get"))
        ready = Barrier(2, timeout=5)

        def save(text):
            ready.wait()
            response, = self.call_engine(request(text, "notes.save", text=text, expectedRevision=0))
            return response

        with ThreadPoolExecutor(max_workers=2) as executor:
            responses = list(executor.map(save, ["동시 저장 하나", "동시 저장 둘"]))

        winners = [response for response in responses if "result" in response]
        losers = [response for response in responses if "error" in response]
        self.assertEqual(len(winners), 1)
        self.assertEqual(len(losers), 1)
        self.assert_error(losers[0], losers[0]["id"], "CONFLICT")
        self.assertEqual(winners[0]["result"], {"text": winners[0]["id"], "revision": 1})
        current, = self.call_engine(request("current", "notes.get"))
        self.assertEqual(current["result"], winners[0]["result"])

    def test_storage_error_rolls_back_the_update(self):
        self.call_engine(request("initial", "notes.save", text="유지할 합성 메모", expectedRevision=0))
        with closing(sqlite3.connect(self.database)) as database:
            database.execute("""
                CREATE TRIGGER fail_update AFTER UPDATE ON working_note
                BEGIN SELECT RAISE(FAIL, 'synthetic failure'); END
            """)

        failed, current = self.call_engine(
            request("will-fail", "notes.save", text="실패하는 합성 메모", expectedRevision=1),
            request("current", "notes.get"),
        )
        self.assert_error(failed, "will-fail", "INTERNAL_ERROR")
        self.assertEqual(current["result"], {"text": "유지할 합성 메모", "revision": 1})


if __name__ == "__main__":
    unittest.main()
