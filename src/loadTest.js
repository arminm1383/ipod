import { invoke } from '@tauri-apps/api/core';

const enabled = import.meta.env.VITE_IPOD_LOAD_TEST === '1';
let configuration;
let startup;
const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const percentile = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : 0;
const summary = library => ({
  songIds: library.albums.flatMap(album => album.tracks.map(track => track.id)).sort(),
  albumIds: library.albums.map(album => album.id).sort(),
});

async function probeMedia(track) {
  if (!track?.src) return { status: 'unavailable', reason: 'No media URL' };
  return new Promise(resolve => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const finish = value => {
      clearTimeout(timer);
      audio.onloadedmetadata = audio.onseeked = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      resolve(value);
    };
    const timer = setTimeout(() => finish({ status: 'failed', reason: 'Media metadata/seek timeout' }), 15000);
    audio.onerror = () => finish({ status: 'failed', reason: 'Media decode/request error' });
    audio.onloadedmetadata = () => {
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        finish({ status: 'failed', reason: 'Invalid decoded duration' });
        return;
      }
      audio.currentTime = audio.duration / 2;
    };
    audio.onseeked = () => finish({ status: 'passed', duration: audio.duration, seekTime: audio.currentTime });
    audio.src = track.src;
    audio.load();
  });
}

export async function observeStartup(library, elapsedMs) {
  if (!enabled) return;
  await afterPaint();
  startup = { hydrationMs: elapsedMs, ...summary(library) };
  configuration = await invoke('load_test_config');
  if (configuration.phase === 'relaunch') {
    const tracks = library.albums.flatMap(album => album.tracks);
    startup.mediaProbe = { first: await probeMedia(tracks[0]), last: await probeMedia(tracks[tracks.length - 1]) };
    await invoke('load_test_export', { report: { runId: configuration.runId, phase: 'relaunch', startup } });
  }
}

export function beginImport(files, selectionReceived) {
  if (!enabled || !configuration || configuration.phase !== 'import') return null;
  const names = new Set(files.map(file => file.name));
  const rejected = files.length !== configuration.count || Array.from({ length: configuration.count }, (_, index) => `${String(index + 1).padStart(3, '0')}-song.mp3`).some(name => !names.has(name))
    ? 'Load test requires exactly the generated MP3s from the announced batch folder. No files were imported.' : '';
  let firstPaint;
  const rows = [];
  const delays = [];
  let expected = performance.now() + 100;
  const timer = setInterval(() => {
    const now = performance.now();
    delays.push(Math.max(0, now - expected));
    expected = now + 100;
  }, 100);
  // One begin marker for the external watchdog. File-level data stays buffered.
  const begin = invoke('load_test_begin').catch(error => { console.error('Load-test begin failed', error); });
  return {
    runId: configuration.runId,
    rows,
    rejected,
    selectionReceived,
    file(file) {
      const row = { sequence: rows.length, filename: file.name, sourceBytes: file.size, startMs: performance.now() - selectionReceived };
      rows.push(row);
      return row;
    },
    published() {
      if (!firstPaint) firstPaint = afterPaint().then(() => { this.firstVisibleMs = performance.now() - selectionReceived; });
    },
    async finish(library, error = '') {
      await afterPaint();
      const totalMs = performance.now() - selectionReceived;
      if (firstPaint) await firstPaint;
      clearInterval(timer);
      delays.push(Math.max(0, performance.now() - expected));
      await begin;
      const sourceBytes = rows.reduce((sum, row) => sum + (row.sourceBytes || 0), 0);
      await invoke('load_test_export', { report: {
        runId: configuration.runId, phase: 'import', expectedCount: configuration.count,
        selectedCount: files.length, totalMs, sourceBytes,
        firstVisibleMs: this.firstVisibleMs ?? null,
        firstCommitObservedMs: rows.find(row => row.status === 'imported')?.commitObservedMs ?? null,
        startup, groupMs: this.groupMs || 0, presentationMs: this.libraryReadyAt ? performance.now() - this.libraryReadyAt : null, files: rows,
        heartbeat: { intervalMs: 100, samples: delays.length, maxDelayMs: Math.max(...delays), p95DelayMs: percentile(delays, .95), pausesOver250Ms: delays.filter(delay => delay > 250).length },
        imported: rows.filter(row => row.status === 'imported').length,
        duplicates: library?.duplicates || 0, skipped: library?.skipped || 0,
        error: error || library?.error || '',
        ...(library ? summary(library) : {}),
      } });
    },
  };
}
