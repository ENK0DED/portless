# Design

Portless uses the same identity across local browser pages, the documentation
site and terminal output. Reuse the existing components for each surface.

## Identity

Use **29C Rounded +30% in Clover** wherever Portless has a wordmark. The two
S curves and the colored connecting stroke also form the tab icon. All letters
are paths. Keep the gaps around the stroke and the original aspect ratio.

The master vectors live in [brand.ts](packages/portless/src/brand.ts). Run
`bun brand/export.ts` to refresh the [light](apps/docs/public/portless.svg)
and [dark](apps/docs/public/portless-dark.svg) artwork and the
[adaptive icon](apps/docs/src/app/icon.svg). The ICO fallback contains light
artwork at 16, 32, 48 and 64 pixels. Regenerate those sizes if the icon changes.
[Other designs](brand/archive/README.md) stay outside the product builds.

## Theme

Proxy pages select light and dark via `prefers-color-scheme`. Inline vectors
use the same ink and accent as the UI. Keep the existing centered column. A
page leads with the wordmark, the status number or the startup message.

## Color

The proxy defines these CSS properties in `pages.ts`. The docs map Geistdocs
tokens to the same palette in `apps/docs/src/app/globals.css`.

| Token           | Light     | Dark      | Role                                 |
| --------------- | --------- | --------- | ------------------------------------ |
| `--bg`          | `#fcfefb` | `#0b130e` | Page                                 |
| `--fg`          | `#163521` | `#e2fee0` | Wordmark, text and status numeral    |
| `--border`      | `#dce7dc` | `#263b2c` | Dividers and card borders            |
| `--surface`     | `#f2f7f1` | `#111f16` | Terminal blocks and hover fills      |
| `--surface-2`   | `#e9f1e8` | `#1a2e20` | Inline code and counts               |
| `--text-2`      | `#405c49` | `#bdd3c1` | Body text                            |
| `--text-3`      | `#5a6c5e` | `#99b5a0` | Labels and ports                     |
| `--accent`      | `#258137` | `#96ed4d` | Connecting stroke, actions and focus |
| `--accent-text` | `#226f32` | `#96ed4d` | Links and text on tints              |
| `--ok`          | `#146038` | `#8be6ac` | Trusted or active                    |
| `--warn`        | `#894c00` | `#ffc56e` | Exposure and trust warnings          |
| `--danger`      | `#ac2330` | `#ff9394` | Errors and destructive actions       |
| `--idle`        | `#a12e49` | `#ff9db5` | Inactive apps                        |

Keep body text at 4.5:1 contrast or better and large text at 3:1 or better.
Always include a text label for status.

## Typography

The proxy inlines four self-hosted WOFF2 faces in `fonts.ts` and makes no font requests.

- Geist (400 and 500) for UI text, labels, links and buttons.
- Geist Mono (400) for ports, commands and terminal blocks.
- Geist Pixel (400) for status numerals and the startup message.

| Element        | Size                       | Treatment                                                   |
| -------------- | -------------------------- | ----------------------------------------------------------- |
| Status numeral | `clamp(80px, 15vw, 144px)` | Line height 1, tracking -0.04em                             |
| Hero subtitle  | 13px                       | Uppercase, tracking 0.15em, tertiary color                  |
| Body           | 14px                       | Line height 1.7, secondary color, strong text at weight 500 |
| Section label  | 12px                       | Uppercase, tracking 0.1em, weight 500                       |
| Terminal       | 13px                       | Line height 1.7                                             |
| Footer links   | 12px                       | Tertiary color                                              |

## Proxy layout and components

Use `renderShell` for every page to include the inlined styles, adaptive icon and
linked footer. The page has a centered column with 48px vertical and 24px side
padding. Longer pages start near the top. Content begins 56px below the hero
and is at most 480px wide, or 640px with the `wide` class.

- Use `renderWordmarkHero` on the dashboard, certificate page and app picker.
  The wordmark is 43 to 66px tall depending on viewport width.
- Use `renderPage` for errors. Keep the status numeral and subtitle prominent.
  Every page has a 21px high wordmark linked to the repository in its footer.
- Use `appList` and `appRow` for routes. Keep label, status, arrow, port and
  optional copy button together. The row gains a subtle fill and a Clover
  link on hover. Keyboard focus has a visible outline.
- Use `.terminal` for commands, with a non-selectable prompt. Use `.empty`
  for empty states and `.section` for groups with a 32px vertical rhythm.
- Keep transitions short, around 150 to 200ms. Respect `prefers-reduced-motion`
  and keep content visible immediately.

## Terminal UI

`colors.ts` uses the terminal profile’s green for commands, URLs and successful
status. Use `accent.bold` for the primary URL, red for errors, yellow for
warnings and dim for secondary details. Short hints and prose stay neutral.
Honor `NO_COLOR`, `FORCE_COLOR` and TTY detection. Keep tool output plain.
Use sentence case and put commands on their own lines.

## Docs site (`apps/docs`)

The docs use Next.js, Tailwind and Geist. The header, footer and chat use
the same `Wordmark` component. The theme switcher controls which SVG is visible
even when the OS prefers the other theme. Social cards use the dark wordmark on
the forest background. Bump `ogGeneratorVersion` when the artwork changes.
