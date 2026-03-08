// MV is a global namespace populated by side-effect imports in LnG.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const MV: any;

import { AVStreamAudioPlayer } from './AVStreamAudioPlayer.js';
import type { AudioFrameCapture } from './AudioFrameCapture.js';
import { AudioFrameBuffer } from './AudioFrameBuffer.js';

/**
 * ProximityAudioManager – owns the MV.MVRP.Proximity instance and wires it to
 * the Web Audio API for local speaker playback.
 *
 * Lifecycle
 * ─────────
 *   const mgr = new ProximityAudioManager(pLnG);
 *   mgr.start();          // creates Proximity + AudioContext; call once in-world
 *   …avatar is active…
 *   mgr.stop();           // tears down Proximity + AudioContext on exit
 *
 * Audio pipeline
 * ──────────────
 *   Server → MV.MVRP.Proximity.onRecv_Request()
 *          → MV.MVRP.Audio.Output()           [decode codec 0 / codec 1]
 *          → AudioContext.destination          [basic speaker playback]
 *
 *   Additionally, an AVStreamAudioPlayer is created over the same AudioContext,
 *   providing a GainNode → PannerNode → destination chain for spatial audio.
 *   Callers that need per-source volume or 3-D positioning can obtain the player
 *   via getAudioPlayer() and route decoded buffers through it.
 *
 * Decode interception
 * ───────────────────
 *   MVRP routes decoded audio directly to the native/WASM speaker path,
 *   bypassing Web Audio API graph nodes.  To capture the raw PCM samples,
 *   setupDecodeInterception() wraps mvAudio.Decode[0] and mvAudio.Decode[1]
 *   so that whenever a frame is decoded the channelData is forwarded to a
 *   registered AudioFrameCapture instance.  Playback is unaffected.
 *
 *   registerDecodeCapture(capture)  – wire an AudioFrameCapture into the path
 *   unregisterDecodeCapture()       – remove the current capture
 *
 * PCM buffer access
 * ─────────────────
 *   getAudioBuffer()   – returns the live MVRP `m_Buffer` for direct PCM access
 *   getAudioMetadata() – returns sampleRate, samplesPerSlice, bytesPerSample
 *   These are available for advanced callers that need direct access to the
 *   MVRP internal buffer.
 *
 * Mute / deaf controls
 * ─────────────────────
 *   muteLocalMic(true)  – suppress microphone transmission to server
 *   deafOutput(true)    – suppress speaker output locally
 */
export class ProximityAudioManager {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pLnG: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private proximity: any = null;
  private audioPlayer: AVStreamAudioPlayer | null = null;
  private audioContext: AudioContext | null = null;
  private _started: boolean = false;
  private decodeFrameCapture: AudioFrameCapture | null = null;
  /** Pre-allocated interleaved scratch buffer for writeDecodedSamplesToCapture. */
  private decodeInterleavedBuffer: Float32Array = new Float32Array(0);

  // ── Destination-tap capture (reliable approach) ──
  private captureProcessor: ScriptProcessorNode | null = null;
  private captureGainNode: GainNode | null = null;
  private captureBuffer: AudioFrameBuffer | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private originalConnect: any = null;

  /**
   * @param pLnG  The active pLnG service client from the MSF fabric
   *              (i.e. `getPFabric().pLnG`).  Its `.pClient` property is the
   *              underlying MVIO service connection that the Proximity instance
   *              registers with to receive audio packets from the server.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(pLnG: any) {
    this.pLnG = pLnG;
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Initialise the proximity listener and start the audio engine.
   *
   * Idempotent: calling start() more than once has no effect.
   *
   * The MV.MVRP.Proximity instance registers itself with the service connection
   * to receive proximity packets (avatar positions and audio streams).  Audio
   * playback begins automatically when the server sends encoded audio frames;
   * no additional configuration is required for basic speaker output.
   */
  start(): void {
    if (this._started) return;

    const pClient = this.pLnG?.pClient;
    if (!pClient) {
      console.warn('[ProximityAudioManager] pLnG.pClient not available; audio will not start');
      return;
    }

    try {
      // Create the MV proximity listener. Its internal MV.MVRP.Audio instance
      // handles all decoding (both codec 0 PCM16 and codec 1 delta-compression)
      // and routes decoded samples to AudioContext.destination automatically.
      this.proximity = new MV.MVRP.Proximity(pClient);

      const mvAudio = this.proximity.GetAudio();

      // Start(false) → creates AudioContext without requesting microphone access.
      // Pass true instead if microphone capture is also required.
      mvAudio.Start(false);

      // Build the spatial audio layer on top of the same AudioContext so that
      // all nodes share the same sample clock.
      const ctx: AudioContext = mvAudio.m_pContext;
      if (ctx) {
        this.audioContext = ctx;
        this.audioPlayer = new AVStreamAudioPlayer(ctx);

        // Hook into MVRP decode to capture raw PCM samples
        this.setupDecodeInterception(mvAudio);

        // Set up reliable audio capture by intercepting AudioNode.connect
        this.setupDestinationCapture(ctx);

        console.log('[ProximityAudioManager] AVStreamAudioPlayer ready (sampleRate:', ctx.sampleRate, 'Hz)');
      }

      this._started = true;
      console.log('[ProximityAudioManager] Proximity audio started');
    } catch (err) {
      console.error('[ProximityAudioManager] Failed to start audio:', err);
    }
  }

