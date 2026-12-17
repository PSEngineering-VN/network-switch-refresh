# Arctic Theme — design spec v1

First real definition of the "Arctic" theme referenced for lab web apps.
Currently `ps-tools-frontend/frontend/css/style.css` only has placeholder
brand vars — this spec is meant to replace those too, once approved, so the
landing page and every tool share one look.

## Concept

Cold/frost palette: deep slate-blue backgrounds, icy cyan accent, high
contrast text. Reads as technical/ops tooling, not marketing.

## Palette (CSS custom properties)

```css
:root {
  --arctic-bg:        #0b1622;  /* page background, near-black blue */
  --arctic-surface:   #121f30;  /* card/panel background */
  --arctic-surface-2: #1a2c42;  /* raised/hover surface */
  --arctic-border:    #26405c;
  --arctic-primary:   #3fa9f5;  /* icy blue accent, primary actions */
  --arctic-primary-hover: #63bdfb;
  --arctic-accent:    #7ee8d8;  /* frost teal, secondary accent */
  --arctic-text:      #e8eef5;
  --arctic-muted:     #8fa3b8;
  --arctic-success:   #4ade80;
  --arctic-warning:   #fbbf24;
  --arctic-danger:    #f87171;
}
```

Light-mode variant (optional, same roles, inverted luminance) can follow
later — v1 ships dark-only, matching the "lab tool" feel.

## Type

- UI font: system stack — `-apple-system, "Segoe UI", Roboto, sans-serif`
  (keep consistent with existing `ps-tools-frontend` body font).
- Monospace for config/CLI text blocks: `"SF Mono", "JetBrains Mono",
  Consolas, monospace`.

## Components (shared across lab apps)

- **Header bar**: `--arctic-surface` background, brand mark in
  `--arctic-primary`, bottom border `--arctic-border`.
- **Card**: `--arctic-surface` bg, 1px `--arctic-border`, 8px radius, subtle
  shadow only on hover (`translateY(-2px)` like the existing landing page).
- **Status pill**: same pattern as current `.status-soon` / `.status-live`,
  recolored — soon: warning tones, live: success tones, both on
  `--arctic-surface-2`.
- **Buttons**: primary = `--arctic-primary` bg / dark text; secondary =
  transparent with `--arctic-border` outline.
- **Data table / grid** (for the port-mapping view): zebra rows using
  `--arctic-surface` / `--arctic-surface-2`, header row pinned, monospace for
  interface names.

## Rollout

1. Build this project's UI against these vars first.
2. Once approved, swap `ps-tools-frontend/frontend/css/style.css`'s
   placeholder vars for these so the landing page matches.
3. Any future lab app reuses this same CSS variable set as its starting
   point.
