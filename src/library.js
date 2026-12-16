import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import placeholderCover from './assets/unknown-cover.svg';
import { groupAlbums } from './albums.js';

export async function loadLibrary() {
  const { tracks, ...library } = await invoke('load_library');
  return {
    ...library,
    albums: groupAlbums(tracks).map(album => {
      const cover = album.cover ? convertFileSrc(album.cover) : placeholderCover;
      return {
        ...album,
        cover,
        tracks: album.tracks.map(track => ({
          ...track,
          src: convertFileSrc(track.path),
          cover: track.cover ? convertFileSrc(track.cover) : cover,
        })),
      };
    }),
  };
}