  /**
   * Stop the audio engine and release all resources.
   *
   * Idempotent: calling stop() when not started has no effect.
   */
  stop(): void {
    if (!this._started) return;
    this._started = false;

    if (this.audioPlayer) {
      this.audioPlayer.disconnect();
      this.audioPlayer = null;
    }

    this.audioContext = null;

    if (this.proximity) {
      try {
        const mvAudio = this.proximity.GetAudio();
        mvAudio?.Stop();
        this.proximity.destructor();
      } catch (err) {
        console.warn('[ProximityAudioManager] Error during audio teardown:', err);
      }
      this.proximity = null;
    }

    console.log('[ProximityAudioManager] Proximity audio stopped');
  }

  // ─── Audio controls ───────────────────────────────────────────────────────

  /**
   * Mute or unmute local microphone transmission to the server.
   * Has no effect if audio has not been started or if capture was not enabled.
   *
   * @param muted  `true` to mute microphone output; `false` to unmute.
   */
  muteLocalMic(muted: boolean): void {
    this.proximity?.GetAudio()?.Mute(muted);
  }

  /**
   * Enable or disable speaker output (deaf mode).
   * When deafened, incoming audio packets are decoded but not played back.
   *
   * @param deaf  `true` to silence speaker output; `false` to restore it.
   */
  deafOutput(deaf: boolean): void {
    this.proximity?.GetAudio()?.Deaf(deaf);
  }

  // ── Mic audio processing controls (default OFF for clean RP1 audio) ──
  private micEchoCancellation = false;
  private micNoiseSuppression = false;
  private micAutoGainControl = false;

  /** Configure mic audio processing. Changes take effect next time mic is enabled. */
  setMicProcessing(opts: { echoCancellation?: boolean; noiseSuppression?: boolean; autoGainControl?: boolean }): void {
    if (opts.echoCancellation !== undefined) this.micEchoCancellation = opts.echoCancellation;
    if (opts.noiseSuppression !== undefined) this.micNoiseSuppression = opts.noiseSuppression;
    if (opts.autoGainControl !== undefined) this.micAutoGainControl = opts.autoGainControl;
    console.log(`[ProximityAudioManager] Mic processing: echo=${this.micEchoCancellation}, noise=${this.micNoiseSuppression}, agc=${this.micAutoGainControl}`);
  }

