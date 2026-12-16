import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import NowPlaying from './NowPlaying.jsx';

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
    const progress = screen.getByRole('progressbar', { name: 'Song progress' });
    expect(progress.querySelector('.playback-progress-fill').style.width).toBe('25%');
    expect(progress.getAttribute('aria-valuetext')).toBe('0:25 of 1:40');
    rerender(<NowPlaying track={track} elapsed={62.5} duration={100} />);
    expect(progress.querySelector('.playback-progress-fill').style.width).toBe('62.5%');
    expect(progress.getAttribute('aria-valuenow')).toBe('62.5');
    expect(progress.getAttribute('aria-valuetext')).toBe('1:02 of 1:40');
  });

  it('shows an empty track until duration is known and a full track at its end', () => {
    const { rerender } = render(<NowPlaying track={track} elapsed={0} duration={0} />);
    const fill = screen.getByRole('progressbar').querySelector('.playback-progress-fill');
    expect(fill.style.width).toBe('0%');
    rerender(<NowPlaying track={track} elapsed={100} duration={100} />);
    expect(fill.style.width).toBe('100%');
  });
});
