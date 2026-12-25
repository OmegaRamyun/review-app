// In-browser Whisper (transformers.js) off the UI thread. One request at a time:
// { samples: Float32Array (16 kHz mono), model, language } → { chunks } with
// segment timestamps. Uses WebGPU when the browser has it, else WASM (CPU).
// The model downloads from the Hugging Face Hub on first use and is then kept in
// the browser cache, so later runs start fast and work offline.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

type Device = "webgpu" | "wasm";
let loaded: { key: string; device: Device; pipe: Promise<AutomaticSpeechRecognitionPipeline> } | null = null;

type Req = { id: number; samples: Float32Array; model: string; language: string; preload?: boolean };
type ProgressInfo = { status: string; file?: string; loaded?: number; total?: number };

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

function make(model: string, device: Device, id: number) {
  const files = new Map<string, { loaded: number; total: number }>();
  return pipeline("automatic-speech-recognition", model, {
    device,
    dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
    progress_callback: (p: ProgressInfo) => {
      if (p.status !== "progress" || !p.file) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
      let got = 0, total = 0;
      for (const f of files.values()) { got += f.loaded; total += f.total; }
      self.postMessage({ id, type: "download", loaded: got, total });
    },
  } as Parameters<typeof pipeline>[2]) as Promise<AutomaticSpeechRecognitionPipeline>;
}

async function load(model: string, id: number): Promise<{ pipe: AutomaticSpeechRecognitionPipeline; device: Device }> {
  if (loaded?.key === model) return { pipe: await loaded.pipe, device: loaded.device };
  if (loaded) {
    const prev = loaded;
    loaded = null;
    prev.pipe.then((p) => (p as unknown as { dispose?: () => Promise<void> }).dispose?.()).catch(() => {});
  }
  let device: Device = (await hasWebGPU()) ? "webgpu" : "wasm";
  try {
    loaded = { key: model, device, pipe: make(model, device, id) };
    return { pipe: await loaded.pipe, device };
  } catch (e) {
    loaded = null;
    if (device !== "webgpu") throw e;
    // Some GPUs/drivers fail to build the WebGPU session: fall back to the CPU.
    device = "wasm";
    loaded = { key: model, device, pipe: make(model, device, id) };
    try {
      return { pipe: await loaded.pipe, device };
    } catch (e2) {
      loaded = null;
      throw e2;
    }
  }
}

self.onmessage = async (ev: MessageEvent<Req>) => {
  const { id, samples, model, language, preload } = ev.data;
  try {
    const { pipe, device } = await load(model, id);
    if (preload) { self.postMessage({ id, type: "done", device, chunks: [], text: "" }); return; }
    self.postMessage({ id, type: "transcribing", device });
    const out = await pipe(samples, {
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(language ? { language } : {}),
      task: "transcribe",
    });
    const res = Array.isArray(out) ? out[0] : out;
    self.postMessage({ id, type: "done", device, chunks: (res as { chunks?: unknown[] }).chunks ?? [], text: (res as { text?: string }).text ?? "" });
  } catch (e) {
    self.postMessage({ id, type: "error", error: e instanceof Error ? e.message : String(e) });
  }
};
