import { Session } from "../base/Session.js";
import { ConnectionState, PersonaInfo } from "../types/index.js";
import { PersonaPuppet } from "../avatar/PersonaPuppet.js";
import type { PersonaSession } from "../client/PersonaSession.js";
import { ProximityAudioManager } from "../audio/ProximityAudioManager.js";
import { AudioVisualizer } from "../client/AudioVisualizer.js";

/**
 * InWorldSession - integrates the active persona with the RP1 world environment.
 * Manages the PersonaPuppet avatar, world-level event handling, and proximity
 * audio playback via ProximityAudioManager.
 */
export class InWorldSession extends Session {
  private personaInfo: PersonaInfo;
  private puppet: PersonaPuppet | null = null;
  readonly personaSession: PersonaSession;
  private audioManager: ProximityAudioManager | null = null;
  private visualizer: AudioVisualizer | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pTime: any = null;

  /** Map of nearby persona IDs → last position seen. */
  public nearbyPersonas: Map<number, { x: number; y: number; z: number; celestial: number }> = new Map();

  constructor(personaInfo: PersonaInfo, personaSession: PersonaSession) {
    super();
    this.personaInfo = personaInfo;
    this.personaSession = personaSession;
  }

  get avatar(): PersonaPuppet | null {
    return this.puppet;
  }

  /** Returns the active ProximityAudioManager, or null before connect(). */
  get audio(): ProximityAudioManager | null {
    return this.audioManager;
  }

  async connect(): Promise<void> {
    this.setState(ConnectionState.EnteringWorld);

    this.puppet = new PersonaPuppet(this.personaInfo, this);
    await this.puppet.spawn();

    // Start proximity audio: receives encoded audio from the server and plays
    // it back through the local Web Audio API (AudioContext).
    const pLnG = this.personaSession.pLnGClient;
    if (pLnG) {
      this.audioManager = new ProximityAudioManager(pLnG);
      this.audioManager.start();
      this.audioManager.muteLocalMic(true); // Mute mic by default

      // Attach proximity listener to track nearby persona IDs
      const proximity = this.audioManager.getProximity();
      if (proximity) {
        this.setupProximityListener(proximity);
      }

      // Attach the waveform visualizer if the container element is present
      const vizContainer = document.getElementById('audio-visualizer-container');
      if (vizContainer) {
        this.visualizer = new AudioVisualizer(vizContainer);
        this.visualizer.attachAudioSource(this.audioManager);
      }
    } else {
      console.warn('[InWorldSession] pLnGClient unavailable; proximity audio disabled');
    }

    // Open the Time model and attach for periodic tick notifications.
    // pTime sends onTick() callbacks on every internal tick, which we use to
    // drive throttled avatar-position updates (replacing the non-ticking pRPersona).
    const pClient = pLnG?.pClient ?? null;
    this.pTime = pClient?.Time_Open?.() ?? null;
    if (this.pTime) {
      this.pTime.Attach(this);
      console.log('[InWorldSession] pTime opened and attached for tick-driven avatar updates');
    } else {
      console.warn('[InWorldSession] pTime unavailable; avatar updates will not fire');
    }

    this.setState(ConnectionState.InWorld);
  }

  async disconnect(): Promise<void> {
    if (this.pTime) {
      this.pTime.Detach(this);
      this.pTime = null;
    }

    if (this.visualizer) {
      this.visualizer.dispose();
      this.visualizer = null;
    }

    if (this.audioManager) {
      this.audioManager.stop();
      this.audioManager = null;
    }

    if (this.puppet) {
      await this.puppet.despawn();
      this.puppet = null;
    }
    this.setState(ConnectionState.Disconnected);
  }

  /**
   * Called by pTime on each internal tick when this session is attached via
   * `pTime.Attach(this)`. Delegates to PersonaSession's onTick() handler
   * so avatar-update callbacks fire within the MVRP event loop (not from
   * setInterval or manual calls).
   */
  private lastServerTime = 0;

  onTick(pNotice: any): void {
    this.lastServerTime = pNotice.pData.tmServer;
    try {
      this.personaSession.onTick();
    } catch (err) {
      console.error('[InWorldSession] onTick delegation error:', err);
    }
  }

  public teleportTo(celestialId: string, position: { x: number; y: number; z: number }): void {
    this.sendAnimatedUpdate(celestialId, position, {});
  }

