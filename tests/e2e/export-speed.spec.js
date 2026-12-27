import { test, expect } from '@playwright/test';
import { openApp, importFiles, waitForMedia, dragToTimeline, videoClips, expectNoErrors } from './helpers.js';

/** Two clips with a cross-fade and overlays: the cases where two decoders run at once. */
async function buildMovie(page) {
  await importFiles(page, ['clip-a.webm', 'clip-b.mp4']);
  await waitForMedia(page, 2);
  await dragToTimeline(page, 0, 'video', 0);
  await dragToTimeline(page, 1, 'video', (await videoClips(page))[0].duration + 0.05);
  await page.evaluate(() => {
    const { store } = window.cutline;
    store.commit('test', (p) => {
      p.clips.filter((c) => c.track === 'video').sort((a, b) => a.start - b.start)[1].transition = { type: 'crossfade', duration: 1 };
    });
  });
  await page.getByRole('tab', { name: 'Overlays' }).click();
  await page.locator('.tile', { hasText: 'Blur / pixelate box' }).click();
}

test('decoded frames match the frames a video element shows', async ({ page }) => {
  const errors = await openApp(page);
  await buildMovie(page);
  const r = await page.evaluate(async () => {
    const { store, media } = window.cutline;
    const { FrameRenderer } = await import('./js/engine/framerender.js');
    const W = 320;
    const H = 180;
    const fast = new FrameRenderer(media, store.project, W, H, { readback: true });
    const slow = new FrameRenderer(media, store.project, W, H, { readback: true, decode: false });
    const px = (x) => x.ctx.getImageData(0, 0, W, H).data;
    let worst = 0;
    let frames = 0;
    // Mid-frame times, so rounding at frame edges can't make the two disagree.
    for (let t = 0.012; t < store.duration(); t += 0.1) {
      await fast.render(t);
      await slow.render(t);
      const a = px(fast);
      const b = px(slow);
      let sum = 0;
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
      worst = Math.max(worst, sum / a.length);
      frames++;
    }
    const seeking = fast.seeking.size;
    fast.dispose();
    slow.dispose();
    return { worst, frames, seeking };
  });
  expect(r.seeking).toBe(0);
  expect(r.frames).toBeGreaterThan(20);
  expect(r.worst).toBeLessThan(1);
  await expectNoErrors(errors);
});

test('an export finishes by seeking when decoding stops working partway', async ({ page }) => {
  const errors = await openApp(page);
  await buildMovie(page);
  const r = await page.evaluate(async () => {
    const { store, media } = window.cutline;
    const { ClipDecoder } = await import('./js/engine/framesource.js');
    const { exportMovie } = await import('./js/engine/exporter.js');
    const original = ClipDecoder.prototype.frameAt;
    let calls = 0;
    ClipDecoder.prototype.frameAt = function (t) {
      if (++calls > 20) return Promise.reject(new Error('decoder lost'));
      return original.call(this, t);
    };
    let last = null;
    const project = structuredClone(store.project);
    project.export.mode = 'single';
    const out = await exportMovie({ project, media, onProgress: (p) => (last = p) });
    return { size: out.blob.size, done: last.done, total: last.total };
  });
  expect(r.done).toBe(r.total);
  expect(r.size).toBeGreaterThan(10_000);
  await expectNoErrors(errors);
});
