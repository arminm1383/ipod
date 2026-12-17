import hashlib
import json
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path
from common import ROOT, write_json
from fixtures import jpeg_comments
from report import distribution, percentile, report
from run import schedule
from verify import verify_database


class HarnessTests(unittest.TestCase):
    def test_schedule_has_warmup_and_three_rotated_repetitions(self):
        runs = schedule()
        self.assertEqual(runs[0], ('warmup', 1))
        self.assertEqual(len(runs), 13)
        for size in [1, 10, 50, 100]:
            self.assertEqual(sum(count == size for name, count in runs if name != 'warmup'), 3)
        self.assertNotEqual(runs[1][1], runs[5][1])
        self.assertEqual(schedule(True), [('smoke', 1)])

    def test_jpeg_padding_uses_legal_comment_segments(self):
        original = b'\xff\xd8' + b'real-image-placeholder' + b'\xff\xd9'
        padded = jpeg_comments(original)
        self.assertEqual(len(padded), 262144)
        offset = 2
        while padded[offset:offset + 2] == b'\xff\xfe':
            length = int.from_bytes(padded[offset + 2:offset + 4], 'big')
            self.assertLessEqual(length, 65535)
            offset += length + 2
        self.assertEqual(padded[offset:], original[2:])

    def test_percentile_is_unavailable_for_small_samples(self):
        self.assertIsNone(percentile([1] * 19))
        self.assertEqual(percentile(list(range(1, 21))), 19)
        self.assertEqual(distribution([2, 4])['median'], 3)

    def test_verification_detects_audio_changes_and_metadata_errors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'library.sqlite3'
            content = b'mp3-test'
            hashed = hashlib.sha256(content).hexdigest()
            song_id = str(uuid.uuid4())
            with sqlite3.connect(path) as connection:
                connection.executescript((ROOT / 'src-tauri/migrations/001_library.sql').read_text())
                connection.execute('INSERT INTO artists VALUES (?,?,?)', ('artist', 'Artist', 'artist'))
                connection.execute('INSERT INTO albums VALUES (?,?,?,?)', ('album', 'Album', 'album', 'artist'))
                connection.execute('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                    (song_id, 'Song', 'artist', 'album', hashed, 'song.mp3', content, 1, 1, 1, None, None))
            expected = [{'filename': 'song.mp3', 'sha256': hashed, 'size': len(content), 'title': 'Song',
                'artist': 'Artist', 'album': 'Album', 'albumArtist': 'Artist', 'discNumber': 1, 'trackNumber': 1, 'artworkSha256': None}]
            result = verify_database(path, expected)
            self.assertTrue(result['passed'])
            self.assertEqual(result['songIds'], [song_id])
            with sqlite3.connect(path) as connection:
                connection.execute("UPDATE songs SET audio = ?, name = 'Wrong'", (b'changed',))
            bad = verify_database(path, expected)
            self.assertFalse(bad['passed'])
            self.assertTrue(any('audio/hash' in error for error in bad['errors']))
            self.assertTrue(any('metadata' in error for error in bad['errors']))

    def test_report_retains_incomplete_runs_and_does_not_turn_missing_memory_into_zero(self):
        with tempfile.TemporaryDirectory() as temporary:
            suite = Path(temporary)
            write_json(suite / 'suite.json', {'suiteId': 'suite', 'smoke': False})
            run = suite / '00-repeat-1-001'
            run.mkdir()
            write_json(run / 'result.json', {'count': 1, 'repetition': 'repeat-1', 'status': 'incomplete', 'reason': 'Timeout', 'samples': []})
            report(suite)
            summary = json.loads((suite / 'summary.json').read_text())
            self.assertEqual(summary['groups']['1']['durationMs']['count'], 0)
            self.assertIsNone(summary['runs'][0]['webviewMemory']['peakSampledBytes'])
            self.assertIn('Timeout', (suite / 'REPORT.md').read_text())


if __name__ == '__main__':
    unittest.main()
