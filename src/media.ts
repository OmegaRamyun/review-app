// Media work on the dropped File, entirely in the browser (Mediabunny +
// WebCodecs). BlobSource reads only the byte ranges it needs, so multi-GB OBS
// recordings never load whole into memory.
import {
  ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, Input, Mp4OutputFormat, OggOutputFormat, Output, Quality,
  WavOutputFormat, WebMOutputFormat, canEncodeAudio, canEncodeVideo, type VideoSample,
} from "mediabunny";
import { webJob, webSize, AUDIO_KBPS, FPS, MAX_RETRIES, PAGE_CLIP_MAX, layout, outlineColor, pageJob, retryKbps, type ClipJob } from "./clip";

export interface TrackMeta { n: number; name: string | null; codec: string | null; ch: number; lang: string }
export interface Probe { duration: number; width: number; height: number; tracks: TrackMeta[] }

/** Lets the caller cancel whatever conversion is running. */
export interface Cancel { conv: Conversion | null; cancelled: boolean }

export const openInput = (file: Blob) => new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });

const why = (c: Conversion) => c.discardedTracks.map((d) => d.reason).join(", ");

export async function probe(file: Blob): Promise<Probe> {
  const input = openInput(file);
  try {
    const [duration, video, audio] = await Promise.all([input.computeDuration(), input.getPrimaryVideoTrack(), input.getAudioTracks()]);
    const tracks: TrackMeta[] = [];
    for (const [i, t] of audio.entries()) {
      tracks.push({
        n: i + 1,
        name: await t.getName().catch(() => null),
        codec: await t.getCodec().catch(() => null),
        ch: await t.getNumberOfChannels().catch(() => 0),
        lang: await t.getLanguageCode().catch(() => "und"),
      });
    }
    return {
      duration,
      width: video ? await video.getDisplayWidth() : 0,
      height: video ? await video.getDisplayHeight() : 0,
      tracks,
    };
  } finally {
    input.dispose();
  }
}

async function runConv(conv: Conversion, cancel: Cancel | undefined, onProgress?: (p: number) => void) {
  if (!conv.isValid) throw new Error(why(conv) || "no usable track");
  if (cancel) {
    if (cancel.cancelled) throw new Error("Cancelled");
    cancel.conv = conv;
  }
  if (onProgress) conv.onProgress = (p) => onProgress(p);
  try {
    await conv.execute();
  } catch (e) {
    if (cancel?.cancelled) throw new Error("Cancelled");
    throw e;
  } finally {
    if (cancel) cancel.conv = null;
  }
}

/**
 * One audio track (1-based) as speech audio. "wav" = 16 kHz mono s16 (local
 * Whisper); "ogg" = Opus mono 24 kb/s (~11 MB per hour, for cloud upload).
 */
export async function extractAudio(
  file: Blob, track: number, fmt: "wav" | "ogg", trim: { start: number; end: number } | null,
  onProgress?: (p: number) => void, cancel?: Cancel,
): Promise<Uint8Array> {
  const rates = fmt === "wav" ? [16000] : [16000, 48000];
  let last: unknown;
  for (const sampleRate of rates) {
    const input = openInput(file);
    try {
      const output = new Output({ format: fmt === "wav" ? new WavOutputFormat() : new OggOutputFormat(), target: new BufferTarget() });
      const conv = await Conversion.init({
        input, output, video: { discard: true }, showWarnings: false,
        ...(trim ? { trim } : {}),
        audio: (t) => t.number === track
          ? fmt === "wav"
            ? { codec: "pcm-s16" as const, numberOfChannels: 1, sampleRate: 16000 }
            : { codec: "opus" as const, numberOfChannels: 1, sampleRate, bitrate: 24000, forceTranscode: true }
          : { discard: true },
      });
      await runConv(conv, cancel, onProgress);
      const buf = (output.target as BufferTarget).buffer;
      if (!buf) throw new Error("audio extraction produced no data");
      return new Uint8Array(buf);
    } catch (e) {
      if (cancel?.cancelled) throw new Error("Cancelled");
      last = e;
    } finally {
      input.dispose();
    }
  }
  throw last instanceof Error ? new Error("Couldn't extract the audio: " + last.message) : new Error("Couldn't extract the audio.");
}

/** Lossless (keyframe-expanded) or frame-accurate MP4 cut keeping only `keep` audio tracks (null = all). */
export async function cutClip(
  file: Blob, range: { start: number; end: number }, keep: number[] | null, lossless: boolean,
  onProgress?: (p: number) => void,
): Promise<ArrayBuffer> {
  const input = openInput(file);
  try {
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
    const conv = await Conversion.init({
      input, output, trim: range, showWarnings: false,
      audio: (t) => (!keep || keep.includes(t.number)) ? {} : { discard: true },
      copy: lossless ? { boundaryPolicy: "expand" } : false,
    });
    await runConv(conv, undefined, onProgress);
    const buf = (output.target as BufferTarget).buffer;
    if (!buf) throw new Error("the clip came out empty");
    return buf;
  } finally {
    input.dispose();
  }
}

