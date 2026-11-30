// The reel compositor serves its own folder and the plates folder to a local headless browser.
// These tests pin which request paths map to a file and which are refused.
import { describe, it, expect } from 'vitest';
import { join, resolve, sep } from 'node:path';
import { resolveServedPath } from '../tools/reel/servePath.mjs';

const here = resolve('/srv/tool');
const plates = resolve('/srv/plates');
const at = (url) => resolveServedPath(url, { here, plates });

describe('reel compositor file server paths', () => {
  it('serves the compositor page and files beside it', () => {
    expect(at('/')).toBe(join(here, 'compose.html'));
    expect(at('/compose.html?cut=x')).toBe(join(here, 'compose.html'));
    expect(at('/timeline.mjs')).toBe(join(here, 'timeline.mjs'));
  });
  it('serves plates from the plates folder', () => {
    expect(at('/plates/hook/a/00001.jpg')).toBe(join(plates, 'hook', 'a', '00001.jpg'));
    expect(at('/plates/shot%20one/00001.jpg')).toBe(join(plates, 'shot one', '00001.jpg'));
  });
  it('refuses paths that climb out of either folder', () => {
    expect(at('/plates/../../etc/passwd')).toBeNull();
    expect(at('/plates/%2e%2e/%2e%2e/etc/passwd')).toBeNull();
    expect(at('/../secret.txt')).toBeNull();
    expect(at('/%2e%2e/%2e%2e/etc/passwd')).toBeNull();
    expect(at('/plates/..')).toBeNull();
  });
  it('refuses a sibling folder that only shares the root as a prefix', () => {
    expect(resolveServedPath('/plates/../plates-private/x.jpg', { here, plates })).toBeNull();
  });
  it('refuses NUL bytes and malformed escapes instead of throwing', () => {
    expect(at('/plates/a%00.jpg')).toBeNull();
    expect(at('/plates/%E0%A4%A')).toBeNull();
    expect(at(undefined)).toBeNull();
  });
  it('never returns a path outside its root', () => {
    for (const url of ['/a/../b.js', '/plates/a/../b.jpg']) {
      const file = at(url);
      expect(file === null || file.startsWith(here + sep) || file.startsWith(plates + sep)).toBe(true);
    }
  });
});
