import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

import ai_service
import main
import writing
import library
from errors import RequestError


class ProviderWorkflow(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name) / "notes.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        # 이전 버전 DB를 실제 메모·작성 조건과 함께 구성한다.
        with self.db:
            library.initialize(self.db)
            writing.initialize(self.db)
            writing.init_request(self.db, "legacy")
            self.db.execute("UPDATE working_note SET text='학습 기록', revision=1 WHERE id=1")
            self.db.execute("PRAGMA user_version=1")
        main.initialize_database(self.db)
        self.adapters = {p: Mock(label=p) for p in ("openai", "gemini", "future")}
        self.enterContext(patch.dict(ai_service.ai_providers.PROVIDERS, self.adapters, clear=True))
        self.vault = self.enterContext(patch.object(ai_service, "keychain"))
        self.vault.has_key.return_value = True
        self.vault.get_key.side_effect = lambda provider: "synthetic-" + provider

    def call(self, method, **kwargs):
        return main.invoke(self.db, "ai." + method, kwargs)

    def generate(self, provider, model="sample"):
        return self.call("generate", noteId="legacy", revision=1, requestRevision=0, provider=provider, model=model)

    def test_selection_usage_and_snapshot_survive_restart(self):
        self.assertIsNone(self.call("settings")["selection"])
        self.assertEqual(len(self.call("settings")["providers"]), 3)
        self.call("saveKey", provider="future", key="synthetic-future")
        self.vault.set_key.assert_called_once_with("future","synthetic-future")
        for provider, counts in (("openai",(3,4,7)),("gemini",(None,None,None)),("future",(0,2,2))):
            adapter = self.adapters[provider]
            adapter.list_models.return_value = ["sample"]
            self.assertEqual(self.call("test",provider=provider), {"models":["sample"]})
            self.call("select", provider=provider, model="sample")
            adapter.generate.return_value = dict(markdown="모의 초안", model="sample", inputTokens=counts[0],
                                                 outputTokens=counts[1], totalTokens=counts[2])
            self.assertEqual(self.generate(provider)["markdown"], "모의 초안")
            secret, model, instructions, text = adapter.generate.call_args.args
            self.assertEqual((secret,model,text),("synthetic-"+provider,"sample","학습 기록"))
            self.assertIn("mustInclude",instructions)
        with closing(sqlite3.connect(self.path)) as reopened:
            rows = ai_service.usage(reopened)
            self.assertEqual(ai_service.selected(reopened), {"provider":"future","model":"sample"})
            self.assertEqual([(r["provider"],r["totalTokens"],r["missingUsage"]) for r in rows],
                             [("future",2,0),("gemini",None,1),("openai",7,0)])
            self.assertEqual(library.get_note(reopened, "legacy")["text"], "학습 기록")
            self.assertNotIn("synthetic-", "\n".join(reopened.iterdump()))

    def test_stale_or_failed_generation_never_switches_provider(self):
        self.call("select",provider="gemini",model="sample")
        with self.assertRaises(RequestError):
            self.generate("openai")
        with self.assertRaises(RequestError):
            self.call("generate",noteId="legacy",revision=0,requestRevision=0,provider="gemini",model="sample")
        self.vault.get_key.assert_not_called()
        self.adapters["gemini"].generate.side_effect = RequestError("AI_AUTH","인증 실패")
        with self.assertRaisesRegex(RequestError, "인증 실패"):
            self.generate("gemini")
        self.adapters["openai"].generate.assert_not_called()
        self.assertEqual(self.call("usage"), [])
