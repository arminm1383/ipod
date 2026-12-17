import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { createLibrary } from './library.js';

const native = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn(),
  unlisten: vi.fn(),
  upload: null,
  convertFileSrc: vi.fn(path => `asset://${path}`),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, convertFileSrc: native.convertFileSrc }));

const localTracks = [
  { id: 'first.mp3', path: '/Music/first.mp3', title: 'First song', artist: 'First artist', albumArtist: 'First artist', album: 'First album', trackNumber: 1, duration: 100, cover: '/Artwork/first.jpg' },
  { id: 'second.wav', path: '/Music/second.wav', title: 'Second song', artist: 'Guest artist', albumArtist: 'First artist', album: 'First album', trackNumber: 2, duration: 200, cover: null },
  { id: 'third.m4a', path: '/Music/third.m4a', title: 'Third song', artist: 'Third artist', album: 'Second album', trackNumber: 1, duration: 300, cover: null },
];
const savedLibrary = { albums: [
    { id: 'first', title: 'First album', artist: 'First artist', cover: 'asset:///Artwork/first.jpg', tracks: localTracks.slice(0, 2).map(track => ({ ...track, src: `asset://${track.path}` })) },
    { id: 'second', title: 'Second album', artist: 'Third artist', cover: 'unknown-cover.svg', tracks: [{ ...localTracks[2], src: `asset://${localTracks[2].path}` }] },
  ], skipped: 0 };