  /**
   * Send a full avatar UPDATE with animation parameters.
   * Supports body rotation, head movement, hand positions, and face expressions.
   */
  public sendAnimatedUpdate(
    celestialId: string,
    position: { x: number; y: number; z: number },
    anim: {
      bodyRotY?: number;         // Body Y rotation in radians
      headPitch?: number;        // Head pitch (nod up/down)
      headYaw?: number;          // Head yaw (look left/right)
      handLeftPos?: [number, number, number];   // [x, y, z] relative
      handRightPos?: [number, number, number];  // [x, y, z] relative
      face?: number[];           // 4-byte face expression
    }
  ): void {
    if (!this.personaSession || !this.personaSession.pRPersona) {
      console.error('[InWorldSession] No PersonaSession or pRPersona for update');
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pRPersona = this.personaSession.pRPersona as any;

      const tmStamp: number = this.lastServerTime || Date.now();

      // RP1 base orientation: 90° around X-axis = [0.7071068, 0, 0, 0.7071068]
      // We compose Y-axis rotation ON TOP of this base
      const bodyRotY = anim.bodyRotY ?? 0;
      const bsy = Math.sin(bodyRotY / 2);
      const bcy = Math.cos(bodyRotY / 2);
      // Multiply: baseQuat * yRotQuat
      // base = [0.7071068, 0, 0, 0.7071068], yRot = [0, bsy, 0, bcy]
      const bx = 0.7071068;
      const bw = 0.7071068;
      const bodyQuat = [
        bx * bcy,            // x
        bw * bsy,            // y
        -bx * bsy,           // z  (cross product term)
        bw * bcy,            // w
      ];

      // Head rotation: compose pitch/yaw on top of base orientation
      const pitch = anim.headPitch ?? 0;
      const yaw = anim.headYaw ?? 0;
      const hpx = Math.sin(pitch / 2);
      const hpc = Math.cos(pitch / 2);
      const hyx = Math.sin(yaw / 2);
      const hyc = Math.cos(yaw / 2);
      // Compose: baseQuat * pitchQuat * yawQuat (approximation for small angles)
      const headQuat = [
        bx * hpc * hyc + bw * hpx * hyc,   // x
        bw * hpc * hyx - bx * hpx * hyx,   // y
        -bx * hpc * hyx + bw * hpx * hyx,  // z
        bw * hpc * hyc - bx * hpx * hyc,   // w
      ];

      // Hand positions (defaults: arms at sides)
      const handL = anim.handLeftPos ?? [-0.2, -0.6, -0.1];
      const handR = anim.handRightPos ?? [0.2, -0.6, -0.1];

      // Face expression
      const face = anim.face ?? [24, 23, 22, 21];

      const updatePayload = {
        tmStamp,
        pState: {
          bControl: 0,
          bVolume: 0,
          wFlag: 0,
          bSerial_A: 0,
          bSerial_B: 0,
          wOrder: 0,
          bCoordSys: 156,
          pPosition_Head: {
            pParent: {
              twObjectIx: Number(celestialId),
              wClass: 71,
            },
            pRelative: {
              vPosition: {
                dX: position.x,
                dY: position.y,
                dZ: position.z,
              },
            },
          },
          pRotation_Head: {
            dwV: pRPersona.Quat_Encode(headQuat),
          },
          pRotation_Body: {
            dwV: pRPersona.Quat_Encode(bodyQuat),
          },
          pPosition_Hand_Left: {
            dwV: pRPersona.Vect_Encode(handL),
          },
          pRotation_Hand_Left: {
            dwV: pRPersona.Quat_Encode([0, 0, 0, 1]),
          },
          pPosition_Hand_Right: {
            dwV: pRPersona.Vect_Encode(handR),
          },
          pRotation_Hand_Right: {
            dwV: pRPersona.Quat_Encode([0, 0, 0, 1]),
          },
          bHand_Left: Array.from(new Uint8Array(6)),
          bHand_Right: Array.from(new Uint8Array(6)),
          bFace: face,
        },
        wSamples: 0,
        wCodec: 0,
        wSize: 0,
        abData: new Uint8Array(0),
      };

      pRPersona.Send('UPDATE', updatePayload);
    } catch (err) {
      console.error('[InWorldSession] Animated UPDATE failed:', err);
    }
  }

