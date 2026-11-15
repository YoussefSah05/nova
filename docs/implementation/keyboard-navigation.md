# Keyboard navigation across rails and grids (M30, slice 1) — implementation contract

## Reconciliation and scope

M30 records "keyboard handling minimal". In the code, arrow keys work only inside the player,
the Live guide (`GuideGrid`) and the season tabs (`SeasonTabs`, a tab list). Every rail, grid and
Home module is reachable with Tab only: one stop per card, plus the favourite and watchlist
buttons. Netflix-, Prime- and Plex-style browsing moves through rows with the arrow keys.

| Area | Before this pass | Work |
| --- | --- | --- |
| Player, Live guide, season tabs | Own arrow-key handling | Unchanged; their handled keys are left alone |
| Rails, Home modules, section shelves | Tab only | Arrow keys move between cards |
| Library and search grids (`BrowseGrid`) | Tab only | Arrow keys move by row and column |
| Detail pages | Tab only | Related and collection rails come with the shared cards |

## Contract

- **One mechanism.** A document-level key handler in the shell (`useSpatialNavigation`, with a
  pure `pickNext` in `lib/spatialNav.ts`). It moves focus by geometry between elements marked
  `data-nav-item`. Rows and grids need no extra markup, and virtualized grids work with whatever
  rows are mounted.
- **Where it acts.** Only when focus is on a `data-nav-item`, there are no Cmd, Ctrl, Alt or
  Shift modifiers, and no handler has already called `preventDefault`. Candidates come from the
  same screen (`.nova-screen`), so hidden keep-alive screens, the player, dialogs and menus are
  never reached.
- **Movement.**
  - Disabled cards (still loading) and cards in inert regions are skipped.
  - Left and Right stay in the row: the nearest card that overlaps vertically, and nothing at
    the row's end, with no wrapping and no sideways scroll.
  - Up and Down go to the nearest row above or below, then to the card closest in horizontal
    centre. Past the first or last row they scroll the screen natively. Only visible, laid-out
    elements count.
  - The target is focused with `preventScroll` and then scrolled into view (`nearest`, smooth
    unless the viewer prefers reduced motion), so rail tracks and the screen follow focus. The
    screen's scroll padding keeps the card clear of the fixed top bar.
- **Marked items.** Each card's primary activate button: `PosterCard`, `ShowCard`, Home
  (Discovery, On air, Up next and new, the resume hero's Resume button and its other
  in-progress rows), series (Continue shows, This week) and movie shelves (collections, decades,
  genres). Favourite, watchlist and menu buttons stay
  Tab-only.
- Enter and Space keep their native button behaviour. Tab order is unchanged.

## Persistence, IPC, resources

None. No new command, DTO, migration, setting or dependency.

## Tests

- `pickNext`: same-row Left and Right, stopping at the row end, Up and Down to the nearest row
  and closest column, skipping zero-size elements, ragged last grid row.
- Hook: moves focus between marked items; skips disabled and inert cards; ignores unmarked
  focus, modifiers, keys another handler took (as the season tabs and the guide do) and other
  screens; stands down for the player and modal dialogs; scrolls natively past the last row.
- Shell: in Movies, Down moves from a card to the card one rail below; favourite buttons aren't
  marked.

## Non-goals

Roving tabindex (fewer Tab stops), focus-triggered hover previews, moving into the top bar from
the first row by keyboard, Home/End and Page keys in rails, remote-control and gamepad
input, and the rest of M30 (signing, notarization, an aria audit).

## Implementation and review results

- Implemented as contracted. Independent review found nothing blocking. Fixed:
  - a disabled (loading) card could trap the focus;
  - the hero's Resume button wasn't marked, and the genre buttons were marked but not listed here;
  - keyboard scrolling could leave the card under the fixed top bar;
  - Up and Down at the first or last row blocked the screen's own scrolling;
  - tests were missing for the dialog and inert branches.
- Recorded, not fixed: a mouse-opened hover preview can stay over the card that keyboard focus
  moved to, when nothing scrolls.
