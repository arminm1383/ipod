#!/usr/bin/env python3
"""Run the desktop initial-import baseline. Select files in the real native picker."""
import argparse
import datetime
import json
import os
import platform
import queue
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
from pathlib import Path
from common import ROOT, PERF, command, digest, source_identity, write_json
from verify import verify_database


def schedule(smoke=False):
    if smoke:
        return [('smoke', 1)]
    sizes = [1, 10, 50, 100]
    return [('warmup', 1)] + [(f'repeat-{repeat + 1}', count)
        for repeat in range(3) for count in sizes[repeat:] + sizes[:repeat]]


def system_free_percent():
    try:
        if platform.system() == 'Darwin':
            text = command('memory_pressure', '-Q')
            match = re.search(r'System-wide memory free percentage:\s*(\d+)%', text)
            return float(match[1]) if match else None
        if platform.system() == 'Linux':
            values = {line.split(':')[0]: int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines() if len(line.split()) >= 2}
            return 100 * values['MemAvailable'] / values['MemTotal']
    except (OSError, subprocess.SubprocessError, KeyError, ValueError):
        pass
    return None


def sample_memory(pid):
    """Only attribute WebKit helpers if their ancestry actually reaches the app PID."""
    rows = {}
    try:
        for line in command('ps', '-axo', 'pid=,ppid=,rss=,command=').splitlines():
            fields = line.strip().split(None, 3)
            if len(fields) == 4:
                process, parent, rss, name = fields
                rows[int(process)] = (int(parent), int(rss) * 1024, name)
    except (OSError, subprocess.SubprocessError, ValueError):
        return {'nativeRssBytes': None, 'webviewRssBytes': None, 'webviewPids': [], 'systemFreePercent': system_free_percent()}
    descendants = {pid}
    while True:
        following = descendants | {process for process, (parent, _, _) in rows.items() if parent in descendants}
        if following == descendants:
            break
        descendants = following
    helpers = [process for process in descendants - {pid} if process in rows and re.search(r'WebKit|WebContent|WebProcess', rows[process][2], re.I)]
    return {'nativeRssBytes': rows.get(pid, (None, None, None))[1],
            'webviewRssBytes': sum(rows[p][1] for p in helpers) if helpers else None,
            'webviewPids': sorted(helpers), 'systemFreePercent': system_free_percent()}


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def launch(binary, directory, phase):
    config = json.loads((directory / 'run-config.json').read_text())
    config['phase'] = phase
    write_json(directory / 'run-config.json', config)
    events = queue.Queue()
    process = subprocess.Popen([str(binary)], cwd=ROOT,
        env={**os.environ, 'IPOD_LOAD_TEST_DIR': str(directory)}, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True)
    def drain():
        with (directory / f'{phase}.log').open('w') as log:
            for line in process.stdout:
                log.write(line)
                log.flush()
                events.put(line.strip())
    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    return process, events, reader


