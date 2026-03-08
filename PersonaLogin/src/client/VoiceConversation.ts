/**
 * VoiceConversation — voice AI for both Browser Mic and RP1 World Audio.
 *
 * Browser Mic Mode:
 *   INPUT:  Physical mic → Chrome SpeechRecognition (built-in)
 *   OUTPUT: SpeechSynthesis → browser speakers
 *
 * RP1 World Audio Mode:
 *   INPUT:  RP1 proximity audio → capture buffer → VAD → Whisper (in-browser)
 *   OUTPUT: meSpeak TTS → audio data → MVRP processor → RP1 character voice
 *          (NO browser speakers — audio goes directly through RP1)
 *
 * ALL STT + TTS runs in the browser. Zero external APIs for speech.
 */

import type { ProximityAudioManager } from '../audio/ProximityAudioManager.js';
import type { AudioFrameBuffer } from '../audio/AudioFrameBuffer.js';
import { BrowserSTT } from './BrowserSTT.js';
import { BrowserTTS } from './BrowserTTS.js';

type VoiceMode = 'browser' | 'rp1';

export class VoiceConversation {
    private agentUrl: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private recognition: any = null;
    private synth: SpeechSynthesis;
    private isListening = false;
    private isSpeaking = false;
    private selectedVoice: SpeechSynthesisVoice | null = null;
    private ttsRate = 1.0;
    private ttsPitch = 1.0;
    private agentName = 'Atlas';
    private onAction: ((action: string) => void) | null = null;
    private statusCallback: ((msg: string) => void) | null = null;
    private audioManager: ProximityAudioManager | null = null;
    private voiceMode: VoiceMode = 'browser';

    // In-browser Whisper STT
    private browserSTT: BrowserSTT;
    // In-browser meSpeak TTS (for RP1 — generates audio data, no speakers)
    private browserTTS: BrowserTTS;

    // RP1 capture + VAD state
    private rp1Buffer: AudioFrameBuffer | null = null;
    private rp1PollInterval: ReturnType<typeof setInterval> | null = null;
    private rp1SpeechChunks: Float32Array[] = [];
    private rp1SilenceCount = 0;
    private rp1SpeechActive = false;
    private rp1Busy = false;
    private rp1SampleRate = 48000;
    private rp1TickCount = 0;
    private rp1WaveCanvas: HTMLCanvasElement | null = null;
    private rp1WaveCtx: CanvasRenderingContext2D | null = null;
    private readonly VAD_THRESHOLD = 0.004;
    private readonly SILENCE_FRAMES = 15;
    private readonly MIN_SPEECH = 3;

    constructor(agentUrl = 'http://localhost:3333') {
        this.agentUrl = agentUrl;
        this.synth = window.speechSynthesis;
        this.browserSTT = new BrowserSTT();
        this.browserTTS = new BrowserTTS();
    }

    setAudioManager(mgr: ProximityAudioManager): void {
        this.audioManager = mgr;
        this.log('📡 RP1 audio connected');
    }

    setActionCallback(cb: (action: string) => void): void { this.onAction = cb; }
    setStatusCallback(cb: (msg: string) => void): void { this.statusCallback = cb; }

    // ─── Init ─────────────────────────────────────────────────────────────────

