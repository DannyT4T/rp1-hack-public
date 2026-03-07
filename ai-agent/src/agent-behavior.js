/**
 * AgentBehavior — controls autonomous movement patterns and action execution.
 * Generates position updates and animation states for the RP1 avatar.
 */
export class AgentBehavior {
    constructor(agentState) {
        this.state = agentState;
        this.mode = 'idle'; // idle, patrol, wander
        this.currentAction = null;
        this.actionQueue = [];
        this.patrolIndex = 0;
        this.idleTimer = 0;

        // Patrol waypoints (lat/lon offsets around default position)
        this.patrolWaypoints = [
            { lat: 0, lon: 0 },
            { lat: 0.0002, lon: 0 },
            { lat: 0.0002, lon: 0.0002 },
            { lat: 0, lon: 0.0002 },
        ];

        // Idle micro-movement parameters
        this.idleRotation = 0;
        this.idleAmplitude = 0.00001; // Very subtle position sway
        this.breathingPhase = 0;
    }

    setMode(mode) {
        this.mode = mode;
        this.patrolIndex = 0;
        console.log(`[AgentBehavior] Mode set to: ${mode}`);
    }

    getCurrentState() {
        return {
            mode: this.mode,
            currentAction: this.currentAction,
            patrolIndex: this.patrolIndex,
            queueLength: this.actionQueue.length,
        };
    }

    executeAction(actionName) {
        this.currentAction = actionName;
        this.actionQueue.push({
            action: actionName,
            startTime: Date.now(),
            duration: this._getActionDuration(actionName),
        });
        console.log(`[AgentBehavior] Executing action: ${actionName}`);
    }

    /**
     * Calculate the next avatar position/rotation update.
     * Called periodically to generate smooth movement.
     * Returns an update object for the RP1 UPDATE payload.
     */
    getNextUpdate() {
        const now = Date.now();

        // Process action queue
        this.actionQueue = this.actionQueue.filter(
            (a) => now - a.startTime < a.duration
        );
        this.currentAction = this.actionQueue.length > 0
            ? this.actionQueue[0].action
            : null;

        let positionDelta = { lat: 0, lon: 0 };
        let rotationY = 0;
        let headRotation = { pitch: 0, yaw: 0 };
        let faceExpression = [24, 23, 22, 21]; // neutral

        switch (this.mode) {
            case 'patrol':
                positionDelta = this._getPatrolDelta();
                rotationY = this._getPatrolRotation();
                break;
            case 'wander':
                positionDelta = this._getWanderDelta();
                rotationY = Math.random() * Math.PI * 2;
                break;
            case 'idle':
            default:
                positionDelta = this._getIdleDelta();
                headRotation = this._getIdleHeadMovement();
                break;
        }

        // Apply action-based modifications
        if (this.currentAction) {
            const actionMods = this._getActionModifiers(this.currentAction);
            rotationY += actionMods.rotationY;
            headRotation.pitch += actionMods.headPitch;
            headRotation.yaw += actionMods.headYaw;
            faceExpression = actionMods.face || faceExpression;
        }

        return {
            positionDelta,
            rotationY,
            headRotation,
            faceExpression,
            handLeft: this._getHandPosition(this.currentAction, 'left'),
            handRight: this._getHandPosition(this.currentAction, 'right'),
        };
    }

    _getActionDuration(action) {
        const durations = {
            wave: 3000,
            nod: 1500,
            turn_left: 1000,
            turn_right: 1000,
            step_forward: 2000,
            step_back: 2000,
            celebrate: 4000,
            idle: 0,
        };
        return durations[action] || 2000;
    }

    _getPatrolDelta() {
        const waypoint = this.patrolWaypoints[this.patrolIndex];
        // Slowly advance to next waypoint
        this.idleTimer++;
        if (this.idleTimer > 100) { // Change waypoint every ~100 ticks
            this.patrolIndex = (this.patrolIndex + 1) % this.patrolWaypoints.length;
            this.idleTimer = 0;
        }
        return { lat: waypoint.lat, lon: waypoint.lon };
    }

    _getPatrolRotation() {
        const angles = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
        return angles[this.patrolIndex] || 0;
    }

    _getWanderDelta() {
        const maxDelta = 0.0001;
        return {
            lat: (Math.random() - 0.5) * maxDelta,
            lon: (Math.random() - 0.5) * maxDelta,
        };
    }

    _getIdleDelta() {
        // Subtle breathing/swaying motion
        this.breathingPhase += 0.02;
        return {
            lat: Math.sin(this.breathingPhase) * this.idleAmplitude,
            lon: Math.cos(this.breathingPhase * 0.7) * this.idleAmplitude * 0.5,
        };
    }

    _getIdleHeadMovement() {
        this.breathingPhase += 0.01;
        return {
            pitch: Math.sin(this.breathingPhase * 0.5) * 0.05, // Subtle head bob
            yaw: Math.sin(this.breathingPhase * 0.3) * 0.08,   // Subtle look around
        };
    }

    _getActionModifiers(action) {
        const mods = {
            wave: {
                rotationY: 0,
                headPitch: 0.1,
                headYaw: 0,
                face: [30, 23, 22, 21], // Slightly "happier" expression
            },
            nod: {
                rotationY: 0,
                headPitch: Math.sin(Date.now() / 200) * 0.15,
                headYaw: 0,
                face: [24, 23, 22, 21],
            },
            turn_left: {
                rotationY: -Math.PI / 4,
                headPitch: 0,
                headYaw: -0.2,
                face: null,
            },
            turn_right: {
                rotationY: Math.PI / 4,
                headPitch: 0,
                headYaw: 0.2,
                face: null,
            },
            step_forward: {
                rotationY: 0,
                headPitch: -0.05,
                headYaw: 0,
                face: null,
            },
            step_back: {
                rotationY: 0,
                headPitch: 0.05,
                headYaw: 0,
                face: null,
            },
            celebrate: {
                rotationY: 0,
                headPitch: -0.1,
                headYaw: Math.sin(Date.now() / 150) * 0.2,
                face: [35, 28, 22, 21], // "Happy" expression
            },
            idle: {
                rotationY: 0,
                headPitch: 0,
                headYaw: 0,
                face: null,
            },
        };
        return mods[action] || mods.idle;
    }

    _getHandPosition(action, side) {
        const isLeft = side === 'left';
        const baseX = isLeft ? -0.2 : 0.2;

        if (action === 'wave') {
            // Wave animation — raise one hand
            const waveHeight = Math.sin(Date.now() / 200) * 0.1;
            if (!isLeft) {
                return { x: 0.3, y: 0.2 + waveHeight, z: 0.1 }; // Right hand raised + waving
            }
        }

        if (action === 'celebrate') {
            // Both hands up
            const bounce = Math.sin(Date.now() / 150) * 0.05;
            return { x: baseX * 1.5, y: 0.3 + bounce, z: 0 };
        }

        // Default: hands at sides
        return { x: baseX, y: -0.6, z: -0.1 };
    }
}
