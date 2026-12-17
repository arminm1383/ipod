"""Shared load-test utilities; standard library only."""
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PERF = ROOT / 'perf'


def digest(path):
    result = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True, stderr=subprocess.STDOUT).strip()


def write_json(path, value):
    path = Path(path)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, indent=2) + '\n')
    temporary.replace(path)


def source_identity():
    paths = command('git', 'ls-files', '--cached', '--others', '--exclude-standard').splitlines()
    result = hashlib.sha256()
    for name in sorted(set(paths)):
        path = ROOT / name
        if path.is_file():
            result.update(name.encode() + b'\0' + bytes.fromhex(digest(path)))
    return {'commit': command('git', 'rev-parse', 'HEAD'),
            'workingTreeStatus': command('git', 'status', '--short'),
            'sourceTreeSha256': result.hexdigest(),
            'trackedDiffSha256': hashlib.sha256(command('git', 'diff', '--binary', 'HEAD').encode()).hexdigest()}
