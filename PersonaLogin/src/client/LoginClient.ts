// MV is a global namespace populated by side-effect imports in LnG.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const MV: any;
import { createLnGClient, ILnGClient, LnGUser, LnGPersona, GUEST_EMAIL } from "../mv/LnG.js";
import { UserSession } from "./UserSession.js";
import { ConnectionState } from "../types/index.js";
import { VoiceConversation } from "./VoiceConversation.js";

/** Credentials exported so callers can reference the same type. */
export interface LoginCredentials {
  email: string;
  password: string;
  remember?: boolean;
}

/** Time (ms) to wait for the RUser model's onReadyState + Child_Enum to complete. */
const PERSONA_ENUM_WAIT_MS = 500;

/**
 * LoginClient — drives the RP1 login UI in index.html.
 *
 * Uses MV LnG (Log-n-Go) for authentication instead of direct HTTP calls.
 * LnG manages all communication with RP1 servers and token exchange internally.
 *
 * Login flow:
 *   1. Member/guest credentials → pLnG.Login() → LnGUser (with persona list)
 *   2. Show persona picker → user picks or auto-pick first persona
 *   3. userSession.pickPersona(id) → PersonaSession → InWorld
 *
 * 2FA flow:
 *   pLnG.Login() invokes the finalizationHandler when a code is required.
 *   LoginClient shows the 2FA route and resolves the pending promise once
 *   the user submits the code.
 */
export class LoginClient {
  private _pLnG: ILnGClient;
  private userSession: UserSession | null = null;
  private pendingUser: LnGUser | null = null;
  private avatarUpdateActive = false;
  private voiceConversation: VoiceConversation;

  constructor(_container: HTMLElement) {
    this._pLnG = createLnGClient();
    this.voiceConversation = new VoiceConversation('http://localhost:3333');
    this.voiceConversation.setStatusCallback((msg) => this.appendStatus(`🎙️ ${msg}`));
    this.voiceConversation.setActionCallback((action) => {
      this.appendStatus(`🎬 AI action: ${action}`);
      // TODO: wire to AgentBridge.executeAction when bridge is active
    });
    this.voiceConversation.init();
    this.bindUI();
  }

  // ─── Public getters ────────────────────────────────────────────────────────

  /**
   * Public accessor for pLnG instance.
   * Required by UserSession and PersonaSession constructors.
   */
  get pLnG(): ILnGClient {
    return this._pLnG;
  }

  /**
   * Returns the active UserSession once authenticated, or `null` before login.
   * Use `userSession.personaSession?.inWorld?.audio` to reach the audio manager.
   */
  get session(): UserSession | null {
    return this.userSession;
  }

  // ─── UI helpers ────────────────────────────────────────────────────────────

  private el<T extends HTMLElement>(id: string): T | null {
    return document.getElementById(id) as T | null;
  }

  private showRoute(id: string): void {
    const routes = [
      "not-logged-in-route",
      "guest-sign-in-route",
      "login-route",
      "persona-picker-route",
      "tfa-route",
    ];
    for (const r of routes) {
      const el = this.el(r);
      if (el) el.classList.toggle("d-none", r !== id);
    }
  }

  private showSection(section: "login" | "session"): void {
    const loginSection = this.el("login-section");
    const sessionSection = this.el("session-section");
    if (loginSection) loginSection.classList.toggle("d-none", section !== "login");
    if (sessionSection) sessionSection.classList.toggle("d-none", section !== "session");
  }

  private updateStatusBadge(type: "pending" | "success" | "error" | "logged-in"): void {
    const badge = document.querySelector<HTMLElement>("#status-panel .status-badge");
    if (!badge) return;
    badge.className = `status-badge ${type}`;
    const labels: Record<string, string> = {
      pending: "Pending",
      success: "Connected",
      error: "Error",
      "logged-in": "Logged In",
    };
    badge.textContent = labels[type] ?? type;
  }

  private appendStatus(message: string): void {
    const content = this.el("status-content");
    if (!content) return;
    const line = document.createElement("div");
    const now = new Date().toLocaleTimeString();
    line.textContent = `[${now}] ${message}`;
    content.appendChild(line);
    content.scrollTop = content.scrollHeight;
  }

