import { useEffect, useRef, useState } from 'react';

export function usePlayback(track, selection, onEnded) {
  const audio = useRef(null);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = new Audio();
    element.preload = 'metadata';
    audio.current = element;
    const updateTime = () => setElapsed(element.currentTime);
    const updateDuration = () => {
      if (Number.isFinite(element.duration)) setDuration(element.duration);
    };
    const advance = () => ended.current();
    const fail = () => { setPlaying(false); setError('This audio file could not be played.'); };
    element.addEventListener('timeupdate', updateTime);
    element.addEventListener('loadedmetadata', updateDuration);
    element.addEventListener('durationchange', updateDuration);
    element.addEventListener('ended', advance);
    element.addEventListener('error', fail);
    return () => {
      element.removeEventListener('timeupdate', updateTime);
      element.removeEventListener('loadedmetadata', updateDuration);
      element.removeEventListener('durationchange', updateDuration);
      element.removeEventListener('ended', advance);
      element.removeEventListener('error', fail);
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, []);

  useEffect(() => {
    const element = audio.current;
    setElapsed(0);
    setDuration(track?.duration || 0);
    setError('');
    if (!track) return;
    element.src = track.src;
    element.load();
    return () => { element.pause(); };
  }, [track, selection]);

  useEffect(() => {
    if (!track) return;
    const element = audio.current;
    let active = true;
    if (playing) {
      element.play().catch(() => {
        if (active) { setPlaying(false); setError('This audio file could not be played.'); }
      });
    } else element.pause();
    return () => { active = false; element.pause(); };
  }, [playing, track, selection]);

  // Moves playback to a point in the song, in seconds, kept within the song.
  const seekTo = seconds => {
    const element = audio.current;
    if (!track || element.readyState < 1) return;
    const end = Number.isFinite(element.duration) ? element.duration : duration;
    element.currentTime = Math.max(0, Math.min(end, seconds));
    setElapsed(element.currentTime);
  };
  // Moves playback by a number of seconds from where it is now (holding rewind or fast-forward).
  const seekBy = seconds => seekTo((audio.current?.currentTime ?? 0) + seconds);

  return { playing, elapsed, duration, error, seekTo, seekBy, toggle: () => {
    if (track) { setError(''); setPlaying(value => !value); }
  } };
}
