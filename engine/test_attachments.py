import base64
import hashlib
import json
import os
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

import ai_service
import attachments
import drafts
import library
import main
import writing
from test_main import ENGINE, article_response, insert_legacy_snapshot, request


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def jpeg_segment(marker, data):
    return bytes((0xFF, marker)) + struct.pack(">H", len(data) + 2) + data


PNG = (
    b"\x89PNG\r\n\x1a\n"
    + png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    + png_chunk(b"IDAT", zlib.compress(b"\x00\x00\x7f\xff"))
    + png_chunk(b"IEND", b"")
)
JPEG = (
    b"\xff\xd8"
    + jpeg_segment(0xDB, b"\x00" + b"\x01" * 64)
    + jpeg_segment(0xC0, b"\x08\x00\x01\x00\x01\x01\x01\x11\x00")
    + jpeg_segment(0xC4, (b"\x00\x01" + b"\x00" * 16) + (b"\x10\x01" + b"\x00" * 16))
    + jpeg_segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
    + b"\x3f\xff\xd9"
)


def encoded(data):
    return base64.b64encode(data).decode("ascii")


class AttachmentTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "notes.sqlite"
        self.assets = self.path.with_name(self.path.name + ".attachments")
        self.db = self.enterContext(closing(sqlite3.connect(self.path)))

    def call(self, method, **params):
        frame = json.dumps(request("test", method, **params)).encode()
        response = main.handle_line(self.db, frame)
        return response.get("result", response.get("error"))

    def call_engine(self, *requests):
        process = subprocess.run(
            [sys.executable, str(ENGINE), "--db", str(self.path)],
            input="".join(json.dumps(value) + "\n" for value in requests).encode(),
            capture_output=True, timeout=10, check=True,
        )
        self.assertEqual(process.stderr, b"")
        responses = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([message["id"] for message in responses], [value["id"] for value in requests])
        return [response.get("result", response.get("error")) for response in responses]

    def add(self, name, data):
        return self.call("attachments.import", noteId="legacy", originalName=name, dataBase64=encoded(data))

    def update(self, attachment_id, revision, purpose, placement_hint=""):
        return self.call("attachments.update", id=attachment_id, expectedRevision=revision,
                         purpose=purpose, placementHint=placement_hint)

    def adapter(self):
        self.call("ai.select", provider="openai", model="sample")
        adapter = Mock(spec=["generate"])
        adapter.generate.return_value = {
            "model": "sample", "markdown": article_response("# 합성 결과"),
            "inputTokens": 2, "outputTokens": 3, "totalTokens": 5,
        }
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, {"openai": adapter}))
        self.enterContext(patch.object(ai_service.keychain, "get_key", return_value="synthetic-key"))
        return adapter

    def generate(self, sequence=1):
        return self.call("ai.generate", provider="openai", model="sample", noteId="legacy",
                         revision=sequence, requestRevision=0)

    def test_formats_private_copy_preview_and_restart(self):
        main.initialize_database(self.db)
        fixtures = (
            ("합성 설명.txt", "합성 문장\n".encode(), "text", "text/plain"),
            ("비어 있음.py", b"", "code", "text/plain"),
            ("색상.PNG", PNG, "image", "image/png"),
            ("색상.jpg", JPEG, "image", "image/jpeg"),
        )
        records = []
        for name, data, media_kind, media_type in fixtures:
            saved = self.add(name, data)
            records.append(saved)
            self.assertEqual(saved, {
                "id": saved["id"], "noteId": "legacy", "revision": 1, "kind": media_kind, "originalName": name,
                "contentHash": hashlib.sha256(data).hexdigest(), "byteSize": len(data), "mediaType": media_type,
                "purpose": "reference", "placementHint": "", "rightsStatus": "unconfirmed",
            })
            self.assertEqual((self.assets / saved["id"]).read_bytes(), data)
            self.assertEqual((self.assets / saved["id"]).stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.assets.stat().st_mode & 0o777, 0o700)
        listed, png, empty = self.call_engine(
            request("list", "attachments.list", noteId="legacy"),
            request("png", "attachments.preview", id=records[2]["id"]),
            request("empty", "attachments.preview", id=records[1]["id"]),
        )
        self.assertEqual(listed, records)
        self.assertEqual(png, {"mediaType": "image/png", "dataBase64": encoded(PNG)})
        self.assertEqual(empty, {"mediaType": "text/plain", "dataBase64": ""})

    def test_rejects_invalid_uploads_and_checks_preview_integrity(self):
        main.initialize_database(self.db)
        invalid = [
            ("../private.txt", b"plain", "INVALID_PARAMS"),
            ("C:\\private.txt", b"plain", "INVALID_PARAMS"),
            ("file.txt", b"one\x00two", "ATTACHMENT_UNSUPPORTED"),
            ("file.py", b"def\xff", "ATTACHMENT_UNSUPPORTED"),
            ("file.png", PNG[:-1], "ATTACHMENT_UNSUPPORTED"),
            ("file.jpg", b"\xff\xd8\xff\xd9", "ATTACHMENT_UNSUPPORTED"),
            ("file.png", JPEG, "ATTACHMENT_UNSUPPORTED"),
            ("file.svg", b"<svg />", "ATTACHMENT_UNSUPPORTED"),
            ("file.txt", b"x" * (attachments.MAX_FILE_BYTES + 1), "ATTACHMENT_TOO_LARGE"),
        ]
        for name, data, code in invalid:
            with self.subTest(name=name, code=code):
                self.assertEqual(self.add(name, data)["code"], code)
        self.assertEqual(self.call("attachments.import", noteId="legacy", originalName="data.txt", dataBase64="%%%")
                         ["code"], "INVALID_PARAMS")
        self.assertFalse(self.assets.exists())

        saved = self.add("data.txt", b"original")
        path = self.assets / saved["id"]
        path.write_bytes(b"tampered")
        self.assertEqual(self.call("attachments.preview", id=saved["id"])["code"], "ATTACHMENT_READ_FAILED")
        path.unlink()
        unrelated = self.path.with_name("unrelated.txt")
        unrelated.write_bytes(b"original")
        path.symlink_to(unrelated)
        self.assertEqual(self.call("attachments.preview", id=saved["id"])["code"], "ATTACHMENT_READ_FAILED")

    def test_revision_conflicts_cleanup_and_sqlite_failure_rollback(self):
        main.initialize_database(self.db)
        with self.db:
            self.db.execute("""CREATE TRIGGER reject_attachment AFTER INSERT ON attachments
                BEGIN SELECT RAISE(FAIL, 'synthetic insertion failure'); END""")
        self.assertEqual(self.add("file.txt", b"synthetic")["code"], "INTERNAL_ERROR")
        self.assertEqual(list(self.assets.iterdir()), [])
        self.assertEqual(self.call("attachments.list", noteId="legacy"), [])
        with self.db:
            self.db.execute("DROP TRIGGER reject_attachment")

        saved = self.add("file.txt", b"synthetic")
        attachment_id = saved["id"]
        self.assertEqual(self.update(attachment_id, True, "body")["code"], "INVALID_PARAMS")
        self.assertEqual(self.update(attachment_id, 1, "body", "한" * 501)["code"], "INVALID_PARAMS")
        edit = self.update(attachment_id, 1, "body", "본문 끝")
        self.assertEqual(edit, {**saved, "revision": 2, "purpose": "body", "placementHint": "본문 끝"})
        self.assertEqual(self.update(attachment_id, 1, "excluded")["code"], "CONFLICT")
        self.assertEqual(self.call("attachments.remove", id=attachment_id, expectedRevision=1)["code"], "CONFLICT")
        with self.db:
            self.db.execute("""CREATE TRIGGER reject_removal AFTER DELETE ON attachments
                BEGIN SELECT RAISE(FAIL, 'synthetic removal failure'); END""")
        self.assertEqual(self.call("attachments.remove", id=attachment_id, expectedRevision=2)["code"], "INTERNAL_ERROR")
        self.assertEqual(self.call("attachments.preview", id=attachment_id)["dataBase64"], encoded(b"synthetic"))
        with self.db:
            self.db.execute("DROP TRIGGER reject_removal")
        self.assertEqual(self.call("attachments.remove", id=attachment_id, expectedRevision=2), {"ok": True})
        self.assertEqual(list(self.assets.iterdir()), [])

    def test_restart_repairs_uncommitted_files_and_allows_notes_if_storage_is_unsafe(self):
        main.initialize_database(self.db)
        saved = self.add("file.txt", b"synthetic")
        original = self.assets / saved["id"]
        original.replace(self.assets / f".removed-{saved['id']}")
        (self.assets / f".pending-{uuid4()}").write_bytes(b"partial copy")
        (self.assets / str(uuid4())).write_bytes(b"uncommitted copy")
        (self.assets / f".removed-{uuid4()}").write_bytes(b"committed deletion")
        preview, = self.call_engine(request("preview", "attachments.preview", id=saved["id"]))
        self.assertEqual(preview["dataBase64"], encoded(b"synthetic"))
        self.assertEqual(list(self.assets.iterdir()), [original])

        os.chmod(self.assets, 0o755)
        note, preview, attempted_import = self.call_engine(
            request("note", "notes.save", text="합성 메모", expectedRevision=0),
            request("preview", "attachments.preview", id=saved["id"]),
            request("import", "attachments.import", noteId="legacy", originalName="other.txt", dataBase64=""),
        )
        self.assertEqual(note["text"], "합성 메모")
        self.assertEqual(preview["code"], "ATTACHMENT_READ_FAILED")
        self.assertEqual(attempted_import["code"], "ATTACHMENT_STORAGE_ERROR")

    def test_v3_migration_preserves_existing_drafts_and_note(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            ai_service.initialize(self.db)
            drafts.initialize(self.db)
            self.db.execute("UPDATE working_note SET text='기존 합성 원문', revision=1 WHERE id=1")
            snapshot_id = insert_legacy_snapshot(self.db, 1)
            draft_id = str(uuid4())
            self.db.execute("""
                INSERT INTO drafts (id, note_id, snapshot_id, provider, model, markdown, revision, created_at, updated_at)
                VALUES (?, 'legacy', ?, 'openai', 'sample', '# 기존 내용', 1, 1, 1)
            """, (draft_id, snapshot_id))
            self.db.execute("PRAGMA user_version = 3")
        note, draft, listed = self.call_engine(
            request("original", "notes.get"), request("saved-draft", "drafts.get", id=draft_id),
            request("attachments", "attachments.list", noteId="legacy"),
        )
        self.assertEqual(note, {"text": "기존 합성 원문", "revision": 1})
        self.assertEqual(draft["markdown"], "# 기존 내용")
        self.assertEqual(draft["snapshotId"], snapshot_id)
        self.assertEqual(listed, [])
        self.assertEqual(self.db.execute("PRAGMA user_version").fetchone(), (main.SCHEMA_VERSION,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_generation_sends_only_text_and_code_from_body_or_reference_and_freezes_metadata(self):
        main.initialize_database(self.db)
        self.call("notes.save", text="테스트 원문", expectedRevision=0)
        body = self.add("private-body.py", b"print('body')")
        reference = self.add("private-reference.txt", b"reference source")
        excluded = self.add("private-excluded.txt", b"DO NOT TRANSMIT")
        image = self.add("private-image.png", PNG)
        self.update(body["id"], 1, "body", "첫 단락 뒤")
        self.update(excluded["id"], 1, "excluded")
        self.update(image["id"], 1, "body")
        adapter = self.adapter()
        result = {**adapter.generate.return_value, "markdown": article_response("# 합성 결과", claims=[
            {"text": "합성 참고 자료", "kind": "technical_fact", "source": "attachment:2", "quote": "reference source"},
            {"text": "제외 자료", "kind": "user_fact", "source": "attachment:3", "quote": "DO NOT TRANSMIT"},
        ])}

        def receive(key, model, instructions, user_text):
            self.assertEqual((key, model), ("synthetic-key", "sample"))
            self.assertIn("맥락 확인에만", instructions)
            self.assertEqual(json.loads(user_text), {"note": "테스트 원문", "attachments": [
                {"kind": "code", "purpose": "body", "placementHint": "첫 단락 뒤", "content": "print('body')"},
                {"kind": "text", "purpose": "reference", "placementHint": "", "content": "reference source"},
            ]})
            self.assertNotIn("private-", user_text + instructions)
            self.assertNotIn("synthetic-key", user_text + instructions)
            self.assertNotIn(str(self.path.parent), user_text + instructions)

            # 외부 요청이 진행되는 동안 다른 연결의 첨부 편집·삭제는 계속된다.
            with closing(sqlite3.connect(self.path)) as worker:
                attachments.update_attachment(worker, body["id"], 2, "excluded", "")
                attachments.remove_attachment(worker, reference["id"], 1)
            return result

        adapter.generate.side_effect = receive
        generated = self.generate()
        first_claim, second_claim = generated["generation"]["claims"]
        self.assertEqual((first_claim["status"], first_claim["source"], first_claim["quote"]),
                         ("matched", "attachment:2", "reference source"))
        self.assertEqual((second_claim["status"], second_claim["source"], second_claim["quote"]),
                         ("unverified", None, None))
        records = self.db.execute("""SELECT attachment_id, revision, content_hash, purpose, placement_hint
            FROM draft_attachment_inputs WHERE draft_id = ?""", (generated["draftId"],)).fetchall()
        self.assertCountEqual(records, [
            (body["id"], 2, body["contentHash"], "body", "첫 단락 뒤"),
            (reference["id"], 1, reference["contentHash"], "reference", ""),
            (excluded["id"], 2, excluded["contentHash"], "excluded", ""),
            (image["id"], 2, image["contentHash"], "body", ""),
        ])
        self.assertEqual(self.call("notes.get"), {"text": "테스트 원문", "revision": 1})

    def test_blank_or_oversized_generation_inputs_fail_before_the_adapter(self):
        main.initialize_database(self.db)
        adapter = self.adapter()
        self.add("empty.txt", b"")
        self.add("image.png", PNG)
        self.assertEqual(self.generate(0)["code"], "EMPTY_NOTE")
        adapter.generate.assert_not_called()
        text = self.add("text.txt", b"usable")
        with patch.object(attachments, "MAX_GENERATION_BYTES", 5):
            self.assertEqual(self.generate(0)["code"], "ATTACHMENT_CONTEXT_TOO_LARGE")
        adapter.generate.assert_not_called()
        self.assertIn("draftId", self.generate(0))
        (self.assets / text["id"]).write_bytes(b"corrupted")
        self.assertEqual(self.generate(0)["code"], "ATTACHMENT_READ_FAILED")
        self.assertEqual(adapter.generate.call_count, 1)


if __name__ == "__main__":
    unittest.main()
