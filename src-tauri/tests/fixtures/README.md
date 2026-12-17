`tone.mp3` is a generated 150 ms, 440 Hz sine tone used only by native tests.
It contains no third-party recording. Regenerate with:

```sh
ffmpeg -f lavfi -i 'sine=frequency=440:duration=0.15' -ac 1 -ar 22050 -b:a 32k -map_metadata -1 tone.mp3
```

Tests add tags and artwork in memory, so normal tests do not require FFmpeg.
