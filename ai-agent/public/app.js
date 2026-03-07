/* ═══════════════════════════════════════════════════════════════
   RP1 AI Agent — Dashboard Frontend
   Open Metaverse Hackathon 2026
   ═══════════════════════════════════════════════════════════════ */

(function () {
    'use strict';

    // ─── State ──────────────────────────────────────────────────────────────────
    let username = 'Visitor';
    let messageCount = 0;
    let actionCount = 0;
    let isWaitingForResponse = false;
    let pollInterval = null;

    // ─── DOM Refs ───────────────────────────────────────────────────────────────
    const $ = (id) => document.getElementById(id);
    const chatMessages = $('chat-messages');
    const chatInput = $('chat-input');
    const chatSendBtn = $('chat-send-btn');
    const clearChatBtn = $('clear-chat-btn');
    const changeNameBtn = $('change-name-btn');
    const usernameDisplay = $('username-display');
    const uptimeEl = $('uptime');
    const msgCountEl = $('msg-count');
    const actionCountEl = $('action-count');
    const currentModeEl = $('current-mode');
    const actionLogEl = $('action-log');
    const agentNameEl = $('agent-name');
    const agentRoleEl = $('agent-role');

    // ─── Init ───────────────────────────────────────────────────────────────────
    function init() {
        bindEvents();
        loadChatHistory();
        startStatusPolling();
        chatInput.focus();
    }

    // ─── Event Binding ──────────────────────────────────────────────────────────
    function bindEvents() {
        // Chat
        chatSendBtn.addEventListener('click', sendMessage);
        chatInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        // Clear chat
        clearChatBtn.addEventListener('click', async () => {
            await fetch('/api/chat', { method: 'DELETE' });
            chatMessages.innerHTML = `
        <div class="chat-welcome">
          <div class="chat-welcome-icon">🤖</div>
          <p>Send a message to start chatting with the AI agent!</p>
          <p class="chat-welcome-hint">The agent will respond with text and perform actions in the metaverse.</p>
        </div>`;
            messageCount = 0;
            msgCountEl.textContent = '0';
            addActionLog('system', 'Chat history cleared');
        });

        // Change name
        changeNameBtn.addEventListener('click', () => {
            const newName = prompt('Enter your display name:', username);
            if (newName && newName.trim()) {
                username = newName.trim();
                usernameDisplay.textContent = `Chatting as: ${username}`;
                addActionLog('info', `Name changed to "${username}"`);
            }
        });

        // Personality buttons
        document.querySelectorAll('.personality-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const personality = btn.dataset.personality;
                setPersonality(personality);
            });
        });

        // Behavior buttons
        document.querySelectorAll('.behavior-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.mode;
                setBehaviorMode(mode);
            });
        });

        // Model buttons
        document.querySelectorAll('.model-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const model = btn.dataset.model;
                setModel(model);
            });
        });
    }

    // ─── Chat ───────────────────────────────────────────────────────────────────
    async function sendMessage() {
        const message = chatInput.value.trim();
        if (!message || isWaitingForResponse) return;

        // Remove welcome message if present
        const welcome = chatMessages.querySelector('.chat-welcome');
        if (welcome) welcome.remove();

        // Add user message to UI
        appendChatMessage('user', username, message);
        chatInput.value = '';
        messageCount++;
        msgCountEl.textContent = messageCount;

        // Show typing indicator
        isWaitingForResponse = true;
        chatSendBtn.disabled = true;
        const typingEl = showTypingIndicator();

        try {
            const response = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message, username }),
            });

            const data = await response.json();

            // Remove typing indicator
            typingEl.remove();

            // Add agent response
            appendChatMessage('agent', agentNameEl.textContent, data.text, data.action, data.model);
            messageCount++;
            msgCountEl.textContent = messageCount;

            // Log action
            if (data.action && data.action !== 'idle') {
                actionCount++;
                actionCountEl.textContent = actionCount;
                addActionLog('action', `Performed: ${formatAction(data.action)}`);
            }
        } catch (err) {
            typingEl.remove();
            appendChatMessage('agent', 'System', '⚠️ Failed to get a response. Check the server logs.', null);
            addActionLog('system', `Chat error: ${err.message}`);
        } finally {
            isWaitingForResponse = false;
            chatSendBtn.disabled = false;
            chatInput.focus();
        }
    }

    function appendChatMessage(role, sender, text, action, model) {
        const msgEl = document.createElement('div');
        msgEl.className = `chat-msg ${role}`;

        const initials = role === 'agent' ? '🤖' : sender.charAt(0).toUpperCase();
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        let actionBadge = '';
        if (action && action !== 'idle') {
            actionBadge = `<span class="chat-msg-action">⚡ ${formatAction(action)}</span>`;
        }

        let modelBadge = '';
        if (role === 'agent' && model) {
            const modelNames = { deepseek: 'DeepSeek', qwen: 'Qwen', fallback: 'Built-in' };
            modelBadge = `<span class="chat-msg-model">${modelNames[model] || model}</span>`;
        }

        msgEl.innerHTML = `
      <div class="chat-msg-avatar">${initials}</div>
      <div class="chat-msg-content">
        <div class="chat-msg-bubble">${escapeHtml(text)}</div>
        <div class="chat-msg-meta">
          <span class="chat-msg-sender">${escapeHtml(sender)}</span>
          <span class="chat-msg-time">${time}</span>
          ${modelBadge}
          ${actionBadge}
        </div>
      </div>`;

        chatMessages.appendChild(msgEl);
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function showTypingIndicator() {
        const el = document.createElement('div');
        el.className = 'chat-msg agent';
        el.innerHTML = `
      <div class="chat-msg-avatar">🤖</div>
      <div class="chat-msg-content">
        <div class="chat-msg-bubble">
          <div class="typing-indicator">
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
          </div>
        </div>
      </div>`;
        chatMessages.appendChild(el);
        chatMessages.scrollTop = chatMessages.scrollHeight;
        return el;
    }

    async function loadChatHistory() {
        try {
            const res = await fetch('/api/chat');
            const messages = await res.json();
            if (messages.length > 0) {
                const welcome = chatMessages.querySelector('.chat-welcome');
                if (welcome) welcome.remove();

                messages.forEach((msg) => {
                    appendChatMessage(
                        msg.role === 'agent' ? 'agent' : 'user',
                        msg.sender,
                        msg.message,
                        msg.action
                    );
                });
                messageCount = messages.length;
                msgCountEl.textContent = messageCount;
            }
        } catch (err) {
            console.error('Failed to load chat history:', err);
        }
    }

    // ─── Personality ────────────────────────────────────────────────────────────
    async function setPersonality(personality) {
        try {
            await fetch('/api/personality', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ personality }),
            });

            document.querySelectorAll('.personality-btn').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.personality === personality);
            });

            const names = {
                greeter: 'Friendly Greeter',
                assistant: 'Helpful Assistant',
                companion: 'Loyal Companion',
                snarky: 'Snarky Guide',
            };
            agentRoleEl.textContent = names[personality] || personality;
            addActionLog('info', `Personality changed to: ${names[personality]}`);
        } catch (err) {
            console.error('Failed to set personality:', err);
        }
    }

    // ─── Behavior Mode ─────────────────────────────────────────────────────────
    async function setBehaviorMode(mode) {
        try {
            await fetch('/api/behavior', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode }),
            });

            document.querySelectorAll('.behavior-btn').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.mode === mode);
            });

            currentModeEl.textContent = mode.charAt(0).toUpperCase() + mode.slice(1);
            addActionLog('action', `Behavior mode: ${mode}`);
        } catch (err) {
            console.error('Failed to set behavior mode:', err);
        }
    }

    // ─── Model Selection ──────────────────────────────────────────────────────
    async function setModel(model) {
        try {
            const res = await fetch('/api/model', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model }),
            });
            const data = await res.json();

            document.querySelectorAll('.model-btn').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.model === model);
            });

            const badge = $('model-badge');
            if (badge) badge.textContent = data.model?.name || model;

            addActionLog('info', `Model switched to: ${data.model?.name || model}`);
        } catch (err) {
            console.error('Failed to set model:', err);
        }
    }

    // ─── Status Polling ────────────────────────────────────────────────────────
    function startStatusPolling() {
        pollStatus();
        pollInterval = setInterval(pollStatus, 2000);
    }

    async function pollStatus() {
        try {
            const res = await fetch('/api/status');
            const status = await res.json();

            // Update uptime
            const seconds = status.uptime || 0;
            const h = Math.floor(seconds / 3600).toString().padStart(2, '0');
            const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0');
            const s = (seconds % 60).toString().padStart(2, '0');
            uptimeEl.textContent = `${h}:${m}:${s}`;

            // Update agent name
            if (status.name) agentNameEl.textContent = status.name;

            // Update position display
            if (status.position) {
                const pos = status.position;
                $('pos-celestial').textContent = status.celestialId || '104';
                $('pos-lat').textContent = `${Math.abs(pos.lat).toFixed(4)}°${pos.lat >= 0 ? 'N' : 'S'}`;
                $('pos-lon').textContent = `${Math.abs(pos.lon).toFixed(4)}°${pos.lon >= 0 ? 'E' : 'W'}`;
                $('pos-radius').textContent = `${pos.radius.toLocaleString()} m`;
            }

            // Update model badge
            if (status.currentModel) {
                const badge = $('model-badge');
                if (badge) badge.textContent = status.currentModel.name || 'Unknown';
            }
        } catch (err) {
            // Silently ignore polling errors
        }
    }

    // ─── Action Log ─────────────────────────────────────────────────────────────
    function addActionLog(type, text) {
        const time = new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        });

        const badgeClass = {
            system: 'badge-info',
            info: 'badge-info',
            action: 'badge-action',
            chat: 'badge-chat',
        }[type] || 'badge-info';

        const item = document.createElement('div');
        item.className = 'action-item';
        item.innerHTML = `
      <span class="action-time">${time}</span>
      <span class="action-badge ${badgeClass}">${type}</span>
      <span class="action-text">${escapeHtml(text)}</span>`;

        actionLogEl.appendChild(item);
        actionLogEl.scrollTop = actionLogEl.scrollHeight;

        // Keep only last 50 items
        while (actionLogEl.children.length > 50) {
            actionLogEl.removeChild(actionLogEl.firstChild);
        }
    }

    // ─── Helpers ────────────────────────────────────────────────────────────────
    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function formatAction(action) {
        const emojis = {
            wave: '👋 Wave',
            nod: '🤝 Nod',
            turn_left: '↩️ Turn Left',
            turn_right: '↪️ Turn Right',
            step_forward: '🚶 Step Forward',
            step_back: '🔙 Step Back',
            celebrate: '🎉 Celebrate',
            idle: '🧘 Idle',
        };
        return emojis[action] || action;
    }

    // ─── Boot ───────────────────────────────────────────────────────────────────
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
