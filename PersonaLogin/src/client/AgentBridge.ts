/**
 * AgentBridge — connects the AI Agent server (localhost:3333) to PersonaLogin.
 *
 * Polls the AI agent for behavior updates and translates them into
 * avatar movements via the PersonaLogin session (teleport / position changes).
 *
 * Flow:
 *   Dashboard chat → AI responds with text + action →
 *   AgentBridge picks it up → avatar moves in the RP1 metaverse
 */
export class AgentBridge {
    private agentUrl: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private loginClient: any;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private lastChatTimestamp = 0;
    private lastActionId = 0;
    private currentRotY = 0;
    private baseLat: number;
    private baseLon: number;
    private active = false;

    // Status callback for logging
    private onStatus: ((msg: string) => void) | null = null;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(loginClient: any, agentUrl = 'http://localhost:3333') {
        this.loginClient = loginClient;
        this.agentUrl = agentUrl;
        this.baseLat = 1;
        this.baseLon = 1;
    }

    /** Set a callback for status messages (shows in the PersonaLogin status panel). */
    setStatusCallback(cb: (msg: string) => void): void {
        this.onStatus = cb;
    }

    /** Start polling the AI agent server for updates. */
    start(): void {
        if (this.active) return;
        this.active = true;
        this.log('🤖 AgentBridge started — polling AI agent at ' + this.agentUrl);

        // Poll every 2 seconds for new actions
        this.pollTimer = setInterval(() => {
            void this.poll();
        }, 2000);
    }

    /** Stop polling. */
    stop(): void {
        this.active = false;
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        this.log('AgentBridge stopped');
    }

    /** Set the base position (lat/lon) the agent orbits around. */
    setBasePosition(lat: number, lon: number): void {
        this.baseLat = lat;
        this.baseLon = lon;
        this.log(`Base position set: lat=${lat}, lon=${lon}`);
    }

    // ─── Polling ────────────────────────────────────────────────────────────────

    private async poll(): Promise<void> {
        try {
            // 1. Check for new behavior/action updates from the AI agent status
            const statusResp = await fetch(`${this.agentUrl}/api/status`);
            if (!statusResp.ok) return;
            const status = await statusResp.json();

            // 2. Check for new chat messages (actions from AI responses)
            const chatResp = await fetch(`${this.agentUrl}/api/chat`);
            if (!chatResp.ok) return;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const chatLog: any[] = await chatResp.json();

            // Find newest agent message we haven't processed
            for (const entry of chatLog) {
                if (entry.role === 'agent' && entry.timestamp > this.lastChatTimestamp) {
                    this.lastChatTimestamp = entry.timestamp;

                    // Execute the action from the AI response
                    if (entry.action) {
                        this.log(`🎬 AI action: "${entry.action}" — "${entry.message?.substring(0, 60)}..."`);
                        this.executeAction(entry.action);
                    }
                }
            }

            // 3. Apply behavior mode updates (patrol/wander movement)
            if (status.behaviorState) {
                this.applyBehaviorState(status.behaviorState);
            }
        } catch {
            // Agent server might not be running — silently retry
        }
    }

    // ─── Action execution ──────────────────────────────────────────────────────

    private executeAction(action: string): void {
        const session = this.loginClient?.session;
        if (!session?.personaSession?.inWorld) {
            this.log('⚠️ No InWorldSession — cannot execute action');
            return;
        }

        switch (action) {
            case 'wave':
                this.log('👋 Avatar waving!');
                this.playWaveAnimation();
                break;

            case 'nod':
                this.log('🙂 Avatar nodding');
                this.playNodAnimation();
                break;

            case 'step_forward':
                this.log('🚶 Avatar stepping forward');
                this.playWalkAnimation(1);
                break;

            case 'step_back':
                this.log('🔙 Avatar stepping back');
                this.playWalkAnimation(-1);
                break;

            case 'turn_left':
                this.log('↩️ Avatar turning left');
                this.playTurnAnimation(-1);
                break;

            case 'turn_right':
                this.log('↪️ Avatar turning right');
                this.playTurnAnimation(1);
                break;

            case 'celebrate':
                this.log('🎉 Avatar celebrating!');
                this.playCelebrateAnimation();
                break;

            case 'idle':
            default:
                break;
        }
    }

    // ─── Animation playback ──────────────────────────────────────────────────────

    /** Wave: raise right hand and swing it side to side for ~2 seconds. */
    private playWaveAnimation(): void {
        const FRAMES = 20;
        const INTERVAL = 100; // ms per frame
        let frame = 0;

        const timer = setInterval(() => {
            if (frame >= FRAMES) { clearInterval(timer); return; }
            const t = frame / FRAMES;
            const swing = Math.sin(t * Math.PI * 4) * 0.15; // Side-to-side swing

            this.sendUpdate({
                bodyRotY: this.currentRotY,
                headPitch: 0.05,
                headYaw: 0.1,           // Looking slightly at waving hand
                handRightPos: [0.4 + swing, 0.4, 0.2],  // Raised + swinging
                handLeftPos: [-0.2, -0.6, -0.1],
                face: [30, 25, 22, 21], // "Happy" expression
            });
            frame++;
        }, INTERVAL);
    }