def await_report(binary, directory, phase, folder=None):
    process, events, reader = launch(binary, directory, phase)
    samples = []
    launched = time.monotonic()
    started = None
    ready = False
    next_sample = 0
    target = directory / ('frontend.json' if phase == 'import' else 'relaunch.json')
    state = {'status': 'incomplete', 'reason': '', 'phase': phase}
    try:
        while True:
            now = time.monotonic()
            while not events.empty():
                event = events.get_nowait()
                if event == 'IPOD_LOAD_TEST_STARTED':
                    started = now
            if not ready and (directory / 'ready.json').exists():
                ready = True
                if phase == 'import':
                    print(f'\nReady: {directory.name}\nOpen MENU, click Upload, navigate to:\n  {folder}\nand select ALL MP3s in that folder. Do not interact again until completion.\n', flush=True)
            if now >= next_sample:
                sample = sample_memory(process.pid)
                sample.update({'elapsedMs': (now - launched) * 1000,
                               'importElapsedMs': (now - started) * 1000 if started else None})
                samples.append(sample)
                next_sample = now + 1
                if sample['systemFreePercent'] is not None and sample['systemFreePercent'] < 20:
                    state['reason'] = 'System free-memory indicator below 20%'
                    break
            if target.exists():
                final_sample = sample_memory(process.pid)
                final_sample.update({'elapsedMs': (time.monotonic() - launched) * 1000, 'importElapsedMs': (time.monotonic() - started) * 1000 if started else None})
                samples.append(final_sample)
                state.update(status='complete', reason='')
                break
            if process.poll() is not None:
                state['reason'] = f'App exited before exporting diagnostics (code {process.returncode})'
                break
            if started is not None and now - started > 600:
                state['reason'] = 'Import exceeded ten minutes'
                break
            if not ready and now - launched > 120:
                state['reason'] = 'Startup diagnostics not ready after two minutes; check build feature/config and log'
                break
            if ready and started is None and now - launched > 720:
                state['reason'] = 'No file selection/report received within twelve minutes'
                break
            time.sleep(.05)
    except KeyboardInterrupt:
        state['reason'] = 'Interrupted by operator'
    finally:
        if state['status'] != 'complete' or phase == 'import':
            stop(process)
            reader.join(timeout=2)
        state['samples'] = samples
        state['memoryAttribution'] = 'Native PID plus descendant WebKit PIDs only. XPC/reparented helpers cannot be attributed and are unavailable, not zero.'
        state['systemMemoryIndicator'] = 'macOS memory_pressure free percentage; Linux MemAvailable/MemTotal. Not a JavaScript heap measurement.'
    return state, process, reader


def hardware():
    result = {'platform': platform.platform(), 'machine': platform.machine(), 'cpu': platform.processor(),
              'availableDiskBytes': shutil.disk_usage(PERF).free, 'memorySamplingIntervalMs': 1000}
    if platform.system() == 'Darwin':
        for key, setting in [('physicalMemoryBytes', 'hw.memsize'), ('cpuModel', 'machdep.cpu.brand_string')]:
            try:
                result[key] = command('sysctl', '-n', setting)
            except subprocess.SubprocessError:
                result[key] = None
    return result


