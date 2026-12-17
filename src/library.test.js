import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { createLibrary } from './library.js';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: vi.fn((path, protocol) => `${protocol}://localhost/${path}`) }));
const file = (name = 'song.mp3') => ({ name, arrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer) });
const song = (id = 'song-id', extra = {}) => ({
  id, artistId: 'artist-id', albumId: 'album-id', filename: 'song.mp3',
  title: 'Song', artist: 'Artist', album: 'Album', hasCover: true, cover: null, ...extra,
});
beforeEach(() => {
  let next = 0;
  URL.createObjectURL = vi.fn(() => `blob:${next++}`);
  URL.revokeObjectURL = vi.fn();
  invoke.mockReset();
  invoke.mockImplementation(async command => command === 'load_library' ? [] : { status: 'imported', track: song() });
});
describe('persistent library hydration', () => {
  it('restores metadata without allocating audio/artwork blobs or deleting saved songs', async () => {
    invoke.mockResolvedValueOnce([song()]);
    const session = createLibrary();
    const restored = await session.load();
    expect(invoke).toHaveBeenCalledWith('load_library');
    expect(restored.albums[0].id).toBe('album-id');
    expect(restored.albums[0].tracks[0].id).toBe('song-id');
    expect(restored.albums[0].tracks[0].src).toBe('ipod://localhost/audio/song-id');
    expect(restored.albums[0].cover).toBe('ipod://localhost/cover/song-id');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    session.dispose();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValueOnce([song()]);
    expect((await createLibrary().load()).albums[0].tracks[0].id).toBe('song-id');
  });
  it('imports bytes and appends new tracks without replacing existing track objects', async () => {
    const session = createLibrary();
    const first = await session.importFiles([file()]);
    expect(invoke).toHaveBeenCalledWith('import_song', new Uint8Array([1, 2, 3]), { headers: { 'x-ipod-filename': 'song.mp3' } });
    invoke.mockResolvedValueOnce({ status: 'imported', track: song('other-id', { filename: 'next.MP3' }) });
    const second = await session.importFiles([file('next.MP3')]);
    expect(second.albums[0].tracks).toHaveLength(2);
    expect(second.albums[0].tracks.find(track => track.id === 'song-id')).toBe(first.albums[0].tracks[0]);
  });
  it('reports duplicate files without allocating new URLs or duplicating songs', async () => {
    const session = createLibrary();
    await session.importFiles([file()]);
    invoke.mockResolvedValueOnce({ status: 'duplicate', track: song() });
    const result = await session.importFiles([file('renamed.mp3')]);
    expect(result.duplicates).toBe(1);
    expect(result.albums[0].tracks).toHaveLength(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
  it('skips invalid files while retaining valid songs', async () => {
    invoke.mockRejectedValueOnce({ kind: 'invalid', message: 'Invalid MP3' });
    const result = await createLibrary().importFiles([file('ignored.wav'), file('bad.mp3'), file('good.mp3')]);
    expect(result.skipped).toBe(2);
    expect(result.albums[0].tracks).toHaveLength(1);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('retains successful imports and reports a database failure without attempting later files', async () => {
    invoke.mockResolvedValueOnce({ status: 'imported', track: song() })
      .mockRejectedValueOnce({ kind: 'database', message: 'Disk full' });
    const result = await createLibrary().importFiles([file('ok.mp3'), file('failure.mp3'), file('later.mp3')]);
    expect(result.error).toBe('Disk full');
    expect(result.skipped).toBe(0);
    expect(result.albums[0].tracks).toHaveLength(1);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('propagates startup failures instead of returning an empty library', async () => {
    invoke.mockRejectedValueOnce({ kind: 'database', message: 'Cannot open database' });
    await expect(createLibrary().load()).rejects.toMatchObject({ kind: 'database' });
  });
  it.each(['load', 'importFiles'])('does not allocate URLs when disposed during %s', async method => {
    let resolve;
    invoke.mockImplementation(() => new Promise(done => { resolve = done; }));
    const session = createLibrary();
    const pending = method === 'load' ? session.load() : session.importFiles([file()]);
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    session.dispose();
    resolve(method === 'load' ? [song()] : { status: 'imported', track: song() });
    expect((await pending).albums).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

it('records import stages without changing native payloads unless a trace is present', async () => {
  const trace = { runId: 'run', selectionReceived: performance.now(), file: vi.fn(() => ({ sequence: 0 })) };
  invoke.mockResolvedValueOnce({ status: 'imported', track: song(), diagnostics: { runId: 'run', sequence: 0, commandMs: 0, stages: { hash_ms: 1 } } });
  const result = await createLibrary().importFiles([file()], trace);
  expect(invoke).toHaveBeenCalledWith('import_song', new Uint8Array([1, 2, 3]), { headers: { 'x-ipod-filename': 'song.mp3', 'x-ipod-run-id': 'run', 'x-ipod-sequence': '0' } });
  const row = trace.file.mock.results[0].value;
  expect(result.albums[0].tracks).toHaveLength(1);
  for (const field of ['readMs', 'prepareMs', 'ipcRoundTripMs', 'hydrateMs', 'endMs', 'commitObservedMs']) expect(row[field]).toBeGreaterThanOrEqual(0);
  expect(row.native.stages.hash_ms).toBe(1);
  expect(trace.groupMs).toBeGreaterThanOrEqual(0);
});

it('publishes the first saved song before a later import completes', async () => {
  let finishSecond;
  invoke.mockResolvedValueOnce({ status: 'imported', track: song() })
    .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
  const progress = vi.fn();
  const pending = createLibrary().importFiles([file(), file('Café.mp3')], null, progress);
  await vi.waitFor(() => expect(finishSecond).toBeTypeOf('function'));
  expect(progress).toHaveBeenCalledTimes(1);
  expect(progress.mock.calls[0][0].albums[0].tracks).toHaveLength(1);
  expect(invoke.mock.calls[1][2].headers['x-ipod-filename']).toBe('Caf%C3%A9.mp3');
  finishSecond({ status: 'imported', track: song('second') });
  expect((await pending).albums[0].tracks).toHaveLength(2);
});

it('consolidates redirected album IDs immediately without changing tracks or credited artists', async () => {
  const session = createLibrary();
  invoke.mockResolvedValueOnce({ status: 'imported', track: song('guest', { albumId: 'guest-album', artist: 'Erykah Badu/Roy Ayers', albumArtist: 'Erykah Badu/Roy Ayers' }) });
  const before = await session.importFiles([file()]);
  const guest = before.albums[0].tracks[0];
  const source = guest.src;
  invoke.mockResolvedValueOnce({ status: 'imported', track: song('main', { albumId: 'canonical-album', artist: 'Erykah Badu', albumArtist: 'Erykah Badu' }),
    albumRedirects: [{ from: 'guest-album', to: 'canonical-album', title: "Mama's Gun", artist: 'Erykah Badu' }] });
  const after = await session.importFiles([file('next.mp3')]);
  expect(after.albums).toHaveLength(1);
  expect(after.albums[0].id).toBe('canonical-album');
  expect(after.albums[0].tracks.find(track => track.id === 'guest')).toBe(guest);
  expect(guest.src).toBe(source);
  expect(guest.artist).toBe('Erykah Badu/Roy Ayers');
  expect(guest.albumArtist).toBe('Erykah Badu');
  expect(after.albumRedirects['guest-album']).toBe('canonical-album');
});

it('applies a native picker batch and tolerates its final replay without duplicating tracks', async () => {
  const session = createLibrary();
  const result = { status: 'imported', track: song() };
  const initial = session.applyNativeBatch({ results: [result] });
  const track = initial.albums[0].tracks[0];
  const finished = session.applyNativeBatch({ results: [result, { status: 'duplicate', track: song() }], duplicates: 1, skipped: 2 });
  expect(finished.albums[0].tracks).toHaveLength(1);
  expect(finished.albums[0].tracks[0]).toBe(track);
  expect(finished.duplicates).toBe(1);
  expect(finished.skipped).toBe(2);
  session.dispose();
  expect(session.applyNativeBatch({ results: [result] }).albums).toEqual([]);
});
