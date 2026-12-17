// Normalize tag spelling/formatting while preserving meaningful edition words.
const normalize = value => (value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const normalizeTitle = value => normalize((value || '').replace(/['‘’ʼ＇]/gu, ''));
const albumArtist = track => track.albumArtist?.trim() || track.artist.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '').trim();
const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const trackOrder = (a, b) => (a.discNumber || 1) - (b.discNumber || 1)
  || (a.trackNumber || Infinity) - (b.trackNumber || Infinity)
  || naturalOrder.compare(a.filename || a.id, b.filename || b.id)
  || naturalOrder.compare(a.id, b.id);

export function groupAlbums(tracks) {
  const groups = new Map();
  for (const track of tracks) {
    const title = track.album?.trim().replace(/\s+/g, ' ') || 'Local collection';
    const artist = albumArtist(track) || 'Unknown artist';
    const key = track.albumId || JSON.stringify([normalizeTitle(title), normalize(artist)]);
    if (!groups.has(key)) groups.set(key, { id: key, title, artist, tracks: [] });
    groups.get(key).tracks.push(track);
  }
  return [...groups.values()].map(album => ({
    ...album,
    tracks: album.tracks.sort(trackOrder),
    cover: album.tracks.find(track => track.cover)?.cover || null,
  })).sort((a, b) => naturalOrder.compare(a.title, b.title) || naturalOrder.compare(a.artist, b.artist));
}

export function advanceTrack(albums, albumIndex, trackIndex, direction) {
  const index = trackIndex + direction;
  if (index >= 0 && index < albums[albumIndex].tracks.length) {
    return { albumIndex, trackIndex: index, albumStep: 0 };
  }
  const nextAlbum = (albumIndex + direction + albums.length) % albums.length;
  return {
    albumIndex: nextAlbum,
    trackIndex: direction > 0 ? 0 : albums[nextAlbum].tracks.length - 1,
    albumStep: direction,
  };
}
