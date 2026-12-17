# Asset sources

`upload.svg` is the upload glyph (node `24:700`, 46.625 × 59.025, `#AEB3B6`) from the [empty-library default state](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=16-320), shown above "Click to Upload Tracks".

`upload-small.svg` is the retained, unused glyph of the former upload button (node `27:715`, 9 × 11.3936, `#AEB3B6`), the same glyph as `63:401` in the [Cover Flow card](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/iPod-Widget?node-id=60-664). The 24 × 24 face around it (`60:670`) is CSS.

The playback-control glyphs come from the card's controls row ([`65:695`](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/iPod-Widget?node-id=65-695)), each exported as Figma gives it:

- `menu-label.svg` is MENU's glyph frame (`72:734`, 21.6 × 10.4, `#909497`).
- `rewind.svg` is rewind's glyph frame (`72:748`, 19.2 × 10.4, `#909497`).
- `play-pause.svg` is the iPod's ▶II (`72:788`, 14.2024 × 8.11096, `#909497`). It sits 2.8px in and 1.6px down in a 19.2 × 10.4 frame (`72:779`).
- `fast-forward.svg` is fast-forward's glyph frame (`72:728`, 19.2 × 10.4, `#909497`).

Some glyphs are flipped:

- MENU's and rewind's buttons are flipped horizontally in Figma, and their exports are the unflipped (mirrored) drawings. CSS flips those two buttons whole, as Figma does.
- Rewind is the fast-forward glyph.
- Play/pause is flipped twice (button and glyph), which is no flip.

The play/pause button shows ▶II whether it will play or pause; its label says which.

The buttons themselves are CSS pills: MENU is 39.2 × 19.2 and the others are 36 × 19.2. They have an 80px radius, a `#AEB3B6` fill at 24% and 6.4px padding. Their shadows are a 0.4px-spread 1.6px-blur `#121212` glow at 2% and a `0 0.8px 1.6px` `#282828` drop at 5%. The row is centred with 6.4px between buttons.

The card retains the reference 264px width; its height now hugs the view and playback controls instead of reserving a toolbar:

- **Layout:** one column with equal 16px top/bottom padding, 8px side padding and 12px between the content and 19.2px playback controls. The complete stack is vertically centred inside the LCD in every state. Feedback appears only when needed, using tighter equal padding and gaps so it fits.
- **Surface:** the Figma card's white fill, radius and shadows are replaced by the iPod around it (below). The original uniform artwork/type scale (172/201.2) is preserved. Upload Tracks lives in the native tray context menu beside Quit iPod.
- **Cover Flow:** the covers fill the width of their 198 × 92 window. The mockup stretches its capture of the flow sideways only, so the live flow is instead scaled evenly to 198/199. That keeps the covers square (79.6px) and centred in the window's height, with their motion and reflections. The window's empty top strip (6.2px) is left out of the centring, as Figma's `60:666` does with its bottom padding.

Artwork now comes from the user's local audio files or adjacent cover images. `unknown-cover.svg` is the local placeholder for untagged music. The former demo collection and album images have been removed.

Now Playing follows the [playing-state mockup](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=8-1823), centred in the card's view:

- **Album cover:** on the left, turned in perspective as an iPod shows it, with a reflection. It reproduces the mockup's `8:1836` quad exactly, as a 78.41px cover rotated 19.61° under a 300.25px perspective.
- **Song details:** the song, artist and album sit 26px to the cover's right.
- **Progress track:** 171 × 13 (`8:1890`, `8:1920`). It keeps its gradient stops, half-opacity strokes, rounded ends and inner shadow, layered in Figma's order: track, track stroke, fill, inner shadow, fill stroke.

## The iPod face

The silver iPod classic around the card (`src/Bezel.jsx`, `style.css`) uses no image files. It is CSS gradients and shadows, plus a fine grain from an SVG `feTurbulence` noise filter. Its tones and proportions were measured from two photographs of the silver iPod classic: a product shot with the screen off, and a photo with the screen lit. Specifications came from [EveryMac (6th generation)](https://everymac.com/systems/apple/ipod/specs/ipod-classic-6th-generation-specs.html), [EveryMac (late 2008)](https://everymac.com/systems/apple/ipod/specs/ipod-classic-late-2008-2g-specs.html), [Apple](https://support.apple.com/en-gb/112321) and [iFixit](https://www.ifixit.com/Teardown/iPod+Classic+Teardown/595): a silver anodised-aluminium front, slightly bevelled, and a polished stainless-steel back.

- **Face:** a neutral grey (R = G = B), about 242 at the top and 226 below the window.
- **Bevel:** the edge rolls off to about 160 next to the lip, across most of the margin at the sides and a little faster at the top. The CSS reproduces these edge profiles within about 5–10 levels, compressed into the slimmer 12px face. The real face, at this scale, would be 22px.
- **Mask:** a dark grey line about 0.4–0.6% of the body's width in the lit photo, so 1px, softened into the screen.
- **Window edge:** shaded above and lit faintly below.
- **Lip:** the steel shows as a faint highlight at the very edge.

### Reference-inspired metal and screen surround

The user's worn silver iPod reference informs the coded finish: a 4px near-black glass surround, 11px outer and subtly rounded 2px inner corner radii, and a 9px metal face (the LCD remains 238 × 172). CSS rounded clipping follows the actual box size, keeping the black surround visible on all four sides without cached pixel paths. CSS conic reflections form the polished rim; directional gradients, SVG noise and sparse paired vector hairlines provide subtle brushed texture and wear. The reference photograph is not embedded or used as a texture. Pointer lighting and reduced-motion behavior are retained.

The metal texture was strengthened against user-supplied Figma node `1:3`: independent fine grain and coarse, contrast-adjusted procedural noise create visible pitting and uneven patina. Fixed irregular perimeter hairlines, stronger paired scuffs and localized corner discoloration suggest handling and wear. All texture remains generated in code and confined to the metal; the reference image is not shipped.

Latest surround treatment: the black border is removed. The glass/window inset is 13px with no inner mask, exposing four additional pixels of the existing continuous metal texture on each side. The LCD remains 238 × 172 with 2px corners; screen contents and control coordinates are preserved.

MENU updated from Figma `60:566`/`60:567`: white 34 × 24 face, 10px radius, 2px-spread 2% dark outline shadow and 1px-down/2px-blur 5% drop shadow. The original downloaded 28.6 × 12 SVG occupies the 28 × 12 label slot (0.6px right overhang), without mirroring. The existing 39.2px control slot keeps adjacent controls in place.
