# Aggy Exegesis — OBS profile + scene collection

The recording half of the workflow. Aggy Exegesis doesn't record; OBS does, with this setup, and you drop the recording into the app.

## Install

1. In OBS: **Profile → Import** → select the `Aggy Exegesis` folder (the one containing `basic.ini`).
2. In OBS: **Scene Collection → Import** → select `Aggy Exegesis.json`.
3. Switch to both: Profile menu → Aggy Exegesis, Scene Collection menu → Aggy Exegesis.

## What it sets

- **Video:** 1280×720, 30 fps. Low res on purpose: small files, and text/UI stays readable in screenshots.
- **Encoder:** x264 (your CPU), CRF 20, veryfast preset, High profile, keyframe every 2 s, no B-frames. It works on every computer. If you have a graphics card, switch to its encoder to take the load off your CPU (see below).
- **Format:** MKV (crash-safe), with **Automatically remux to MP4** turned on. You get both files: the MKV is the safe original, the MP4 plays in every browser. Drop either into the app; the MP4 keeps all three audio tracks.
- **Audio:** 48 kHz stereo, **three tracks**, named so the app labels them for you:
  - **Track 1 — Mixed** (game + mic): what you'd upload as-is.
  - **Track 2 — Mic** (your commentary only): what the app transcribes.
  - **Track 3 — Game** (game/desktop audio only): what "Clean" clips use, so you can export clips without your voice.
- **Sources:** one scene, "Game", with a Game Capture source set to capture any fullscreen application. Desktop Audio goes to tracks 1 + 3, Mic/Aux to tracks 1 + 2.

## Mic processing (for cleaner transcripts)

The mic source carries a four-filter voice chain, in this order:

1. **Noise Suppression (RNNoise)**: kills fan, keyboard and room noise. The single biggest win for transcription accuracy.
2. **Noise Gate**: opens at −32 dB, closes at −38 dB, 25 ms attack. Kept gentle: a harsh gate eats the start of words.
3. **Compressor**: 3:1, −18 dB threshold, 6 ms attack, 100 ms release. Keeps quiet words audible.
4. **Limiter**: −3 dB ceiling, a safety net against clipping.

Set your mic level so normal speech peaks around −12 dB on the Mic/Aux meter. If words sound clipped, loosen the gate first (lower the thresholds) or disable it.

## Check after import

- **Tracks:** Settings → Output → Recording → Audio Track: 1, 2 and 3 ticked. Edit → Advanced Audio Properties: Desktop Audio on tracks 1 + 3, Mic/Aux on 1 + 2.
- **Remux:** Settings → Advanced → Recording → "Automatically remux to MP4" ticked.
- **Encoder:** Settings → Output → Recording should read x264, CRF 20, preset veryfast.
- **A test recording:** record 30 seconds while talking, drop the MP4 into Aggy Exegesis and check the Audio tracks panel shows Mixed / Mic / Game.

## Recommended: switch to your graphics card's encoder

x264 uses your CPU, which the game also needs. If your game stutters while you record, let your graphics card encode instead:

1. Open **Settings → Output → Recording**.
2. Set **Video Encoder** to your card's encoder:
   - **NVIDIA:** NVIDIA NVENC H.264
   - **AMD:** AMD HW H.264 (AVC)
   - **Intel:** QuickSync H.264
   - **Mac (Apple Silicon or recent Intel):** Apple VT H264 Hardware Encoder
3. Set **Rate Control** to **CQP** (Apple: **CRF** or **Constant Quality**) and the value to **20**.
4. Set **Keyframe Interval** to **2 s** and **B-frames** (if listed) to **0**.

Keep the same audio tracks. Nothing else changes. If your card's encoder is not in the list, update your graphics driver, or stay on x264.

## Status

Written from OBS's documented formats (profile `basic.ini` with `recordEncoder.json` for the encoder settings, scene-collection JSON). Not yet import-tested in a live OBS; if OBS complains on import, open an issue with the exact message. Doing the steps by hand (the app's **OBS setup** button lists them) gets the same result.
