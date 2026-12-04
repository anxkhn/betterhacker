const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

// Static same-origin URLs so Chromium serves both icons from cache instead of
// re-decoding data:image/svg+xml URIs on every client-side route transition.
export const ACTIVE_FAVICON_HREF = `${BASE_PATH}/icon-active.svg`;
export const INACTIVE_FAVICON_HREF = `${BASE_PATH}/icon-inactive.svg`;
export const MANIFEST_HREF = `${BASE_PATH}/manifest.webmanifest`;
