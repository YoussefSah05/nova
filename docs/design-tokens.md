# Design Tokens

> Source of truth for design tokens is `apps/desktop/src/styles/globals.css` (@theme block).
> Frontend design authority: [`DESIGN.md`](../DESIGN.md). This file is the compact token index.

## Type scale

| Token | Value | Usage |
|---|---|---|
| `text-xs` | 12px | Labels, metadata |
| `text-sm` | 14px | Secondary text, captions UI |
| `text-base` | 16px | Body, form inputs |
| `text-lg` | 18px | Subheadings |
| `text-xl` | 22px | Translation card primary text |
| `text-2xl` | 28px | Section headings |
| `text-3xl` | 36px | Page headings |

Weights: **400** (regular) and **500** (medium) only.

## Color palette (dark-first)

| Token | Value | Usage |
|---|---|---|
| `surface` | `#0a0a0c` | App background (never pure black) |
| `surface-raised` | `#151516` | Cards, panels |
| `surface-overlay` | `#202020` | Popovers, dropdowns |
| `primary` (brand) | `#e0a33e` | Primary interactive elements — cinematic amber-gold (`--color-primary` / `--color-ring` / `--color-brand`) |
| `text-primary` | `#f4f1ea` | Main content |
| `text-secondary` | `rgba(244,241,234,0.68)` | Supporting text |
| `text-muted` | `rgba(244,241,234,0.48)` | Placeholders, disabled |
| `border` | `rgba(255,255,255,0.10)` | Dividers, card edges |

## Motion

| Token | Value | Usage |
|---|---|---|
| `ease-enter` | `cubic-bezier(0.16, 1, 0.3, 1)` | Elements appearing |
| `ease-exit` | `cubic-bezier(0.7, 0, 0.84, 0)` | Elements disappearing |
| `duration-fast` | 150ms | Exits, micro-interactions |
| `duration-default` | 200ms | Standard transitions |
| `duration-layout` | 400ms | Layout shifts, panels |

## Materials and layout

Use `.nova-glass` for floating layers and `.nova-settings-card` for opaque configuration
panels. Respect reduced transparency. The native player's black frame-cover is a playback
correctness exception; never change its transparency rules for styling.

Page alignment uses `--page-gutter` (24–64px), a 72px shell bar and 112px page top inset.
Buttons are rectangular with 12px corners. Read `DESIGN.md` for composition, interaction,
accessibility, motion, creative references and QA requirements.