/** Whole-file MKV → MP4 remux for playback (copy, no re-encode). Holds the result in memory. */
export async function remuxToMp4(file: Blob, onProgress: (p: number) => void, cancel: Cancel): Promise<Blob> {
  const input = openInput(file);
  try {
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const conv = await Conversion.init({ input, output, copy: { boundaryPolicy: "expand" }, showWarnings: false });
    await runConv(conv, cancel, onProgress);
    return new Blob([(output.target as BufferTarget).buffer!], { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}

export const SHOT_QUALITY = 0.85;

function toJpeg(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type: "image/jpeg", quality: SHOT_QUALITY });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob returned null"))), "image/jpeg", SHOT_QUALITY));
}

/** The frame on screen as a JPEG (falls back to decoding it with Mediabunny when the <video> can't be drawn). */
export async function grabFrame(video: HTMLVideoElement, file: Blob, targetTime?: number): Promise<{ blob: Blob; time: number }> {
  const time = targetTime ?? video.currentTime;
  if (
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    video.videoWidth > 0 &&
    (targetTime == null || Math.abs(video.currentTime - targetTime) <= 0.5)
  ) {
    try {
      const c = document.createElement("canvas");
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext("2d")!.drawImage(video, 0, 0);
      return { blob: await toJpeg(c), time: video.currentTime };
    } catch { /* fall through */ }
  }
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("this recording has no video track");
    const w = await new CanvasSink(track, { poolSize: 0 }).getCanvas(time);
    if (!w) throw new Error(`no video frame at ${time.toFixed(2)} s`);
    return { blob: await toJpeg(w.canvas), time: w.timestamp };
  } finally {
    input.dispose();
  }
}

/** Average colour of five frames across the range (Socials "Gradient" background). */
export async function sampleColors(file: Blob, start: number, end: number): Promise<[number, number, number][]> {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const sink = new CanvasSink(track, { width: 32, height: 32, fit: "fill", poolSize: 1 });
    const out: [number, number, number][] = [];
    for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const w = await sink.getCanvas(start + f * (end - start));
      if (!w) continue;
      const ctx = (w.canvas as HTMLCanvasElement | OffscreenCanvas).getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!ctx) continue;
      const px = ctx.getImageData(0, 0, 32, 32).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
      const n = px.length / 4;
      out.push([r / n, g / n, b / n]);
    }
    return out;
  } catch {
    return [];
  } finally {
    input.dispose();
  }
}

export interface ClipResult { bytes: ArrayBuffer; attempts: number; kbps: number; codecLabel: string }

/**
 * One Compression Protocol output (Discord / 4chan / Socials shape) over the
 * range: frames composited on a canvas (Fit / Fill / Gradient), one AAC 128k
 * game-audio track (Opus in WebM, or none), capped outputs retried at a lower bitrate.
 */
export async function encodeClip(
  file: Blob, job: ClipJob, range: { start: number; end: number }, src: { width: number; height: number },
  audioTrack: number | null, gradient: [string, string], onProgress?: (p: number, attempt: number) => void,
): Promise<ClipResult> {
  const { width: tw, height: th } = job;
  const codecLabel = job.codec === "vp9" ? "VP9" : "H.264";
  if (!(await canEncodeVideo(job.codec, { width: tw, height: th, bitrate: job.kbps * 1000, frameRate: FPS })))
    throw new Error(`This browser can't encode ${codecLabel} video at ${tw}×${th}. Try Chrome or Edge on Windows/macOS, or use "Original (lossless)".`);
  const wantAudio = job.audio && audioTrack !== null;
  const audioCodec = job.ext === "webm" ? "opus" : "aac";
  if (wantAudio && !(await canEncodeAudio(audioCodec, { numberOfChannels: 2, sampleRate: 48000, bitrate: (job.audioKbps ?? AUDIO_KBPS) * 1000 })))
    throw new Error("This browser can't encode the sound. Try Chrome or Edge on Windows/macOS.");

  const canvas = new OffscreenCanvas(tw, th);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2D context unavailable");
  const { src: s, dst: d, bars } = layout(job.mode, src.width, src.height, tw, th);
  let background: OffscreenCanvas | null = null;
  if (bars && job.mode === "gradient") {
    background = new OffscreenCanvas(tw, th);
    const g = background.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 0, th);
    gr.addColorStop(0, gradient[0]);
    gr.addColorStop(1, gradient[1]);
    g.fillStyle = gr;
    g.fillRect(0, 0, tw, th);
  }
  const outline = outlineColor(gradient);
  const process = (sample: VideoSample) => {
    if (background) ctx.drawImage(background, 0, 0);
    else if (bars) { ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, tw, th); }
    sample.draw(ctx, s.x, s.y, s.w, s.h, d.x, d.y, d.w, d.h);
    if (background) { ctx.strokeStyle = outline; ctx.lineWidth = 2; ctx.strokeRect(d.x - 1, d.y - 1, d.w + 2, d.h + 2); }
    return canvas;
  };

  let kbps = job.kbps;
  const maxRetries = job.cap ? MAX_RETRIES : 0;
  for (let attempt = 0; ; attempt++) {
    const input = openInput(file);
    try {
      const target = new BufferTarget();
      const output = new Output({ format: job.ext === "webm" ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }), target });
      const conv = await Conversion.init({
        input, output, trim: range, showWarnings: false,
        video: {
          codec: job.codec,
          quality: new Quality({ bitrate: kbps * 1000, ...(job.constantBitrate ? { bitrateMode: "constant" as const } : {}) }),
          frameRate: FPS,
          ...(job.keyFrameInterval ? { keyFrameInterval: job.keyFrameInterval } : {}),
          process, processedWidth: tw, processedHeight: th,
        },
        audio: (t) => wantAudio && t.number === audioTrack
          ? { codec: audioCodec as "aac" | "opus", numberOfChannels: 2, quality: new Quality({ bitrate: (job.audioKbps ?? AUDIO_KBPS) * 1000, bitrateMode: "constant" }) }
          : { discard: true },
      });
      await runConv(conv, undefined, onProgress ? (p) => onProgress(p, attempt) : undefined);
      const bytes = target.buffer;
      if (!bytes) throw new Error("encode produced no data");
      if (!job.cap || bytes.byteLength <= job.cap || kbps <= job.minKbps || attempt >= maxRetries)
        return { bytes, attempts: attempt + 1, kbps, codecLabel };
      kbps = retryKbps(kbps, bytes.byteLength, job.cap, job.minKbps);
    } finally {
      input.dispose();
    }
  }
}

