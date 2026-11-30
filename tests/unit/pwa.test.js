import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL('manifest.webmanifest', root), 'utf8'));

test('app identity follows the deployment directory, without colliding at the origin root', () => {
  const identities = ['/cutline/', '/another-editor/'].map((directory) => {
    const manifestURL = `https://example.github.io${directory}manifest.webmanifest`;
    const start = new URL(manifest.start_url, manifestURL);
    // Per the manifest spec, explicit IDs use the start URL's ORIGIN as base.
    const id = manifest.id ? new URL(manifest.id, start.origin) : start;
    assert.equal(id.href, `https://example.github.io${directory}`);
    assert.equal(new URL(manifest.scope, manifestURL).href, start.href);
    return id.href;
  });
  assert.notEqual(...identities);
});

test('manifest has the desktop install fields and correctly sized raster icons', () => {
  assert.ok(manifest.name || manifest.short_name);
  assert.equal(manifest.display, 'standalone');
  assert.notEqual(manifest.prefer_related_applications, true);
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i) => i.sizes === `${size}x${size}` && (i.purpose || 'any').split(' ').includes('any'));
    assert.ok(icon, `Missing ${size}px general-purpose icon`);
    const png = fs.readFileSync(new URL(icon.src, root));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
