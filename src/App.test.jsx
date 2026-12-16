import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';

const native = vi.hoisted(() => ({
  startDragging: vi.fn().mockResolvedValue(),
  invoke: vi.fn(),
  convertFileSrc: vi.fn(path => `asset://${path}`),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => native }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, convertFileSrc: native.convertFileSrc }));

const localTracks = [
  { id: 'first.mp3', path: '/Music/first.mp3', title: 'First song', artist: 'First artist', albumArtist: 'First artist', album: 'First album', trackNumber: 1, duration: 100, cover: '/Artwork/first.jpg' },
  { id: 'second.wav', path: '/Music/second.wav', title: 'Second song', artist: 'Guest artist', albumArtist: 'First artist', album: 'First album', trackNumber: 2, duration: 200, cover: null },
  { id: 'third.m4a', path: '/Music/third.m4a', title: 'Third song', artist: 'Third artist', album: 'Second album', trackNumber: 1, duration: 300, cover: null },
];
beforeEach(() => native.invoke.mockResolvedValue({ folder: '/Music', tracks: localTracks, skipped: 0 }));
const currentAudio = () => HTMLMediaElement.prototype.load.mock.instances.at(-1);
async function ready() {
  render(<App />);
  await screen.findByText('First album');
}

describe('album music widget', () => {
  it('condenses songs into album covers and starts the first song when Play selects an album', async () => {
    const user = userEvent.setup();
    await ready();
    expect(native.invoke).toHaveBeenCalledWith('load_library');
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.getByRole('group', { name: 'Album covers' }).querySelectorAll('.cover')).toHaveLength(2);
    expect(screen.getByAltText('First album — First artist').getAttribute('src')).toBe('asset:///Artwork/first.jpg');
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/first.mp3');
    expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('group', { name: 'Album covers' })).toBeTruthy();
  });

  it('browses albums before playing and starts the selected album, with fallback artwork', async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByText('Second album')).toBeTruthy();
    expect(screen.getByAltText('Second album — Third artist').getAttribute('src')).toContain('unknown-cover.svg');
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(currentAudio().getAttribute('src')).toBe('asset:///Music/third.m4a');
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
  });

  it('quick presses skip songs within the album, then enter the next album', async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Play' }));
    await user.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    expect(screen.getByText('First album')).toBeTruthy();
    expect(screen.getByAltText('First album album cover').getAttribute('src')).toBe('asset:///Artwork/first.jpg');
    await user.click(screen.getByRole('button', { name: 'Fast forward' }));
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(screen.getByText('Second album')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Rewind' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    expect(native.startDragging).not.toHaveBeenCalled();
  });

  it('plays through an album in order and automatically moves to the next album', async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Play' }));
    fireEvent.ended(currentAudio());
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    fireEvent.ended(currentAudio());
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('repeatedly seeks five seconds on a hold, stops on release, and suppresses the skip click', async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Play' }));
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
      expect(Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'))).toBe(25);
      fireEvent.pointerUp(forward, { pointerId: 1 });
      fireEvent.click(forward);
      act(() => vi.advanceTimersByTime(1000));
      expect(audio.currentTime).toBe(25);
      expect(screen.getByRole('heading', { name: 'First song' })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it('retains the current song when paused, but a different selected album starts at its beginning', async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Play' }));
    await user.click(screen.getByRole('button', { name: 'Fast forward' }));
    const audio = currentAudio();
    audio.currentTime = 12.8;
    fireEvent.timeUpdate(audio);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('heading', { name: 'Second song' })).toBeTruthy();
    expect(Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'))).toBe(12.8);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await user.click(screen.getByRole('button', { name: 'Fast forward' }));
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('heading', { name: 'Third song' })).toBeTruthy();
    expect(Number(screen.getByRole('progressbar').getAttribute('aria-valuenow'))).toBe(0);
  });

  it('keeps covers display-only so dragging them moves the widget', async () => {
    await ready();
    const carousel = screen.getByRole('group', { name: 'Album covers' });
    fireEvent.pointerDown(carousel, { button: 0, clientX: 150 });
    fireEvent.pointerMove(carousel, { clientX: 90 });
    fireEvent.pointerUp(carousel, { clientX: 90 });
    fireEvent.click(screen.getByAltText('Second album — Third artist'));
    expect(screen.getByText('First album')).toBeTruthy();
    expect(native.startDragging).toHaveBeenCalledOnce();
  });

  it('disables controls for an empty library', async () => {
    native.invoke.mockResolvedValue({ folder: '/Music', tracks: [], skipped: 0 });
    render(<App />);
    await screen.findByText('No songs yet');
    screen.getAllByRole('button').forEach(button => expect(button.disabled).toBe(true));
  });
});
