# Portless design archive

The [five alternate finalists](finalists/) include light and dark wordmarks and icons. The production design is 29C Rounded +30% in Clover. Only the production artwork belongs in product builds.

From the repository root, run `bun brand/archive/generate.mjs` to recreate the six offline galleries and 536 SVG exports next to these sources. No fonts, dependencies or network access are required. Open the HTML files directly in a browser.

| Gallery                   | Contents                                              |
| ------------------------- | ----------------------------------------------------- |
| `concepts/index.html`     | All 30 original concepts                              |
| `variants/index.html`     | Lettering and color studies for 01, 10, 26, 28 and 29 |
| `variants/crossover.html` | Crossover curves and cutouts                          |
| `variants/weights.html`   | Rounded stroke weights and type comparisons           |
| `variants/colorways.html` | 20 additional palettes                                |
| `variants/favorites.html` | The final six combinations                            |

The galleries export into `concepts/svg`, `variants/svg`, `variants/weights` and `variants/colorways`. The two lettering studies have separate curve definitions so the early concepts remain reproducible.
