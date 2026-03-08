import 'dotenv/config';
import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { AIBrain } from './src/ai-brain.js';
import { AgentBehavior } from './src/agent-behavior.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3333;

// ─── State ──────────────────────────────────────────────────────────────────

const agentState = {
  connected: false,
  personality: process.env.AGENT_PERSONALITY || 'greeter',
  name: process.env.AGENT_NAME || 'Atlas',
  position: { lat: 37.7749, lon: -122.4194, radius: 6371000 }, // SF by default
  celestialId: '104',
  chatLog: [],
  status: 'idle',
  uptime: 0,
  startTime: null,
};

const aiBrain = new AIBrain({
  apiKey: process.env.CANOPY_WAVE_API_KEY,
  baseUrl: process.env.CANOPY_WAVE_BASE_URL,
  personality: agentState.personality,
  agentName: agentState.name,
  defaultModel: process.env.DEFAULT_MODEL || 'deepseek',
});

const agentBehavior = new AgentBehavior(agentState);

// ─── Middleware ──────────────────────────────────────────────────────────────

// CORS — allow PersonaLogin (localhost:8090) to call our API
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// ─── API Routes ─────────────────────────────────────────────────────────────

// Get agent status
app.get('/api/status', (req, res) => {
  res.json({
    ...agentState,
    uptime: agentState.startTime
      ? Math.floor((Date.now() - agentState.startTime) / 1000)
      : 0,
    behaviorState: agentBehavior.getCurrentState(),
    currentModel: aiBrain.getModel(),
  });
});

// Get available models
app.get('/api/models', (req, res) => {
  res.json({
    current: aiBrain.getModel(),
    available: aiBrain.getAvailableModels(),
  });
});

// Switch model
app.post('/api/model', (req, res) => {
  const { model } = req.body;
  if (!model) return res.status(400).json({ error: 'Model required' });
  const success = aiBrain.setModel(model);
  if (!success) return res.status(400).json({ error: 'Invalid model' });
  res.json({ success: true, model: aiBrain.getModel() });
});

// Get chat log
app.get('/api/chat', (req, res) => {
  res.json(agentState.chatLog.slice(-50));
});

// Send a message to the AI agent (simulate someone talking to it)
app.post('/api/chat', async (req, res) => {
  const { message, username } = req.body;
  if (!message) return res.status(400).json({ error: 'Message required' });

  const sender = username || 'Anonymous User';

  // Add user message to log
  agentState.chatLog.push({
    role: 'user',
    sender,
    message,
    timestamp: Date.now(),
  });

  try {
    // Get AI response
    const response = await aiBrain.chat(message, sender);

    // Add response to log
    agentState.chatLog.push({
      role: 'agent',
      sender: agentState.name,
      message: response.text,
      action: response.action,
      timestamp: Date.now(),
    });

    // Execute any actions the AI decided on
    if (response.action) {
      agentBehavior.executeAction(response.action);
    }

    res.json(response);
  } catch (err) {
    console.error('[Server] AI chat error:', err);
    res.status(500).json({ error: 'AI processing failed' });
  }
});

// Update agent personality
app.post('/api/personality', (req, res) => {
  const { personality } = req.body;
  if (!personality) return res.status(400).json({ error: 'Personality required' });

  agentState.personality = personality;
  aiBrain.setPersonality(personality);
  res.json({ success: true, personality });
});

// Update agent position
app.post('/api/position', (req, res) => {
  const { lat, lon, radius, celestialId } = req.body;
  if (lat !== undefined) agentState.position.lat = lat;
  if (lon !== undefined) agentState.position.lon = lon;
  if (radius !== undefined) agentState.position.radius = radius;
  if (celestialId !== undefined) agentState.celestialId = celestialId;
  res.json({ success: true, position: agentState.position });
});

// Toggle behavior patterns
app.post('/api/behavior', (req, res) => {
  const { mode } = req.body; // idle, patrol, wander, greet
  agentBehavior.setMode(mode);
  res.json({ success: true, mode });
});

// Clear chat log
app.delete('/api/chat', (req, res) => {
  agentState.chatLog = [];
  aiBrain.clearHistory();
  res.json({ success: true });
});

// Transcribe audio (for RP1 proximity audio → STT)
// Tries Canopy Wave Whisper first, falls back to Groq free Whisper
app.post('/api/transcribe', express.raw({ type: 'audio/*', limit: '5mb' }), async (req, res) => {
  try {
    const audioBuffer = req.body;
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: 'No audio data received' });
    }

    console.log(`[Transcribe] Received ${audioBuffer.length} bytes of audio`);

    // Try Canopy Wave first
    const canopyKey = process.env.CANOPY_WAVE_API_KEY;
    const canopyUrl = process.env.CANOPY_WAVE_BASE_URL || 'https://inference.canopywave.io/v1';

    // Try Groq (free Whisper API)
    const groqKey = process.env.GROQ_API_KEY;

    // Build form data helper
    const makeFormData = (model) => {
      const fd = new FormData();
      fd.append('file', new Blob([audioBuffer], { type: 'audio/wav' }), 'audio.wav');
      fd.append('model', model);
      fd.append('language', 'en');
      return fd;
    };

    // Attempt 1: Canopy Wave
    if (canopyKey) {
      try {
        const fd = makeFormData('whisper-large-v3');
        const r = await fetch(`${canopyUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${canopyKey}` },
          body: fd,
        });
        if (r.ok) {
          const data = await r.json();
          const text = data.text?.trim() || '';
          console.log(`[Transcribe] Canopy result: "${text}"`);
          return res.json({ text, source: 'canopy-whisper' });
        }
        console.warn(`[Transcribe] Canopy returned ${r.status}: ${await r.text()}`);
      } catch (e) {
        console.warn(`[Transcribe] Canopy error: ${e.message}`);
      }
    }

    // Attempt 2: Groq (free)
    if (groqKey) {
      try {
        const fd = makeFormData('whisper-large-v3-turbo');
        const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${groqKey}` },
          body: fd,
        });
        if (r.ok) {
          const data = await r.json();
          const text = data.text?.trim() || '';
          console.log(`[Transcribe] Groq result: "${text}"`);
          return res.json({ text, source: 'groq-whisper' });
        }
        console.warn(`[Transcribe] Groq returned ${r.status}: ${await r.text()}`);
      } catch (e) {
        console.warn(`[Transcribe] Groq error: ${e.message}`);
      }
    }

    return res.json({ text: '', error: 'No working STT service. Add GROQ_API_KEY to .env (free at console.groq.com)', source: 'none' });
  } catch (err) {
    console.error('[Transcribe] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── Start Server ───────────────────────────────────────────────────────────

app.listen(PORT, () => {
  agentState.startTime = Date.now();
  agentState.status = 'running';

  console.log('');
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║                                                        ║');
  console.log('║   🤖  RP1 AI AGENT — OPEN METAVERSE HACKATHON 2026    ║');
  console.log('║                                                        ║');
  console.log(`║   Agent Name:    ${agentState.name.padEnd(38)}║`);
  console.log(`║   Personality:   ${agentState.personality.padEnd(38)}║`);
  console.log(`║   Model:         ${aiBrain.getModel().name.padEnd(38)}║`);
  console.log(`║   Dashboard:     http://localhost:${String(PORT).padEnd(23)}║`);
  console.log('║                                                        ║');
  console.log('║   Open the dashboard in your browser to interact       ║');
  console.log('║   with the AI agent and monitor its behavior.          ║');
  console.log('║                                                        ║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');
});
