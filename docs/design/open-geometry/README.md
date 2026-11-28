# NOVA — Open Geometry

Beyond watching. Nova's control language: controls drawn as open geometry
(glyphs, typography, orbital fragments, star points, hairlines and negative
space) instead of boxes, pills, glass and icon discs. It replaces the earlier
pill and glass buttons everywhere in the app.

`references/` holds the two concept images that came with the package. They
show the direction, not exact vectors.

## Rules

- **No containers.** A resting action has no background, capsule, card or
  enclosing outline. Only the focus ring may enclose a control.
- **Hit area ≠ drawing.** Every control keeps at least a 44 × 44 px target
  (56 px on ten-foot screens) whatever it draws.
- **Complete at rest.** Hover may tint (160 ms) and press may nudge (100 ms,
  1 px). Neither is responsible for how a control looks.
- **Persistent states.** Selected, current, saved and live states are marks:
  amber geometry plus an underline, a star, a filled or changed glyph. Never
  hover or colour alone.
- **Colour.** Ivory `#f5f3f0` for foreground, amber `#ffc18a` for the primary
  action and for selected geometry, red `#f04452` only for live status and
  errors.
- **Glyphs.** One 24 × 24 grid, one open stroke, 1.45 units (never under
  1.25 px on screen), round caps and joins, `currentColor`. 20–24 px in dense
  UI, 28–32 px for hero actions. Labels stay visible for unfamiliar symbols.
- **Semantics.** One open arc for primary playback; double strokes for Resume;
  signal arcs for live; star geometry for My Universe; a heart for favourites.
- **Motion.** 100 ms press, 160 ms colour, 200 ms selection underline. No
  continuous motion except loading indicators. Reduced motion drops the press
  and slows the loader.
- **Over artwork,** use a local scrim behind a group of controls, not a box
  per button.

## In the code

| Piece | Where |
|---|---|
| Glyph sources (one SVG per glyph) | `apps/desktop/src/assets/open-geometry/icons/` |
| Glyph list with labels and categories | `apps/desktop/src/assets/open-geometry/manifest.json` |
| Generated path table | `apps/desktop/src/components/icons/glyphs.ts` (`node scripts/open-geometry-glyphs.mjs`) |
| `Glyph` and the named icons (`Play`, `Heart`, …) | `apps/desktop/src/components/icons/` |
| Control styles | `apps/desktop/src/styles/open-geometry.css` |
| `Button` (every ordinary action) | `apps/desktop/src/components/ui/button.tsx` |
| `PrimaryAction`, `Selector` | `apps/desktop/src/components/controls.tsx` |

The CSS classes:

| Class | Use |
|---|---|
| `og-action` | Glyph + label. Modifiers: `is-icon`, `is-stacked` (glyph over a small label), `is-quiet`, `is-inline`, `is-small`, `is-large`, `is-accent`, `is-danger`, `is-live` |
| `og-primary` | The one main action of a view, inside the open orbit |
| `og-selector` / `og-option` | Tabs, filters and view switches: text with an underline under the current one |
| `og-field` | Search and text fields: an open baseline |
| `og-spin` | The loading glyph's rotation |

State comes from ARIA, not classes: `aria-pressed` for toggles,
`aria-current` for routes, `aria-selected` or Radix `data-state` for tabs,
`disabled` / `aria-disabled` when unavailable, `aria-busy` while pending.

## Adding a glyph

1. Draw it on the 24 grid as one `path` with the package's SVG attributes and
   save it as `assets/open-geometry/icons/<id>.svg`.
2. Add it to `manifest.json`.
3. Run `node scripts/open-geometry-glyphs.mjs`. `Glyph.test.tsx` fails while
   the table is out of date.
4. If an existing name should use it, map it in `components/icons/index.ts`.

## Changes from the package

The package's 96 glyphs are used as drawn, except:

- `discover` redrawn as a ringed planet (the original read as a blob);
- `favorite` redrawn as a heart (it duplicated `universe`).

Added in the same style: `add`, `airplay`, `cpu`, `focus`, `headphones`,
`history`, `info`, `layout`, `palette`, `quote`, `search-clear`, `shield`,
`sidebar-open`, `sidebar-close`, `storage`, `users`.

Not shown as enabled anywhere: download, recording and DVR (Nova has none).
