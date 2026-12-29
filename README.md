# Blechblender

Browser-based license plate retouching. Drop in a photo and every plate the
built-in detector finds is covered right away, with a black bar, a blur or a
realistic dummy plate. Check the result, adjust what needs it and download, all
client-side, the image never leaves your machine.

**Live demo: [blechblender.reinke.ing](https://blechblender.reinke.ing/)**

![Screenshot](docs/screenshot.jpg)

## How it works

1. **Load a photo**: pick a file, drop it anywhere on the page or paste it.
2. **Look at the result**: detection runs in the browser and covers every plate
   it finds. Each one is framed and numbered in the photo and gets a card with a
   close-up. Hold "Original zeigen" to compare with the untouched photo.
3. **Adjust if needed**: "Anpassen" zooms in on one plate: drag its corners or
   the whole plate, pick the effect and style the dummy plate. "Verdecken mit"
   in the overview changes the effect of all plates at once, a card's bin
   uncovers a spot that is no plate.
4. **A plate was missed, or there is no detection**: "Selbst markieren" asks
   for the four corners of a plate, the app leads through them.
5. **Download** the JPEG. Without any covered plate the download is locked,
   with a deliberate way out.

## Features

- **Three effects**: solid black bar, adjustable blur, or a generated dummy
  plate rendered in perspective onto the marked quad.
- **Perspective mapping**: a 4-point homography warps the effect onto the plate
  no matter how the car is angled; every corner stays draggable after placement.
- **European plate templates**: Germany (standard, dealer, tax-exempt,
  short-term) plus Austria, Switzerland, France, Netherlands, Poland, Italy,
  Spain and Belgium, each with the correct EU band and country code.
- **Authentic German plates**: real FE-Schrift (self-hosted, see below),
  registration seal, HU/TÜV inspection sticker for rear plates, season plates
  and embossed glyphs at FZV-correct proportions.
- **Plate holder**: optional plastic frame with a custom print line
  (dealer name, website, …).
- **Photo integration**: the generated plate adopts the white tone and the
  light falloff sampled from the covered region, plus optional wear/patina, so
  it blends into the scene instead of looking like a sticker.
- **Non-destructive editing**: plates stay editable until the download, every
  change can be undone and redone, and the export is rendered from the untouched
  photo plus the plate list. The downloaded JPEG carries no EXIF data, so no
  location either.

Keyboard: `Enter` finish adjusting · `Esc` back one step · `Del` remove the
plate being adjusted · `Ctrl/⌘ Z` undo · `Ctrl/⌘ Shift Z` redo.

## Development

Requires Node 25 and [pnpm](https://pnpm.io/).

```bash
pnpm install
pnpm dev        # dev server on http://localhost:5173
pnpm build      # production build into dist/
pnpm preview    # preview the production build
```

## Container

Multi-stage build; the runtime image serves the static `dist/` with a small
Node server on port 3000.

```bash
podman build -f Containerfile -t blechblender .
podman run --rm -p 3000:3000 blechblender
```

## Fonts

German plates use **GL-Nummernschild** by
[Gutenberg Labo](https://github.com/Gutenberg-Labo/GL-Nummernschild), a free
rendering of the official FE-Schrift (FZV Anlage 4). The font files are hosted
in `src/assets/fonts/`; the license permits unlimited use, copying and
distribution, commercial or not (see `GL-Nummernschild-LICENSE.txt`).

## Privacy

Everything runs in the browser. Images are processed on a local `<canvas>` and
are never uploaded.