vi.mock('./library.js', () => ({ createLibrary: vi.fn() }));
beforeEach(() => {
  native.invoke.mockResolvedValue(undefined);
  native.listen.mockImplementation(async (_name, callback) => { native.upload = callback; return native.unlisten; });
  createLibrary.mockReturnValue({
    dispose: vi.fn(),
    load: vi.fn().mockResolvedValue({ albums: [], skipped: 0 }),
    importFiles: vi.fn().mockResolvedValue(savedLibrary),
    applyNativeBatch: vi.fn().mockImplementation(payload => ({ ...savedLibrary, skipped: payload.skipped || 0, duplicates: payload.duplicates || 0, error: payload.error || '' })),
  });
});
const nativeEvent = payload => act(() => native.upload({ payload: { results: [], skipped: 0, duplicates: 0, error: '', ...payload } }));
const currentAudio = () => HTMLMediaElement.prototype.load.mock.instances.at(-1);
async function ready() {
  render(<App />);
  await waitFor(() => expect(screen.getByLabelText('Click to Upload Tracks').disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Click to Upload Tracks'), { target: { files: [new File(['music'], 'song.mp3')] } });
  await screen.findByText('First album');
}
// A brief press, like a button press, on a cover (or anything else in the Cover Flow).
function press(element, clientX = 100) {
  fireEvent.pointerDown(element, { button: 0, pointerId: 1, clientX });
  fireEvent.pointerUp(element, { pointerId: 1, clientX });
}
const coverFlow = () => screen.getByRole('group', { name: 'Album covers' });

describe('album music widget', () => {
  it('hydrates saved songs on launch and plays an album when its cover is pressed', async () => {
    const repository = createLibrary();
    repository.load.mockResolvedValueOnce(savedLibrary);
    render(<App />);
    await screen.findByText('First album');
    expect(repository.importFiles).not.toHaveBeenCalled();
    press(screen.getByAltText('First album — First artist'));
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/first.mp3');
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Album covers' })).toBeNull();
  });

  it('holds uploads until startup loading completes, then shows the upload card', async () => {
    const repository = createLibrary();
    let resolve;
    repository.load.mockImplementation(() => new Promise(done => { resolve = done; }));
    render(<App />);
    expect(screen.getByLabelText(/^Loading Tracks/).disabled).toBe(true);
    await act(async () => resolve({ albums: [], skipped: 0 }));
    expect(screen.getByLabelText('Click to Upload Tracks').disabled).toBe(false);
    expect(screen.queryByLabelText('Add MP3s')).toBeNull();
  });

  it('shows upload progress on the empty card, then albums without a persistent upload button', async () => {
    let finish;
    createLibrary().importFiles.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    render(<App />);
    const upload = await screen.findByLabelText('Click to Upload Tracks');
    fireEvent.change(upload, { target: { files: [new File(['music'], 'song.mp3')] } });
    expect(screen.getByLabelText(/^Uploading Tracks/).disabled).toBe(true);
    expect(document.querySelectorAll('.upload-tracks .loading-dots[aria-hidden="true"] > span')).toHaveLength(3);
    expect(screen.getByLabelText('Uploading Tracks').closest('label').querySelector('img')).toBeNull();
    await act(async () => finish(savedLibrary));
    expect(screen.getByText('First album')).toBeTruthy();
    expect(screen.queryByLabelText('Click to Upload Tracks')).toBeNull();
    expect(screen.queryByLabelText('Add MP3s')).toBeNull();
  });

  it('shows startup database failures without enabling imports', async () => {
    createLibrary().load.mockRejectedValueOnce({ message: 'Cannot open saved library' });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Cannot open saved library');
    expect(screen.getByText('Library unavailable')).toBeTruthy();
    expect(screen.queryByLabelText('Click to Upload Tracks')).toBeNull();
    expect(screen.queryByLabelText('Add MP3s')).toBeNull();
  });

  it('preserves playback when an import inserts an album before the current album', async () => {
    await ready();
    press(screen.getByAltText('First album — First artist'));
    const audio = currentAudio();
    audio.currentTime = 20;
    const loads = HTMLMediaElement.prototype.load.mock.calls.length;
    const earlier = { ...savedLibrary.albums[1], id: 'earlier', title: 'Earlier album' };
    createLibrary().applyNativeBatch.mockReturnValueOnce({ albums: [earlier, ...savedLibrary.albums], skipped: 0, duplicates: 1, error: 'Disk full' });
    nativeEvent({ kind: 'started' });
    nativeEvent({ kind: 'finished' });
    await screen.findByText('1 already in library.');
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(currentAudio()).toBe(audio);
    expect(audio.currentTime).toBe(20);
    expect(HTMLMediaElement.prototype.load.mock.calls.length).toBe(loads);
    expect(screen.getByRole('alert').textContent).toBe('Disk full');
  });

  it('is one hug card with the covers and playback controls, without an empty upload toolbar', async () => {
    await ready();
    expect(createLibrary).toHaveBeenCalled();
    const controls = screen.getByRole('group', { name: 'Playback controls' });
    expect(Array.from(controls.querySelectorAll('button'), button => button.getAttribute('aria-label')))
      .toEqual(['Menu', 'Rewind', 'Play', 'Fast forward']);
    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(coverFlow().querySelectorAll('.cover')).toHaveLength(2);
    expect(screen.getByAltText('First album — First artist').getAttribute('src')).toBe('asset:///Artwork/first.jpg');
    expect(screen.queryByLabelText('Add MP3s')).toBeNull();
    expect(screen.getByRole('main').querySelector('.card-toolbar')).toBeNull();
    expect(screen.getByRole('main').querySelector('.upload-button')).toBeNull();
    expect(screen.getByRole('main').querySelector('.card-messages')).toBeNull();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it('accepts native tray uploads from Now Playing without interrupting audio or reintroducing an upload button', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const audio = currentAudio();
    audio.currentTime = 18;
    const loads = HTMLMediaElement.prototype.load.mock.calls.length;
    await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('set_upload_ready', { ready: true }));
    nativeEvent({ kind: 'started' });
    expect(screen.getByRole('main').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Uploading Tracks')).toBeTruthy();
    expect(native.invoke).toHaveBeenLastCalledWith('set_upload_ready', { ready: false });
    nativeEvent({ kind: 'progress' });
    nativeEvent({ kind: 'finished', cancelled: false });
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(screen.getByRole('main').getAttribute('aria-busy')).toBe('false');
    expect(screen.queryByLabelText('Add MP3s')).toBeNull();
    expect(screen.getByRole('main').querySelector('input[type="file"]')).toBeNull();
    expect(currentAudio()).toBe(audio);
    expect(audio.currentTime).toBe(18);
    expect(HTMLMediaElement.prototype.load.mock.calls.length).toBe(loads);
    expect(native.invoke).toHaveBeenLastCalledWith('set_upload_ready', { ready: true });
  });

  it('cancelling the tray picker keeps the library and playback view intact and removes transient feedback', async () => {
    await ready();
    nativeEvent({ kind: 'started' });
    nativeEvent({ kind: 'finished', cancelled: true });
    expect(screen.getByText('First album')).toBeTruthy();
    expect(screen.queryByText('Uploading Tracks')).toBeNull();
    expect(screen.getByRole('main').querySelector('.card-messages')).toBeNull();
  });

  it('unsubscribes from native upload events when the player unmounts', async () => {
    const { unmount } = render(<App />);
    await waitFor(() => expect(native.listen).toHaveBeenCalledWith('tracks-upload', expect.any(Function)));
    await screen.findByLabelText('Click to Upload Tracks');
    unmount();
    expect(native.unlisten).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenLastCalledWith('set_upload_ready', { ready: false });
  });

  it('keeps the controls on screen and live with no songs, with nothing to act on', async () => {
    render(<App />);
    await screen.findByLabelText('Click to Upload Tracks');
    for (const name of ['Menu', 'Rewind', 'Play', 'Fast forward']) fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getAllByRole('button').every(button => !button.disabled)).toBe(true);
    expect(screen.getByLabelText('Click to Upload Tracks')).toBeTruthy();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it('scrolls to an album, and a press on the centred cover plays it from its first song, with fallback artwork', async () => {
    await ready();
    fireEvent.wheel(coverFlow(), { deltaY: 30 });
    expect(screen.getByText('Second album')).toBeTruthy();
    expect(screen.getByAltText('Second album — Third artist').getAttribute('src')).toContain('unknown-cover.svg');
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    press(screen.getByAltText('Second album — Third artist'));
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/third.m4a');
    expect(Number(screen.getByRole('slider', { name: 'Song position' }).getAttribute('aria-valuenow'))).toBe(0);
  });

  it('drags to browse without playing, then a brief press on a side cover centres and plays that album', async () => {
    await ready();
    fireEvent.pointerDown(screen.getByAltText('First album — First artist'), { button: 0, pointerId: 1, clientX: 150 });
    fireEvent.pointerMove(coverFlow(), { pointerId: 1, clientX: 105 });
    fireEvent.pointerUp(coverFlow(), { pointerId: 1, clientX: 105 });
    expect(screen.getByText('Second album')).toBeTruthy();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    press(screen.getByAltText('First album — First artist'));
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(screen.getByAltText('First album album cover').getAttribute('src')).toBe('asset:///Artwork/first.jpg');
  });

  it('plays through an album in order and automatically moves to the next album', async () => {
    await ready();
    press(screen.getByAltText('First album — First artist'));
    fireEvent.ended(currentAudio());
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    fireEvent.ended(currentAudio());
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/third.m4a');
  });

  it('ignores gestures on an empty library, then browses from the first album once songs arrive', async () => {
    render(<App />);
    const upload = await screen.findByLabelText('Click to Upload Tracks');
    expect(screen.queryByRole('group', { name: 'Album covers' })).toBeNull();
    fireEvent.wheel(screen.getByRole('main', { name: 'iPod' }), { deltaY: 100 });
    fireEvent.change(upload, { target: { files: [new File(['music'], 'song.mp3')] } });
    await screen.findByText('First album');
    expect(screen.getByAltText('First album — First artist').closest('.cover').dataset.selected).toBe('true');
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('pauses and plays with Space, staying on Now Playing, and the Left Arrow goes back to the covers', async () => {
    await ready();
    press(screen.getByAltText('Second album — Third artist'));
    const audio = currentAudio();
    const plays = HTMLMediaElement.prototype.play.mock.calls.length;
    fireEvent.keyDown(window, { key: ' ' });
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    fireEvent.keyDown(window, { key: ' ', repeat: true });
    expect(fireEvent.keyDown(window, { key: ' ' })).toBe(false);
    expect(HTMLMediaElement.prototype.play.mock.calls.length).toBe(plays + 1);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.queryByRole('heading', { name: 'Third song' })).toBeNull();
    expect(screen.getByAltText('Second album — Third artist').closest('.cover').dataset.selected).toBe('true');
    expect(currentAudio()).toBe(audio);
    fireEvent.keyDown(window, { key: ' ' });
    expect(HTMLMediaElement.prototype.pause.mock.calls.length).toBeGreaterThan(0);
    expect(coverFlow()).toBeTruthy();
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/third.m4a');
  });

  it('plays the centred album with Space before anything has played, and ignores modified keys', async () => {
    await ready();
    fireEvent.keyDown(window, { key: ' ', metaKey: true });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(coverFlow()).toBeTruthy();
    fireEvent.wheel(coverFlow(), { deltaY: 30 });
    fireEvent.keyDown(window, { key: ' ' });
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it('scrubs the song from the playback bar, and the Left Arrow seeks there instead when the bar is focused', async () => {
    await ready();
    press(screen.getByAltText('First album — First artist'));
    const audio = currentAudio();
    Object.defineProperty(audio, 'readyState', { configurable: true, value: 1 });
    Object.defineProperty(audio, 'duration', { configurable: true, value: 100 });
    const bar = screen.getByRole('slider', { name: 'Song position' });
    bar.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 13 });
    fireEvent.pointerDown(bar, { button: 0, pointerId: 1, clientX: 20 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 120 });
    expect(audio.currentTime).toBe(0);
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 120 });
    expect(audio.currentTime).toBe(60);
    expect(bar.getAttribute('aria-valuetext')).toBe('1:00 of 1:40');
    bar.focus();
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    expect(audio.currentTime).toBe(55);
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
  });

  it('Play starts the centred album at its first song and turns to Now Playing; Pause only pauses', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/first.mp3');
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('fast-forward and rewind browse albums on the covers, and change songs in Now Playing', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByText('Second album')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    expect(screen.getByText('First album')).toBeTruthy();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(screen.getByText('Second album')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
  });

  it('MENU returns home to the covers, centred on the playing album, and the song plays on', async () => {
    await ready();
    press(screen.getByAltText('Second album — Third artist'));
    const audio = currentAudio();
    const pauses = HTMLMediaElement.prototype.pause.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(coverFlow()).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Third song' })).toBeNull();
    expect(screen.getByAltText('Second album — Third artist').closest('.cover').dataset.selected).toBe('true');
    expect(currentAudio()).toBe(audio);
    expect(HTMLMediaElement.prototype.pause.mock.calls.length).toBe(pauses);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(coverFlow()).toBeTruthy();
  });

  it('resumes the loaded song where it paused, but a different centred album starts at its beginning', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fast forward' }));
    const audio = currentAudio();
    audio.currentTime = 12.8;
    fireEvent.timeUpdate(audio);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    expect(Number(screen.getByRole('slider').getAttribute('aria-valuenow'))).toBe(12.8);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(Number(screen.getByRole('slider').getAttribute('aria-valuenow'))).toBe(0);
  });

  it('holding fast-forward seeks five seconds at a time, and letting go does not also skip', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const audio = currentAudio();
    Object.defineProperty(audio, 'readyState', { configurable: true, value: 1 });
    Object.defineProperty(audio, 'duration', { configurable: true, value: 100 });
    audio.currentTime = 10;
    const forward = screen.getByRole('button', { name: 'Fast forward' });
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(forward, { button: 0, pointerId: 1 });
      act(() => vi.advanceTimersByTime(950));
      expect(audio.currentTime).toBe(25);
      expect(Number(screen.getByRole('slider').getAttribute('aria-valuenow'))).toBe(25);
      fireEvent.pointerUp(forward, { pointerId: 1 });
      fireEvent.click(forward);
      act(() => vi.advanceTimersByTime(1000));
      expect(audio.currentTime).toBe(25);
      expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});
