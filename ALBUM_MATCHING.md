# Album matching and repair

## Cause of the reported duplicate albums

The affected files have no album-artist tag. The previous fallback treated their complete credited artists as album artists, producing separate album records for `Erykah Badu`, `Erykah Badu/Roy Ayers`, and `Erykah Badu/Stephen Marley`, and likewise for Jamiroquai's guest/remix credits. Foreign keys correctly referenced those distinct records; the artist inference that created the records was too literal.

## Current rules

1. Keep the song's complete credited artist unchanged. Album artist is a separate grouping decision.
2. Prefer a nonblank explicit album-artist tag. Compilation tags work without inferring the individual song artists.
3. Normalize album title case, accents, whitespace and punctuation; straight/curly/missing apostrophes match. Preserve edition words such as Deluxe, Remastered and Live, and keep distinct album artists separate.
4. For slash-separated guest credits without a conflicting explicit tag, look for a matching credited performer already established on the same normalized album title. The candidate must have at least two solo-credited tracks and at least twice as many solo tracks as the provisional guest album has songs.
5. Resolve only when exactly one candidate qualifies. Performer order can vary, and a known multi-part artist name can be recognized within the slash-separated credit. Short all-uppercase slash names such as AC/DC or M/A/R/R/S are protected from this inference. Unknown artists, Local collection and ambiguous parent candidates are left separate.
6. If a guest song arrives first, keep it provisionally separate until enough primary-artist evidence arrives. Consolidate inside the saving transaction and send durable redirects so the visible library updates without a restart or playback interruption.

These are conservative local metadata rules, not a universal recording/release identity service. They resolve the observed cases without internet requests, scraping, a machine-learning dependency, or metadata disclosure to a third party. Cases without adequate tag/cohort evidence are deliberately not merged by album title alone.

## Existing libraries

Schema migration 3 adds the original album-artist tag and a checked flag to songs, plus an `album_redirects` table. It then normalizes existing album keys and consolidates supported matches transactionally. Only ambiguous legacy guest groups need a one-time read of their original embedded album-artist tag; ordinary saved-library startup does not rescan MP3s.

When consolidating, songs retain their SongIDs, file hashes, bytes, artwork, titles and credited artist foreign keys. Only their album reference changes. Redirects retain the retired album IDs and point to the surviving established album. The old empty album record is removed; no song record or original audio file is deleted. A failed migration rolls back its schema and relationship changes together.

The migration runs when the updated native app opens a library. Restart/relaunch the updated app to repair an already-open library; refreshing only the frontend does not reload Rust code.

## Verification

Tests recreate the reported six album groups and assert that they become two while retaining every song and credited artist. Other tests cover guest-first import order, reversed guest-credit order, title apostrophes, distinct editions/artists, explicit tags, slash-bearing band names, ambiguous candidates, transaction rollback, and immediate frontend regrouping with stable track objects/media sources.

A consistent SQLite backup of the actual library was tested under ignored `perf/album-repair/`; the production database was not altered during the test. The copy consolidated:

| Album | Canonical album artist | Tracks |
|---|---|---|
| Emergency on Planet Earth (Remastered) | Jamiroquai | 20 |
| Mama's Gun | Erykah Badu | 13 |

The copy's original 74 song IDs, names, credited artist IDs, stored file hashes, actual audio hashes and artwork hashes were compared before/after. SQLite integrity and foreign-key checks were also run. Local verification artifacts remain outside version control.

## Implementation

- `src-tauri/src/album_matching.rs`: normalization, evidence checks, consolidation, durable redirects, repair tests.
- `src-tauri/migrations/003_album_matching.sql`: provenance/redirect storage; no audio migration or extraction folder.
- `src-tauri/src/database.rs`: transactional migration/import integration and optional `albumRedirects` import response.
- `src/library.js`: apply native redirects to existing metadata objects and regroup. Keep complete credited artists and media sources unchanged.
- `src/App.jsx`: follow retired album IDs when preserving selection.

The metadata-only startup index and on-demand media protocol remain in place. No remote catalog lookup or additional network dependency is required during import or restart.
