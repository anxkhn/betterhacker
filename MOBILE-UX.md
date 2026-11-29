# Mobile feed decisions

The feed's primary task is scanning headlines. The desktop layout spends two
columns on rank and a vertically stacked vote count. On a phone, those columns
leave too little room for the title. Mouse-only previews also hide a core feature
from touch users.

## Proposed mobile behavior

- Keep headlines left aligned, readable, and complete.
- Put the screenshot on the right. It is secondary to the headline, and some
  websites cannot be captured. Missing images should not shift headline alignment.
- Move points and comments into a horizontal metadata row. A point count is
  informational; it must not imply an in-app vote was submitted.
- Give screenshot thumbnails an explicit tap action that opens a larger preview
  in the feed. Keep opening the article as a separate link.
- Use a native dialog for dismissal, focus containment, and Escape handling.
- Retain the existing desktop layout and mouse hover preview.

The viewer uses outside-tap and Escape dismissal. Tapping the image switches
between fit width and the original 1280-pixel capture, with scrollable detail.
Closing resets zoom. Preview frames use sharp corners and the feed's dark colors.
Pointer-triggered entry lasts
180 milliseconds; keyboard entry and reduced-motion mode skip the animation.

## Evidence

[NN/g, List Thumbnails on Mobile](https://www.nngroup.com/articles/mobile-list-thumbnail/)
recommends right-side images when they are secondary to text or are not available
for every item. It cautions against thumbnails that consume space without being
recognizable. For webpage captures, the larger tap-to-preview view provides the
detail that cannot be read in a small thumbnail.

[NN/g, Mobile User Experience](https://www.nngroup.com/articles/mobile-ux/)
recommends prioritizing content on small screens and reducing the interaction cost
of mobile tasks. It also describes the discoverability cost of hidden gestures.
An explicit thumbnail button makes preview access visible.

[WCAG 2.2 target size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
sets a 24 CSS pixel minimum or adequate spacing and encourages larger targets.
The preview target is 88 by 66 CSS pixels. The image itself supports zoom;
keyboard users can dismiss the native dialog with Escape.

[Reddit's mobile compact-view announcement](https://www.reddit.com/r/announcements/comments/4nc81l/new_look_on_reddit_mobile_web_compact_view/)
provides a comparable dense-feed pattern. Community feedback there values
consistent row rhythm and scannability. That feedback is anecdotal, not a
usability study of BetterHacker.

These are research-backed design choices, not results from testing BetterHacker
with users. Browser touch emulation can verify layout and dialog interactions;
real-device testing is still needed for touch feel and mobile browser behavior.
