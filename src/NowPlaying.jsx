const formatTime = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export default function NowPlaying({ track, albumCover, elapsed, duration }) {
  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const time = Math.min(length, Math.max(0, Number.isFinite(elapsed) ? elapsed : 0));
  const percentage = length ? time / length * 100 : 0;

  return <section className="now-playing" aria-label="Now Playing">
    <div className="now-playing-content">
      <div className="selected-track" aria-live="polite">
        <h1 title={track.title}>{track.title}</h1>
        <p title={track.artist}>{track.artist}</p>
        <p title={track.album}>{track.album}</p>
      </div>
      <div className="selected-artwork">
        <img src={albumCover || track.cover} alt={`${track.album} album cover`} draggable="false" />
      </div>
    </div>
    <div className="playback-progress" role="progressbar" aria-label="Song progress"
      aria-valuemin={0} aria-valuemax={length || 1} aria-valuenow={time}
      aria-valuetext={`${formatTime(time)} of ${formatTime(length)}`}>
      <div className="playback-progress-fill" data-empty={percentage === 0} style={{ width: `${percentage}%` }} />
    </div>
  </section>;
}
