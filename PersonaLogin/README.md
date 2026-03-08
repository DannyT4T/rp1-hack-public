# RP1 Hack Project – Public

## Overview

This repository contains a **web dashboard** that demonstrates a **real‑time voice AI agent** integrated with the **RP1 metaverse platform**.  The main goals are:

1. **Modern UI** – a dark, glass‑morphic theme with responsive two‑column layout, custom fonts (Inter), and polished micro‑animations.
2. **Voice interaction** – browser speech‑recognition (STT) and text‑to‑speech (TTS) that can be routed either to the local speakers **or** through the RP1 avatar’s voice channel.
3. **RP1 audio injection** – using the RP1 SDK helpers (`ProximityAudioManager`, `AVStreamAudioPlayer`, `AudioFrameCapture`) to synthesize audio, build an `UPDATE` payload, and send it via `pRPersona.Send('UPDATE', …)` so the avatar speaks in‑world.
4. **AI backend** – a local AI‑agent bridge (`http://localhost:3333`) that forwards user prompts to a language model and streams responses back to the UI.

The project is structured as a simple Vite/Node stack:

```
PersonaLogin/
├─ src/
│  ├─ html/          # index.html and static assets
│  ├─ client/        # TypeScript UI & voice logic (VoiceConversation.ts, BrowserSTT.ts, …)
│  └─ audio/         # RP1 audio helpers (ProximityAudioManager.ts, AVStreamAudioPlayer.ts, AudioFrameCapture.ts)
├─ server.js         # tiny Express server for the AI‑agent bridge
└─ package.json      # scripts: npm run dev, npm run build
```

## Key Features

- **Dark glass‑morphic dashboard** – custom CSS (`index.css`) with gradients, glass effects, and responsive grid layout.
- **VoiceConversation class** – manages UI wiring, STT, TTS, RP1 mode toggling, VAD, and waveform visualisation.
- **RP1 audio path** – `speakThroughAvatar(text)` synthesises PCM via `AudioFrameCapture.synthesizeToPCM`, plays it locally with `AVStreamAudioPlayer`, then sends the binary payload to the avatar.
- **AI‑agent bridge** – simple HTTP API (`/api/prompt`, `/api/status`, etc.) that the UI talks to for generating responses.
- **Local testing** – run `npm run dev` to start the Vite dev server and `node server.js` for the bridge.

## Getting Started (local)

1. **Install dependencies**
   ```bash
   cd "c:\Users\kingd\RP1 Hack Project 3-7-2026\PersonaLogin"
   npm install
   ```
2. **Start the dev server & bridge**
   ```bash
   npm run dev   # Vite dev server (http://localhost:5173 by default)
   node server.js   # AI‑agent bridge on http://localhost:3333
   ```
3. Open the dashboard in a browser, log in to RP1, and click **Test TTS**.  You should hear the avatar speak through its voice channel.

## Deploying to a Metaverse Server

See the **Metaverse Server Setup Guide** (sign‑up at `https://signup.hackathon.rp1.dev/`) for instructions on creating an SSH key, provisioning a VPS, installing Node.js, MySQL, and pointing a dedicated sub‑domain to the server.  Update `VoiceConversation`’s `agentUrl` to your domain.

## License & Credits

- UI built with **Bootstrap 5.3**, **Inter** font from Google Fonts, and custom CSS.
- RP1 audio helpers are part of the **MetaversalCorp SDK**.
- AI‑agent bridge uses **DeepSeek** (or any compatible LLM endpoint).

---

*Happy hacking! 🎉*
