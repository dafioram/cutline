import test from 'node:test';
import assert from 'node:assert/strict';
import { ClipDecoder } from '../../js/engine/framesource.js';

/** Fake decoder output: frames at the given times, tracking opens and unclosed frames. */
function fakeSink(times) {
  const sink = {
    starts: [],
    open: 0,
    async *samples(from) {
      sink.starts.push(from);
      let i = 0;
      while (i + 1 < times.length && times[i + 1] <= from) i++;
      for (; i < times.length; i++) {
        sink.open++;
        yield { timestamp: times[i], close: () => sink.open-- };
      }
    },
  };
  return sink;
}

const every = (fps, n, round = (x) => x) => Array.from({ length: n }, (_, i) => round(i / fps));

test('matching frame rates use every source frame exactly once', async () => {
  for (const round of [(x) => x, (x) => Math.floor(x * 1e6) / 1e6, (x) => Math.ceil(x * 1e6) / 1e6, (x) => Math.round(x * 1000) / 1000]) {
    const times = every(30, 300, round);
    const sink = fakeSink(times);
    const d = new ClipDecoder(sink);
    // A clip that starts late on the timeline, so times pick up floating-point error.
    for (let i = 0; i < 300; i++) assert.equal(times.indexOf((await d.frameAt(12.7 + i / 30 - 12.7)).timestamp), i);
    assert.equal(sink.starts.length, 1);
    await d.close();
    assert.equal(sink.open, 0);
  }
});

test('repeats frames of slower sources and skips frames of faster ones', async () => {
  const slow = new ClipDecoder(fakeSink(every(15, 30)));
  const fast = new ClipDecoder(fakeSink(every(60, 60)));
  for (let i = 0; i < 20; i++) {
    assert.equal(Math.round((await slow.frameAt(i / 30)).timestamp * 15), Math.floor(i / 2));
    assert.equal(Math.round((await fast.frameAt(i / 30)).timestamp * 60), i * 2);
  }
});

test('holds a frame through a gap, before the first frame and past the end', async () => {
  const sink = fakeSink([0.5, 0.6, 2.5]);
  const d = new ClipDecoder(sink);
  const seen = [];
  for (const t of [0, 0.2, 0.55, 0.6, 1.5, 2.4, 2.5, 4, 5]) seen.push((await d.frameAt(t)).timestamp);
  assert.deepEqual(seen, [0.5, 0.5, 0.5, 0.6, 0.6, 0.6, 2.5, 2.5, 2.5]);
  assert.equal(sink.starts.length, 1);
});

test('going back or jumping far ahead restarts at the new time without leaking frames', async () => {
  const sink = fakeSink(every(30, 3000));
  const d = new ClipDecoder(sink);
  await d.frameAt(1);
  assert.equal(Math.round((await d.frameAt(60)).timestamp), 60);
  assert.equal(Math.round((await d.frameAt(10)).timestamp), 10);
  assert.equal(sink.starts.length, 3);
  assert.ok(sink.open <= 2);
  await d.close();
  assert.equal(sink.open, 0);
});

test('a file without frames is an error, so the caller can fall back', async () => {
  await assert.rejects(new ClipDecoder(fakeSink([])).frameAt(0));
});