  /**
   * Enable the MVRP transmission pipeline for audio injection.
   * 
   * Instead of calling Capture() (which requires getUserMedia and mic permission),
   * we create a SILENT audio source and manually set up the ScriptProcessor
   * pipeline exactly like MVRP.onStream() does. This allows us to inject TTS
   * audio without needing microphone permission.
   * 
   * The pipeline created:
   *   OscillatorNode(0Hz) → MediaStreamDest → MediaStreamSource → ScriptProcessor
   *   (same structure as MVRP.onStream but with silent input instead of mic)
   */
  enableMicrophone(): void {
    if (!this.proximity) {
      console.warn('[ProximityAudioManager] Cannot enable mic — proximity not started');
      return;
    }
    const mvAudio = this.proximity.GetAudio();
    if (!mvAudio) {
      console.warn('[ProximityAudioManager] Cannot enable mic — no audio instance');
      return;
    }

    // If processor already exists, just unmute
    if (mvAudio.m_pNode_Processor) {
      console.log('[ProximityAudioManager] Processor already exists, unmuting');
      mvAudio.Mute(false);
      return;
    }

    // Ensure context exists (Start creates it)
    if (!mvAudio.m_pContext) {
      console.log('[ProximityAudioManager] Creating audio context...');
      mvAudio.Start(false); // false = don't call Capture/getUserMedia
    }

    const ctx: AudioContext = mvAudio.m_pContext;
    if (!ctx) {
      console.error('[ProximityAudioManager] Failed to create AudioContext');
      return;
    }

    // Create Init/buffer if not done
    if (!mvAudio.m_Buffer || !mvAudio.m_Buffer.asSample) {
      mvAudio.Init();
      mvAudio.m_Buffer.pArrayBuffer = new ArrayBuffer(mvAudio.m_Buffer.nBytes);
      mvAudio.m_Buffer.asSample = new Int16Array(mvAudio.m_Buffer.pArrayBuffer);
    }

    // Create a SILENT audio source (no mic permission needed!)
    // This mimics what onStream() does but with a silent stream
    const oscillator = ctx.createOscillator();
    oscillator.frequency.value = 0; // silent
    const silentDest = ctx.createMediaStreamDestination();
    oscillator.connect(silentDest);
    oscillator.start();

    // Set up the processor pipeline exactly like MVRP.onStream()
    mvAudio.m_pNode_Microphone = ctx.createMediaStreamSource(silentDest.stream);
    mvAudio.m_pNode_Processor = ctx.createScriptProcessor(mvAudio.m_Buffer.nSize, 1, 1);
    mvAudio.m_pNode_Processor.onaudioprocess = mvAudio.onAudioProcess.bind(mvAudio);
    mvAudio.m_pNode_Microphone.connect(mvAudio.m_pNode_Processor);
    mvAudio.m_pNode_Processor.connect(ctx.destination);

    // Mark as active so MVRP's Input() method processes audio
    mvAudio.m_pMedia = Promise.resolve(); // fake resolved promise
    mvAudio.m_Input.nCapture = ctx.currentTime;
    mvAudio.m_Input.bAudio = true; // prevent auto-release

    mvAudio.Mute(false);

    console.log('[ProximityAudioManager] ✅ Silent MVRP pipeline created — ready for TTS injection (no mic permission needed)');
  }

