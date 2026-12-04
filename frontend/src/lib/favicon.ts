// Selected (active) tab: pressed in (no drop shadow), matching .logoIcon:hover / :active.
const ACTIVE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<style>.box{fill:#ff6600;stroke:#141414;stroke-width:4}@media(prefers-color-scheme:dark){.box{stroke:#ededed}}</style>' +
  '<g transform="translate(8 8)">' +
  '<rect class="box" x="2" y="2" width="52" height="52"/>' +
  '<path d="M13 12h9.5L28 24.5 33.5 12H43L32 32.5V44h-8V32.5L13 12Z" fill="#050505"/>' +
  '</g>' +
  '</svg>';

// Unselected (inactive) tab: popped out with hard drop shadow, matching .logoIcon at rest.
const INACTIVE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<style>.ink{fill:#141414}.box{fill:#ff6600;stroke:#141414;stroke-width:4}@media(prefers-color-scheme:dark){.ink{fill:#ededed}.box{stroke:#ededed}}</style>' +
  '<rect class="ink" x="8" y="8" width="56" height="56"/>' +
  '<rect class="box" x="2" y="2" width="52" height="52"/>' +
  '<path d="M13 12h9.5L28 24.5 33.5 12H43L32 32.5V44h-8V32.5L13 12Z" fill="#050505"/>' +
  '</svg>';

export const ACTIVE_FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(ACTIVE_SVG)}`;
export const INACTIVE_FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(INACTIVE_SVG)}`;
