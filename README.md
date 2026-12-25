# Aggy Exegesis

Turn a gameplay recording, with you rambling over it, into a **transcript**, **clips** and a **review draft** focused on the 3Cs (Character, Camera, Controls) and the Good / the Bad / the Ugly, with constructive criticism. Built for /agdg/ demo days.

**Use it:** <https://omegaramyun.github.io/review-app/>

Nothing to install, no account. Your video never leaves your computer.

## How it works

Recording with OBS? The profile in [`obs-profile/`](obs-profile/) puts your voice on its own track, which gives a cleaner transcript. It is optional.

1. **Get the words.** Drop in a recording, a stream VOD or just the audio, then press **Write the transcript**. It is free and runs on your computer. If you already have a transcript, drop that in instead: .srt, .vtt, .txt, or the .json file from Deepgram. **Export SRT** gives you subtitles.
2. **Let Claude sort it.** Press **Fill my review**. Claude reads the whole transcript, sorts the moments into buckets with times and quotes, drafts each section, picks clips and lists words that look misheard. No API key: copy, paste into Claude (or any AI chat), paste the answer back. With an API key in **Settings** it takes one press.
3. **Check it.** Read each section and press **Looks right**. Sharing stays locked until you do. Quotes always come from your transcript, not from the AI. A misheard word only changes if you accept it. Only you set the score.
4. **Share it**:
   - Clips as **Original** (lossless cut), **Discord** (≤19 MB), **4chan** (≤4 MB silent WebM) or **Socials** (16:9 + 9:16 + 1:1). Pick **Clean** to export clips with game audio only (needs a separate game track).
   - The review as **review.md** (plain Markdown with your field notes — use your own formatting anywhere), a standalone **HTML page**, a **review-site .zip** (every review as HTML + review.md with screenshots, plus an index; upload it anywhere), or an **itch.io comment**.
   - Transcript (.srt) and YouTube chapters.

Your sessions, points and screenshots are saved in the browser automatically. **Library** lists them, runs the demo-day queue (**Work next →**) and exports/imports project files as backups.

### Install as an app

In Chrome or Edge, press **Install app** in the header, or use the install icon in the address bar. It then opens in its own window and works offline (except the online services you pick).

### The free transcript: hardware

It runs on your own PC. Use Chrome or Edge; a decent graphics card makes it fast (WebGPU). On a weak PC or a laptop without WebGPU it runs on the CPU and **can take longer than the video itself**. The first run downloads the model (~40–250 MB depending on size), which is then cached. The app shows whether WebGPU is available and an estimate before you start, then the real speed after the first part. If it's too slow, Groq costs pennies per hour of audio.

### Review AI

Copy and paste into any AI chat needs no setup. To do it in one press, use any one of: Google Gemini (has a free tier), Anthropic, OpenAI, OpenRouter, Groq, Mistral, DeepSeek, a local Ollama / LM Studio, or a custom OpenAI-compatible endpoint. Paste the key in **Settings**. Keys are stored only in your browser and sent only to the provider you pick.

Providers marked "may not work from a browser" haven't been tested for browser (CORS) access. If one fails with "Couldn't reach … from the browser", pick another. For Ollama set `OLLAMA_ORIGINS=*`; for LM Studio enable CORS.

### Inside Claude

The same app also builds as a single-file **Claude Artifact** (`npm run build:artifact` → `dist-artifact/aggy-exegesis.html`). There it can draft the review with **your claude.ai account** (no key), and when installed as an app from the Claude desktop app it calls transcription services through `curl`, can run a local Whisper command (whisper.cpp / faster-whisper), and saves straight into `~/Videos/Aggy Exegesis/`. In-browser Whisper isn't available inside Claude.

## Develop

```bash
npm install
npm run dev            # local dev server
npm test               # type-check + unit tests
npm run build          # dist/ — static site + PWA
npm run build:artifact # dist-artifact/aggy-exegesis.html — Claude Artifact
```

Pushing to `main` tests, builds and publishes `dist/` to the `gh-pages` branch (`.github/workflows/pages.yml`), which GitHub Pages serves. If the site doesn't appear, set **Settings → Pages → Deploy from a branch → `gh-pages` / root** once.

Layout: pure, tested logic in `src/points.ts` (buckets), `src/review.ts` (draft guardrails + review page), `src/exegesis.ts` (the AI prompt/parse), `src/providers.ts` (provider tables + response parsers + track roles), `src/library.ts` (sessions + queue), `src/publish.ts` (site index, slugs, itch comment), `src/clip.ts` (Compression Protocol presets), `src/transcript.ts`, `src/zip.ts`. Browser glue in `src/main.ts`, `src/media.ts` (Mediabunny), `src/store.ts` (IndexedDB), `src/local-whisper.ts` + `src/whisper.worker.ts` (transformers.js).

History: this started as a Tauri desktop app ("Review App", see `DESIGN.md` / `NOTES.md`) and was merged with a single-file Claude Artifact prototype. The Tauri shell lives in git history.
