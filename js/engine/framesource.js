// Fast, frame-accurate video reading for export. A clip is decoded front to back with WebCodecs,
// so the browser can use the GPU's video decoder and each source frame is decoded once.
// (Seeking a <video> element for every frame decodes from the previous keyframe each time.)

import { seekTo } from './media.js';

// Timestamps are rounded in files (WebM stores whole milliseconds), so a frame that starts a hair
// after the requested time is the one that's meant.
const TOLERANCE = 0.001;
const JUMP = 3; // seconds; a bigger step forward seeks to a keyframe instead of decoding through

/** Steps through one clip. `sink` needs samples(startSeconds) -> async iterator of {timestamp, close()}. */
export class ClipDecoder {
  constructor(sink) {
    this.sink = sink;
    this.iter = null;
    this.current = null;
    this.next = null;
    this.at = 0;
  }

  async pull() {
    const r = await this.iter.next();
    return r.done ? null : r.value;
  }

  async start(t) {
    await this.close();
    this.iter = this.sink.samples(t);
    this.current = await this.pull();
    if (!this.current) throw new Error('No video frames could be read.');
    this.next = await this.pull();
  }

  /** The frame on screen at source time t. It stays valid until the next call. */
  async frameAt(t) {
    const want = Math.max(0, t) + TOLERANCE;
    if (!this.iter || want < this.at || want > this.at + JUMP) await this.start(want);
    this.at = want;
    while (this.next && this.next.timestamp <= want) {
      this.current.close();
      this.current = this.next;
      this.next = null;
      this.next = await this.pull();
    }
    return this.current;
  }

  async close() {
    const { iter, current, next } = this;
    this.iter = this.current = this.next = null;
    current?.close();
    next?.close();
    await iter?.return();
  }
}

/**
 * The colour space a <video> element shows this file in. Many files don't say how their colours are
 * stored, and the browser's guess for a <video> depends on codec and size; decoding with the same
 * answer keeps exported colours identical to the preview. Null if it can't be found out.
 */
async function previewColorSpace(url) {
  const el = document.createElement('video');
  el.muted = true;
  el.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      el.onloadeddata = resolve;
      el.onerror = () => reject(new Error('media error'));
      el.src = url;
    });
    await seekTo(el, Math.min(0.1, el.duration / 2)); // without a real seek there may be no frame to read yet
    const frame = new VideoFrame(el, { timestamp: 0 });
    const cs = frame.colorSpace.toJSON();
    frame.close();
    // Chrome reports nulls for untagged VP9 and AV1, and draws them with the BT.601 matrix.
    return { primaries: cs.primaries ?? 'bt709', transfer: cs.transfer ?? 'bt709', matrix: cs.matrix ?? 'smpte170m', fullRange: cs.fullRange ?? false };
  } catch {
    return null;
  } finally {
    el.removeAttribute('src');
    el.load();
  }
}

/** Opens media files for decoding; each file's index is parsed once however many clips use it. */
export class DecoderPool {
  constructor(media) {
    this.media = media;
    this.tracks = new Map(); // media id -> Promise<{input, track, sinkClass}>
  }

  track(mediaId) {
    if (!this.tracks.has(mediaId)) this.tracks.set(mediaId, this.openTrack(mediaId));
    return this.tracks.get(mediaId);
  }

  async openTrack(mediaId) {
    if (typeof VideoDecoder === 'undefined') throw new Error('This browser has no WebCodecs video decoder.');
    const file = this.media.file(mediaId);
    if (!file) throw new Error('The media file is missing.');
    const { Input, BlobSource, ALL_FORMATS, VideoSampleSink } = await import('../../vendor/mediabunny.min.mjs');
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new Error('No video track found.');
      if (!(await track.canDecode())) throw new Error(`The ${await track.getCodec()} video can't be decoded directly.`);
      const colorSpace = await previewColorSpace(this.media.url(mediaId));
      if (colorSpace) {
        const config = await track.getDecoderConfig();
        track.getDecoderConfig = async () => ({ ...config, colorSpace });
      }
      return { input, track, VideoSampleSink };
    } catch (e) {
      input.dispose();
      throw e;
    }
  }

  async open(mediaId) {
    const { track, VideoSampleSink } = await this.track(mediaId);
    return new ClipDecoder(new VideoSampleSink(track));
  }

  dispose() {
    for (const p of this.tracks.values()) p.then(({ input }) => input.dispose()).catch(() => {});
    this.tracks.clear();
  }
}
