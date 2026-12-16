# Asset sources

Playback icons come from the [Figma mockup](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=7-1480), nodes `5:1443`, `5:1031`, and `5:1433`. The identical fast-forward/rewind exports share a local 14 × 14 SVG; rewind uses horizontal reflection. The pause icon is an inline SVG.

Artwork now comes from the user's local audio files or adjacent cover images. `unknown-cover.svg` is the local placeholder for untagged music. The former demo collection and album images have been removed.

The [Now Playing reference](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=8-1823) is recreated in CSS with dynamic track details and artwork.

Now Playing uses CSS Grid for text/artwork and the timeline. The reference’s grey artwork placeholder is supplied by the active album’s local cover. Artwork is placed on the right as requested. The 171 × 13 progress track retains the three gradient stops, half-opacity strokes, rounded ends, and inset shadow from nodes `8:1890` and `8:1920`; the card retains all four frame shadow layers.
