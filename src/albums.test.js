import { describe, expect, it } from 'vitest';
import { groupAlbums, advanceTrack } from './albums.js';

const song = (id, extra = {}) => ({ id, title: id, album: 'An Album', artist: 'An Artist', cover: null, ...extra });

describe('album organization', () => {
  it('combines normalized album tags and uses album artist for songs with different credited artists', () => {
    const albums = groupAlbums([
      song('one', { album: '  Café — Sessions ', artist: 'First guest', albumArtist: 'The Band' }),
      song('two', { album: 'CAFE sessions', artist: 'Second guest', albumArtist: 'the band' }),
    ]);
    expect(albums).toHaveLength(1);
    expect(albums[0].tracks).toHaveLength(2);
  });

  it('keeps different album artists and named editions separate', () => {
    expect(groupAlbums([
      song('one'), song('two', { artist: 'Another Artist' }), song('three', { album: 'An Album (Deluxe)' }),
    ])).toHaveLength(3);
  });

  it('orders discs and tracks numerically, with natural filename ordering for missing track numbers', () => {
    const albums = groupAlbums([
      song('disc2', { discNumber: 2, trackNumber: 1 }),
      song('02-two', { trackNumber: 2 }),
      song('10-ten'), song('3-three'),
      song('01-one', { trackNumber: 1 }),
    ]);
    expect(albums[0].tracks.map(track => track.id)).toEqual(['01-one', '02-two', '3-three', '10-ten', 'disc2']);
  });

  it('shares the first available artwork across an album', () => {
    const albums = groupAlbums([song('one'), song('two', { cover: '/Artwork/cover.jpg' })]);
    expect(albums[0].cover).toBe('/Artwork/cover.jpg');
  });

  it('groups by persisted album IDs and orders by filenames rather than UUIDs', () => {
    const albums = groupAlbums([
      song('aaa', { albumId: 'album-1', filename: '10.mp3' }),
      song('zzz', { albumId: 'album-1', filename: '2.mp3' }),
      song('bbb', { albumId: 'album-2', filename: '1.mp3' }),
    ]);
    expect(albums).toHaveLength(2);
    expect(albums[0].id).toBe('album-1');
    expect(albums[0].tracks.map(track => track.id)).toEqual(['zzz', 'aaa']);
  });

  it('advances within an album and across album boundaries in both directions', () => {
    const albums = groupAlbums([song('one'), song('two'), song('three', { album: 'Next Album' })]);
    expect(advanceTrack(albums, 0, 0, 1)).toEqual({ albumIndex: 0, trackIndex: 1, albumStep: 0 });
    expect(advanceTrack(albums, 0, 1, 1)).toEqual({ albumIndex: 1, trackIndex: 0, albumStep: 1 });
    expect(advanceTrack(albums, 1, 0, -1)).toEqual({ albumIndex: 0, trackIndex: 1, albumStep: -1 });
    expect(advanceTrack(albums, 1, 0, 1)).toEqual({ albumIndex: 0, trackIndex: 0, albumStep: 1 });
  });
});

it('treats straight/curly/missing apostrophes as the same title without losing edition words', () => {
  const albums = groupAlbums([
    song('one', { album: "Mama's Gun" }),
    song('two', { album: 'Mama’s Gun' }),
    song('three', { album: 'Mamas Gun' }),
    song('four', { album: "Mama's Gun (Deluxe)" }),
  ]);
  expect(albums).toHaveLength(2);
  expect(albums.find(album => album.tracks.length === 3)).toBeTruthy();
});
