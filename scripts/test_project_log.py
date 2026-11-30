import concurrent.futures
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

class JournalTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.script = self.root / 'scripts/project_log.py'
        self.script.parent.mkdir()
        shutil.copyfile(Path(__file__).with_name('project_log.py'), self.script)

    def invoke(self, *args, body='', ok=True):
        p = subprocess.run([sys.executable, str(self.script), *args], input=body,
                           capture_output=True, text=True)
        self.assertEqual(p.returncode == 0, ok, p.stderr)
        return p.stdout.strip()

    def test_append_restart_unicode_and_concurrency(self):
        original = '따옴표"\n별표 */ 백틱` 한글 \U0001f4dd'
        self.invoke('start', body=original)
        journal = self.root / 'user_log.js'
        first = journal.read_bytes()
        self.assertEqual(json.loads(first.decode().splitlines()[2][4:]), original)
        self.invoke('ask','1',body='확인')
        self.invoke('finish','1',body='성공')
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            ids = list(executor.map(lambda _: self.invoke('start',body='token=example-secret'), range(8)))
        self.assertEqual(set(map(int,ids)), set(range(2,10)))
        self.invoke('stop','2')
        self.invoke('fail','3')
        self.assertTrue(journal.read_bytes().startswith(first))
        self.assertNotIn(b'example-secret', journal.read_bytes())
        subprocess.run(['node','--check',journal],check=True)
        with journal.open('ab') as f:
            f.write(b'/*')
        damaged = journal.read_bytes()
        self.invoke('start',ok=False)
        self.assertEqual(journal.read_bytes(),damaged)

    def test_patch_order(self):
        self.invoke('patch','T00',body='구조 확정')
        notes = self.root / 'PATCH_NOTES.js'
        first = notes.read_bytes()
        self.invoke('patch','T04',body='통합 */')
        both = notes.read_bytes()
        self.assertTrue(both.endswith(first))
        self.invoke('patch','T00',body='중복',ok=False)
        self.assertEqual(notes.read_bytes(),both)
        subprocess.run(['node','--check',notes],check=True)
