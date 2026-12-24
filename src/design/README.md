# TesPlay design foundation

Shared tokens, classes and React parts for every screen. Reuse them when you build or change a screen, and keep the class names stable.

| File | Contents |
| --- | --- |
| `tokens.css` | Colour, type, radius and easing variables on `:root`, plus the self-hosted Inter weights |
| `components.css` | Shared `.tp-*` classes: buttons, chips, rows, cards, lists, sheets |
| `shell.css` | App shell around the top bar |
| `system.css` | Final type and control rules; loaded last, so it wins |
| `ui.tsx` | `Button`, `RoundButton`, `SegmentedControl`, `Switch`, `Sheet`, `TitleArt`, `RatingChips`, `Thumb`, `MediaTile` |
| `motion.ts` | Entrance, exit and hero animations; each one checks `prefers-reduced-motion` |
| `theme.ts`, `useTheme.ts` | Profile accents and the theme, which always resolves to dark |
| `title-logo.ts`, `artwork-tint.ts`, `logo-gradient.ts` | Title logos, and colours taken from artwork and channel logos |

`src/main.tsx` sets the import order.

## Rules

- Dark only. The page is `--ground` (`#0a0a0a`), cards are `--elev` and sheets are `--sheet`.
- `--brand` (`#e8471e`) is for TesPlay's own mark. `--tint` is the profile's accent, with `--on-tint` for text on it.
- Use the type variables (`--t-large` to `--t-caption`) instead of new font sizes. `--faint` is the lowest contrast allowed for text people need to read.
- Controls are 48 px high (`--h-control`), or 40 px for the small size. Round icon buttons have no side padding.
- Put `className="tp"` on the root of a screen.
- `RoundButton` needs a `label`; it becomes the accessible name.
- Show ratings, cast and quality only when the source provides them.

Settings rows live in `src/settings/rows.tsx`. Playback choices that belong to one screen are in `src/screen-preferences.ts`, stored in that browser's `localStorage`; read them with `useScreenPreferences()`.
