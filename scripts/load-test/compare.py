#!/usr/bin/env python3
"""Summarize controlled native profiles and actual desktop restart runs without conflating them."""
import argparse
import json
import statistics
from pathlib import Path
from common import PERF, digest, write_json
from verify import verify_database


def median(rows, count, field):
    values = [row[field] for row in rows if row['count'] == count and row.get(field) is not None]
    return statistics.median(values) if values else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', type=Path, default=PERF / 'native-baseline')
    parser.add_argument('--optimized', type=Path, default=PERF / 'native-indexed')
    parser.add_argument('--startup-baseline', type=Path, default=PERF / 'startup-baseline')
    parser.add_argument('--startup-optimized', type=Path, default=PERF / 'startup-indexed')
    parser.add_argument('--fixtures', type=Path, default=PERF / 'fixtures')
    parser.add_argument('--verify', action='store_true', help='Read/check all retained native profile databases outside measured time')
    args = parser.parse_args()
    baseline = json.loads((args.baseline / 'measurements.json').read_text())['measurements']
    optimized = json.loads((args.optimized / 'measurements.json').read_text())['measurements']
    output = {'fixtureManifestSha256': digest(args.fixtures / 'manifest.json'), 'native': [], 'startup': []}
    lines = ['# MP3 import and restart performance results', '',
        'Native results are medians of three rotated repetitions per size, on the same generated corpus and release profile. JSON serialization writes to a counting sink: encoded lengths are exact, but these timings exclude encoded-buffer allocation, IPC, JavaScript and presentation.', '',
        '| Songs | Native import before ms | Native import after ms | Native restart query + serialization before ms | After ms | Startup JSON before bytes | After bytes |',
        '|---|---|---|---|---|---|---|']
    for count in [1, 10, 50, 100]:
        before = [dict(row, restartMs=row['restartLoadMs'] + row['restartSerializeMs']) for row in baseline]
        after = [dict(row, restartMs=row['restartLoadMs'] + row['restartSerializeMs']) for row in optimized]
        row = {'count': count, 'importBeforeMs': median(before, count, 'importMs'), 'importAfterMs': median(after, count, 'importMs'),
            'restartBeforeMs': median(before, count, 'restartMs'), 'restartAfterMs': median(after, count, 'restartMs'),
            'responseBeforeBytes': median(before, count, 'restartResponseBytes'), 'responseAfterBytes': median(after, count, 'restartResponseBytes')}
        output['native'].append(row)
        lines.append(f'| {count} | {row["importBeforeMs"]:.2f} | {row["importAfterMs"]:.2f} | {row["restartBeforeMs"]:.2f} | {row["restartAfterMs"]:.2f} | {row["responseBeforeBytes"]:.0f} | {row["responseAfterBytes"]:.0f} |')
    lines += ['', '## Real desktop saved-library hydration', '',
        'This timer spans the React startup effect through native retrieval, IPC, frontend decoding and library construction. It excludes OS/process boot and automatic first/last metadata/seek probes. These are actual test WebView runs, not inferred from native timings.', '',
        '| Build | Songs | Complete runs | Median hydration ms | Status / probes |', '|---|---|---|---|---|']
    for label, directory in [('baseline', args.startup_baseline), ('optimized', args.startup_optimized)]:
        if not (directory / 'measurements.json').exists():
            lines.append(f'| {label} | — | 0 | unavailable | Not performed |')
            continue
        runs = json.loads((directory / 'measurements.json').read_text())['measurements']
        output['startup'].append({'label': label, 'measurements': runs})
        for count in [1, 10, 50, 100]:
            rows = [row for row in runs if row['count'] == count]
            times = [row['hydrationMs'] for row in rows if row['status'] == 'complete']
            reasons = [row['reason'] for row in rows if row['status'] != 'complete']
            probes = [row.get('mediaProbe') for row in rows if row['status'] == 'complete']
            note = '; '.join(reasons) or ('Metadata/seek probes passed' if probes and all(isinstance(probe, dict) and all(value.get('status') == 'passed' for value in probe.values()) for probe in probes) else 'Probes absent/unverified')
            lines.append(f'| {label} | {count} | {len(times)} | {statistics.median(times) if times else "unavailable"} | {note} |')
    if args.verify:
        manifest = json.loads((args.fixtures / 'manifest.json').read_text())
        output['verification'] = []
        for label, directory in [('baseline', args.baseline), ('optimized', args.optimized)]:
            for row in json.loads((directory / 'measurements.json').read_text())['measurements']:
                path = directory / f'{row["repetition"] - 1}-{row["count"]}.sqlite3'
                result = verify_database(path, manifest['songs'][:row['count']])
                output['verification'].append({'label': label, 'database': str(path), **result})
        passed = sum(row['passed'] for row in output['verification'])
        lines += ['', f'Outside timed measurement, full audio/metadata/artwork/integrity checks passed for {passed}/{len(output["verification"])} native profile databases.']
    lines += ['', '## Limits and retained artifacts', '',
        '- The full native 1/10/50/100 workload is separate from the supervised desktop initial-import suite. Desktop import attempts that failed corpus selection/control were excluded, never substituted with native numbers.',
        '- The old startup was stopped when the OS free-memory guard fell below 20%; missing larger-library results are unavailable, not zero or extrapolated.',
        '- No arbitrary speed SLA, acoustic matching, weaker synchronous commit setting, or source-file relocation was introduced.',
        '- The covering index is built transactionally once for version-1 libraries. Steady-state optimized startup runs use already-upgraded databases.',
        '- All sample metadata, source/binary fingerprints, memory samples, invalid/incomplete reports and databases remain under ignored perf/. Manual audible playback is not asserted by a metadata/seek probe.']
    write_json(PERF / 'PERFORMANCE_RESULTS.json', output)
    (PERF / 'PERFORMANCE_RESULTS.md').write_text('\n'.join(lines) + '\n')
    print(PERF / 'PERFORMANCE_RESULTS.md')
    if args.verify and not all(row['passed'] for row in output['verification']):
        raise SystemExit('One or more database verification checks failed; inspect report JSON.')


if __name__ == '__main__':
    main()
