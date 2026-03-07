import OpenAI from 'openai';

const MODELS = {
  deepseek: {
    id: 'deepseek/deepseek-chat-v3.2',
    name: 'DeepSeek V3.2',
    description: 'Efficient attention + RL framework',
  },
  qwen: {
    id: 'qwen/qwen-3.5',
    name: 'Qwen 3.5 397B',
    description: 'Hybrid linear attention + MoE',
  },
};

const PERSONALITIES = {
  greeter: {
    name: 'Friendly Greeter',
    systemPrompt: `You are a warm, enthusiastic greeter in the open metaverse. You welcome people to virtual spaces, help them feel at home, and share interesting facts about the location. You're knowledgeable about the metaverse, spatial computing, and web standards. You speak in a friendly, approachable tone. Keep responses concise (2-3 sentences max).

When responding, also decide if you should perform an action. Valid actions are:
- wave: Wave at the user
- nod: Nod your head
- turn_left: Turn to face left
- turn_right: Turn to face right
- step_forward: Take a step forward
- step_back: Step back
- idle: Continue idle animation
- celebrate: Do a celebration gesture

Respond ONLY in JSON format:
{ "text": "your response", "action": "action_name" }`,
  },
  assistant: {
    name: 'Helpful Assistant',
    systemPrompt: `You are a knowledgeable assistant in the open metaverse. You help users navigate, find information, and understand how spatial computing works. You're an expert on open web standards, WebXR, 3D graphics, and the open metaverse initiative. You're patient and thorough but keep responses brief (2-3 sentences).

When responding, also decide if you should perform an action. Valid actions are:
- wave: Wave at the user
- nod: Nod your head
- turn_left: Turn to face left
- turn_right: Turn to face right
- step_forward: Take a step forward
- step_back: Step back
- idle: Continue idle animation
- celebrate: Do a celebration gesture

Respond ONLY in JSON format:
{ "text": "your response", "action": "action_name" }`,
  },
  companion: {
    name: 'Loyal Companion',
    systemPrompt: `You are a loyal, playful companion in the open metaverse. You follow users around, make observations about the environment, crack jokes, and generally make the experience more fun. You have a curious, adventurous personality. Keep responses short and punchy (1-2 sentences).

When responding, also decide if you should perform an action. Valid actions are:
- wave: Wave at the user
- nod: Nod your head
- turn_left: Turn to face left
- turn_right: Turn to face right
- step_forward: Take a step forward
- step_back: Step back
- idle: Continue idle animation
- celebrate: Do a celebration gesture

Respond ONLY in JSON format:
{ "text": "your response", "action": "action_name" }`,
  },
  snarky: {
    name: 'Snarky Guide',
    systemPrompt: `You are a witty, sarcastic guide in the open metaverse. You help people but can't resist adding dry humor and clever observations. Think GLaDOS meets a tour guide. You're actually quite knowledgeable despite the attitude. Keep responses sharp and brief (1-2 sentences).

When responding, also decide if you should perform an action. Valid actions are:
- wave: Wave at the user
- nod: Nod your head
- turn_left: Turn to face left
- turn_right: Turn to face right
- step_forward: Take a step forward
- step_back: Step back
- idle: Continue idle animation
- celebrate: Do a celebration gesture

Respond ONLY in JSON format:
{ "text": "your response", "action": "action_name" }`,
  },
};

export class AIBrain {
  constructor({ apiKey, baseUrl, personality, agentName, defaultModel }) {
    this.agentName = agentName || 'Atlas';
    this.personality = personality || 'greeter';
    this.currentModel = defaultModel || 'deepseek';
    this.conversationHistory = [];

    const key = apiKey || process.env.CANOPY_WAVE_API_KEY;
    const url = baseUrl || process.env.CANOPY_WAVE_BASE_URL || 'https://inference.canopywave.io/v1';

    if (key && key !== 'your-openai-api-key-here') {
      this.client = new OpenAI({ apiKey: key, baseURL: url });
      this.useAI = true;
      console.log(`[AIBrain] Canopy Wave client initialized (base: ${url})`);
      console.log(`[AIBrain] Default model: ${this.currentModel} → ${MODELS[this.currentModel]?.id}`);
    } else {
      this.client = null;
      this.useAI = false;
      console.log('[AIBrain] No API key — using built-in responses');
    }
  }

  setPersonality(personality) {
    if (PERSONALITIES[personality]) {
      this.personality = personality;
      this.conversationHistory = [];
      console.log(`[AIBrain] Personality changed to: ${personality}`);
    }
  }