  /**
   * Returns the underlying MV.MVRP.Audio instance for advanced audio manipulation.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getMvAudio(): any {
    return this.proximity?.GetAudio() ?? null;
  }

  /**
   * Inject raw audio samples directly into MVRP's transmission buffer.
   * 
   * Instead of connecting to the ScriptProcessor (which MVRP auto-releases),
   * this writes Int16 samples DIRECTLY to m_Buffer.asSample — the ring buffer
   * that MVRP's Input() method reads from to encode and transmit.
   * 
   * The audio is resampled to MVRP's internal rate (24000 Hz) and fed in
   * real-time chunks to simulate live microphone input.
   *
   * @param samples   Mono Float32Array PCM audio  
   * @param sampleRate  Sample rate of the input audio
   * @returns Promise that resolves when all audio has been written
   */
  injectAudioToRP1(samples: Float32Array, sampleRate: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const mvAudio = this.getMvAudio();
      if (!mvAudio || !mvAudio.m_Buffer || !mvAudio.m_Buffer.asSample) {
        reject(new Error('MVRP buffer not available'));
        return;
      }

      // MVRP internal sample rate (from constructor: 24000)
      const mvrpRate: number = mvAudio.m_nSampleRate;
      const buffer = mvAudio.m_Buffer;

      // Resample input audio to MVRP's rate
      const ratio = mvrpRate / sampleRate;
      const outLen = Math.floor(samples.length * ratio);
      const resampled = new Int16Array(outLen);

      for (let i = 0; i < outLen; i++) {
        const srcIdx = i / ratio;
        const idx = Math.floor(srcIdx);
        const frac = srcIdx - idx;
        const a = samples[Math.min(idx, samples.length - 1)];
        const b = samples[Math.min(idx + 1, samples.length - 1)];
        const val = a + (b - a) * frac;
        // Float32 [-1, 1] → Int16 [-32767, 32767]
        resampled[i] = Math.max(-32767, Math.min(32767, Math.round(val * 32767)));
      }

      console.log(`[ProximityAudioManager] Direct buffer write: ${outLen} samples @ ${mvrpRate}Hz (${(outLen / mvrpRate).toFixed(1)}s)`);

      // Feed in real-time chunks (samplesPerSlice at sliceRate)
      const samplesPerSlice: number = mvAudio.m_nSamples_Slice; // 24000/64 = 375
      let writePos = 0;

      const feedInterval = setInterval(() => {
        // Keep bAudio true so MVRP doesn't auto-release
        if (mvAudio.m_Input) {
          mvAudio.m_Input.bAudio = true;
        }

        // Write one slice worth of samples  
        const end = Math.min(writePos + samplesPerSlice, outLen);
        for (let i = writePos; i < end; i++) {
          buffer.asSample[buffer.nTail % buffer.nCount] = resampled[i];
          buffer.nTail++;
          buffer.nLength++;
        }

        // Update audio amplitude stats so MVRP knows there's audio
        if (mvAudio.m_aStat && mvAudio.m_aStat[mvAudio.STAT_AUDIO_AMP]) {
          mvAudio.m_aStat[mvAudio.STAT_AUDIO_AMP].anValue = [1, 1, 1];
        }

        writePos = end;

        if (writePos >= outLen) {
          clearInterval(feedInterval);
          console.log('[ProximityAudioManager] Direct buffer write complete');
          resolve();
        }
      }, 1000 / 64); // 64 = sliceRate, so ~15.6ms per slice
    });
  }

  /**
   * Get MVRP's AudioContext for creating audio nodes.
   * Returns null if mic is not active.
   */
  getMvAudioContext(): AudioContext | null {
    const mvAudio = this.getMvAudio();
    return mvAudio?.m_pContext ?? null;
  }

  /**
   * Get MVRP's mic ScriptProcessor node for connecting audio sources.
   * Returns null if mic is not active.
   */
  getMvProcessor(): ScriptProcessorNode | null {
    const mvAudio = this.getMvAudio();
    return mvAudio?.m_pNode_Processor ?? null;
  }

  // ─── Accessors ────────────────────────────────────────────────────────────

  /**
   * Returns the AudioContext for this session, or `null` if audio has not
   * been started yet.
   */
  getAudioContext(): AudioContext | null {
    return this.audioContext;
  }

  /**
   * Returns the AVStreamAudioPlayer for this session, or `null` if audio has
   * not been started yet.
   *
   * Use the player to route additional decoded buffers through the
   * GainNode → PannerNode → destination spatial audio chain, or to adjust
   * per-stream volume and 3-D position.
   */
  getAudioPlayer(): AVStreamAudioPlayer | null {
    return this.audioPlayer;
  }

  /**
   * Returns the underlying MV.MVRP.Proximity instance, or `null` if audio has
   * not been started.  Exposed for advanced use (e.g. listening to proximity
   * events such as `onAvatarUpdate` or `onControl`).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getProximity(): any {
    return this.proximity;
  }

  /**
   * Connect an AudioFrameCapture instance to the audio stream.
   * Designed to be called after the player is available (i.e. after start()).
   * @param capture The AudioFrameCapture instance to wire in.
   */
  connectAudioCapture(capture: AudioFrameCapture): void {
    if (!this.audioPlayer) return;
    const node = capture.processorNode;
    if (node) {
      this.audioPlayer.connectTap(node);
    }
  }

  /**
   * Disconnect a previously wired AudioFrameCapture.
   * @param capture The AudioFrameCapture instance to disconnect.
   */
  disconnectAudioCapture(capture: AudioFrameCapture): void {
    if (!this.audioPlayer) return;
    const node = capture.processorNode;
    if (node) {
      this.audioPlayer.disconnectTap(node);
    }
  }

  /**
   * Register an AudioFrameCapture instance to receive decoded samples directly
   * from the MVRP decode stage.  The capture's ring buffer will be written with
   * interleaved stereo samples on every decode call.
   *
   * Call this after {@link start} to wire a capture into the decode path.
   * Only one capture may be registered at a time; calling again replaces any
   * previously registered capture.
   *
   * @param capture The AudioFrameCapture instance to wire in.
   */
  registerDecodeCapture(capture: AudioFrameCapture): void {
    this.decodeFrameCapture = capture;
  }

  /**
   * Unregister the current decode capture.
   * After this call, decoded samples are no longer forwarded to a capture
   * instance.  Playback is unaffected.
   */
  unregisterDecodeCapture(): void {
    this.decodeFrameCapture = null;
  }

  /**
   * Hook into MVRP's decode functions to intercept decoded PCM samples.
   * Wraps mvAudio.Decode[0] (codec 0 / PCM16) and mvAudio.Decode[1]
   * (codec 1 / delta) so that channelData is forwarded to the registered
   * {@link decodeFrameCapture} on every decode call.  The original decode
   * function is always called first so playback is unaffected.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private setupDecodeInterception(mvAudio: any): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const originalDecode0: any = mvAudio.Decode[0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const originalDecode1: any = mvAudio.Decode[1];

    // Arrow function so that `this` always refers to the ProximityAudioManager.
    // The mvAudio context is forwarded explicitly to the original function.
    const decodeInterceptor = (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mvAudioCtx: any,
      channelData: Float32Array[],
      wSamples: number,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      byteStream: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      originalFn: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ): any => {
      const result = originalFn.call(mvAudioCtx, channelData, wSamples, byteStream);

      // Write decoded samples to frame capture if registered
      if (this.decodeFrameCapture && channelData[0] && channelData[1]) {
        this.writeDecodedSamplesToCapture(channelData, wSamples);
      }

      return result;
    };

    mvAudio.Decode[0] = function (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this: any,
      channelData: Float32Array[],
      wSamples: number,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      byteStream: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ): any {
      return decodeInterceptor(this, channelData, wSamples, byteStream, originalDecode0);
    };

    mvAudio.Decode[1] = function (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this: any,
      channelData: Float32Array[],
      wSamples: number,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      byteStream: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ): any {
      return decodeInterceptor(this, channelData, wSamples, byteStream, originalDecode1);
    };
  }

  /**
   * Interleave stereo channelData (L, R, L, R …) and write the resulting
   * samples into the registered decode frame capture's ring buffer.
   *
   * @param channelData  Per-channel PCM arrays from the MVRP decoder.
   * @param wSamples     Number of valid samples in each channel array.
   */
  private writeDecodedSamplesToCapture(channelData: Float32Array[], wSamples: number): void {
    if (!this.decodeFrameCapture) return;

    const needed = wSamples * 2;
    if (this.decodeInterleavedBuffer.length < needed) {
      this.decodeInterleavedBuffer = new Float32Array(needed);
    }

    const left = channelData[0] as Float32Array;
    const right = channelData[1] as Float32Array;

    for (let i = 0; i < wSamples; i++) {
      this.decodeInterleavedBuffer[i * 2] = left[i];
      this.decodeInterleavedBuffer[i * 2 + 1] = right[i];
    }

    this.decodeFrameCapture.buffer.write(this.decodeInterleavedBuffer, 0, needed);
  }

  /**
   * Returns the live `m_Buffer` object from MVRP's internal audio decoder, or
   * `null` if audio has not been started.
   *
   * The returned object is a **live reference** updated in-place by MVRP as
   * each audio frame is decoded.  Copy data out of it promptly; do not hold
   * long-lived references to individual sub-fields.
   *
   * Buffer structure:
   * ```
   *   pArrayBuffer  – raw binary data          (ArrayBuffer | null)
   *   asSample      – decoded samples (float)  (number[] | null)
   *   nSize         – buffer capacity           (number)
   *   nBytes        – bytes currently used      (number)
   *   nCount        – sample count for slice    (number)
   *   nLength       – current data length       (number)
   *   nHead         – read head position        (number)
   *   nTail         – write tail position       (number)
   *   nSlice        – slice index, increments per decoded frame (number)
   * ```
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getAudioBuffer(): any | null {
    if (!this.proximity) return null;
    return this.proximity.GetAudio()?.m_Buffer ?? null;
  }

  /**
   * Returns audio stream metadata from MVRP, or `null` if audio has not been
   * started.
   *
   * @returns Object with:
   *   - `sampleRate`      – sample rate in Hz (typically 48000)
   *   - `samplesPerSlice` – decoded samples per frame slice (~960)
   *   - `bytesPerSample`  – bytes per sample (2 for PCM16, 4 for float32)
   */
  getAudioMetadata(): { sampleRate: number; samplesPerSlice: number; bytesPerSample: number } | null {
    if (!this.proximity) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mvrpAudio: any = this.proximity.GetAudio();
    if (!mvrpAudio) return null;
    return {
      sampleRate: mvrpAudio.m_nSampleRate ?? 48000,
      samplesPerSlice: mvrpAudio.m_nSamples_Slice ?? 960,
      bytesPerSample: mvrpAudio.m_nBytes_Sample ?? 2,
    };
  }

  /** Returns `true` if the audio engine is currently active. */
  get isStarted(): boolean {
    return this._started;
  }

  // ─── Destination-tap capture ──────────────────────────────────────────────

  /**
   * Returns the capture ring buffer that receives all audio going to speakers.
   * Used by VoiceConversation for RP1 World Audio mode.
   */
  getCaptureBuffer(): AudioFrameBuffer | null {
    return this.captureBuffer;
  }

  /**
   * Intercept all audio going to AudioContext.destination by monkey-patching
   * AudioNode.prototype.connect.  Creates a ScriptProcessorNode that captures
   * a copy of every audio node that connects to destination, writing the
   * interleaved stereo samples to a shared AudioFrameBuffer.
   *
   * This is the only reliable approach because MVRP routes audio to
   * ctx.destination internally, bypassing our custom audio graph.
   */
  private setupDestinationCapture(ctx: AudioContext): void {
    const sampleRate = ctx.sampleRate || 48000;

    // Create capture buffer (4 seconds of stereo audio)
    this.captureBuffer = new AudioFrameBuffer(
      sampleRate * 2 * 4, // capacity: 4s stereo
      sampleRate,
      2
    );

    // Create a GainNode as the capture tap point (unity gain)
    this.captureGainNode = ctx.createGain();
    this.captureGainNode.gain.value = 1.0;

    // Create ScriptProcessorNode to read audio from the gain node
    this.captureProcessor = ctx.createScriptProcessor(4096, 2, 2);

    const captureBuffer = this.captureBuffer;
    const interleavedBuf = new Float32Array(4096 * 2);

    this.captureProcessor.onaudioprocess = (event: AudioProcessingEvent) => {
      const input = event.inputBuffer;
      const numChannels = input.numberOfChannels;
      const len = input.length;

      if (numChannels >= 2) {
        const left = input.getChannelData(0);
        const right = input.getChannelData(1);
        for (let i = 0; i < len; i++) {
          interleavedBuf[i * 2] = left[i];
          interleavedBuf[i * 2 + 1] = right[i];
        }
        captureBuffer.write(interleavedBuf, 0, len * 2);
      } else if (numChannels === 1) {
        const ch = input.getChannelData(0);
        for (let i = 0; i < len; i++) {
          interleavedBuf[i * 2] = ch[i];
          interleavedBuf[i * 2 + 1] = ch[i];
        }
        captureBuffer.write(interleavedBuf, 0, len * 2);
      }

      // Pass through to output (silent output - don't add extra audio)
      for (let ch = 0; ch < event.outputBuffer.numberOfChannels; ch++) {
        event.outputBuffer.getChannelData(ch).fill(0);
      }
    };

    // Wire: captureGainNode → captureProcessor → ctx.destination
    // (The processor outputs silence so it doesn't add noise)
    this.captureGainNode.connect(this.captureProcessor);
    this.captureProcessor.connect(ctx.destination);

    // Monkey-patch AudioNode.prototype.connect to intercept connections to destination
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const realConnect = AudioNode.prototype.connect as any;
    this.originalConnect = realConnect;
    const destination = ctx.destination;
    const captureGain = this.captureGainNode;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    AudioNode.prototype.connect = function (this: AudioNode, dest: any, ...args: any[]) {
      // If connecting to destination, ALSO connect to our capture gain
      if (dest === destination && this !== captureGain && this !== (captureBuffer as unknown as AudioNode)) {
        try {
          realConnect.call(this, captureGain);
        } catch { /* node may not support multiple connections */ }
      }
      return realConnect.call(this, dest, ...args);
    };

    console.log('[ProximityAudioManager] Destination capture active — intercepting all audio to speakers');
  }
}
