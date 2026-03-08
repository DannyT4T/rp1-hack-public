/**
 * BrowserTTS — in-browser TTS that returns audio data (for RP1 character voice).
 *
 * Uses meSpeak.js (eSpeak compiled to JS) from npm CDN.
 * Generates WAV ArrayBuffer via CALLBACK → decoded to Float32Array → injected into MVRP.
 * No API keys, runs entirely in the browser.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let meSpeak: any = null;
let meSpeakReady = false;
let meSpeakLoading = false;

const MESPEAK_CDN = 'https://cdn.jsdelivr.net/npm/mespeak@2.0.2';

async function loadMeSpeak(): Promise<void> {
    if (meSpeakReady) return;
    if (meSpeakLoading) {
        while (meSpeakLoading) await new Promise(r => setTimeout(r, 200));
        return;
    }

    meSpeakLoading = true;
    console.log('[BrowserTTS] Loading meSpeak from CDN...');

    return new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `${MESPEAK_CDN}/src/index.min.js`;

        script.onload = () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            meSpeak = (window as any).meSpeak;
            if (!meSpeak) {
                meSpeakLoading = false;
                console.error('[BrowserTTS] meSpeak global not found');
                reject(new Error('meSpeak global not found'));
                return;
            }

            console.log('[BrowserTTS] Script loaded, loading voice...');

            // v2.0: config is built-in, loadConfig does nothing but we call it for safety
            meSpeak.loadConfig(`${MESPEAK_CDN}/mespeak_config.json`);

            // Load English US voice
            meSpeak.loadVoice(`${MESPEAK_CDN}/voices/en/en-us.json`, (success: boolean) => {
                if (success) {
                    meSpeakReady = true;
                    meSpeakLoading = false;
                    console.log('[BrowserTTS] ✅ meSpeak ready');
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
            }, 10000);
        };

        script.onerror = (e) => {
            meSpeakLoading = false;
            console.error('[BrowserTTS] Script load failed:', e);
            reject(new Error('Failed to load meSpeak from CDN'));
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

        // Use CALLBACK pattern — meSpeak v2.0 requires callback for rawdata
        const wavBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
            meSpeak.speak(text, {
                speed,
                pitch,
                variant: 'm3',
                rawdata: true,  // returns ArrayBuffer (uint8) WAV in callback
            }, (success: boolean, _id: number, stream: ArrayBuffer) => {
                if (success && stream) {
                    console.log(`[BrowserTTS] WAV generated: ${stream.byteLength} bytes`);
                    resolve(stream);
                } else {
                    reject(new Error('meSpeak.speak() failed'));
                }
            });
        });

        // Decode WAV → AudioBuffer → Float32Array
        // slice(0) to avoid detached ArrayBuffer issues
        const audioBuffer = await ctx.decodeAudioData(wavBuffer.slice(0));
        const samples = new Float32Array(audioBuffer.getChannelData(0));

        console.log(`[BrowserTTS] Decoded: ${(samples.length / audioBuffer.sampleRate).toFixed(1)}s @ ${audioBuffer.sampleRate}Hz`);

        return { samples, sampleRate: audioBuffer.sampleRate };
    }
}
