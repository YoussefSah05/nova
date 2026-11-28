# Nova brand

![Nova brand board](assets/brand/png/nova-brand-board.png)

## The story: the star that brightens

A **nova** is the moment a faint star suddenly flares, shining thousands of times brighter than
before, so bright that for a few nights it looks like a new star has been born. That is what
Nova does to a playlist. Tens of thousands of dim, scattered provider entries become a bright,
organised cinema, and everything in it becomes understandable: speech becomes captions, captions
cross languages, and search understands meaning.

The logo tells that story in a single letter.

## The mark

<img src="assets/brand/png/nova-icon-512.png" alt="Nova app icon" width="256">

The **N** is drawn as light gathering strength, in three planes:

1. **The left stroke is dim amber.** This is the raw playlist: present, but not yet lit.
2. **The diagonal is the beam.** It crosses the dark the way a projector's light crosses a
   cinema, carrying the light from one side to the other.
3. **The right stroke rises to full gold**, and at its peak the light **ignites into a star**:
   the nova.

The star is drawn the way real stars appear through a telescope: four long diffraction spikes,
four short ones and a white-hot core. It sits exactly on the axis of the rising stroke, so the
star belongs to the letter rather than decorating it. The three planes meet at slight angles of
brightness, like a strip of film turning as it catches the light.

The letterforms are **Bricolage Grotesque**, Nova's display typeface, so the logo and the app
speak with one voice. The gold is Nova's accent, and the dark tile is the cinema before the
lights come up.

## The orbital wordmark (current, 2026-11)

The interface now uses the orbital wordmark: a thin-stroke **NOVA** whose golden orbit arc sweeps
over the letters and ends in a four-point star. Where the word does not fit, the compact mark keeps
the same drawing: the thin N, the orbit arc and the star on it.

| File | Use |
|---|---|
| `nova-orbit-logo.svg` | The wordmark: boot screen, launch header, expanded sidebar, About |
| `nova-orbit-mark.svg` | The compact mark: collapsed sidebar, favicon (on a dark tile) |

The files below are the earlier star-lit N. The macOS app icon still uses them until a new
icon is drawn from the orbital mark.

## Earlier versions

| File | Use |
|---|---|
| `nova-icon.svg` | App icon, 128 px and larger |
| `nova-icon-small.svg` | App icon at 64 px and smaller (bolder rays that survive tiny sizes) |
| `nova-lockup-dark.svg` | Primary logo on dark backgrounds |
| `nova-lockup-light.svg` | Logo on light backgrounds (deeper gold star, dark lettering) |
| `nova-lockup-mono-white.svg`, `nova-lockup-mono-black.svg` | Single-colour use: embossing, watermarks, print |
| `nova-symbol-dark.svg`, `nova-symbol-light.svg` | The N and star alone, without a tile |

All files are in [`assets/brand/`](assets/brand/); PNG exports are in
[`assets/brand/png/`](assets/brand/png/).

## Where it appears

- **macOS app icon** (`apps/desktop/src-tauri/icons/`): the detailed icon from 128 px up, the
  small-size icon at 16–64 px.
- **Boot screen**, before the interface loads: the orbital wordmark.
- **Sidebar**: the orbital mark when collapsed, the wordmark when open.
- **Launch screen header**: the full logo; **welcome screen**: the large mark.
- **Empty library** ("Your library starts with a playlist"): the large mark.
- **Settings → Profile & about**: the full logo.
- **README** header, switching between the dark and light versions with GitHub's theme.

The video player is deliberately unbranded: nothing competes with the picture.

In the app, use `NovaMark` and `NovaLogo` from `apps/desktop/src/components/NovaLogo.tsx`; below
48 px `NovaMark` switches to the bold-ray drawing automatically.

## Colour

| Role | Value |
|---|---|
| Dim plane | `#8a561c` → `#b47a2c` |
| Beam | `#b47a2c` → `#e0a33e` |
| Bright plane | `#e0a33e` → `#ffd27e` |
| Star core | `#ffffff` → `#ffd98f` |
| Nova accent | `#e0a33e` |
| Cinema dark | `#0a0a0c` |
| Wordmark on dark | `#f4ede2` |
| Wordmark on light | `#141216` |

## Usage

- **Clear space:** keep at least the height of the star's upper ray free around the logo.
- **Minimum size:** lockup 96 px wide on screen; below 64 px use the small icon.
- **Keep the star on the N.** Never move it, resize it on its own, or add it to other letters.
- **Don't** recolour the planes, outline the logo, add effects, or set "Nova" in another typeface.
- **On photographs**, use the single-colour version over a calm, dark area.

## Rebuilding the logo

The logo is generated, not hand-drawn. `tools/brand/nova_logo.py` builds every version from the
outlines of Bricolage Grotesque (weight 620) and the star geometry; see
[`tools/brand/README.md`](../tools/brand/README.md).

Bricolage Grotesque is © The Bricolage Grotesque Project Authors, licensed under the SIL Open
Font License 1.1.
