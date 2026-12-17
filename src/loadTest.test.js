import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const library = { albums: [{ id: 'album', tracks: [{ id: 'song' }] }], duplicates: 0, skipped: 0 };

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_IPOD_LOAD_TEST', '1');
  vi.stubGlobal('requestAnimationFrame', callback => { callback(); return 1; });
  invoke.mockReset();
  invoke.mockImplementation(async command => command === 'load_test_config' ? { runId: 'run', phase: 'import', count: 1 } : undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('load-test diagnostics', () => {
  it('is inactive in production and sends no diagnostic commands', async () => {
    vi.stubEnv('VITE_IPOD_LOAD_TEST', '');
    const { observeStartup, beginImport } = await import('./loadTest.js');
    await observeStartup(library, 5);
    expect(beginImport([], performance.now())).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('exports only IDs/timings after presentation and keeps heartbeat data', async () => {
    const { observeStartup, beginImport } = await import('./loadTest.js');
    await observeStartup({ albums: [] }, 10);
    const trace = beginImport([{ name: '001-song.mp3', size: 10 }], performance.now());
    const row = trace.file({ name: '001-song.mp3', size: 10 });
    Object.assign(row, { status: 'imported', endMs: 20, commitObservedMs: 15 });
    trace.groupMs = 1;
    trace.libraryReadyAt = performance.now();
    await trace.finish(library);
    const report = invoke.mock.calls.find(([name]) => name === 'load_test_export')[1].report;
    expect(report.runId).toBe('run');
    expect(report.songIds).toEqual(['song']);
    expect(report.firstCommitObservedMs).toBe(15);
    expect(report.imported).toBe(1);
    expect(report.heartbeat.intervalMs).toBe(100);
    expect(report.sourceBytes).toBe(10);
    expect(report.files[0].sequence).toBe(0);
    expect(JSON.stringify(report)).not.toContain('"bytes"');
  });
  it('exports hydration identity on relaunch without starting another import', async () => {
    invoke.mockResolvedValueOnce({ runId: 'restore', phase: 'relaunch', count: 1 });
    const { observeStartup, beginImport } = await import('./loadTest.js');
    await observeStartup(library, 15);
    expect(invoke).toHaveBeenCalledWith('load_test_export', { report: { runId: 'restore', phase: 'relaunch', startup: { hydrationMs: 15, songIds: ['song'], albumIds: ['album'], mediaProbe: { first: { status: 'unavailable', reason: 'No media URL' }, last: { status: 'unavailable', reason: 'No media URL' } } } } });
    expect(beginImport([], performance.now())).toBeNull();
  });
  it('rejects nonfixture selections before any source file is read', async () => {
    const { observeStartup, beginImport } = await import('./loadTest.js');
    await observeStartup({ albums: [] }, 1);
    const trace = beginImport([{ name: 'personal.mp3', size: 10 }], performance.now());
    expect(trace.rejected).toContain('No files were imported');
    await trace.finish(undefined, trace.rejected);
    expect(invoke).not.toHaveBeenCalledWith('import_song', expect.anything());
  });

});

it('checks real-media metadata and seeking in relaunch diagnostics without playing sound', async () => {
  const pause = vi.fn();
  const play = vi.fn();
  class ProbeAudio {
    duration = 240;
    _time = 0;
    set currentTime(value) { this._time = value; queueMicrotask(() => this.onseeked?.()); }
    get currentTime() { return this._time; }
    pause = pause;
    play = play;
    removeAttribute() { this.src = ''; }
    load() { if (this.src) queueMicrotask(() => this.onloadedmetadata?.()); }
  }
  vi.stubGlobal('Audio', ProbeAudio);
  invoke.mockResolvedValueOnce({ runId: 'restore', phase: 'relaunch', count: 1 });
  const { observeStartup } = await import('./loadTest.js');
  await observeStartup({ albums: [{ id: 'album', tracks: [{ id: 'song', src: 'ipod://localhost/audio/song' }] }] }, 10);
  const report = invoke.mock.calls.find(([name]) => name === 'load_test_export')[1].report;
  expect(report.startup.mediaProbe.first).toEqual({ status: 'passed', duration: 240, seekTime: 120 });
  expect(report.startup.mediaProbe.last.status).toBe('passed');
  expect(play).not.toHaveBeenCalled();
  expect(pause).toHaveBeenCalledTimes(2);
});