    init(): void {
        this.populateVoices();
        if (this.synth.onvoiceschanged !== undefined) {
            this.synth.onvoiceschanged = () => this.populateVoices();
        }

        // Wire up the STT progress callback
        this.browserSTT.setProgressCallback((msg) => {
            this.setStatus(`⏳ ${msg}`);
            this.log(`🧠 ${msg}`);
        });

        document.getElementById('voice-start-btn')?.addEventListener('click', () => this.start());
        document.getElementById('voice-stop-btn')?.addEventListener('click', () => this.stop());

        document.querySelectorAll('input[name="voice-mode"]').forEach(r => {
            r.addEventListener('change', (e) => {
                this.voiceMode = (e.target as HTMLInputElement).value as VoiceMode;
                this.log(`🔀 Mode: ${this.voiceMode === 'browser' ? 'Browser Mic' : 'RP1 World Audio'}`);
            });
        });

        document.getElementById('voice-select')?.addEventListener('change', (e) => {
            this.selectedVoice = this.synth.getVoices()[parseInt((e.target as HTMLSelectElement).value)] || null;
        });

        document.getElementById('tts-rate')?.addEventListener('input', (e) => {
            this.ttsRate = parseFloat((e.target as HTMLInputElement).value);
            const l = document.getElementById('tts-rate-label');
            if (l) l.textContent = this.ttsRate.toFixed(1);
        });

        document.getElementById('tts-pitch')?.addEventListener('input', (e) => {
            this.ttsPitch = parseFloat((e.target as HTMLInputElement).value);
            const l = document.getElementById('tts-pitch-label');
            if (l) l.textContent = this.ttsPitch.toFixed(1);
        });

        document.getElementById('tts-test-btn')?.addEventListener('click', () => {
            this.speak(`Hello! I'm ${this.agentName}. How can I help you today?`);
        });

        document.getElementById('ai-agent-name')?.addEventListener('change', (e) => {
            this.agentName = (e.target as HTMLInputElement).value.trim() || 'Atlas';
            const l = document.getElementById('ai-name-label');
            if (l) l.textContent = this.agentName;
        });

        document.getElementById('ai-personality-select')?.addEventListener('change', async (e) => {
            const p = (e.target as HTMLSelectElement).value;
            try {
                await fetch(`${this.agentUrl}/api/personality`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ personality: p }),
                });
                this.log(`🧠 Personality: ${p}`);
            } catch (err) { this.log(`⚠️ ${(err as Error).message}`); }
        });

        document.querySelectorAll('.ai-model-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const model = (e.target as HTMLElement).dataset.model;
                if (!model) return;
                try {
                    const res = await fetch(`${this.agentUrl}/api/model`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ model }),
                    });
                    if (res.ok) {
                        document.querySelectorAll('.ai-model-btn').forEach(b => {
                            (b as HTMLElement).style.background = 'transparent';
                            (b as HTMLElement).style.color = '#333';
                            (b as HTMLElement).style.border = '1px solid #ccc';
                        });
                        (e.target as HTMLElement).style.background = '#6930c3';
                        (e.target as HTMLElement).style.color = 'white';
                        (e.target as HTMLElement).style.border = 'none';
                        this.log(`🧠 Model: ${model}`);
                    }
                } catch (err) { this.log(`⚠️ ${(err as Error).message}`); }
            });
        });

        document.getElementById('voice-clear-log')?.addEventListener('click', () => {
            const el = document.getElementById('voice-chat-log');
            if (el) el.innerHTML = '<em style="opacity:0.5;">No messages yet</em>';
            fetch(`${this.agentUrl}/api/chat`, { method: 'DELETE' }).catch(() => { });
        });

        this.checkConnection();
        setInterval(() => this.checkConnection(), 10000);
        this.syncFromServer();
    }

    // ─── Connection ─────────────────────────────────────────────────────────

    private async checkConnection(): Promise<void> {
        const dot = document.getElementById('ai-connection-dot');
        try {
            const r = await fetch(`${this.agentUrl}/api/status`, { signal: AbortSignal.timeout(3000) });
            if (r.ok && dot) { dot.style.background = '#28a745'; dot.title = 'Connected'; }
        } catch { if (dot) { dot.style.background = '#dc3545'; dot.title = 'Disconnected'; } }
    }

    private async syncFromServer(): Promise<void> {
        try {
            const r = await fetch(`${this.agentUrl}/api/status`);
            if (!r.ok) return;
            const d = await r.json();
            if (d.name) {
                this.agentName = d.name;
                const ni = document.getElementById('ai-agent-name') as HTMLInputElement;
                if (ni) ni.value = d.name;
                const nl = document.getElementById('ai-name-label');
                if (nl) nl.textContent = d.name;
            }
            if (d.personality) {
                const s = document.getElementById('ai-personality-select') as HTMLSelectElement;
                if (s) s.value = d.personality;
            }
            if (d.currentModel?.name) {
                const mn = d.currentModel.name.toLowerCase();
                document.querySelectorAll('.ai-model-btn').forEach(b => {
                    const a = (b as HTMLElement).dataset.model && mn.includes((b as HTMLElement).dataset.model!);
                    (b as HTMLElement).style.background = a ? '#6930c3' : 'transparent';
                    (b as HTMLElement).style.color = a ? 'white' : '#333';
                    (b as HTMLElement).style.border = a ? 'none' : '1px solid #ccc';
                });
            }
        } catch { /* not running */ }
    }

    // ─── Start / Stop ───────────────────────────────────────────────────────

    async start(): Promise<void> {
        if (this.voiceMode === 'rp1') {
            await this.startRP1Mode();
        } else {
            this.startBrowserMode();
        }
        const sb = document.getElementById('voice-start-btn') as HTMLElement;
        const tb = document.getElementById('voice-stop-btn') as HTMLElement;
        if (sb) sb.style.display = 'none';
        if (tb) tb.style.display = 'inline-block';
    }

    stop(): void {
        this.isListening = false;
        if (this.recognition) { try { this.recognition.stop(); } catch { } this.recognition = null; }
        this.stopRP1();
        this.synth.cancel();
        this.setStatus('Not active');
        this.log('🛑 Stopped');
        const sb = document.getElementById('voice-start-btn') as HTMLElement;
        const tb = document.getElementById('voice-stop-btn') as HTMLElement;
        if (sb) sb.style.display = 'inline-block';
        if (tb) tb.style.display = 'none';
    }

    // ═══════════════════════════════════════════════════════════════════════
    // BROWSER MIC MODE — Chrome SpeechRecognition (physical mic, built-in)
    // ═══════════════════════════════════════════════════════════════════════

    private startBrowserMode(): void {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SR) { this.setStatus('❌ Not supported. Use Chrome.'); return; }

        this.recognition = new SR();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = 'en-US';

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.recognition.onresult = (ev: any) => {
            let fin = '', interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
                if (ev.results[i].isFinal) fin += ev.results[i][0].transcript;
                else interim += ev.results[i][0].transcript;
            }
            const ue = document.getElementById('voice-user-transcript');
            if (interim && ue) ue.innerHTML = `<span style="opacity:0.6">${interim}</span>`;
            if (fin.trim()) {
                if (ue) ue.textContent = fin;
                this.handleTranscript(fin.trim());
            }
        };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.recognition.onerror = (ev: any) => {
            if (ev.error === 'no-speech') return;
            this.setStatus(`⚠️ ${ev.error}`);
        };

        this.recognition.onend = () => {
            if (this.isListening && !this.isSpeaking) try { this.recognition.start(); } catch { }
        };

        try {
            this.recognition.start();
            this.isListening = true;
            this.setStatus('🎤 Listening (Browser Mode)...');
            this.log('🎤 Browser mode — mic + speakers');
        } catch (e) { this.setStatus(`❌ ${(e as Error).message}`); }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // RP1 WORLD AUDIO MODE
    //
    // ** NO browser mic. NO SpeechRecognition API. **
    //
    // Reads from ProximityAudioManager's destination-tap capture buffer.
    // Runs VAD to detect speech. Transcribes using in-browser Whisper
    // (Transformers.js, ~40MB model, cached, completely free).
    // ═══════════════════════════════════════════════════════════════════════

    private async startRP1Mode(): Promise<void> {
        if (!this.audioManager) {
            this.setStatus('❌ Not available — log in first');
            return;
        }

        this.rp1Buffer = this.audioManager.getCaptureBuffer();
        if (!this.rp1Buffer) {
            this.setStatus('❌ Capture not ready — enter world first');
            return;
        }

        // Load Whisper model (downloads ~40MB on first use, cached after)
        if (!this.browserSTT.isReady) {
            try {
                await this.browserSTT.init();
            } catch {
                this.setStatus('❌ Failed to load speech model');
                return;
            }
        }

        this.isListening = true;
        this.rp1SpeechChunks = [];
        this.rp1SilenceCount = 0;
        this.rp1SpeechActive = false;
        this.rp1Busy = false;
        this.rp1TickCount = 0;
        this.rp1SampleRate = this.rp1Buffer.sampleRate || 48000;

        // Waveform canvas
        this.rp1WaveCanvas = document.getElementById('voice-waveform') as HTMLCanvasElement;
        if (this.rp1WaveCanvas) {
            this.rp1WaveCtx = this.rp1WaveCanvas.getContext('2d');
            this.rp1WaveCanvas.style.display = 'block';
        }

        this.rp1Buffer.clear();
        this.rp1PollInterval = setInterval(() => this.rp1Poll(), 100);

        // Enable MVRP mic so AI TTS replies broadcast through RP1 character
        this.audioManager.enableMicrophone();
        this.audioManager.muteLocalMic(false);
        console.log('[RP1] MVRP mic enabled — TTS will broadcast through RP1 character');

        this.setStatus('🌍 Listening (RP1 World Audio)...');
        this.log('🌍 RP1 mode — audio in/out through RP1 character');
        console.log(`[RP1] Started. sampleRate=${this.rp1SampleRate}`);
    }

    private stopRP1(): void {
        if (this.rp1PollInterval) { clearInterval(this.rp1PollInterval); this.rp1PollInterval = null; }
        if (this.rp1WaveCanvas) this.rp1WaveCanvas.style.display = 'none';
        // Mute MVRP mic when stopping
        if (this.audioManager) this.audioManager.muteLocalMic(true);
        this.rp1SpeechChunks = [];
        this.rp1SpeechActive = false;
        this.rp1Busy = false;
        this.rp1Buffer = null;
    }

    /** Read captured audio, run VAD, trigger in-browser transcription */
    private rp1Poll(): void {
        if (this.rp1Busy || this.isSpeaking || !this.rp1Buffer) return;

        const avail = this.rp1Buffer.available;
        this.rp1TickCount++;
        if (this.rp1TickCount % 50 === 0) {
            console.log(`[RP1] tick=${this.rp1TickCount} avail=${avail}`);
        }
        if (avail === 0) return;

        // Read interleaved stereo
        const raw = new Float32Array(avail);
        const n = this.rp1Buffer.read(raw);
        if (n === 0) return;

        // Stereo → mono
        const mLen = Math.floor(n / 2);
        const mono = new Float32Array(mLen);
        for (let i = 0; i < mLen; i++) mono[i] = (raw[i * 2] + raw[i * 2 + 1]) * 0.5;

        // RMS
        let sq = 0;
        for (let i = 0; i < mLen; i++) sq += mono[i] * mono[i];
        const rms = Math.sqrt(sq / mLen);

        this.drawWaveform(mono, rms);
        this.updateLevel(rms);

        // VAD
        if (rms > this.VAD_THRESHOLD) {
            this.rp1SilenceCount = 0;
            if (!this.rp1SpeechActive) {
                this.rp1SpeechActive = true;
                this.setStatus('🌍 🔴 Speech detected...');
            }
            this.rp1SpeechChunks.push(mono);
        } else if (this.rp1SpeechActive) {
            this.rp1SpeechChunks.push(mono);
            this.rp1SilenceCount++;
            if (this.rp1SilenceCount >= this.SILENCE_FRAMES) {
                if (this.rp1SpeechChunks.length >= this.MIN_SPEECH) {
                    this.rp1DoTranscribe();
                } else {
                    this.rp1SpeechChunks = [];
                    this.rp1SpeechActive = false;
                    this.rp1SilenceCount = 0;
                }
            }
        }
    }

    /** Concat speech → in-browser Whisper transcription */
    private async rp1DoTranscribe(): Promise<void> {
        this.rp1Busy = true;
        this.setStatus('🌍 💭 Transcribing (in-browser)...');

        const chunks = this.rp1SpeechChunks;
        this.rp1SpeechChunks = [];
        this.rp1SpeechActive = false;
        this.rp1SilenceCount = 0;

        // Concat all mono chunks
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const pcm = new Float32Array(total);
        let off = 0;
        for (const c of chunks) { pcm.set(c, off); off += c.length; }

        console.log(`[RP1] Transcribing ${(total / this.rp1SampleRate).toFixed(1)}s of audio`);

        try {
            const text = await this.browserSTT.transcribe(pcm, this.rp1SampleRate);
            if (text) {
                const ue = document.getElementById('voice-user-transcript');
                if (ue) ue.textContent = text;
                this.log(`🌍 Heard: "${text}"`);
                await this.handleTranscript(text);
            }
        } catch (e) {
            console.error('[RP1] STT error:', e);
            this.setStatus(`⚠️ ${(e as Error).message}`);
        }

        this.rp1Busy = false;
        if (this.isListening) this.setStatus('🌍 Listening (RP1 World Audio)...');
    }

    // ─── Waveform + Level ───────────────────────────────────────────────────

    private drawWaveform(samples: Float32Array, rms: number): void {
        const c = this.rp1WaveCtx, cv = this.rp1WaveCanvas;
        if (!c || !cv) return;
        const w = cv.width, h = cv.height, m = h / 2;
        c.fillStyle = '#1a1a2e'; c.fillRect(0, 0, w, h);
        const step = Math.max(1, Math.floor(samples.length / w));
        c.beginPath();
        c.strokeStyle = rms > this.VAD_THRESHOLD ? (rms > 0.05 ? '#ff6b6b' : '#51cf66') : '#868e96';
        c.lineWidth = 1.5; c.moveTo(0, m);
        for (let x = 0; x < w; x++) {
            const i = x * step;
            if (i >= samples.length) break;
            c.lineTo(x, m - Math.max(-m, Math.min(m, samples[i] * m * 4)));
        }
        c.stroke();
        c.strokeStyle = 'rgba(255,255,255,0.1)'; c.lineWidth = 0.5;
        c.beginPath(); c.moveTo(0, m); c.lineTo(w, m); c.stroke();
    }

    private updateLevel(rms: number): void {
        const el = document.getElementById('voice-audio-level');
        if (!el) return;
        el.style.width = `${Math.min(100, rms * 1000)}%`;
        el.style.background = rms > this.VAD_THRESHOLD ? (rms > 0.05 ? '#dc3545' : '#28a745') : '#6c757d';
    }

    // ─── Handle transcript → AI chat → TTS ──────────────────────────────────

    private async handleTranscript(text: string): Promise<void> {
        this.addToChatLog('You', text);
        this.setStatus('🤔 Thinking...');
        if (this.recognition) try { this.recognition.stop(); } catch { }

        try {
            const r = await fetch(`${this.agentUrl}/api/chat`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: text, username: 'Voice User' }),
            });
            if (!r.ok) throw new Error(`API ${r.status}`);
            const d = await r.json();
            const aiText = d.text || "I'm not sure what to say.";
            const action = d.action || 'idle';

            const ae = document.getElementById('voice-ai-response');
            if (ae) ae.textContent = aiText;
            const ac = document.getElementById('voice-action');
            if (ac) ac.textContent = action;
            this.addToChatLog(this.agentName, aiText);
            if (this.onAction && action !== 'idle') this.onAction(action);

            if (this.voiceMode === 'rp1') {
                this.setStatus('🔊📡 Speaking → RP1 character...');
                // Ensure MVRP mic is unmuted so TTS broadcasts through RP1
                if (this.audioManager) this.audioManager.muteLocalMic(false);
            } else {
                this.setStatus('🔊 Speaking...');
            }
            await this.speak(aiText);

            if (this.isListening) {
                if (this.voiceMode === 'browser') {
                    this.setStatus('🎤 Listening (Browser Mode)...');
                    if (this.recognition) try { this.recognition.start(); } catch { }
                } else {
                    this.setStatus('🌍 Listening (RP1 World Audio)...');
                }
            }
        } catch (e) {
            console.error('[VoiceConversation] Error:', e);
            this.setStatus(`❌ ${(e as Error).message}`);
            if (this.isListening && this.voiceMode === 'browser' && this.recognition)
                try { this.recognition.start(); } catch { }
        }
    }

    // ─── TTS ────────────────────────────────────────────────────────────────
    //
    // Browser Mode: SpeechSynthesis → browser speakers
    // RP1 Mode: meSpeak → WAV data → decode → inject into MVRP processor
    //          (NO browser speakers — audio goes through RP1 character)
    //

    speak(text: string): Promise<void> {
        if (this.voiceMode === 'rp1' && this.audioManager) {
            return this.speakThroughRP1(text);
        }
        return this.speakBrowser(text);
    }

    private speakBrowser(text: string): Promise<void> {
        return new Promise(resolve => {
            this.isSpeaking = true;
            const u = new SpeechSynthesisUtterance(text);
            if (this.selectedVoice) u.voice = this.selectedVoice;
            u.rate = this.ttsRate; u.pitch = this.ttsPitch; u.volume = 1.0;
            u.onend = () => { this.isSpeaking = false; resolve(); };
            u.onerror = () => { this.isSpeaking = false; resolve(); };
            this.synth.speak(u);
        });
    }

    /** Generate TTS audio with meSpeak, inject directly into MVRP. No speakers ever. */
    private async speakThroughRP1(text: string): Promise<void> {
        this.isSpeaking = true;

        if (!this.browserTTS.isReady) {
            try { await this.browserTTS.init(); }
            catch (err) {
                console.error('[Voice] meSpeak init failed — no TTS in RP1 mode:', err);
                this.setStatus('❌ TTS engine failed to load');
                this.isSpeaking = false;
                return;
            }
        }

        // Wait for MVRP context (created async after getUserMedia resolves)
        let mvCtx = this.audioManager?.getMvAudioContext();
        if (!mvCtx) {
            let waitedMs = 0;
            while (!this.audioManager?.getMvAudioContext() && waitedMs < 3000) {
                await new Promise(r => setTimeout(r, 200));
                waitedMs += 200;
            }
            mvCtx = this.audioManager?.getMvAudioContext() ?? null;
            if (!mvCtx) {
                console.error('[Voice] MVRP context not available — cannot speak through RP1');
                this.setStatus('❌ RP1 mic not ready');
                this.isSpeaking = false;
                return;
            }
        }

        // Wait for processor to exist
        let processor = this.audioManager?.getMvProcessor();
        if (!processor) {
            let waited = 0;
            while (!this.audioManager?.getMvProcessor() && waited < 3000) {
                await new Promise(r => setTimeout(r, 200));
                waited += 200;
            }
            processor = this.audioManager?.getMvProcessor() ?? null;
            if (!processor) {
                console.error('[Voice] MVRP processor not available — cannot speak through RP1');
                this.setStatus('❌ RP1 mic not ready');
                this.isSpeaking = false;
                return;
            }
        }

        try {
            const { samples, sampleRate } = await this.browserTTS.speak(text, mvCtx, {
                speed: Math.round(this.ttsRate * 150),
                pitch: Math.round(this.ttsPitch * 50),
            });
            console.log(`[Voice] Injecting ${(samples.length / sampleRate).toFixed(1)}s into RP1 character`);
            await this.audioManager!.injectAudioToRP1(samples, sampleRate);
            console.log('[Voice] RP1 TTS done');
        } catch (err) {
            console.error('[Voice] RP1 TTS failed:', err);
            this.setStatus('❌ TTS through RP1 failed');
        }

        this.isSpeaking = false;
    }

    // ─── UI helpers ─────────────────────────────────────────────────────────

    private populateVoices(): void {
        const sel = document.getElementById('voice-select') as HTMLSelectElement;
        if (!sel) return;
        const voices = this.synth.getVoices();
        sel.innerHTML = '';
        const en = voices.filter(v => v.lang.startsWith('en'));
        const show = en.length > 0 ? en : voices;
        show.forEach(v => {
            const o = document.createElement('option');
            o.value = String(voices.indexOf(v));
            o.textContent = `${v.name} (${v.lang})`;
            if (v.default) o.selected = true;
            sel.appendChild(o);
        });
        if (show.length > 0 && !this.selectedVoice) this.selectedVoice = show[0];
    }

    private addToChatLog(sender: string, text: string): void {
        const el = document.getElementById('voice-chat-log');
        if (!el) return;
        if (el.querySelector('em')) el.innerHTML = '';
        const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const c = sender === 'You' ? '#0077b6' : '#6930c3';
        const e = document.createElement('div');
        e.style.marginBottom = '4px';
        e.innerHTML = `<span style="color:${c};font-weight:600;">${sender}</span> <span style="opacity:0.5;font-size:10px;">${t}</span><br/>${text}`;
        el.appendChild(e);
        el.scrollTop = el.scrollHeight;
    }

    private setStatus(msg: string): void {
        const el = document.getElementById('voice-status');
        if (el) el.textContent = msg;
    }

    private log(msg: string): void {
        if (this.statusCallback) this.statusCallback(msg);
    }
}
