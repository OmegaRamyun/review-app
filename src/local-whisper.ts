// Main-thread side of in-browser Whisper: hand 16 kHz mono samples to the
// worker, report download/inference progress, return timeline segments.
import { fmtBytes } from "./clip";
import { parseWhisperChunks, type Seg } from "./providers";
import { wavToFloat32 } from "./transcript";

const RATE = 16000;
let worker: Worker | null = null;
let nextId = 1;
let cancelPending: (() => void) | null = null;
export let lastDevice: "webgpu" | "wasm" | null = null;

type Msg =
  | { id: number; type: "download"; loaded: number; total: number }
  | { id: number; type: "transcribing"; device: "webgpu" | "wasm" }
  | { id: number; type: "done"; device: "webgpu" | "wasm"; text: string; chunks: { text: string; timestamp: [number | null, number | null] }[] }
  | { id: number; type: "error"; error: string };

export async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Stop the worker now (Cancel). The next call builds a fresh one; the model stays in the browser cache. */
export function killWhisper(): void {
  const cancel = cancelPending;
  cancelPending = null;
  worker?.terminate();
  worker = null;
  cancel?.();
}

/** Is this model already saved in the browser? (transformers.js keeps files in this cache.) */
export async function hasModel(model: string): Promise<boolean> {
  try {
    if (!("caches" in globalThis) || !(await caches.has("transformers-cache"))) return false;
    const files = (await (await caches.open("transformers-cache")).keys()).filter((r) => r.url.includes(`/${model}/`) && /\.onnx/.test(r.url));
    return files.some((r) => r.url.includes("encoder")) && files.some((r) => r.url.includes("decoder"));
  } catch { return false; }
}

/** Download a model ahead of time, without transcribing anything. */
export function preloadWhisper(model: string, onStatus: (msg: string, fraction: number | null) => void): Promise<void> {
  return ask({ model, preload: true }, [], onStatus).then(() => undefined);
}

/** Transcribe one 16 kHz mono WAV piece that starts at `offset` seconds in the recording. */
export function transcribeInBrowser(
  wav: Uint8Array, model: string, language: string, offset: number,
  onStatus: (msg: string, downloadFraction: number | null) => void,
): Promise<Seg[]> {
  const { samples, sampleRate } = wavToFloat32(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer);
  if (sampleRate !== RATE) return Promise.reject(new Error(`in-browser Whisper needs 16 kHz audio, got ${sampleRate} Hz`));
  const dur = samples.length / RATE;
  return ask({ samples, model, language }, [samples.buffer], onStatus).then((m) => {
    const segs = parseWhisperChunks(m.chunks, offset, dur);
    return !segs.length && m.text.trim() ? [{ s: offset, e: offset + dur, t: m.text.trim() }] : segs;
  });
}

type Done = Extract<Msg, { type: "done" }>;
function ask(req: Record<string, unknown>, transfer: Transferable[], onStatus: (msg: string, fraction: number | null) => void): Promise<Done> {
  worker ??= new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
  const w = worker;
  const id = nextId++;
  return new Promise<Done>((resolve, reject) => {
    const finish = () => {
      if (cancelPending === cancel) cancelPending = null;
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
    };
    const cancel = () => {
      finish();
      reject(new Error("Cancelled"));
    };
    cancelPending = cancel;
    const onMsg = (ev: MessageEvent<Msg>) => {
      const m = ev.data;
      if (m.id !== id) return;
      if (m.type === "download") {
        onStatus(`Downloading the speech model, first time only: ${fmtBytes(m.loaded)}${m.total ? ` of ${fmtBytes(m.total)}` : ""}`, m.total ? m.loaded / m.total : null);
      } else if (m.type === "transcribing") {
        lastDevice = m.device;
        onStatus(m.device === "webgpu" ? "Transcribing on your graphics card…" : "Transcribing without your graphics card, so this is slow…", null);
      } else if (m.type === "done") {
        finish();
        lastDevice = m.device;
        resolve(m);
      } else {
        finish();
        reject(new Error(/fetch|network|load/i.test(m.error)
          ? `Couldn't download the speech model. Check your internet; some school and work networks block huggingface.co.`
          : `The transcript failed: ${m.error}`));
      }
    };
    const onErr = (ev: ErrorEvent) => {
      finish();
      worker = null;
      reject(new Error(`The transcript stopped (${ev.message || "out of memory?"}). Pick the Fast quality or close other tabs, then try again.`));
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.postMessage({ id, ...req }, transfer);
  });
}
