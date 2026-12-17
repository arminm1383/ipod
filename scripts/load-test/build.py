#!/usr/bin/env python3
"""Build the real, optimized test app and save a reproducibility receipt."""
import os
import sys
import subprocess
from common import ROOT, PERF, digest, source_identity, write_json, command


def main():
    before = source_identity()
    env = {**os.environ, 'VITE_IPOD_LOAD_TEST': '1'}
    packaging = ['--bundles', 'app'] if sys.platform == 'darwin' else ['--no-bundle']
    subprocess.run(['npm', 'run', 'tauri', '--', 'build', '--features', 'load-test',
                    *packaging, '--config', str(ROOT / 'scripts/load-test/tauri.conf.json')],
                   cwd=ROOT, env=env, check=True)
    after = source_identity()
    if before != after:
        raise SystemExit('Source changed during build. Rebuild before benchmarking.')
    binary = ROOT / 'src-tauri/target/release/pocket-ipod'
    if sys.platform == 'darwin':
        binary = ROOT / 'src-tauri/target/release/bundle/macos/iPod.app/Contents/MacOS/pocket-ipod'
    if os.name == 'nt':
        binary = binary.with_suffix('.exe')
    PERF.mkdir(exist_ok=True)
    write_json(PERF / 'build.json', {'profile': 'release', 'feature': 'load-test',
        'binary': str(binary), 'binarySha256': digest(binary), 'source': after,
        'node': command('node', '--version'), 'rust': command('rustc', '--version')})
    print(f'Build receipt: {PERF / "build.json"}')


if __name__ == '__main__':
    main()
