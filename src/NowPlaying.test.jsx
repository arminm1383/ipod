import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import NowPlaying, { KEY_SEEK } from './NowPlaying.jsx';

const track = { title: 'A song with a very long title', artist: 'The artist', album: 'The album', cover: '/song-art.jpg' };

describe('Now Playing card', () => {
  it('uses the active album artwork beside its track details', () => {
    render(<NowPlaying track={track} albumCover="/album-art.jpg" elapsed={25} duration={100} />);
    const artwork = screen.getByRole('img', { name: 'The album album cover' });
    expect(artwork.getAttribute('src')).toBe('/album-art.jpg');
    expect(screen.getByRole('heading').compareDocumentPosition(artwork) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('The artist')).toBeTruthy();
    expect(screen.getByText('The album')).toBeTruthy();
  });

  it('moves the styled fill and accessible time as playback changes', () => {
    const { rerender } = render(<NowPlaying track={track} elapsed={25} duration={100} />);
    const progress = screen.getByRole('slider', { name: 'Song position' });
    expect(progress.querySelector('.playback-progress-fill').style.width).toBe('25%');
    expect(progress.getAttribute('aria-valuetext')).toBe('0:25 of 1:40');
    rerender(<NowPlaying track={track} elapsed={62.5} duration={100} />);
    expect(progress.querySelector('.playback-progress-fill').style.width).toBe('62.5%');
    expect(progress.getAttribute('aria-valuenow')).toBe('62.5');
    expect(progress.getAttribute('aria-valuetext')).toBe('1:02 of 1:40');
  });

  it('shows an empty track until duration is known and a full track at its end', () => {
    const { rerender } = render(<NowPlaying track={track} elapsed={0} duration={0} />);
    const fill = screen.getByRole('slider').querySelector('.playback-progress-fill');
    expect(fill.style.width).toBe('0%');
    rerender(<NowPlaying track={track} elapsed={100} duration={100} />);
    expect(fill.style.width).toBe('100%');
  });

  it('scrubs: the fill follows a held pointer along the bar, and the song moves there on release', () => {
    const onSeek = vi.fn();
    render(<NowPlaying track={track} elapsed={10} duration={200} onSeek={onSeek} />);
    const bar = screen.getByRole('slider');
    bar.getBoundingClientRect = () => ({ left: 100, width: 171, top: 0, height: 13 });
    const fill = bar.querySelector('.playback-progress-fill');
    fireEvent.pointerDown(bar, { button: 0, pointerId: 1, clientX: 100 + 171 / 4 });
    expect(fill.style.width).toBe('25%');
    expect(bar.dataset.scrubbing).toBe('true');
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 100 + 171 * .75 });
    expect(bar.getAttribute('aria-valuenow')).toBe('150');
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 400 });
    expect(fill.style.width).toBe('100%');
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 100 + 171 / 2 });
    expect(onSeek.mock.calls).toEqual([[100]]);
    expect(bar.dataset.scrubbing).toBe('false');
    expect(fill.style.width).toBe('5%');
  });

  it('jumps on a click, drops a cancelled scrub, and ignores the bar until the length is known', () => {
    const onSeek = vi.fn();
    const { rerender } = render(<NowPlaying track={track} elapsed={10} duration={200} onSeek={onSeek} />);
    const bar = screen.getByRole('slider');
    bar.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 13 });
    fireEvent.pointerDown(bar, { button: 0, pointerId: 1, clientX: -20 });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: -20 });
    expect(onSeek.mock.calls).toEqual([[0]]);
    fireEvent.pointerDown(bar, { button: 0, pointerId: 2, clientX: 150 });
    fireEvent.pointerCancel(bar, { pointerId: 2 });
    fireEvent.pointerUp(bar, { pointerId: 2, clientX: 150 });
    expect(bar.querySelector('.playback-progress-fill').style.width).toBe('5%');
    rerender(<NowPlaying track={track} elapsed={0} duration={0} onSeek={onSeek} />);
    fireEvent.pointerDown(bar, { button: 0, pointerId: 3, clientX: 100 });
    fireEvent.pointerUp(bar, { pointerId: 3, clientX: 100 });
    fireEvent.keyDown(bar, { key: 'End' });
    expect(onSeek).toHaveBeenCalledTimes(1);
  });

  it('seeks from the keyboard while focused, as a slider does', () => {
    const onSeek = vi.fn();
    render(<NowPlaying track={track} elapsed={3} duration={200} onSeek={onSeek} />);
    const bar = screen.getByRole('slider');
    expect(bar.tabIndex).toBe(0);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    fireEvent.keyDown(bar, { key: 'End' });
    fireEvent.keyDown(bar, { key: 'Home' });
    expect(onSeek.mock.calls).toEqual([[3 + KEY_SEEK], [0], [200], [0]]);
    expect(fireEvent.keyDown(bar, { key: 'ArrowUp' })).toBe(false);
    expect(fireEvent.keyDown(bar, { key: ' ' })).toBe(true);
  });
});