def run(args):
    manifest_path = args.fixtures.resolve() / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    if not args.smoke and not manifest['baseline']:
        raise SystemExit('Full baseline requires the default 100 four-minute fixtures; use --smoke for harness checks.')
    receipt_path = PERF / 'build.json'
    receipt = json.loads(receipt_path.read_text())
    binary = Path(receipt['binary'])
    if receipt['profile'] != 'release' or digest(binary) != receipt['binarySha256']:
        raise SystemExit('Binary does not match the release load-test receipt. Run load-test:build again.')
    if source_identity() != receipt['source']:
        raise SystemExit('Source differs from the build receipt. Rebuild before testing.')
    for song in manifest['songs']:
        if digest(args.fixtures / 'corpus' / song['filename']) != song['sha256']:
            raise SystemExit(f'Fixture hash mismatch: {song["filename"]}')
    suite_id = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8]
    suite = PERF / 'results' / suite_id
    suite.mkdir(parents=True)
    write_json(suite / 'suite.json', {'suiteId': suite_id, 'smoke': args.smoke, 'hardware': hardware(),
        'build': receipt, 'fixtureManifestSha256': digest(manifest_path), 'fixtureManifest': manifest,
        'cachePolicy': 'Fresh app process/database each run; OS caches are not flushed and may be warm.'})
    try:
        for sequence, (repetition, count) in enumerate(schedule(args.smoke)):
            directory = suite / f'{sequence:02}-{repetition}-{count:03}'
            directory.mkdir()
            write_json(directory / 'run-config.json', {'runId': directory.name, 'count': count, 'phase': 'import'})
            state, _, _ = await_report(binary, directory, 'import', args.fixtures.resolve() / f'batch-{count:03}')
            state.update({'count': count, 'repetition': repetition})
            try:
                if state['status'] == 'complete':
                    frontend = json.loads((directory / 'frontend.json').read_text())
                    valid = (frontend.get('selectedCount') == count and frontend.get('expectedCount') == count and frontend.get('imported') == count
                        and not frontend.get('error') and not frontend.get('duplicates') and not frontend.get('skipped')
                        and frontend.get('startup', {}).get('songIds') == []
                        and len(frontend.get('files', [])) == count
                        and all((row.get('native') or {}).get('runId') == directory.name
                                and row['native'].get('sequence') == row['sequence'] for row in frontend.get('files', [])))
                    state['frontendChecksPassed'] = valid
                    verification = verify_database(directory / 'library.sqlite3', manifest['songs'][:count])
                    if sorted(frontend.get('songIds', [])) != verification['songIds'] or sorted(frontend.get('albumIds', [])) != verification['albumIds']:
                        verification['errors'].append('Rendered song/album IDs differ from database IDs')
                        verification['passed'] = False
                    state['verification'] = verification
                    with sqlite3.connect((directory / 'library.sqlite3').as_uri() + '?mode=ro', uri=True) as connection:
                        state['sqlite'] = {key: connection.execute(f'PRAGMA {key}').fetchone()[0]
                            for key in ['user_version', 'journal_mode', 'synchronous', 'page_size']}
                        # foreign_keys is connection-local; production enforcement is covered by native tests.
                    state['databaseBytes'] = (directory / 'library.sqlite3').stat().st_size
                    if valid and verification['passed']:
                        (directory / 'ready.json').unlink()
                        relaunch, process, reader = await_report(binary, directory, 'relaunch')
                        state['relaunch'] = relaunch
                        try:
                            if relaunch['status'] == 'complete':
                                restored = json.loads((directory / 'relaunch.json').read_text())['startup']
                                state['relaunchChecksPassed'] = restored['songIds'] == verification['songIds'] and restored['albumIds'] == verification['albumIds']
                                state['mediaProbe'] = restored.get('mediaProbe')
                                if state['mediaProbe']:
                                    state['relaunchChecksPassed'] = state['relaunchChecksPassed'] and all(probe.get('status') == 'passed' for probe in state['mediaProbe'].values())
                                if not args.skip_playback:
                                    print('Outside timed measurement: open MENU and play the first and last imported songs.\nUse album browsing and track skipping to reach the last song.')
                                    verdict = input('Playback result [pass/fail/skip]: ').strip().lower()
                                    state['manualPlayback'] = verdict if verdict in ['pass', 'fail', 'skip'] else 'skip'
                                else:
                                    state['manualPlayback'] = 'not performed (--skip-playback)'
                        finally:
                            stop(process)
                            reader.join(timeout=2)
            except (OSError, ValueError, KeyError, sqlite3.Error) as error:
                state.update(status='incomplete', reason=f'Post-import validation failed: {error}')
            except (KeyboardInterrupt, EOFError):
                state.update(status='incomplete', reason='Operator interrupted post-import checks')
            write_json(directory / 'result.json', state)
            print(f'Saved {directory / "result.json"}', flush=True)
            if state['status'] != 'complete' or not state.get('frontendChecksPassed') or not state.get('verification', {}).get('passed') or not state.get('relaunchChecksPassed') or state.get('manualPlayback') == 'fail':
                print('Stopping suite after an incomplete/incorrect run; artifacts retained.')
                break
    finally:
        subprocess.run([os.sys.executable, str(ROOT / 'scripts/load-test/report.py'), str(suite)], check=True)
    print(f'Suite retained at {suite}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixtures', type=Path, default=PERF / 'fixtures')
    parser.add_argument('--smoke', action='store_true', help='One tiny run only; never included in baseline statistics')
    parser.add_argument('--skip-playback', action='store_true', help='Explicitly record manual playback as not performed')
    run(parser.parse_args())


if __name__ == '__main__':
    main()
