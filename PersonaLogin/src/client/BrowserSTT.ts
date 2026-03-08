/**
 * BrowserSTT — in-browser speech-to-text using Transformers.js + Whisper.
 *
 * Runs whisper-tiny model entirely in the browser via ONNX Runtime.
 * No API keys, no server calls, completely free.
 *
 * Uses a Web Worker-like approach: creates a hidden iframe with the
 * Transformers.js module, then communicates via window.transformers global.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pipelineFn: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let whisperPipeline: any = null;

/** Load Transformers.js by creating a module script in a blob URL */
async function ensureTransformersLoaded(): Promise<void> {
    if (pipelineFn) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((window as any).__transformers_pipeline) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        pipelineFn = (window as any).__transformers_pipeline;
        return;
    }

    console.log('[BrowserSTT] Loading Transformers.js from CDN...');

    return new Promise<void>((resolve, reject) => {
        // Create an inline module script that imports from CDN
        const code = `
            import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
            env.allowLocalModels = false;
            window.__transformers_pipeline = pipeline;
            window.__transformers_env = env;
            window.dispatchEvent(new CustomEvent('__tjs_ready'));
        `;
        const blob = new Blob([code], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);

        const script = document.createElement('script');
        script.type = 'module';
        script.src = url;

        const onReady = () => {
            window.removeEventListener('__tjs_ready', onReady);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            pipelineFn = (window as any).__transformers_pipeline;
            if (pipelineFn) {
                console.log('[BrowserSTT] Transformers.js loaded successfully');
                URL.revokeObjectURL(url);
                resolve();
            } else {
                reject(new Error('pipeline function not found after load'));
            }
        };

        window.addEventListener('__tjs_ready', onReady);

        script.onerror = (e) => {
            window.removeEventListener('__tjs_ready', onReady);
            URL.revokeObjectURL(url);
            console.error('[BrowserSTT] Script load error:', e);
            reject(new Error('Failed to load Transformers.js from CDN'));
        };

        // Timeout fallback
        setTimeout(() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if (!(window as any).__transformers_pipeline) {
                window.removeEventListener('__tjs_ready', onReady);
                URL.revokeObjectURL(url);
                reject(new Error('Transformers.js load timed out (30s)'));
            }
        }, 30000);

        document.head.appendChild(script);
    });
}

export class BrowserSTT {
    private ready = false;
    private loading = false;
    private onProgress: ((msg: string) => void) | null = null;

    setProgressCallback(cb: (msg: string) => void): void {
        this.onProgress = cb;
    }

    /** Initialize the Whisper pipeline. Downloads ~40MB model on first use. */
    async init(): Promise<void> {
        if (this.ready) return;
        if (this.loading) {
            while (this.loading) await new Promise(r => setTimeout(r, 200));
            return;
        }

        this.loading = true;

        try {
            this.onProgress?.('Loading speech engine...');
            console.log('[BrowserSTT] Starting init...');

            await ensureTransformersLoaded();

            this.onProgress?.('Downloading whisper-tiny (~40MB, cached after first load)...');
            console.log('[BrowserSTT] Creating whisper pipeline...');

            whisperPipeline = await pipelineFn(
                'automatic-speech-recognition',
                'Xenova/whisper-tiny.en',
                {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    progress_callback: (p: any) => {
                        if (p.status === 'progress' && p.progress) {
                            const pct = Math.round(p.progress);
                            this.onProgress?.(`Downloading model: ${pct}%`);
                            if (pct % 20 === 0) console.log(`[BrowserSTT] Download: ${pct}%`);
                        } else if (p.status === 'ready') {
                            console.log('[BrowserSTT] Model file ready');
                        }
                    },
                }
            );

            this.ready = true;
            this.onProgress?.('✅ Speech model ready');
            console.log('[BrowserSTT] ✅ Whisper-tiny initialized and ready!');
        } catch (err) {
            console.error('[BrowserSTT] ❌ Init failed:', err);
            this.onProgress?.(`❌ ${(err as Error).message}`);
            throw err;
        } finally {
            this.loading = false;
        }
    }

    get isReady(): boolean { return this.ready; }

    /**
     * Transcribe mono Float32Array audio.
     * Automatically resamples to 16kHz for Whisper.
     */
    async transcribe(audio: Float32Array, sampleRate: number): Promise<string> {
        if (!this.ready || !whisperPipeline) {
            throw new Error('BrowserSTT not initialized');
        }

        // Resample to 16kHz
        let samples = audio;
        if (sampleRate !== 16000) {
            samples = this.resample(audio, sampleRate, 16000);
        }

        const durSec = (samples.length / 16000).toFixed(1);
        console.log(`[BrowserSTT] Transcribing ${durSec}s (${samples.length} samples @ 16kHz)`);

        try {
            const result = await whisperPipeline(samples);

            const text = (result?.text || '').trim();
            console.log(`[BrowserSTT] → "${text}"`);
            return text;
        } catch (err) {
            console.error('[BrowserSTT] Transcription error:', err);
            throw err;
        }
    }

    /** Linear resampling */
    private resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
        const ratio = fromRate / toRate;
        const outLen = Math.round(input.length / ratio);
        const output = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
            const pos = i * ratio;
            const lo = Math.floor(pos);
            const hi = Math.min(lo + 1, input.length - 1);
            const frac = pos - lo;
            output[i] = input[lo] * (1 - frac) + input[hi] * frac;
        }
        return output;
    }
}