/** A clip as the review page plays it. */
export interface PageCopy { video: Blob; poster: Blob | null; width: number; height: number }

/** The clip as the web page carries it: small, at the step the whole page uses. Null = it can't or needn't be smaller. */
export async function webCopy(saved: Blob, step: number, onProgress?: (p: number) => void): Promise<{ video: Blob; width: number; height: number } | null> {
  const input = openInput(saved);
  let width = 0, height = 0, duration = 0, sound = false;
  try {
    const v = await input.getPrimaryVideoTrack(); if (!v) return null;
    [width, height, duration] = await Promise.all([v.getDisplayWidth(), v.getDisplayHeight(), input.computeDuration()]);
    sound = !!(await input.getPrimaryAudioTrack());
  } finally { input.dispose(); }
  if (saved.size <= webSize(duration, step) * 1.15) return null;
  for (const c of ["avc", "vp9"] as const) {
    try {
      const job = webJob(duration, width, height, c, step);
      const r = await encodeClip(saved, job, { start: 0, end: duration }, { width, height }, sound ? 1 : null, ["#000000", "#000000"], onProgress);
      return r.bytes.byteLength < saved.size ? { video: new Blob([r.bytes], { type: c === "avc" ? "video/mp4" : "video/webm" }), width: job.width, height: job.height } : null;
    } catch { /* the next format, or the clip as it is */ }
  }
  return null;
}
/** A picture for the web page, about half the size. `share` keeps it a JPEG, which every chat app can show with a link. */
export async function webPicture(b: Blob, share = false): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(b), k = Math.min(1, (share ? 1600 : 1280) / bmp.width), c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    const type = share ? "image/jpeg" : "image/webp", out = await c.convertToBlob({ type, quality: 0.78 });
    return out.type === type && out.size < b.size * 0.9 ? out : b;
  } catch { return b; }
}

/**
 * Turn a saved clip into one that suits a web page: used as it is when it is small and every
 * browser plays its format, else re-encoded (H.264, or VP9 where the browser can't make H.264).
 */
export async function pageCopy(saved: Blob, max = PAGE_CLIP_MAX): Promise<PageCopy> {
  const input = openInput(saved);
  let width = 0, height = 0, duration = 0, codec: string | null = null, sound = false, poster: Blob | null = null;
  try {
    const v = await input.getPrimaryVideoTrack();
    if (!v) throw new Error("this clip has no picture");
    [width, height, duration, codec] = await Promise.all([v.getDisplayWidth(), v.getDisplayHeight(), input.computeDuration(), v.getCodec()]);
    sound = !!(await input.getPrimaryAudioTrack());
    try {
      const w = await new CanvasSink(v, { width: Math.min(960, width), poolSize: 0 }).getCanvas(duration * 0.25);
      if (w) poster = await toJpeg(w.canvas);
    } catch { /* the page shows the first frame instead */ }
  } finally {
    input.dispose();
  }
  const plays = codec === "avc" || codec === "vp8" || codec === "vp9";
  if (plays && saved.size <= max) return { video: saved, poster, width, height };
  let last: unknown;
  for (const c of ["avc", "vp9"] as const) {
    try {
      const job = pageJob(duration, width, height, c, max);
      const r = await encodeClip(saved, job, { start: 0, end: duration }, { width, height }, sound ? 1 : null, ["#000000", "#000000"]);
      return { video: new Blob([r.bytes], { type: c === "avc" ? "video/mp4" : "video/webm" }), poster, width: job.width, height: job.height };
    } catch (e) { last = e; }
  }
  if (plays && saved.size <= PAGE_CLIP_MAX * 5) return { video: saved, poster, width, height };
  throw last;
}