    /** Nod: bob head up and down for ~1.5 seconds. */
    private playNodAnimation(): void {
        const FRAMES = 15;
        const INTERVAL = 100;
        let frame = 0;

        const timer = setInterval(() => {
            if (frame >= FRAMES) { clearInterval(timer); return; }
            const t = frame / FRAMES;
            const nod = Math.sin(t * Math.PI * 3) * 0.2; // Up-down bob

            this.sendUpdate({
                bodyRotY: this.currentRotY,
                headPitch: nod,
                headYaw: 0,
                face: [26, 24, 22, 21],
            });
            frame++;
        }, INTERVAL);
    }

    /** Walk: take multiple small steps forward or backward. */
    private playWalkAnimation(direction: number): void {
        const STEPS = 10;
        const INTERVAL = 150;
        const STEP_SIZE = 0.000001;
        let step = 0;

        const timer = setInterval(() => {
            if (step >= STEPS) { clearInterval(timer); return; }
            const t = step / STEPS;

            // Move position
            this.baseLat += direction * STEP_SIZE * Math.cos(this.currentRotY);
            this.baseLon += direction * STEP_SIZE * Math.sin(this.currentRotY);

            // Natural arm swing while walking
            const armSwing = Math.sin(t * Math.PI * 4) * 0.15;

            this.sendUpdate({
                bodyRotY: this.currentRotY,
                headPitch: direction > 0 ? -0.02 : 0.02,  // Slight lean forward/back
                headYaw: 0,
                handLeftPos: [-0.2, -0.5 + armSwing, -0.1 + Math.abs(armSwing) * 0.3],
                handRightPos: [0.2, -0.5 - armSwing, -0.1 + Math.abs(armSwing) * 0.3],
            });

            // Update UI inputs
            const latInput = document.getElementById('teleport-latitude') as HTMLInputElement | null;
            const lonInput = document.getElementById('teleport-longitude') as HTMLInputElement | null;
            if (latInput) latInput.value = this.baseLat.toFixed(6);
            if (lonInput) lonInput.value = this.baseLon.toFixed(6);

            step++;
        }, INTERVAL);
    }

    /** Turn: smoothly rotate body left or right. */
    private playTurnAnimation(direction: number): void {
        const FRAMES = 8;
        const INTERVAL = 100;
        const TOTAL_ROTATION = (Math.PI / 4) * direction; // 45 degrees
        let frame = 0;

        const timer = setInterval(() => {
            if (frame >= FRAMES) { clearInterval(timer); return; }
            this.currentRotY += TOTAL_ROTATION / FRAMES;

            this.sendUpdate({
                bodyRotY: this.currentRotY,
                headYaw: direction * 0.15, // Look in turn direction
                headPitch: 0,
            });
            frame++;
        }, INTERVAL);
    }

    /** Celebrate: raise both hands, spin around, happy face. */
    private playCelebrateAnimation(): void {
        const FRAMES = 24;
        const INTERVAL = 120;
        let frame = 0;

        const timer = setInterval(() => {
            if (frame >= FRAMES) { clearInterval(timer); return; }
            const t = frame / FRAMES;

            // Spin a full 360 degrees
            const spinAngle = this.currentRotY + t * Math.PI * 2;

            // Bounce hands up and down
            const bounce = Math.sin(t * Math.PI * 6) * 0.1;

            this.sendUpdate({
                bodyRotY: spinAngle,
                headPitch: -0.1,          // Head tilted back (looking up, celebrating)
                headYaw: Math.sin(t * Math.PI * 4) * 0.15,
                handLeftPos: [-0.35, 0.35 + bounce, 0.05],   // Left hand raised
                handRightPos: [0.35, 0.35 + bounce, 0.05],   // Right hand raised
                face: [35, 28, 22, 21],   // Big smile
            });
            frame++;
        }, INTERVAL);
    }

    // ─── UPDATE sender ───────────────────────────────────────────────────────────

    private sendUpdate(anim: {
        bodyRotY?: number;
        headPitch?: number;
        headYaw?: number;
        handLeftPos?: [number, number, number];
        handRightPos?: [number, number, number];
        face?: number[];
    }): void {
        const inWorld = this.loginClient?.session?.personaSession?.inWorld;
        if (!inWorld) return;

        const celestialInput = document.getElementById('celestial-id') as HTMLInputElement | null;
        const celestialId = celestialInput?.value?.trim() || '104';

        const radiusInput = document.getElementById('teleport-radius') as HTMLInputElement | null;
        const radius = parseFloat(radiusInput?.value || '6371001');

        const [dx, dy, dz] = latLonToCartesianYUp(this.baseLat, this.baseLon, radius);

        inWorld.sendAnimatedUpdate(
            celestialId,
            { x: dx, y: dy, z: dz },
            anim
        );
    }

    // ─── Behavior state ────────────────────────────────────────────────────────

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private applyBehaviorState(_behaviorState: any): void {
        // Reserved for patrol/wander continuous movement
    }

    // ─── Helpers ────────────────────────────────────────────────────────────────

    private log(msg: string): void {
        console.log(`[AgentBridge] ${msg}`);
        this.onStatus?.(`[AgentBridge] ${msg}`);
    }
}

/**
 * Convert lat/lon (degrees) + radius to Y-up Cartesian [x, y, z].
 * Duplicated from LoginClient to keep AgentBridge self-contained.
 */
function latLonToCartesianYUp(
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