  private updateSessionInfo(): void {
    const info = this.el("session-info");
    if (!info || !this.userSession) return;

    const session = this.userSession;
    info.innerHTML = `<pre>${JSON.stringify(
      {
        userId: session.userId,
        displayName: session.username,
        personas: session.ownPersonaList.map((p) => ({ id: p.id, name: p.displayName })),
        connectionState: session.state,
      },
      null,
      2
    )}</pre>`;
  }

  // ─── Persona picker ────────────────────────────────────────────────────────

  /**
   * Auto-pick the first persona without showing the picker UI.
   */
  private showPersonaPicker(user: LnGUser): void {
    this.pendingUser = user;

    if (user.personas.length > 0) {
      this.appendStatus(`Auto-picking persona "${user.personas[0].displayName}".`);
      void this.onPersonaPicked(user.personas[0].id).catch((err) => {
        this.updateStatusBadge("error");
        this.appendStatus(`Persona error: ${(err as Error).message}`);
      });
    } else {
      this.appendStatus("No personas found. Create a new persona to continue.");
      this.showRoute("persona-picker-route");
    }
  }

  private async onPersonaPicked(personaId: string): Promise<void> {
    if (!this.pendingUser) return;
    const user = this.pendingUser;
    this.pendingUser = null;

    this.userSession = new UserSession(user);
    await this.userSession.connect();

    this.appendStatus(`Entering world with persona ${personaId}…`);
    try {
      await this.userSession.pickPersona(personaId);
      this.onSessionStarted();
    } catch (err) {
      this.updateStatusBadge("error");
      this.appendStatus(`Persona error: ${(err as Error).message}`);
    }
  }

  private onSessionStarted(): void {
    if (!this.userSession) return;

    const displayNameEl = this.el("user-display-name");
    if (displayNameEl) displayNameEl.textContent = this.userSession.username;

    this.showSection("session");
    this.updateStatusBadge("logged-in");
    this.updateSessionInfo();
    this.appendStatus(
      `Session started as "${this.userSession.username}" (${this.userSession.userId})`
    );

    // Wire RP1 audio to voice conversation for broadcast
    const audioMgr = this.userSession?.personaSession?.inWorld?.audio;
    if (audioMgr) {
      this.voiceConversation.setAudioManager(audioMgr);
    }

    // Wire InWorldSession so voice conversation can send audio via UPDATE payload
    const inWorld = this.userSession?.personaSession?.inWorld;
    if (inWorld) {
      this.voiceConversation.setInWorldSession(inWorld);
    }
  }

  // ─── Event binding ─────────────────────────────────────────────────────────

  private bindUI(): void {
    // Navigation between login views
    this.el("login-guest-button")?.addEventListener("click", () => {
      this.showRoute("guest-sign-in-route");
    });
    this.el("login-or-create-button")?.addEventListener("click", () => {
      this.showRoute("login-route");
    });
    this.el("guest-cancel-button")?.addEventListener("click", () => {
      this.showRoute("not-logged-in-route");
    });
    this.el("login-back-button")?.addEventListener("click", () => {
      this.showRoute("not-logged-in-route");
    });

    // Guest login form
    this.el("guest-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.handleGuestLogin();
    });

