#!/usr/bin/env python3
"""Measure real WebView hydration on existing libraries without requiring a file picker."""
import argparse
import json
import shutil
import statistics
from pathlib import Path
from common import PERF, digest, source_identity, write_json
from run import await_report, stop, hardware


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--databases', type=Path, required=True, help='Repository profile with repetition-count.sqlite3 files')
    parser.add_argument('--output', type=Path, required=True, help='New directory, never overwritten')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    write_json(args.output / 'environment.json', {'binary': str(args.binary.resolve()),
        'binarySha256': digest(args.binary), 'currentSource': source_identity(), 'hardware': hardware(),
        'scope': 'Real desktop WebView: library hydration/metadata creation/grouping; excludes process boot before React effect and excludes manual sound playback. Fresh process and copied saved database; OS caches may be warm.'})
    rows = []
    abort = False
    try:
        for repetition in range(3):
            sizes = [1, 10, 50, 100]
            for count in sizes[repetition:] + sizes[:repetition]:
                directory = args.output / f'{repetition}-{count:03}'
                directory.mkdir()
                source = args.databases / f'{repetition}-{count}.sqlite3'
                shutil.copy2(source, directory / 'library.sqlite3')
                write_json(directory / 'run-config.json', {'runId': directory.name, 'count': count, 'phase': 'relaunch'})
                state, process, reader = await_report(args.binary.resolve(), directory, 'relaunch')
                try:
                    result = json.loads((directory / 'relaunch.json').read_text()) if state['status'] == 'complete' else {}
                    startup = result.get('startup', {})
                    state['count'] = count
                    state['repetition'] = repetition + 1
                    state['hydrationMs'] = startup.get('hydrationMs')
                    state['correctCount'] = len(startup.get('songIds', [])) == count
                    state['mediaProbe'] = startup.get('mediaProbe', 'not implemented in this build')
                    write_json(directory / 'result.json', state)
                    rows.append({key: value for key, value in state.items() if key != 'samples'})
                    print(f'{count} songs, repetition {repetition + 1}: {state["status"]}, hydration {state["hydrationMs"]} ms', flush=True)
                    if state['status'] != 'complete' or not state['correctCount']:
                        abort = True
                        break
                finally:
                    stop(process)
                    reader.join(timeout=2)
            if abort:
                break
    finally:
        write_json(args.output / 'measurements.json', {'measurements': rows})
        lines = ['# Saved-library desktop startup', '', '| Songs | Completed runs | Median hydration ms | Range ms |', '|---|---|---|---|']
        for count in [1, 10, 50, 100]:
            times = [row['hydrationMs'] for row in rows if row['count'] == count and row['status'] == 'complete']
            lines.append(f'| {count} | {len(times)}/3 | {statistics.median(times) if times else "unavailable"} | {f"{min(times)}–{max(times)}" if times else "unavailable"} |')
        lines += ['', 'The timer starts at the React startup effect, not process launch. Details and memory samples are in each run. Incomplete runs are retained; no missing measurements are replaced with zero. Desktop sound playback is not automatically asserted.']
        (args.output / 'REPORT.md').write_text('\n'.join(lines) + '\n')
        print(f'Restart report: {args.output / "REPORT.md"}')


if __name__ == '__main__':
    main()
