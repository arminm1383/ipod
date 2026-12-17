#!/usr/bin/env python3
"""Generate a fixed, byte-manifested MP3 corpus outside measured import time."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from common import PERF, digest, write_json


def jpeg_comments(data, target=262144):
    # Legal JPEG COM segments pad an actual JPEG without changing decoded pixels.
    remaining = target - len(data)
    if remaining < 4:
        raise ValueError('JPEG too large to pad')
    comments = bytearray()
    while remaining:
        length = min(remaining, 65537)
        if 0 < remaining - length < 4:
            length -= 4
        comments.extend(b'\xff\xfe' + (length - 2).to_bytes(2, 'big') + b'x' * (length - 4))
        remaining -= length
    return data[:2] + comments + data[2:]


def generate(output, count, duration):
    if not shutil.which('ffmpeg'):
        raise SystemExit('FFmpeg is required only to generate fixtures. Install it and retry.')
    if output.exists():
        raise SystemExit(f'{output} already exists; reuse its manifest or choose a new --output. Nothing was deleted.')
    output.mkdir(parents=True)
    corpus = output / 'corpus'
    corpus.mkdir()
    def ffmpeg(*args):
        subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', *map(str, args)], check=True)
    base = output / 'base.mp3'
    ffmpeg('-f', 'lavfi', '-i', f'sine=frequency=440:duration={duration}',
           '-ar', 44100, '-ac', 2, '-b:a', '192k', '-map_metadata', -1, base)
    cover = output / 'cover.jpg'
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=512x512', '-frames:v', 1, '-q:v', 2, cover)
    cover.write_bytes(jpeg_comments(cover.read_bytes()))
    songs = []
    for index in range(1, count + 1):
        album = f'Album {(index - 1) // 10 + 1:02}'
        artist = f'Artist {(index - 1) // 10 + 1:02}'
        title = f'Load Test Song {index:03}'
        filename = f'{index:03}-song.mp3'
        artwork = index % 2 == 0
        args = ['-i', base]
        if artwork:
            args += ['-i', cover]
        args += ['-map', '0:a:0']
        if artwork:
            args += ['-map', '1:v:0', '-metadata:s:v', 'title=Album cover',
                     '-metadata:s:v', 'comment=Cover (front)', '-disposition:v:0', 'attached_pic']
        args += ['-c', 'copy', '-id3v2_version', '3', '-map_metadata', '-1',
                 '-metadata', f'title={title}', '-metadata', f'artist={artist}',
                 '-metadata', f'album_artist={artist}', '-metadata', f'album={album}',
                 '-metadata', f'track={(index - 1) % 10 + 1}', '-metadata', 'disc=1', corpus / filename]
        ffmpeg(*args)
        songs.append({'filename': filename, 'sha256': digest(corpus / filename),
            'size': (corpus / filename).stat().st_size, 'title': title, 'artist': artist,
            'albumArtist': artist, 'album': album, 'durationSeconds': duration, 'discNumber': 1, 'trackNumber': (index - 1) % 10 + 1,
            'artworkSha256': digest(cover) if artwork else None,
            'artworkBytes': cover.stat().st_size if artwork else 0})
        print(f'Generated {index}/{count}', flush=True)
    sizes = [size for size in [1, 10, 50, 100] if size <= count]
    if count not in sizes:
        sizes.append(count)
    for size in sizes:
        folder = output / f'batch-{size:03}'
        folder.mkdir()
        for song in songs[:size]:
            os.link(corpus / song['filename'], folder / song['filename'])
    manifest = {'version': 1, 'baseline': count == 100 and duration == 240,
        'durationSeconds': duration, 'bitrateKbps': 192, 'count': count, 'songs': songs,
        'albums': len({song['album'] for song in songs}), 'ffmpegVersion': subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0]}
    write_json(output / 'manifest.json', manifest)
    print(f'Manifest: {output / "manifest.json"}; SHA-256: {digest(output / "manifest.json")}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=PERF / 'fixtures')
    parser.add_argument('--smoke', action='store_true', help='Only 2 one-second songs; not a performance baseline')
    args = parser.parse_args()
    generate(args.output.resolve(), 2 if args.smoke else 100, 1 if args.smoke else 240)


if __name__ == '__main__':
    main()
