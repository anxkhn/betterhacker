# BetterHacker design

BetterHacker is a dense news reader. Its visual identity comes from the existing
black feed, orange square Y mark, condensed headlines, and monospace metadata.

## Shape audit

The header mark, login link, search fields, story rows, footer search, and retry
control all use sharp rectangular edges. The rounded screenshot previews,
thumbnails, dialog, and toolbar buttons were later additions and conflict with
that identity. Keep sharp corners throughout the product's containers and
controls. Icon geometry, such as the triangular score marker, is not a container
shape and does not need changing.

## Preview hierarchy

The feed title opens the article. The thumbnail opens its screenshot. Inside the
viewer, the image is the content. A duplicate article link, screenshot title,
zoom toolbar, and close icon compete with that content and repeat actions already
available in the feed.

Keep the viewer image-first. Tapping or keyboard activation toggles image zoom.
Outside tap and Escape dismiss it. A short instruction explains those actions.
Panning a zoomed image must not trigger zoom or dismissal, and closing returns
focus to the thumbnail. Preserve the native dialog's focus containment.

## Motion

No story entrance or hover enlargement. Preview entry may use the existing
180-millisecond opacity and transform transition. Keyboard activation and reduced
motion skip it. Closing is instant. Zoom changes should not animate image width
or cause a delayed response.

## Mobile

Headlines stay complete and left aligned. Points and comments share a horizontal
line. Real screenshot thumbnails sit on the right when available; uncaptured
stories use the full width. Desktop retains its existing dense layout and hover
preview.