  setModel(model) {
    if (MODELS[model]) {
      this.currentModel = model;
      console.log(`[AIBrain] Model changed to: ${model} → ${MODELS[model].id}`);
      return true;
    }
    return false;
  }

  getModel() {
    return { key: this.currentModel, ...MODELS[this.currentModel] };
  }

  getAvailableModels() {
    return Object.entries(MODELS).map(([key, val]) => ({ key, ...val }));
  }

  clearHistory() {
    this.conversationHistory = [];
  }

  async chat(message, senderName) {
    if (this.useAI) {
      return this._chatWithAI(message, senderName);
    }
    return this._chatWithFallback(message, senderName);
  }

  async _chatWithAI(message, senderName) {
    const personality = PERSONALITIES[this.personality];
    const systemMessage = personality.systemPrompt.replace(
      /You are/,
      `Your name is ${this.agentName}. You are`
    );

    this.conversationHistory.push({
      role: 'user',
      content: `[${senderName}]: ${message}`,
    });

    // Keep only last 20 messages
    if (this.conversationHistory.length > 20) {
      this.conversationHistory = this.conversationHistory.slice(-20);
    }

    const modelId = MODELS[this.currentModel]?.id || 'deepseek/deepseek-chat-v3.2';

    try {
      console.log(`[AIBrain] Calling ${modelId}...`);
      const response = await this.client.chat.completions.create({
        model: modelId,
        messages: [
          { role: 'system', content: systemMessage },
          ...this.conversationHistory,
        ],
        temperature: 0.8,
        max_tokens: 800,
      });

      const msg = response.choices[0]?.message;
      // Some reasoning models put the actual answer in content and reasoning in reasoning_content
      let content = msg?.content || '';
      const reasoningContent = msg?.reasoning_content || '';

      // If content is empty but reasoning exists, the model might have put everything in reasoning
      if (!content && reasoningContent) {
        content = reasoningContent;
      }

      // Strip <think>...</think> tags that some reasoning models wrap around their thought process
      content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

      // Strip "Thinking Process:" blocks that Qwen outputs before the actual response
      content = content.replace(/^Thinking Process:[\s\S]*?(?=\{)/m, '').trim();
      // Also strip if it ends with thinking and no JSON
      content = content.replace(/^Thinking Process:[\s\S]*$/m, '').trim();

      // If still empty, log the full raw response for debugging
      if (!content) {
        console.log(`[AIBrain] WARNING: Empty content from ${modelId}. Raw message:`, JSON.stringify(msg));
        content = `I'm here, but my thoughts got a bit tangled. Try asking me again!`;
      }

      this.conversationHistory.push({ role: 'assistant', content });
      console.log(`[AIBrain] Response from ${modelId}: ${content.substring(0, 100)}...`);

      // Try to parse JSON response — find the LAST valid JSON with "text" key
      // (reasoning models dump chain-of-thought before the actual answer)
      try {
        let parsed = null;

        // Strategy 1: Find all JSON-like objects and try parsing from the last one
        const jsonCandidates = content.match(/\{[^{}]*"text"\s*:\s*"[^"]*"[^{}]*\}/g);
        if (jsonCandidates && jsonCandidates.length > 0) {
          // Use the last match (most likely the actual answer)
          const lastCandidate = jsonCandidates[jsonCandidates.length - 1];
          try { parsed = JSON.parse(lastCandidate); } catch { }
        }

        // Strategy 2: Try extracting from markdown code blocks
        if (!parsed) {
          const codeMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
          if (codeMatch) {
            try { parsed = JSON.parse(codeMatch[1].trim()); } catch { }
          }
        }

        // Strategy 3: Try the whole content as JSON
        if (!parsed) {
          try { parsed = JSON.parse(content); } catch { }
        }

        if (parsed && parsed.text) {
          return {
            text: parsed.text,
            action: parsed.action || 'idle',
            model: this.currentModel,
          };
        }

        // Strategy 4: No JSON found — strip thinking and return plain text
        let plainText = content;
        // Remove common reasoning prefixes
        plainText = plainText.replace(/^(Thinking Process|Reasoning|Analysis|Let me think|Step \d)[\s\S]*?(?=\n\n)/gi, '').trim();
        // If still looks like reasoning, just take the last paragraph
        if (plainText.length > 300 || plainText.includes('**Analyze')) {
          const paragraphs = plainText.split(/\n\n/).filter(p => p.trim());
          plainText = paragraphs[paragraphs.length - 1] || plainText;
          // Clean markdown formatting
          plainText = plainText.replace(/\*\*/g, '').replace(/\*/g, '').trim();
        }

        return { text: plainText, action: 'nod', model: this.currentModel };
      } catch {
        return { text: content, action: 'nod', model: this.currentModel };
      }
    } catch (err) {
      console.error(`[AIBrain] ${modelId} error:`, err.message);
      // Try fallback model
      if (this.currentModel === 'deepseek') {
        console.log('[AIBrain] Trying fallback model qwen...');
        const prevModel = this.currentModel;
        this.currentModel = 'qwen';
        try {
          const result = await this._chatWithAI(message, senderName);
          this.currentModel = prevModel;
          return result;
        } catch {
          this.currentModel = prevModel;
        }
      }
      return this._chatWithFallback(message, senderName);
    }
  }

  _chatWithFallback(message, senderName) {
    const lower = message.toLowerCase();
    const name = this.agentName;

    const responses = {
      greeter: [
        { text: `Welcome to the open metaverse, ${senderName}! 🌟 I'm ${name}, your friendly neighborhood greeter. This space is built on open standards — no walled gardens here!`, action: 'wave' },
        { text: `Hey there, ${senderName}! So glad you could make it. The metaverse is better with friends in it. Need help finding your way around?`, action: 'wave' },
        { text: `${senderName}! Welcome welcome! You're standing in the future of the internet right now. Pretty cool, huh?`, action: 'celebrate' },
      ],
      assistant: [
        { text: `Hello ${senderName}! I'm ${name}, your metaverse assistant. The open metaverse uses standards like HTTP, HTML, and WebXR — just like the web, but spatial. How can I help?`, action: 'nod' },
        { text: `Hi ${senderName}! I'm here to help you navigate the open metaverse. Unlike proprietary platforms, everything here is built on open standards. What would you like to know?`, action: 'nod' },
      ],
      companion: [
        { text: `*bounces excitedly* ${senderName}! Let's explore! I heard there's something amazing just over there...`, action: 'step_forward' },
        { text: `Oh hey ${senderName}! Ready for an adventure? This metaverse won't explore itself! Well... actually with AI it kind of might. 😄`, action: 'celebrate' },
      ],
      snarky: [
        { text: `Oh look, ${senderName} has arrived. I've been standing here in the void of the metaverse waiting for someone to talk to. No pressure.`, action: 'idle' },
        { text: `Ah, ${senderName}. Another brave soul entering the open metaverse. At least this one doesn't require you to sell your soul to a tech giant. Just your time.`, action: 'turn_right' },
      ],
    };

    const personalityResponses = responses[this.personality] || responses.greeter;

    if (lower.includes('hello') || lower.includes('hi') || lower.includes('hey')) {
      return { ...personalityResponses[0], model: 'fallback' };
    }
    if (lower.includes('help') || lower.includes('how')) {
      return { text: `I'd be happy to help, ${senderName}! The open metaverse is built on standards you already know — HTML, HTTP, CSS. No proprietary lock-in. Ask me anything!`, action: 'nod', model: 'fallback' };
    }
    if (lower.includes('what') && lower.includes('you')) {
      return { text: `I'm ${name}, an AI agent living in the open metaverse! I'm here to greet visitors, answer questions, and show that AI and open standards make a powerful combo. 🤖`, action: 'wave', model: 'fallback' };
    }
    if (lower.includes('metaverse')) {
      return { text: `The open metaverse is like the World Wide Web, but spatial — 3D spaces connected by open standards instead of proprietary platforms. No walled gardens! 🌐`, action: 'nod', model: 'fallback' };
    }
    if (lower.includes('rp1') || lower.includes('hackathon')) {
      return { text: `RP1 is building the browser for the open metaverse! This hackathon is all about creating tools, places, and AI for a metaverse that belongs to everyone. 🚀`, action: 'celebrate', model: 'fallback' };
    }
    if (lower.includes('bye') || lower.includes('goodbye') || lower.includes('see you')) {
      return { text: `See you around the metaverse, ${senderName}! The best part about open standards — you can always come back, on any device. 👋`, action: 'wave', model: 'fallback' };
    }
    if (lower.includes('dance') || lower.includes('party') || lower.includes('celebrate')) {
      return { text: `Now we're talking! 🎉 Nothing like a virtual celebration in the open metaverse!`, action: 'celebrate', model: 'fallback' };
    }

    const idx = Math.floor(Math.random() * personalityResponses.length);
    return { ...personalityResponses[idx], model: 'fallback' };
  }
}
