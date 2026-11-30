// Maps a request URL to the file the reel compositor's local server may serve, or null to refuse it.
import { resolve, sep } from 'node:path';

/**
 * `/plates/<path>` is served from `plates`; anything else from `here` (`/` is `compose.html`).
 * The resolved file must lie inside its root: a path that climbs out with `..` (plain or
 * percent-encoded), contains a NUL byte, or is not valid percent-encoding returns null.
 */
export function resolveServedPath(requestUrl, { here, plates }) {
  let path;
  try {
    path = decodeURIComponent(String(requestUrl ?? '').split('?')[0]);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || path.includes('\0')) return null;
  const inPlates = path.startsWith('/plates/');
  const root = resolve(inPlates ? plates : here);
  const sub = inPlates ? path.slice('/plates/'.length) : (path === '/' ? 'compose.html' : path.slice(1));
  const file = resolve(root, sub);
  return file.startsWith(root + sep) ? file : null;
}
