"""v9과 v10 패키지 엔진 사이의 저장 데이터와 검수 이력을 임시 DB에서 검사한다."""
import json
import sqlite3
import subprocess
import sys
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "release/mac-arm64/DevLog Agent.app/Contents/Resources/engine/devlog-engine"


@contextmanager
def engine(executable, db):
    with subprocess.Popen([executable, "--db", db], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8") as child:
        def invoke(method, **params):
            child.stdin.write(json.dumps({"id": "upgrade", "method": method, "params": params}) + "\n")
            child.stdin.flush()
            reply = json.loads(child.stdout.readline())
            assert "error" not in reply, reply.get("error")
            return reply["result"]
        try:
            yield invoke
        finally:
            child.stdin.close()
            assert child.wait(timeout=10) == 0


def check(previous_engine, db):
    fixture = json.loads((ROOT / "contracts/fixtures/writing-constraints.json").read_text(encoding="utf-8"))
    with engine(previous_engine, db) as call:
        original = call("notes.save", expectedRevision=0, text=fixture["text"].replace("\n", "\r\n"))
        style = call("style.save", expectedVersion=0, rules="짧은 예시로 시작한다.", examples=["복사하면 어떻게 될까?"])
        preset = call("presets.create", name="합성 메모", rules="비교부터 적는다.", articleType="기술 비교")
        request = dict(noteId="legacy", mustInclude="복사", exclude="비공개 문구", instructions="짧게",
                       presetId=preset["id"], presetVersion=1, articleType="코드 분석")
        old = call("requests.save", expectedRevision=0, **request)
        snapshot = call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=1)
        call("presets.edit", id=preset["id"], name="새 설정", rules="예시", expectedVersion=1, articleType="TIL")
        presets = call("presets.list")
        generation = {"articleType": "코드 분석", "title": "이전 제목", "tags": ["합성"], "claims": []}
        # v9의 생성 결과를 재현한다. 공급자나 실제 Keychain에 연결하지 않는다.
        with closing(sqlite3.connect(db)) as conn, conn:
            assert conn.execute("PRAGMA user_version").fetchone() == (9,)
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("INSERT INTO drafts VALUES ('d','legacy',?,'gemini','fixture','기존 초안',1,1,1)",
                         (snapshot["snapshotId"],))
            conn.execute("INSERT INTO draft_blocks VALUES ('block','d',0,'paragraph','기존 초안',0)")
            conn.execute("INSERT INTO draft_versions VALUES ('d',1,1,'generate',NULL,'기존 초안')")
            conn.execute("INSERT INTO draft_version_blocks VALUES ('d',1,0,'block','paragraph','기존 초안',0)")
            conn.execute("INSERT INTO draft_generation VALUES ('d',?)", (json.dumps(generation),))
            conn.execute("INSERT INTO ai_usage VALUES (1,'gemini','fixture',5,3,8,?,1)", (snapshot["snapshotId"],))
        draft = call("drafts.save", id="d", expectedRevision=1, markdown="값을 복사했다.")
        history = call("drafts.versions", id="d")
        usage = call("ai.usage")

    with engine(PACKAGE, db) as call:
        assert call("requests.get", noteId="legacy") == {**old, "constraints": []}
        migrated = call("drafts.get", id="d")
        assert {key: value for key, value in migrated.items() if key != "constraintResults"} == draft
        assert [item["state"] for item in migrated["constraintResults"]] == ["needs_confirmation"] * 2
        confirmed = call("drafts.reviewConstraint", id="d", expectedRevision=2, constraintId="legacy-include",
                         expectedReviewRevision=0, action="confirm", blockId=draft["blocks"][0]["id"])
        assert confirmed["constraintResults"][0]["state"] == "fulfilled"
        updated = call("requests.save", expectedRevision=1, constraints=fixture["constraints"], **request)
        assert updated["constraints"] == fixture["constraints"]
        assert call("requests.snapshot", noteId="legacy", noteRevision=1, requestRevision=1) == {
            **snapshot, "constraints": []}
    with engine(PACKAGE, db) as call:
        assert call("drafts.get", id="d") == confirmed
        assert call("requests.get", noteId="legacy") == updated
        assert call("drafts.versions", id="d") == history
        assert call("notes.get") == original
        assert call("style.get") == style
        assert call("presets.list") == presets
        assert call("ai.usage") == usage
    with closing(sqlite3.connect(db)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (10,)
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        check(Path(sys.argv[1]).resolve(), Path(folder) / "fixture.sqlite3")
    print("v9→v10 패키지 이전과 재실행 통과. 원본·작성 버전·문체·초안·이력·사용량·검수 확인과 무결성 검증.")
