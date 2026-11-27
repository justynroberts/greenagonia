# Design: Greenagonia mobile

- **Direction:** custom, "Trail register". A phone-first shop on a spruce-black ground where the
  checkout is drawn as a route. The previous project (stinct) used Ledger on paper, and the desktop
  storefront in `site/` uses a serif-led dark forest theme with cards, so this differs from both.
- **Typeface:** Archivo only (Google Fonts, variable width and weight axes). Three voices from one
  family: wide and heavy for names and titles, normal for reading, condensed capitals for labels,
  split times and severities. Three sizes: 13, 16 and 28px.
- **Colour:** ground `#0b100d`, a 3% lift `#121914`, bone ink in three steps. One accent, lichen
  `#d6f04f`: the primary action, reached waypoints and sent alerts. Failure is the only other
  colour, `#ff7468`. Product art supplies the rest.
- **Grid:** 8px rhythm, 16px page margin, 48px minimum touch target, a single left-aligned 480px
  column. Sections are separated by hairlines; no cards, no shadows, 2px radius.
- **Recognisable idea:** the five checkout stages are waypoints on a vertical route with live split
  times. Where a stage fails the marker turns to a red diamond and the line beyond it breaks into
  dashes. The ops console repeats the idea as a timetable: each alert in the cascade is a row with
  its `+NNs` offset that lights when PagerDuty accepts it.
- **Motion:** colour changes on state only, 150ms ease-out. Nothing loops. Reduced motion honoured.
- **House identity:** the info button at the end of the header opens the FintonLabs credit.

## References

Screenshots at 390px are kept locally in `design/moodboard/` (not committed: third-party sites).

| Site | What was taken from it |
|---|---|
| satisfyrunning.com | one grotesk plus a small capital caption line; full-bleed image, no chrome |
| teenage.engineering/store | product name and price set plainly under the image, no badge clutter |
| nordarun.com | wordmark left, one word right; full-width stacked buttons at the thumb |
| districtvision.com | a thin utility strip, large quiet areas, a single small accent dot |
| snowpeak.com | dark ground letting product colour carry the page |
| komoot.com | route and waypoint language for outdoor products |

Common to all: one family, edge-to-edge imagery, actions at the bottom of the screen. Not copied:
their photography-led heroes, carousels and consent overlays.

## Graphics carried over from `site/`

The mountain range (hero) and the "Our story" illustration are the desktop storefront's own SVGs,
inlined unchanged apart from the story panel's rounded corners. They keep their original greens and
amber sun, so illustration is the one place colour goes beyond the single accent. Product art and
the tree mark were already shared.
