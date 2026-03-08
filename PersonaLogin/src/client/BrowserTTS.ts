/**
 * BrowserTTS — in-browser TTS that returns audio data (for RP1 character voice).
 *
 * Uses meSpeak.js v2.0 (eSpeak compiled to JS) from LOCAL vendor files.
 * Generates WAV ArrayBuffer via CALLBACK → decoded to Float32Array → injected into MVRP.
 * No API keys, runs entirely in the browser.
 *
 * Files loaded from /vendor/mespeak/:
 *   - mespeak.js (24KB main script)
 *   - mespeak-core.js (1.5MB eSpeak WASM/asm.js core)
 *   - voices/en/en-us.json (115KB English voice data)
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let meSpeak: any = null;
let meSpeakReady = false;
let meSpeakLoading = false;

async function loadMeSpeak(): Promise<void> {
    if (meSpeakReady) return;
    if (meSpeakLoading) {
        while (meSpeakLoading) await new Promise(r => setTimeout(r, 200));
        return;
    }

    meSpeakLoading = true;
    console.log('[BrowserTTS] Loading meSpeak from local vendor...');

    return new Promise<void>((resolve, reject) => {
        // Load main meSpeak script from local vendor folder
        const script = document.createElement('script');
        script.src = '/vendor/mespeak/mespeak.js';

        script.onload = () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            meSpeak = (window as any).meSpeak;
            if (!meSpeak) {
                meSpeakLoading = false;
                console.error('[BrowserTTS] meSpeak global not found after loading script');
                reject(new Error('meSpeak global not found'));
                return;
            }

            console.log('[BrowserTTS] Script loaded, loading voice...');

            // v2.0: config is built-in. loadConfig() is a no-op but call for safety.
            // Voice files are loaded relative to the mespeak.js script location.
            meSpeak.loadVoice('/vendor/mespeak/voices/en/en-us.json', (success: boolean) => {
                if (success) {
                    meSpeakReady = true;
                    meSpeakLoading = false;
                    console.log('[BrowserTTS] ✅ meSpeak ready with English US voice');
                    resolve();
                } else {
                    meSpeakLoading = false;
                    console.error('[BrowserTTS] Voice load failed');
                    reject(new Error('meSpeak voice load failed'));
                }
            });

            // Timeout fallback
            setTimeout(() => {
                if (!meSpeakReady) {
                    meSpeakLoading = false;
                    reject(new Error('meSpeak voice load timeout'));
                }
            }, 15000);
        };

        script.onerror = (e) => {
            meSpeakLoading = false;
            console.error('[BrowserTTS] Failed to load mespeak.js:', e);
            reject(new Error('Failed to load mespeak.js'));
        };

        document.head.appendChild(script);
    });
}

export class BrowserTTS {
    private onProgress: ((msg: string) => void) | null = null;

    setProgressCallback(cb: (msg: string) => void): void {
        this.onProgress = cb;
    }

    async init(): Promise<void> {
        this.onProgress?.('Loading TTS engine...');
        await loadMeSpeak();
        this.onProgress?.('✅ TTS engine ready');
    }

    get isReady(): boolean { return meSpeakReady; }

    /**
     * Generate speech audio from text using meSpeak.
     * Uses the CALLBACK pattern (required by meSpeak v2.0 for rawdata).
     * Returns Float32Array + sampleRate after decoding the WAV.
     */
    async speak(
        text: string,
        ctx: AudioContext,
        options?: { speed?: number; pitch?: number }
    ): Promise<{ samples: Float32Array; sampleRate: number }> {
        if (!meSpeakReady || !meSpeak) {
            throw new Error('BrowserTTS not initialized');
        }

        const speed = options?.speed ?? 150;
        const pitch = options?.pitch ?? 50;

        console.log(`[BrowserTTS] Generating: "${text.substring(0, 50)}..." speed=${speed} pitch=${pitch}`);

        // meSpeak v2.0: rawdata with callback returns WAV ArrayBuffer
        const wavBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
            meSpeak.speak(text, {
                speed,
                pitch,
                variant: 'm3',
                rawdata: true,  // returns ArrayBuffer (uint8) WAV data in callback
            }, (success: boolean, _id: number, stream: ArrayBuffer) => {
                if (success && stream) {
                    console.log(`[BrowserTTS] WAV generated: ${stream.byteLength} bytes`);
                    resolve(stream);
                } else {
                    reject(new Error('meSpeak.speak() returned no data'));
                }
            });
        });

        // Decode WAV → AudioBuffer → Float32Array
        const audioBuffer = await ctx.decodeAudioData(wavBuffer.slice(0));
        const samples = new Float32Array(audioBuffer.getChannelData(0));

        console.log(`[BrowserTTS] Decoded: ${(samples.length / audioBuffer.sampleRate).toFixed(1)}s @ ${audioBuffer.sampleRate}Hz`);

        return { samples, sampleRate: audioBuffer.sampleRate };
    }
}
