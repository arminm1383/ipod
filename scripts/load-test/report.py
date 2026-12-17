#!/usr/bin/env python3
"""Generate CSV, per-run summaries, and a comparable Markdown baseline report."""
import argparse
import csv
import json
import statistics
from pathlib import Path
from common import PERF, write_json


def percentile(values, fraction=.95):
    if len(values) < 20:
        return None
    import math
    return sorted(values)[math.ceil(len(values) * fraction) - 1]


def distribution(values):
    return {'count': len(values), 'median': statistics.median(values) if values else None,
            'min': min(values) if values else None, 'max': max(values) if values else None,
            'p95': percentile(values)}


def memory_summary(samples, key):
    values = [sample[key] for sample in samples if sample.get(key) is not None]
    return {'baselineBytes': values[0] if values else None, 'peakSampledBytes': max(values) if values else None,
            'growthBytes': max(values) - values[0] if values else None,
            'availableSamples': len(values)}


def report(suite):
    config = json.loads((suite / 'suite.json').read_text())
    runs = []
    for path in sorted(suite.glob('*/result.json')):
        state = json.loads(path.read_text())
        frontend_path = path.parent / 'frontend.json'
        front = json.loads(frontend_path.read_text()) if frontend_path.exists() else {}
        rows = front.get('files', [])
        flattened = []
        stages = {}
        for row in rows:
            native = row.get('native') or {}
            flat = {key: value for key, value in row.items() if key != 'native'}
            flat.update({f'native_{key}': value for key, value in native.items() if key != 'stages'})
            flat.update((f'native_{key}', value) for key, value in native.get('stages', {}).items())
            flat['fileLatencyMs'] = row['endMs'] - row['startMs'] if 'endMs' in row else None
            flattened.append(flat)
            for key, value in native.get('stages', {}).items():
                stages[key] = stages.get(key, 0) + value
        if flattened:
            with (path.parent / 'files.csv').open('w', newline='') as target:
                writer = csv.DictWriter(target, sorted({key for row in flattened for key in row}))
                writer.writeheader()
                writer.writerows(flattened)
        samples = state.get('samples', [])
        before = [sample for sample in samples if sample.get('importElapsedMs') is None]
        during = [sample for sample in samples if sample.get('importElapsedMs') is not None]
        import_samples = before[-1:] + during
        total = front.get('totalMs')
        summary = {'runId': path.parent.name, 'count': state['count'], 'repetition': state['repetition'],
            'status': state['status'], 'reason': state.get('reason'), 'totalMs': total,
            'songsPerSecond': front.get('imported', 0) * 1000 / total if total else None,
            'sourceMiBPerSecond': front.get('sourceBytes', 0) * 1000 / total / 1048576 if total else None,
            'nativeStagesTotalMs': stages, 'groupMs': front.get('groupMs'), 'presentationMs': front.get('presentationMs'),
            'fileLatenciesMs': [row['fileLatencyMs'] for row in flattened if row['fileLatencyMs'] is not None],
            'fileLatencyMs': distribution([row['fileLatencyMs'] for row in flattened if row['fileLatencyMs'] is not None]),
            'frontendStageTotalsMs': {key: sum(row.get(key, 0) or 0 for row in rows)
                for key in ['readMs', 'prepareMs', 'ipcRoundTripMs', 'hydrateMs', 'transferResidualMs']},
            'firstVisibleMs': front.get('firstVisibleMs'), 'heartbeat': front.get('heartbeat'), 'firstCommitObservedMs': front.get('firstCommitObservedMs'),
            'nativeFirstCommitFromBeginMs': front.get('nativeFirstCommitFromBeginMs'),
            'nativeMemory': memory_summary(import_samples, 'nativeRssBytes'),
            'webviewMemory': memory_summary(import_samples, 'webviewRssBytes'),
            'correctnessPassed': bool(state.get('frontendChecksPassed') and state.get('verification', {}).get('passed') and state.get('relaunchChecksPassed')),
            'manualPlayback': state.get('manualPlayback', 'not performed'),
            'imported': front.get('imported'), 'duplicates': front.get('duplicates'), 'skipped': front.get('skipped'), 'error': front.get('error')}
        write_json(path.parent / 'summary.json', summary)
        runs.append(summary)
    groups = {}
    for count in [1, 10, 50, 100]:
        measured = [run for run in runs if run['count'] == count and run['repetition'].startswith('repeat-') and run['status'] == 'complete' and run['totalMs'] is not None]
        groups[count] = {'durationMs': distribution([run['totalMs'] for run in measured]),
                         'songsPerSecond': distribution([run['songsPerSecond'] for run in measured]),
                         'sourceMiBPerSecond': distribution([run['sourceMiBPerSecond'] for run in measured]),
                         'fileLatencyMs': distribution([latency for run in measured for latency in run['fileLatenciesMs']]),
                         'correctRuns': sum(run['correctnessPassed'] for run in measured)}
    write_json(suite / 'summary.json', {'suiteId': config['suiteId'], 'smoke': config['smoke'], 'groups': groups, 'runs': runs})
    lines = [f'# Initial MP3 import load test: {config["suiteId"]}', '',
        '**Smoke check only — not a performance baseline.**' if config['smoke'] else 'Baseline run set: 1, 10, 50, 100 songs; three repetitions per size.', '',
        '| Songs | Completed runs | Correct runs | Median seconds | Range seconds | Median songs/s | Median source MiB/s |',
        '|---|---|---|---|---|---|---|']
    fmt = lambda value, scale=1: f'{value / scale:.3f}' if value is not None else 'unavailable'
    for count, group in groups.items():
        duration = group['durationMs']
        lines.append(f'| {count} | {duration["count"]}/3 | {group["correctRuns"]} | {fmt(duration["median"], 1000)} | {fmt(duration["min"], 1000)}–{fmt(duration["max"], 1000)} | {fmt(group["songsPerSecond"]["median"])} | {fmt(group["sourceMiBPerSecond"]["median"])} |')
    lines += ['', '## Individual runs', '', '| Run | Status | Seconds | Native peak MiB | WebView peak MiB | Max UI delay ms | Data/relaunch correct | Manual playback |', '|---|---|---|---|---|---|---|---|']
    for run in runs:
        lines.append(f'| {run["runId"]} | {run["status"]} | {fmt(run["totalMs"], 1000)} | {fmt(run["nativeMemory"]["peakSampledBytes"], 1048576)} | {fmt(run["webviewMemory"]["peakSampledBytes"], 1048576)} | {fmt((run["heartbeat"] or {}).get("maxDelayMs"))} | {run["correctnessPassed"]} | {run["manualPlayback"]} |')
        if run['reason']:
            lines += ['', f'Run `{run["runId"]}` incomplete: {run["reason"]}']
    lines += ['', '## Interpretation and reproducibility', '',
        '- No speed threshold is applied. Incorrect/incomplete runs remain visible; do not claim a successful baseline unless all 12 measured runs pass correctness and manual playback is accounted for.',
        '- Warm-up and smoke runs are excluded from aggregate timing. App processes and databases are fresh; OS file caches may be warm.',
        '- `suite.json` contains machine, build/source identity, manifest hash, and fixtures. Each result records SQLite settings, raw memory samples, integrity verification, and relaunch state.',
        '- Per-file CSV and per-run summary JSON contain stage totals, counts, first-commit observations, and latency distributions. p95 is unavailable with fewer than 20 file samples.',
        '- The transfer residual includes unmeasured IPC/serialization/dispatch work. It is not a pure transport measurement. Clocks are never subtracted across JavaScript and Rust.',
        '- First-commit observed time is an upper bound from the frontend response. Native first commit is measured from the native begin command and has a separate clock boundary.',
        '- RSS is sampled, not an exact peak or unique physical-memory total. Unattributable XPC WebKit helpers are unavailable, never zero. The macOS memory guard uses the OS free-memory indicator.',
        '- The heartbeat detects event-loop stalls; two animation frames after state updates approximate presented UI, not GPU pixels or the final CSS animation frame.',
        '- Compare only equivalent manifests, build profiles, hardware, and procedures. Preserve diagnostics and incomplete databases.']
    (suite / 'REPORT.md').write_text('\n'.join(lines) + '\n')
    print(f'Report: {suite / "REPORT.md"}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('suite', type=Path, nargs='?')
    args = parser.parse_args()
    suites = sorted((PERF / 'results').glob('*')) if (PERF / 'results').exists() else []
    suite = args.suite or (suites[-1] if suites else None)
    if suite is None:
        raise SystemExit('No suites yet. Run load-test:run first, or provide a suite directory.')
    report(suite.resolve())


if __name__ == '__main__':
    main()
