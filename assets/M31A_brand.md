# M31A logo — usage spec

Master artwork: `M31A.svg` / `M31A_icon.svg` (tight-cropped
`viewBox="-10 121 470 294"`, ~10% padding; all variants share the identical
paths — generate from the master, never redraw).

## Color (frozen)

| Variant               | Fill                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------- |
| On dark / transparent | Gradient `#FF6458 → #ED174C (55%) → #A20F38`, axis = artwork diagonal (30,161)→(421,375) |
| On light              | Gradient `#ED174C → #C4103C (55%) → #8E0E2E`, same axis                                  |
| Monochrome            | `currentColor` (`M31A_logo_mono.svg`)                                                    |
| Favicon tile          | `#FFFFFF` on `#14161A`, stroke-fattened (`stroke-width="12"` on M)                       |

## Size rules

- Detailed mark: minimum 32 px digital / 12 mm print.
- Below 32 px: small-size treatment — solid crimson (`#ED174C` on dark,
  `#C4103C` on light) with stroke-fattened detail (`stroke-width="12"` on M).
  The React `M31aLogo` applies this automatically when `size < 32`.
- Clear space: at least 10% of the mark's width on every side.

## Don'ts

- Don't recolor outside this spec, outline the mark, rotate it, or add effects.
- Don't redraw or re-typeset the mark — always copy the master path.