    // Member login form
    this.el("login-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const email =
        (this.el<HTMLInputElement>("login-email")?.value ?? "").trim();
      const password = this.el<HTMLInputElement>("login-password")?.value ?? "";
      const remember =
        this.el<HTMLInputElement>("login-remember")?.checked ?? false;
      if (!email || !password) return;
      void this.handleMemberLogin({ email, password, remember });
    });

    // Password visibility toggle
    this.el("vis-login-password")?.addEventListener("click", () => {
      const pw = this.el<HTMLInputElement>("login-password");
      if (!pw) return;
      pw.type = pw.type === "password" ? "text" : "password";
    });

    // Persona picker — create new persona button
    this.el("create-persona-button")?.addEventListener("click", () => {
      void this.handleCreatePersona();
    });

    // 2FA form
    this.el("tfa-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const code = (this.el<HTMLInputElement>("tfa-code")?.value ?? "").trim();
      if (!code) return;
      this.submitTfaCode(code);
    });

    // Logout
    this.el("logout-button-main")?.addEventListener("click", () => {
      void this.handleLogout();
    });

    // Single teleport button
    this.el("teleport-now-button")?.addEventListener("click", () => {
      this.handleTeleport();
    });

    // Avatar update toggle button
    this.el("teleport-button")?.addEventListener("click", () => {
      this.handleAvatarUpdateToggle();
    });

    // Disconnect button — cleanly remove avatar from the world
    this.el("disconnect-button")?.addEventListener("click", () => {
      this.handleDisconnect();
    });

    // Lat/lon single step buttons (± 0.000001 — fine)
    this.el("lat-decr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-latitude", -0.000001);
    });
    this.el("lat-incr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-latitude", 0.000001);
    });
    this.el("lon-decr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-longitude", -0.000001);
    });
    this.el("lon-incr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-longitude", 0.000001);
    });

    // Double step buttons (± 0.00001 — bigger jump)
    this.el("lat-decr2")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-latitude", -0.00001);
    });
    this.el("lat-incr2")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-latitude", 0.00001);
    });
    this.el("lon-decr2")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-longitude", -0.00001);
    });
    this.el("lon-incr2")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-longitude", 0.00001);
    });

    // Radius fine-tuning increment/decrement buttons (±1.0 m)
    this.el("radius-decr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-radius", -1.0);
    });
    this.el("radius-incr")?.addEventListener("click", () => {
      this.adjustLatLon("teleport-radius", 1.0);
    });

    // Location presets
    document.querySelectorAll<HTMLElement>(".location-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const celestial = btn.dataset["celestial"] ?? "";
        const lat = btn.dataset["lat"] ?? "0";
        const lon = btn.dataset["lon"] ?? "0";
        const radius = btn.dataset["radius"] ?? "6371000";
        this.setTeleportInputs(celestial, lat, lon, radius);
        this.handleTeleport();
      });
    });

    // ─── Audio controls ────────────────────────────────────────────────────────

    // Deaf toggle (mute incoming audio playback)
    let isDeaf = false;
    this.el("audio-deaf-toggle")?.addEventListener("click", () => {
      isDeaf = !isDeaf;
      const audio = this.session?.personaSession?.inWorld?.audio;
      audio?.deafOutput(isDeaf);
      const icon = this.el("audio-deaf-icon");
      if (icon) icon.className = isDeaf ? 'fa-solid fa-volume-xmark' : 'fa-solid fa-volume-high';
      this.appendStatus(isDeaf ? '🔇 Audio muted' : '🔊 Audio unmuted');
    });

    // Mic toggle (mute outgoing mic) — muted by default
    let isMicMuted = true;
    this.el("audio-mic-toggle")?.addEventListener("click", () => {
      isMicMuted = !isMicMuted;
      const audio = this.session?.personaSession?.inWorld?.audio;
      audio?.muteLocalMic(isMicMuted);
      const icon = this.el("audio-mic-icon");
      if (icon) icon.className = isMicMuted ? 'fa-solid fa-microphone-slash' : 'fa-solid fa-microphone';
      this.appendStatus(isMicMuted ? '🔇 Mic muted' : '🎤 Mic unmuted');
    });

    // Volume slider
    this.el("audio-volume-slider")?.addEventListener("input", (e) => {
      const val = parseInt((e.target as HTMLInputElement).value);
      const label = this.el("audio-volume-label");
      if (label) label.textContent = `${val}%`;
      // Adjust gain on the audio player
      const player = this.session?.personaSession?.inWorld?.audio?.getAudioPlayer();
      if (player) {
        const gainNode = (player as any)?.gainNode ?? (player as any)?.pGain;
        if (gainNode?.gain) {
          gainNode.gain.value = val / 100;
        }
      }
    });

    // ─── Follow Player ──────────────────────────────────────────────────────────

    // Go To Followed — instant teleport to followed persona's location
    this.el("goto-followed-btn")?.addEventListener("click", () => {
      if (!this.followOverridePosition) {
        this.appendStatus('⚠️ Not following anyone — start following first');
        return;
      }
      const p = this.followOverridePosition;
      this.appendStatus(`🎯 Teleporting to followed persona → [${p.celestial}] x=${p.x.toFixed(1)} y=${p.y.toFixed(1)} z=${p.z.toFixed(1)}`);
      this.userSession?.teleportTo(p.celestial, { x: p.x, y: p.y, z: p.z });
    });
    let followTimer: ReturnType<typeof setInterval> | null = null;

    // Click on nearby persona buttons to auto-fill the ID input
    document.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.nearby-persona-btn') as HTMLElement;
      if (btn?.dataset['id']) {
        const input = this.el<HTMLInputElement>('follow-persona-id');
        if (input) input.value = btn.dataset['id'];
        this.appendStatus(`📋 Selected persona ${btn.dataset['id']}`);
      }
    });

    // Find button — one-shot FIND to test if persona ID exists
    this.el("find-persona-btn")?.addEventListener("click", () => {
      const targetId = this.el<HTMLInputElement>("follow-persona-id")?.value?.trim();
      if (!targetId) { this.appendStatus('⚠️ Enter a persona ID first'); return; }
      this.findPersona(targetId);
    });

    // Follow toggle — uses proximity data instead of FIND
    this.el("follow-toggle")?.addEventListener("click", () => {
      const statusEl = this.el("follow-status");
      const btn = this.el<HTMLButtonElement>("follow-toggle");
      if (followTimer) {
        // Stop following
        clearInterval(followTimer);
        followTimer = null;
        this.followTickCount = 0;
        this.followOverridePosition = null;
        this.closeFollowModel();
        if (btn) btn.innerHTML = '<i class="fa-solid fa-location-crosshairs"></i> Follow';
        if (statusEl) statusEl.textContent = 'Not following';
        this.appendStatus('🛑 Stopped following');
        return;
      }
      const targetId = this.el<HTMLInputElement>("follow-persona-id")?.value?.trim();
      if (!targetId) { this.appendStatus('⚠️ Enter a persona ID first'); return; }

      // Auto-start avatar updates if not already active (required for visibility)
      if (!this.avatarUpdateActive) {
        this.appendStatus('🔄 Auto-starting avatar updates for follow mode...');
        this.handleAvatarUpdateToggle();
      }

      // Try to open RPersona model for cross-zone tracking
      this.openFollowModel(targetId);

      if (btn) btn.innerHTML = '<i class="fa-solid fa-stop"></i> Stop Following';
      if (statusEl) statusEl.textContent = `Following persona ${targetId}...`;
      this.appendStatus(`🎯 Following persona ${targetId}`);
      // Poll follow data every 1 second
      followTimer = setInterval(() => {
        this.followTick(targetId);
      }, 1000);
      this.followTick(targetId); // immediate first attempt
    });

    // Clear status log
    this.el("clear-status-btn")?.addEventListener("click", () => {
      const content = this.el("status-content");
      if (content) content.innerHTML = "";
    });
  }

  // ─── Auth handlers ─────────────────────────────────────────────────────────

  /**
   * Member login — calls pLnG.Login(MV.MVMF.Encode({ contact, password, remember }), finalizationHandler).
   * MV LnG handles all HTTP communication with RP1 servers internally.
   */
  private async handleMemberLogin(credentials: LoginCredentials): Promise<void> {
    const btn = this.el<HTMLButtonElement>("login-button");
    if (btn) btn.disabled = true;

    this.updateStatusBadge("pending");
    this.appendStatus("Connecting to RP1 via MV LnG…");

    try {
      const encoded = MV.MVMF.Encode({ contact: credentials.email, password: credentials.password, remember: credentials.remember });
      const user = await this._pLnG.Login(
        encoded,
        (resolve2FA) => {
          this.appendStatus("2FA required — enter confirmation code.");
          this.showTfaRoute(resolve2FA);
        }
      );
      this.appendStatus(`Authenticated as "${user.displayName}".`);
      this.updateStatusBadge("success");

      this.pendingUser = user;
      this.userSession = new UserSession(user);
      await this.userSession.connect();

      // Wait for personas to be enumerated by onReadyState/Child_Enum
      await new Promise<void>((resolve) => setTimeout(resolve, PERSONA_ENUM_WAIT_MS));

      const personas = this.userSession.ownPersonaList;
      if (personas.length > 0) {
        this.appendStatus(`Auto-picking persona "${personas[0].displayName}".`);
        try {
          await this.userSession.pickPersona(personas[0].id);
          this.onSessionStarted();
        } catch (err) {
          this.updateStatusBadge("error");
          this.appendStatus(`Persona error: ${(err as Error).message}`);
        }
      } else {
        this.appendStatus("No personas found. Create a new persona to continue.");
        this.showRoute("persona-picker-route");
      }
    } catch (err) {
      this.updateStatusBadge("error");
      this.appendStatus(`Login error: ${(err as Error).message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /**
   * Guest login — calls pLnG.Login(MV.MVMF.Encode({ contact: GUEST_EMAIL, password: GUEST_EMAIL })).
   * MV LnG requires both contact and password fields to initiate an anonymous session.
   * Guests skip RPERSONA_OPEN and go directly to RPERSONA_ENTER via pickPersona().
   */
  private async handleGuestLogin(): Promise<void> {
    const btn = this.el<HTMLButtonElement>("guest-join-button");
    if (btn) btn.disabled = true;

    this.updateStatusBadge("pending");
    this.appendStatus("Connecting to RP1 as guest via MV LnG…");

    try {
      const user = await this._pLnG.Login(MV.MVMF.Encode({ contact: GUEST_EMAIL, password: GUEST_EMAIL }));
      this.appendStatus(`Guest session started.`);
      this.updateStatusBadge("success");

      this.userSession = new UserSession(user);
      await this.userSession.connect();

      // Wait for personas to be enumerated by onReadyState/Child_Enum
      await new Promise<void>((resolve) => setTimeout(resolve, PERSONA_ENUM_WAIT_MS));

      const personaId = this.userSession.ownPersonaList[0]?.id ?? "0";
      this.appendStatus(`Opening persona ${personaId}…`);
      await this.userSession.pickPersona(personaId);
      this.onSessionStarted();
    } catch (err) {
      this.updateStatusBadge("error");
      this.appendStatus(`Guest login error: ${(err as Error).message}`);
      if (this.userSession) {
        await this.userSession.disconnect();
        this.userSession = null;
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  private async handleCreatePersona(): Promise<void> {
    if (!this.pendingUser) return;

    const user = this.pendingUser;
    this.userSession = new UserSession(user);
    await this.userSession.connect();

    this.appendStatus(`Opening persona…`);
    try {
      await this.userSession.pickPersona("0");
      this.onSessionStarted();
    } catch (err) {
      this.updateStatusBadge("error");
      this.appendStatus(`Open persona error: ${(err as Error).message}`);
    }
  }

  private async handleLogout(): Promise<void> {
    this.avatarUpdateActive = false;
    const btn = this.el<HTMLButtonElement>("teleport-button");
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-satellite-dish"></i> Start Avatar Updates';
      btn.classList.remove("active");
    }

    await this._pLnG.Logout();
    if (this.userSession) {
      await this.userSession.disconnect();
      this.userSession = null;
    }
    this.pendingUser = null;

    this.showSection("login");
    this.showRoute("not-logged-in-route");
    this.updateStatusBadge("pending");
    this.appendStatus("Logged out.");
  }

  // ─── 2FA ───────────────────────────────────────────────────────────────────

  private pendingTfaResolve: ((code: string) => void) | null = null;

  private showTfaRoute(resolve2FA: (code: string) => void): void {
    this.pendingTfaResolve = resolve2FA;
    const codeInput = this.el<HTMLInputElement>("tfa-code");
    if (codeInput) codeInput.value = "";
    this.showRoute("tfa-route");
  }

  private submitTfaCode(code: string): void {
    if (!this.pendingTfaResolve) return;
    const resolve = this.pendingTfaResolve;
    this.pendingTfaResolve = null;
    this.appendStatus("Submitting 2FA code…");
    resolve(code);
  }

  // ─── Teleport ──────────────────────────────────────────────────────────────

  private adjustLatLon(inputId: string, delta: number): void {
    const input = this.el<HTMLInputElement>(inputId);
    if (!input) return;
    const current = parseFloat(input.value) || 0;
    // Use 6 decimal places for lat/lon, 4 for radius
    const decimals = inputId.includes('radius') ? 4 : 6;
    input.value = (current + delta).toFixed(decimals);
  }

  private handleAvatarUpdateToggle(): void {
    this.avatarUpdateActive = !this.avatarUpdateActive;
    const btn = this.el<HTMLButtonElement>("teleport-button");

    if (this.avatarUpdateActive) {
      if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-satellite-dish"></i> Avatar Updates Sending Active';
        btn.classList.add("active");
      }
      console.log('[LoginClient] Registering avatar update callback (pTime-driven)');
      this.userSession?.personaSession?.setAvatarUpdateCallback(() => {
        try {
          this.sendAvatarUpdate();
        } catch (err) {
          console.error('[LoginClient] sendAvatarUpdate error:', err);
        }
      });
    } else {
      if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-satellite-dish"></i> Start Avatar Updates';
        btn.classList.remove("active");
      }
      console.log('[LoginClient] Clearing avatar update callback');
      this.userSession?.personaSession?.setAvatarUpdateCallback(null);
    }
  }

  // When following, this stores the Cartesian position to send on every tick
  private followOverridePosition: { celestial: string; x: number; y: number; z: number } | null = null;

  private sendAvatarUpdate(): void {
    // If following, use the follow override position instead of teleport inputs
    if (this.followOverridePosition) {
      const p = this.followOverridePosition;
      this.userSession?.teleportTo(p.celestial, { x: p.x, y: p.y, z: p.z });
      return;
    }

    const celestial =
      (this.el<HTMLInputElement>("celestial-id")?.value ?? "").trim();
    const lat = parseFloat(
      this.el<HTMLInputElement>("teleport-latitude")?.value ?? "0"
    );
    const lon = parseFloat(
      this.el<HTMLInputElement>("teleport-longitude")?.value ?? "0"
    );
    const radius = parseFloat(
      this.el<HTMLInputElement>("teleport-radius")?.value ?? "0"
    );

    if (!celestial || isNaN(lat) || isNaN(lon) || isNaN(radius)) return;

    const [dx, dy, dz] = latLonToCartesianYUp(lat, lon, radius);
    this.userSession?.teleportTo(celestial, { x: dx, y: dy, z: dz });
  }

  private setTeleportInputs(
    celestial: string,
    lat: string,
    lon: string,
    radius: string
  ): void {
    const set = (id: string, val: string): void => {
      const el = this.el<HTMLInputElement>(id);
      if (el) el.value = val;
    };
    set("celestial-id", celestial);
    set("teleport-latitude", lat);
    set("teleport-longitude", lon);
    set("teleport-radius", radius);
  }

  private handleTeleport(): void {
    const celestial =
      (this.el<HTMLInputElement>("celestial-id")?.value ?? "").trim();
    const lat = parseFloat(
      this.el<HTMLInputElement>("teleport-latitude")?.value ?? "0"
    );
    const lon = parseFloat(
      this.el<HTMLInputElement>("teleport-longitude")?.value ?? "0"
    );
    const radius = parseFloat(
      this.el<HTMLInputElement>("teleport-radius")?.value ?? "0"
    );

    if (!celestial || isNaN(lat) || isNaN(lon) || isNaN(radius)) {
      this.appendStatus("Teleport: invalid coordinates.");
      return;
    }

    const [dx, dy, dz] = latLonToCartesianYUp(lat, lon, radius);

    const fmt = (n: number): string => n.toFixed(2);
    const elDx = this.el("coord-dx");
    const elDy = this.el("coord-dy");
    const elDz = this.el("coord-dz");
    if (elDx) elDx.textContent = fmt(dx);
    if (elDy) elDy.textContent = fmt(dy);
    if (elDz) elDz.textContent = fmt(dz);

    const elCelestial = this.el("current-celestial");
    const elPosition = this.el("current-position");
    if (elCelestial) elCelestial.textContent = celestial;
    if (elPosition) {
      elPosition.textContent = `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? "E" : "W"}, ${radius}m`;
    }

    // Send teleport via persona puppet if in-world session is active
    this.userSession?.teleportTo(celestial, { x: dx, y: dy, z: dz });

    this.appendStatus(
      `Teleport → ${celestial} lat=${lat} lon=${lon} radius=${radius}m`
    );
    this.updateSessionInfo();
  }

  // ─── Disconnect ──────────────────────────────────────────────────────────────

  private async handleDisconnect(): Promise<void> {
    this.appendStatus('🔌 Leaving world...');

    // Stop avatar updates if active
    if (this.avatarUpdateActive) {
      this.handleAvatarUpdateToggle();
    }

    // Only disconnect the persona from the world, keep the login session alive
    const personaSession = this.session?.personaSession;
    if (personaSession) {
      try {
        await personaSession.disconnect();
        this.appendStatus('✅ Left the world (still logged in)');
      } catch (err) {
        this.appendStatus(`⚠️ Leave error: ${(err as Error).message}`);
      }
    }

    // Reset teleport UI but keep login state
    const btn = this.el<HTMLButtonElement>('teleport-button');
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-satellite-dish"></i> Start Avatar Updates';
      btn.classList.remove('active');
    }
    this.avatarUpdateActive = false;
  }

  // ─── Follow Player ──────────────────────────────────────────────────────────

  /**
   * One-shot FIND: look up a persona's current position.
   * Uses the Request/callback pattern to auto-fill twRPersonaIx.
   */
  private findPersona(targetId: string): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pRPersona = this.session?.personaSession?.pRPersona as any;
    if (!pRPersona?.Request) {
      this.appendStatus('⚠️ Not in-world — cannot FIND');
      return;
    }
    this.appendStatus(`🔍 Finding persona ${targetId}...`);

    try {
      const pIAction = pRPersona.Request('FIND');
      if (!pIAction) {
        this.appendStatus('❌ FIND action not available');
        return;
      }
      pIAction.pRequest.twRPersonaIx_Find = parseInt(targetId, 10);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pIAction.Send(null, (pIA: any) => {
        const result = pIA.GetResult();
        if (result !== 0) {
          this.appendStatus(`❌ FIND failed for ${targetId} (result: ${result})`);
          const statusEl = this.el("follow-status");
          if (statusEl) statusEl.textContent = `Persona ${targetId} — error ${result}`;
          return;
        }
        const resp = pIA.pResponse;
        this.appendStatus(`✅ Found persona ${targetId}!`);
        console.log('[LoginClient] FIND response:', resp);
        if (resp?.pState) {
          const state = resp.pState;
          console.log('[LoginClient] FIND pState:', state);
          const posHead = state.pPosition_Head;
          if (posHead) {
            const pos = posHead.pRelative?.vPosition;
            const celestial = posHead.pParent?.twObjectIx;
            if (pos) {
              this.appendStatus(`📍 Position: celestial=${celestial}, dX=${pos.dX?.toFixed(2)}, dY=${pos.dY?.toFixed(2)}, dZ=${pos.dZ?.toFixed(2)}`);
            }
          }
        }
      });
    } catch (err) {
      this.appendStatus(`❌ FIND error: ${(err as Error).message}`);
      console.error('[LoginClient] FIND error:', err);
    }
  }

  /**
   * Find a target persona and teleport near them.
   */
  private findAndFollow(targetId: string): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pRPersona = this.session?.personaSession?.pRPersona as any;
    if (!pRPersona?.Request) return;

    try {
      const pIAction = pRPersona.Request('FIND');
      if (!pIAction) return;
      pIAction.pRequest.twRPersonaIx_Find = parseInt(targetId, 10);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pIAction.Send(null, (pIA: any) => {
        const result = pIA.GetResult();
        if (result !== 0) return;

        const resp = pIA.pResponse;
        const state = resp?.pState;
        const posHead = state?.pPosition_Head;
        if (!posHead) return;

        const pos = posHead.pRelative?.vPosition;
        const celestialId = String(posHead.pParent?.twObjectIx ?? '104');
        if (!pos) return;

        // Offset slightly so we're near them but not on top
        const OFFSET = 5.0;
        this.userSession?.teleportTo(celestialId, {
          x: (pos.dX ?? 0) + OFFSET,
          y: pos.dY ?? 0,
          z: pos.dZ ?? 0,
        });

        const statusEl = this.el("follow-status");
        if (statusEl) {
          statusEl.textContent = `Following ${targetId} on ${celestialId}`;
        }
      });
    } catch {
      // Silently retry on next poll
    }
  }

  /**
   * Follow a target using live proximity data (no FIND needed).
   * Reads the target's position from the nearbyPersonas map and teleports nearby.
   */
  private followTickCount = 0;

  private followFromProximity(targetId: string): void {
    this.followTickCount++;
    try {
      const inWorld = this.session?.personaSession?.inWorld;
      if (!inWorld) {
        this.appendStatus('⚠️ Not in-world — cannot follow');
        return;
      }

      const id = parseInt(targetId, 10);
      const pos = inWorld.nearbyPersonas.get(id);
      const mapSize = inWorld.nearbyPersonas.size;

      if (!pos) {
        if (this.followTickCount % 10 === 1) {
          this.appendStatus(`⚠️ ${targetId} not in proximity — make sure both avatars are on the same map`);
        }
        const statusEl = this.el("follow-status");
        if (statusEl) statusEl.textContent = `⚠️ ${targetId} not nearby — same map required`;
        return;
      }

      const tx = Number(pos.x) + 3.0;
      const ty = Number(pos.y);
      const tz = Number(pos.z);
      const celestial = String(Number(pos.celestial) || 104);

      if (tx === 3 && ty === 0 && tz === 0) {
        const statusEl = this.el("follow-status");
        if (statusEl) statusEl.textContent = `⏳ Waiting for position from ${targetId}...`;
        return;
      }

      // Log every 5th tick to avoid spam
      const label = this.followModelName || targetId;
      if (this.followTickCount % 5 === 1) {
        this.appendStatus(`📍 Tick ${this.followTickCount}: ${label} → [${celestial}] x=${tx.toFixed(1)} y=${ty.toFixed(1)} z=${tz.toFixed(1)}`);
      }

      // Set the follow override so EVERY tick sends this position
      this.followOverridePosition = { celestial, x: tx, y: ty, z: tz };

      const statusEl = this.el("follow-status");
      if (statusEl) {
        statusEl.textContent = `✅ Following ${label} | tick #${this.followTickCount}`;
      }
    } catch (err) {
      this.appendStatus(`❌ Follow error: ${(err as Error).message}`);
      console.error('[Follow] Error:', err);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private followModel: any = null;
  private followModelName = '';

  private openFollowModel(targetId: string): void {
    this.closeFollowModel();
    try {
      const pLnG = this.userSession?.personaSession?.pLnGClient;
      if (!pLnG) {
        this.appendStatus('⚠️ pLnG unavailable — using proximity-only mode');
        return;
      }
      const model = pLnG.Model_Open('RPersona', targetId);
      if (model) {
        this.followModel = model;
        // Try to read the persona's name from the model state
        const name = model.pName;
        if (name?.wsForename || name?.wsSurname) {
          this.followModelName = `${name.wsForename || ''} ${name.wsSurname || ''}`.trim();
          this.appendStatus(`📡 Model opened for "${this.followModelName}" (${targetId}) — cross-zone tracking enabled`);
        } else {
          this.appendStatus(`📡 Model opened for persona ${targetId} — cross-zone tracking enabled`);
        }
      } else {
        this.appendStatus('⚠️ Could not open model — using proximity-only mode');
      }
    } catch (err) {
      this.appendStatus(`⚠️ Model open failed: ${(err as Error).message} — using proximity-only`);
    }
  }

  private closeFollowModel(): void {
    if (this.followModel) {
      try {
        this.followModel.Detach?.(this);
      } catch { /* ignore */ }
      this.followModel = null;
      this.followModelName = '';
    }
  }

  private followTick(targetId: string): void {
    this.followTickCount++;
    try {
      // Strategy 1: Try model for name (cross-zone), but use proximity for position
      // The RPersona model state has entry position, not live position
      // Live position comes from the proximity system

      // Use proximity data for live position (most reliable)
      this.followFromProximity(targetId);
    } catch (err) {
      this.appendStatus(`❌ Follow error: ${(err as Error).message}`);
      console.error('[Follow] Error:', err);
    }
  }
}

export function latLonToCartesianYUp(
  latDeg: number,
  lonDeg: number,
  radius: number
): [number, number, number] {
  const lat = latDeg * Math.PI / 180;
  const lon = lonDeg * Math.PI / 180;

  const cosLat = Math.cos(lat);

  const x = radius * cosLat * Math.sin(lon);
  const y = radius * Math.sin(lat);
  const z = radius * cosLat * Math.cos(lon);

  return [x, y, z];
}