  /**
   * Send an avatar UPDATE with embedded audio data.
   * 
   * Per the RP1 UPDATE payload spec:
   *   wSamples = 375 (24000 Hz / 64 slices per sec)
   *   wCodec   = 0 (uncompressed PCM16)
   *   wSize    = 750 (375 × 2 bytes)
   *   abData   = Uint8Array of Int16 PCM samples (little-endian)
   * 
   * @param audioChunk  Int16Array of exactly 375 samples (one slice)
   */
  public sendAudioUpdate(audioChunk: Int16Array): void {
    if (!this.personaSession || !this.personaSession.pRPersona) {
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pRPersona = this.personaSession.pRPersona as any;
      const tmStamp: number = this.lastServerTime || Date.now();

      // Get current avatar position from puppet
      const puppet = this.puppet;
      const transform = puppet?.getTransform() ?? { x: 0, y: 0, z: 0, rotY: 0 };

      // Body rotation 
      const sinHalf = Math.sin(transform.rotY / 2);
      const cosHalf = Math.cos(transform.rotY / 2);

      // Base RP1 orientation: 90° around X
      const bx = 0.7071068;
      const bw = 0.7071068;
      const bodyQuat = [
        bx * cosHalf,
        bw * sinHalf,
        -bx * sinHalf,
        bw * cosHalf,
      ];

      // Convert Int16Array → Uint8Array (same underlying bytes)
      const abData = new Uint8Array(audioChunk.buffer, audioChunk.byteOffset, audioChunk.byteLength);

      pRPersona.Send('UPDATE', {
        tmStamp,
        pState: {
          bControl: 0,
          bVolume: 80,           // Non-zero volume = speaking
          wFlag: 0,
          bSerial_A: 0,
          bSerial_B: 0,
          wOrder: 0,
          bCoordSys: 156,
          pPosition_Head: {
            pParent: { twObjectIx: 104, wClass: 71 },
            pRelative: {
              vPosition: {
                dX: transform.x,
                dY: transform.y,
                dZ: transform.z,
              },
            },
          },
          pRotation_Head: { dwV: pRPersona.Quat_Encode([bx, 0, 0, bw]) },
          pRotation_Body: { dwV: pRPersona.Quat_Encode(bodyQuat) },
          pPosition_Hand_Left: { dwV: pRPersona.Vect_Encode([-0.2, -0.6, -0.1]) },
          pRotation_Hand_Left: { dwV: pRPersona.Quat_Encode([0, 0, 0, 1]) },
          pPosition_Hand_Right: { dwV: pRPersona.Vect_Encode([0.2, -0.6, -0.1]) },
          pRotation_Hand_Right: { dwV: pRPersona.Quat_Encode([0, 0, 0, 1]) },
          bHand_Left: Array.from(new Uint8Array(6)),
          bHand_Right: Array.from(new Uint8Array(6)),
          bFace: [24, 23, 22, 21],
        },
        wSamples: audioChunk.length,   // 375
        wCodec: 0,                      // uncompressed PCM16
        wSize: audioChunk.byteLength,   // 750
        abData: abData,
      });
    } catch (err) {
      console.error('[InWorldSession] Audio UPDATE failed:', err);
    }
  }

  // ─── Proximity Listener ────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private setupProximityListener(proximity: any): void {
    // Create a listener object with methods matching the Proximity event names
    const listener = {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onAvatarUpdate: (pNotice: any) => {
        try {
          const data = pNotice?.pData;
          if (!data) return;
          // The update contains SBA_RProximity_Avatar_Update_Ex with twRPersonaIx
          const update = data.SBA_RProximity_Avatar_Update_Ex;
          if (update?.twRPersonaIx !== undefined) {
            const id = Number(update.twRPersonaIx);
            const pos = update.pState?.pPosition_Head;
            const entry = {
              x: Number(pos?.pRelative?.vPosition?.dX ?? 0),
              y: Number(pos?.pRelative?.vPosition?.dY ?? 0),
              z: Number(pos?.pRelative?.vPosition?.dZ ?? 0),
              celestial: Number(pos?.pParent?.twObjectIx ?? 0),
            };
            this.nearbyPersonas.set(id, entry);
            this.updateNearbyUI();
          }
          // Also check for array of open avatars
          const openArr = data.aSBA_RProximity_Avatar_Open_Ex;
          if (Array.isArray(openArr)) {
            for (const av of openArr) {
              if (av?.twRPersonaIx !== undefined) {
                const id = Number(av.twRPersonaIx);
                if (!this.nearbyPersonas.has(id)) {
                  this.nearbyPersonas.set(id, { x: 0, y: 0, z: 0, celestial: 0 });
                }
              }
            }
            this.updateNearbyUI();
          }
        } catch {
          // ignore parse errors
        }
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onAvatarClose: (pNotice: any) => {
        try {
          const id = Number(pNotice?.pData?.twRPersonaIx);
          if (id) {
            this.nearbyPersonas.delete(id);
            this.updateNearbyUI();
            console.log(`[InWorldSession] Avatar left proximity: ${id}`);
          }
        } catch {
          // ignore
        }
      },
    };

    try {
      proximity.Attach(listener);
      console.log('[InWorldSession] Proximity listener attached — tracking nearby personas');
    } catch (err) {
      console.warn('[InWorldSession] Could not attach proximity listener:', err);
    }
  }

  private updateNearbyUI(): void {
    const el = document.getElementById('nearby-players-list');
    if (!el) return;
    if (this.nearbyPersonas.size === 0) {
      el.innerHTML = '<em style="opacity:0.6">No nearby players detected</em>';
      return;
    }
    const ownId = this.personaInfo?.personaId;
    const items = Array.from(this.nearbyPersonas.entries())
      .filter(([id]) => String(id) !== ownId)
      .map(([id]) => {
        return `<button class="btn btn-sm btn-outline-light nearby-persona-btn" data-id="${id}" style="margin:2px; font-size:11px;">🟢 ${id}</button>`;
      });
    el.innerHTML = items.length > 0 ? items.join('') : '<em style="opacity:0.6">Only you nearby</em>';
  }
}
