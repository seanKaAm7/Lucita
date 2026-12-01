#!/usr/bin/env python3
"""패키지 복제본에서 공급자와 키체인만 교체하는 오프라인 테스트 엔진."""

import hashlib
import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


def fingerprint(key):
    return hashlib.sha256(key.encode("ascii")).hexdigest()


class FixtureKeychain:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path)) as database, database:
            database.execute("CREATE TABLE IF NOT EXISTS e2e_credentials (provider TEXT PRIMARY KEY, fingerprint TEXT)")

    def _lookup(self, provider):
        with closing(sqlite3.connect(self.path)) as database:
            return database.execute("SELECT fingerprint FROM e2e_credentials WHERE provider = ?", (provider,)).fetchone()

    def has_key(self, provider):
        return self._lookup(provider) is not None

    def get_key(self, provider):
        row = self._lookup(provider)
        if row is None:
            raise RequestError("KEY_NOT_FOUND", "합성 키가 등록되어 있지 않습니다.")
        return row[0]

    def set_key(self, provider, key):
        if not key.startswith("devlog-e2e-"):
            raise RequestError("INVALID_PARAMS", "검수에는 합성 키가 필요합니다.")
        with closing(sqlite3.connect(self.path)) as database, database:
            database.execute("INSERT OR REPLACE INTO e2e_credentials VALUES (?, ?)", (provider, fingerprint(key)))

    def delete_key(self, provider):
        with closing(sqlite3.connect(self.path)) as database, database:
            database.execute("DELETE FROM e2e_credentials WHERE provider = ?", (provider,))


class FixtureProvider:
    def __init__(self, label, models_by_key, tokens):
        self.label = label
        self.models_by_fingerprint = {fingerprint(key): models for key, models in models_by_key.items()}
        self.tokens = tokens

    def list_models(self, key):
        try:
            return self.models_by_fingerprint[key]
        except KeyError:
            raise RequestError("AI_AUTH", "합성 키 인증에 실패했습니다.") from None

    def generate(self, key, model, instructions, text):
        conditions = json.loads(instructions.splitlines()[-1])
        if (model not in self.list_models(key) or "중첩 리스트" not in text
                or conditions["mustInclude"] != "얕은 복사" or conditions["exclude"] != "측정하지 않은 시간"):
            raise RequestError("INVALID_PARAMS", "합성 메모와 작성 조건을 확인하세요.")
        return {
            "markdown": "# 리스트 복사 실험\n\n합성 초안입니다. 얕은 복사에서는 중첩 리스트를 공유합니다.",
            "model": model, **dict(zip(("inputTokens", "outputTokens", "totalTokens"), self.tokens)),
        }


if __name__ == "__main__":
    source = os.getenv("DEVLOG_AI_E2E_ENGINE_SOURCE")
    if not source or len(sys.argv) != 3 or sys.argv[1] != "--db":
        sys.exit("AI 검수 엔진 실행 형식을 확인하세요.")
    db_path = Path(sys.argv[2]).resolve()
    if (db_path.name != "devlog.sqlite3" or db_path.parent.name != "fixture-profile"
            or not db_path.parent.parent.name.startswith("devlog-ai-e2e-")):
        sys.exit("AI 검수 엔진은 전용 프로필에서만 실행합니다.")

    sys.path.insert(0, source)
    import ai_service
    import main
    from errors import RequestError

    ai_service.keychain = FixtureKeychain(db_path)
    ai_service.ai_providers.PROVIDERS = {
        "openai": FixtureProvider("OpenAI", {
            "devlog-e2e-openai-first": ["fixture-first"],
            "devlog-e2e-openai-replacement": ["fixture-text", "fixture-text-small"],
        }, (17, 9, 26)),
        "gemini": FixtureProvider("Gemini", {
            "devlog-e2e-gemini": ["fixture-gemini"],
        }, (None, 6, None)),
    }
    sys.exit(main.main())
