"""관리자 전용 프로젝트 기록. 가변 내용은 stdin으로 전달한다."""
import argparse
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HEADER = re.compile(r'^\[Log #(\d+)\] \[[^\n\]]+\] \[(시작|완료|중단|실패|확인)\]$')
SECRETS = re.compile(r'(?i)(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]+|(?:password|api[_ -]?key|token|비밀번호)\s*[:=]\s*[^\s,;]+)')
END = '\n*/\n'

def local_file(name):
    path = ROOT / name
    if path.is_symlink() or path.resolve() != path:
        raise ValueError('프로젝트 내부의 일반 경로만 허용합니다.')
    return path

def safe_json(value):
    # 입력에 제3자 개인정보가 포함되어 있으면 호출자가 먼저 마스킹한다.
    masked = SECRETS.sub('[인증 정보 마스킹]', value)
    return json.dumps(masked, ensure_ascii=False).replace('*/', r'\u002a/')

def entries(raw):
    records = {}
    if raw:
        for block in raw.split(END)[:-1]:
            lines = block.splitlines()
            h = HEADER.fullmatch(lines[1]) if len(lines) == 3 and lines[0] == '/*' else None
            if not h or not lines[2].startswith('내용: '):
                raise ValueError('잘못된 기록 형식')
            json.loads(lines[2][4:])
            i, state = int(h[1]), h[2]
            if state == '시작' and i != max(records, default=0) + 1:
                raise ValueError('요청 번호 충돌')
            if state != '시작' and records.get(i) not in ('시작', '확인'):
                raise ValueError('종료 상태 충돌')
            records[i] = state
        if not raw.endswith(END):
            raise ValueError('불완전한 기록. 원본을 보존하고 중지합니다.')
    return records

def run(action, key, value):
    folder = local_file('.devlog-local')
    folder.mkdir(mode=0o700, exist_ok=True)
    lock = local_file('.devlog-local/journal.lock')
    with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'r+') as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        path = local_file('user_log.js')
        records = entries(path.read_bytes().decode() if path.exists() else '')
        last = max(records, default=0)
        if action == 'current':
            return last
        now = datetime.now().astimezone().isoformat(sep=' ', timespec='seconds')
        now = now[:19] + ' ' + now[19:]
        if action == 'patch':
            if not key or not re.fullmatch(r'[A-Za-z0-9_.-]+', key):
                raise ValueError('패치 ID 필요')
            notes = local_file('PATCH_NOTES.js')
            old = notes.read_bytes() if notes.exists() else b''
            marker = f'[관련 티켓: {key}]'
            if any(line.endswith(marker) and line.startswith('[') for line in old.decode().splitlines()):
                raise ValueError('이미 기록된 패치')
            block = f'/*\n[{now}] {marker}\n내용: {safe_json(value)}\n*/\n'
            with tempfile.NamedTemporaryFile(dir=ROOT, prefix='.patch-', suffix='.tmp', delete=False) as tmp:
                try:
                    tmp.write(block.encode() + old)
                    tmp.flush()
                    os.fsync(tmp.fileno())
                    os.replace(tmp.name, notes)
                finally:
                    Path(tmp.name).unlink(missing_ok=True)
            return key
        states = {'start':'시작','finish':'완료','stop':'중단','fail':'실패','ask':'확인'}
        i = last + 1 if action == 'start' else int(key)
        if action != 'start' and records.get(i) not in ('시작', '확인'):
            raise ValueError('진행 중인 요청 번호 필요')
        block = f'/*\n[Log #{i}] [{now}] [{states[action]}]\n내용: {safe_json(value)}\n*/\n'
        with os.fdopen(os.open(path, os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600), 'ab') as out:
            out.write(block.encode())
            out.flush()
            os.fsync(out.fileno())
        return i

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices='start finish stop fail ask current patch'.split())
    parser.add_argument('key', nargs='?')
    args = parser.parse_args()
    print(run(args.action, args.key, '' if args.action == 'current' else sys.stdin.read()))
