// Frame-accurate rendering for export, GIFs and stills. Unlike the preview, every frame waits
// for the exact source frame. Clips are decoded in order with WebCodecs (fast); a clip that can't
// be read that way falls back to seeking a <video> element for every frame (slow).

import { planFrame } from '../core/render-plan.js';
import { drawFrame } from './compositor.js';
import { DecoderPool } from './framesource.js';
import { seekTo } from './media.js';

export class FrameRenderer {
  constructor(media, project, width, height, { parts = null, overlays = true, readback = false, decode = true } = {}) {
    this.media = media;
    this.project = project;
    this.W = width;
    this.H = height;
    this.parts = parts;
    this.overlays = overlays;
    this.canvas = new OffscreenCanvas(width, height);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: readback });
    this.pool = decode ? new DecoderPool(media) : null;
    this.decoders = new Map(); // clip id -> Promise<ClipDecoder>
    this.seeking = new Set(); // clip ids that fell back to a video element
    this.elements = new Map(); // clip id -> video element
  }

  videoFor(clip) {
    let el = this.elements.get(clip.id);
    if (!el) {
      el = document.createElement('video');
      el.muted = true;
      el.preload = 'auto';
      el.playsInline = true;
      el.src = this.media.url(clip.mediaId);
      this.elements.set(clip.id, el);
    }
    return el;
  }

  async ready(el) {
    if (el.readyState >= 1) return;
    await new Promise((resolve, reject) => {
      el.addEventListener('loadedmetadata', resolve, { once: true });
      el.addEventListener('error', () => reject(new Error('A video in the movie could not be read.')), { once: true });
    });
  }

  /** The clip's picture at a source time: {el or draw, w, h}. */
  async videoFrame(clip, t) {
    // A decoder can be lost mid-export (a GPU reset, say), so try a fresh one before falling back.
    for (let attempt = 0; this.pool && attempt < 2 && !this.seeking.has(clip.id); attempt++) {
      try {
        if (!this.decoders.has(clip.id)) this.decoders.set(clip.id, this.pool.open(clip.mediaId));
        const sample = await (await this.decoders.get(clip.id)).frameAt(t);
        return { draw: (ctx, x, y, w, h) => sample.draw(ctx, x, y, w, h), w: sample.displayWidth, h: sample.displayHeight };
      } catch (e) {
        this.closeDecoder(clip.id);
        if (attempt === 1) {
          console.warn(`Reading “${clip.name}” the slow way (seeking every frame): ${e.message || e}`);
          this.seeking.add(clip.id);
        }
      }
    }
    const el = this.videoFor(clip);
    await this.ready(el);
    await seekTo(el, Math.min(t, Math.max(0, el.duration - 0.001)));
    return { el, w: el.videoWidth, h: el.videoHeight };
  }

  closeDecoder(id) {
    const d = this.decoders.get(id);
    this.decoders.delete(id);
    d?.then((x) => x.close()).catch(() => {});
  }

  closeElement(id) {
    const el = this.elements.get(id);
    this.elements.delete(id);
    if (!el) return;
    el.removeAttribute('src');
    el.load();
  }

  /** Close clips that aren't on screen any more; hardware decoders are a limited resource. */
  release(keep) {
    for (const id of [...this.decoders.keys()]) if (!keep.has(id)) this.closeDecoder(id);
    for (const id of [...this.elements.keys()]) if (!keep.has(id)) this.closeElement(id);
  }

  /** Draw time t. `part` (when splitting) feeds the part indicator and per-part clock. */
  async render(t, { part = null, ctx = this.ctx, W = this.W, H = this.H } = {}) {
    const plan = planFrame(this.project, t);
    if (!this.overlays) plan.overlays = [];
    this.release(new Set(plan.layers.map((l) => l.clip.id)));
    const sources = await Promise.all(
      plan.layers.map(async (layer) => {
        if (layer.kind === 'video') return this.videoFrame(layer.clip, layer.sourceTime);
        if (layer.kind === 'image') {
          const bmp = await this.media.bitmap(layer.mediaId);
          return bmp ? { el: bmp, w: bmp.width, h: bmp.height } : null;
        }
        return null;
      }),
    );
    const images = new Map();
    for (const o of plan.overlays) {
      if (o.clip.kind === 'image' && o.clip.mediaId && !images.has(o.clip.mediaId)) {
        images.set(o.clip.mediaId, await this.media.bitmap(o.clip.mediaId));
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (ctx.canvas.width !== W || ctx.canvas.height !== H) ctx.setTransform(ctx.canvas.width / W, 0, 0, ctx.canvas.height / H, 0, 0);
    drawFrame(ctx, {
      project: this.project,
      plan,
      W,
      H,
      source: (_l, i) => sources[i],
      imageFor: (id) => images.get(id) || null,
      parts: this.parts,
      part,
      preview: false,
    });
    return ctx.canvas;
  }

  dispose() {
    this.release(new Set());
    this.pool?.dispose();
  }
}

/** Render one still at the output size (PNG blob). */
export async function renderStill(media, project, t, width, height, { overlays = true } = {}) {
  const r = new FrameRenderer(media, project, width, height, { overlays });
  try {
    const canvas = await r.render(t);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    r.dispose();
  }
}
