# Aggy Exegesis

Turn a gameplay recording, with you rambling over it, into a **transcript**, **clips** and a **review draft** focused on the 3Cs (Character, Camera, Controls) and the Good / the Bad / the Ugly, with constructive criticism. Built for /agdg/ demo days.

**Use it:** <https://omegaramyun.github.io/review-app/>

Nothing to install, no account. Your video never leaves your computer.

## How it works

Recording with OBS? The profile in [`obs-profile/`](obs-profile/) puts your voice on its own track, which gives a cleaner transcript. It is optional.

1. **Drop in your recording** (a video, a stream VOD or just the audio) and press **Make my review**. The app first turns your talking into text, free and on your own computer. Already have a transcript? Drop that in instead: .srt, .vtt, .txt, or the .json file from Deepgram.
2. **Claude writes the first draft.** It writes every section from what you said, with times and quotes, and suggests clips, chapters and words that look misheard. No API key: you copy one message into Claude (or any AI chat) and paste the answer back. With an API key in **Settings**, step 2 runs by itself.
3. **Make it yours.** Click any text to change it, or move and delete moments. Every section has **Add a moment**, which uses the point where the video is stopped. **Add to review** under the video (or P) does the same and asks which section. Claude's suggested clips wait in the section they belong to: press **Add this clip** to keep one. Highlighted text is Claude's and not checked yet. Press **Looks right** when a section is good. Sharing unlocks when everything is checked. Filling the review again never replaces text you edited. Only you set the score.
4. **Share it** as a web page, plain text, an itch.io comment, or a website folder (.zip). The web page is one file with your screenshots and clips inside. Big clips get a smaller copy for the page (at most 1280 pixels, about 8 MB). In the website folder the clips are separate files. With **Upload to GitHub Pages**, a review goes to your own GitHub repository (set it in Settings). In the Claude desktop app this uses the Git login already on your computer. Elsewhere it saves the file and opens GitHub's upload page. The repository needs a workflow that builds the site: copy `build.mjs` and `.github/workflows/site.yml` from [OmegaRamyun/reviews](https://github.com/OmegaRamyun/reviews). Save clips in full quality or sized for Discord, 4chan or social media. Copy the chapters for YouTube.

### Reading the game's dialogue aloud

You can read dialogue out loud while you play. Claude works out which lines are the game's words and keeps them out of your opinions. The **Transcript** tab marks those lines as "Game text" and can hide them. If one is wrong, press **My words** or **Game text** on that line. Your choice wins, also when you fill the review again. A moment that quotes the game says "From the game".

Everything is saved in your browser. **Library** lists your reviews, lets you line up several recordings, and saves project files as backups.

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
                       # VITE_REVIEWS_REPO=owner/name in front fills in the upload repository
                       # VITE_MOVE_REVIEW=old-address:new-address moves one review to a new page address
```

Pushing to `main` tests, builds and publishes `dist/` to the `gh-pages` branch (`.github/workflows/pages.yml`), which GitHub Pages serves. If the site doesn't appear, set **Settings → Pages → Deploy from a branch → `gh-pages` / root** once.

Design: colours, type and shapes are in `src/tokens.css`; the rules are at the top of `DESIGN.md`.

Layout: pure, tested logic in `src/points.ts` (buckets), `src/review.ts` (draft guardrails + review page), `src/exegesis.ts` (the AI prompt/parse), `src/providers.ts` (provider tables + response parsers + track roles), `src/library.ts` (sessions + queue), `src/publish.ts` (site index, slugs, itch comment), `src/clip.ts` (Compression Protocol presets), `src/transcript.ts`, `src/signoff.ts` (the faces, marks and total), `src/readover.ts` (the last read: prompt, checks, word diff), `src/zip.ts`. Browser glue in `src/main.ts`, `src/media.ts` (Mediabunny), `src/store.ts` (IndexedDB), `src/local-whisper.ts` + `src/whisper.worker.ts` (transformers.js).

History: this started as a Tauri desktop app ("Review App", see `DESIGN.md` / `NOTES.md`) and was merged with a single-file Claude Artifact prototype. The Tauri shell lives in git history.
