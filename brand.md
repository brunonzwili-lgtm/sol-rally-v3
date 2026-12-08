# Brand — Arc Rally

_Status: active (2026-12-05)_

Arc Rally is the browser kart racer formerly shipped as "Sol Rally". The
brand token is written **Arc Rally** in prose and **ARC RALLY** in all-caps
display contexts.

## Logo

Source art: `~/Documents/ARC_Rally_Own_the_Track.png` (1774×887, transparent)
for the landing hero, and `~/Documents/Arc Rally Mountain Drift.png`
(black background, keyed to alpha) for the square mark.

Shipped derivatives in `wasm/web/`:

| Asset | Size | Use |
| --- | --- | --- |
| `arcrally_hero.png` | 1600×800 | Landing hero (Race. Explore. Own the Track.) |
| `arcrally_logo.png` | 1100×854 | Alternate square/mountain artwork |
| `arcrally_panel.png` | 768×512 | Landing right panel — ARC RALLY racing screen from `~/Documents/ARC_Rally_Racing_Screen (1).png` |
| `arcrally_64.png` | 64×64 | Top nav pill |
| `arcrally_128.png` | 128×128 | Favicon / app icon |
| `favicon.ico` | 16/32/48 | Browser tab icon |

The black background was keyed to alpha with a luminance key, so the artwork
sits cleanly over the landing video without a visible box. Do not re-export
the original with its black background into the site.

## Colour

Derived from the existing site tokens and the new logo's orange/blue palette.

| Token | Hex | Use |
| --- | --- | --- |
| `--orange` | `#ff7a1a` | Primary accent, pill borders, CTAs |
| `--black` | `#0b0b0b` | Page background |
| `--surface` | `#1a1a1a` | Panels, nav interior |
| `--line` | `#2a2a2a` | Hairlines |
| `--text` | `#f5f5f5` | Primary text |
| `--muted` | `#bdbdbd` | Secondary text |

The logo also carries electric blue (`#00a8e8`-ish) and white highlights;
use blue sparingly as a secondary accent, never as the primary CTA colour.

## Typography

System UI sans stack for the web shell. Headings are heavy (700–900) and
slightly tracked; body stays at 400. The in-game GUI keeps the existing STK
skin typography.

## Voice

Short, arcade-braced, confident. Lead with racing: "Race. Explore. Own the
Track." Keep crypto mechanics (Arc USDC staking) factual and secondary to the
game.

## Current surfaces

- Landing page: `wasm/web/index.html`
- Sign-in: `wasm/web/login.html`
- In-game GUI strings: `data/gui/` (packed into the data tiers)
- Window caption: `src/graphics/irr_driver.cpp`
