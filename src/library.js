import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import placeholderCover from './assets/unknown-cover.svg';
import { groupAlbums } from './albums.js';

// SQLite owns audio/artwork. This session keeps metadata and on-demand media URLs only.
export function createLibrary() {
  const tracks = new Map();
  const redirects = new Map();
  const redirectTrack = track => {
    const redirect = redirects.get(track.albumId);
    if (redirect) {
      track.albumId = redirect.to;
      track.album = redirect.title;
      track.albumArtist = redirect.artist;
    }
    return track;
  };
  const applyRedirects = entries => {
    for (const entry of entries || []) redirects.set(entry.from, entry);
    // Preserve track references and sources so regrouping never restarts playback.
    if (entries?.length) tracks.forEach(redirectTrack);
  };
  let disposed = false;
  const add = ({ cover: _parsedCover, hasCover, ...metadata }) => {
    if (disposed || tracks.has(metadata.id)) return;
    redirectTrack(metadata);
    tracks.set(metadata.id, {
      ...metadata,
      src: convertFileSrc(`audio/${metadata.id}`, 'ipod'),
      cover: hasCover ? convertFileSrc(`cover/${metadata.id}`, 'ipod') : null,
    });
  };
  const snapshot = (skipped = 0, duplicates = 0, error = '') => ({
    albums: groupAlbums([...tracks.values()]).map(album => ({ ...album, cover: album.cover || placeholderCover })),
    albumRedirects: Object.fromEntries([...redirects].map(([from, entry]) => [from, entry.to])),
    skipped,
    duplicates,
    error,
  });
  return {
    applyNativeBatch({ results = [], skipped = 0, duplicates = 0, error = '' }) {
      if (!disposed) for (const result of results) {
        applyRedirects(result.albumRedirects);
        add(result.track);
      }
      return snapshot(skipped, duplicates, error);
    },
    async load() {
      const saved = await invoke('load_library');
      if (!disposed) saved.forEach(add);
      return snapshot();
    },
    async importFiles(files, trace = null, onProgress = null) {
      let skipped = 0;
      let duplicates = 0;
      let error = '';
      let publishedAt = null;
      const grouped = () => {
        const started = trace && performance.now();
        const result = snapshot(skipped, duplicates, error);
        if (trace) trace.groupMs = (trace.groupMs || 0) + performance.now() - started;
        return result;
      };
      for (const file of files) {
        if (disposed) break;
        const row = trace?.file(file);
        if (!/\.mp3$/i.test(file.name)) { skipped++; if (row) row.status = 'skipped'; continue; }
        let bytes;
        try {
          const readAt = row && performance.now();
          const buffer = await file.arrayBuffer();
          if (row) row.readMs = performance.now() - readAt;
          const prepareAt = row && performance.now();
          bytes = new Uint8Array(buffer);
          if (row) row.prepareMs = performance.now() - prepareAt;
        } catch { skipped++; if (row) row.status = 'skipped'; continue; }
        if (disposed) break;
        try {
          const invokeAt = row && performance.now();
          const headers = { 'x-ipod-filename': encodeURIComponent(file.name),
            ...(row ? { 'x-ipod-run-id': trace.runId, 'x-ipod-sequence': String(row.sequence) } : {}),
          };
          const result = await invoke('import_song', bytes, { headers });
          if (row) {
            row.ipcRoundTripMs = performance.now() - invokeAt;
            row.native = result.diagnostics || null;
            row.transferResidualMs = result.diagnostics ? Math.max(0, row.ipcRoundTripMs - result.diagnostics.commandMs) : null;
            row.status = result.status;
            row.commitObservedMs = performance.now() - trace.selectionReceived;
          }
          if (disposed) break;
          const hydrateAt = row && performance.now();
          applyRedirects(result.albumRedirects);
          add(result.track);
          if (row) { row.hydrateMs = performance.now() - hydrateAt; row.endMs = performance.now() - trace.selectionReceived; }
          if (result.status === 'duplicate') duplicates++;
          if (onProgress && (publishedAt === null || performance.now() - publishedAt >= 100)) {
            onProgress(grouped());
            publishedAt = performance.now();
          }
        } catch (reason) {
          if (reason?.kind === 'invalid') { skipped++; if (row) row.status = 'skipped'; continue; }
          if (row) { row.status = 'failed'; row.error = reason?.message || String(reason); }
          error = reason?.message || String(reason);
          break;
        }
      }
      const result = grouped();
      if (trace) trace.libraryReadyAt = performance.now();
      return result;
    },
    dispose() {
      disposed = true;
      tracks.clear();
      redirects.clear();
    },
  };
}
