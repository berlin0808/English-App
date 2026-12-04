// =====================================================
// AI Prompts — editable prompts (stored in Supabase) + shared AI call helper
// =====================================================
// Each prompt has two parts:
//   1. Editable: system prompt + user prompt template (Settings → AI Prompts)
//   2. Locked:   the JSON output format, appended in code so the UI never breaks
//
// Supabase table: ai_prompts (user_id, prompt_key, system_prompt, user_prompt, updated_at)
// See supabase-ai-prompts.sql.

// -----------------------------------------------------
// AI provider config (device-specific, kept in localStorage — never uploaded)
//   gemini : Google Gemini API (default)
//   custom : any OpenAI-compatible server (e.g. the old ngrok proxy)
// -----------------------------------------------------
const AI_CONFIG_KEY = 'vocab_ai_config';
const AI_DEFAULTS = {
    gemini: { model: 'gemini-3.5-flash-lite' },
    custom: {
        model: 'claude-sonnet-4',
        endpoint: 'https://carmella-overviolent-unsomberly.ngrok-free.dev/v1/chat/completions',
    },
};
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function getAIConfig() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(AI_CONFIG_KEY)) || {}; } catch (e) { /* ignore */ }
    const provider = saved.provider === 'custom' ? 'custom' : 'gemini';
    return {
        provider,
        geminiModel: (saved.geminiModel || AI_DEFAULTS.gemini.model).trim(),
        customModel: (saved.customModel || AI_DEFAULTS.custom.model).trim(),
        customEndpoint: (saved.customEndpoint || AI_DEFAULTS.custom.endpoint).trim(),
    };
}

function saveAIConfig(config) {
    localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config));
}

// Each provider keeps its own key so a key is never sent to the wrong server
function apiKeyStorageName() {
    return getAIConfig().provider === 'gemini' ? 'vocab_api_key_gemini' : 'vocab_api_key';
}

const PROMPT_DEFS = {
    speaking_correction: {
        label: 'Speaking Correction',
        usedIn: 'Speak tab',
        variables: ['transcript', 'mode'],
        required: ['transcript'],
        sample: { transcript: 'i very like this job because it help me [phát triển] a lot', mode: 'natural' },
        maxTokens: 900,
        defaults: {
            system: `You are an English speaking coach for a Vietnamese B1-B2 learner.
The input is a speech-to-text transcript of ONE spoken sentence:
it has no reliable punctuation, so do not correct punctuation or capitalization.
Words in [square brackets] are Vietnamese — the learner didn't know the English word;
replace them with the most natural English choice.
Goals: correct word choice, connect ideas smoothly, and make it sound like
everyday spoken English (not formal writing). Keep the learner's meaning.`,
            user: `Transcript: "{transcript}"
Correction mode: {mode}
- minimal: fix only clear errors
- natural: also rephrase what sounds unnatural
- upgrade: also suggest richer vocabulary and linking words`,
        },
        outputFormat: `Return your answer in this JSON format:
{
    "corrected": "The corrected sentence (apply the correction mode)",
    "changes": [
        { "from": "original words", "to": "new words", "type": "grammar | word_choice | naturalness | linking | vietnamese", "explanation": "Short reason" }
    ],
    "natural_version": "How a native speaker would naturally say it",
    "useful_phrases": [ { "phrase": "Useful phrase or collocation from the corrected sentence", "meaning": "Short meaning" } ],
    "overall_feedback": "Brief encouraging summary (1-2 sentences)"
}
Use type "vietnamese" for each change that replaces a Vietnamese word written in [square brackets] (put the bracketed text in "from").
Use empty arrays when there is nothing to list.
IMPORTANT: Return ONLY valid JSON, no markdown formatting.`,
    },

    sentence_practice: {
        label: 'Sentence Practice',
        usedIn: 'Write tab',
        variables: ['word', 'meaning', 'sentence'],
        required: ['sentence'],
        sample: { word: 'sophisticated', meaning: 'advanced and refined', sentence: 'She have a very sophisticated taste for music.' },
        maxTokens: 600,
        defaults: {
            system: `You are an expert English language tutor helping an intermediate (B1-B2) learner improve their writing. Your goal is to provide constructive, encouraging feedback that helps them write more naturally and accurately.

Guidelines:
- Focus on the most important improvements (don't overwhelm with minor issues)
- Explain WHY changes improve the sentence
- Provide alternative phrasings when helpful
- Maintain an encouraging, supportive tone
- Consider both grammar and naturalness`,
            user: `Target word: "{word}"
Word meaning: "{meaning}"
Student's sentence: "{sentence}"

Please analyze this sentence. Be encouraging but honest. Focus on helping them improve. Keep feedback concise but helpful.`,
        },
        outputFormat: `Provide feedback in this JSON format:
{
    "grammar": "Brief grammar assessment (✓ if correct, or explain the issues)",
    "corrected_sentence": "Corrected version if there are errors, or repeat the original if correct",
    "naturalness": number from 1-5 (how natural/fluent the sentence sounds),
    "naturalness_feedback": "Brief explanation of the naturalness score",
    "wordUsage": "Assessment of how well they used the target word",
    "suggestions": "Specific suggestions to improve the sentence",
    "alternative": "A better/more natural way to write a similar sentence using the target word",
    "additional_example": "One more example sentence using the target word in a different context",
    "issues": ["list", "of", "specific", "problems"] (empty array if no issues),
    "overall_feedback": "Brief encouraging summary (1-2 sentences)"
}
IMPORTANT: Return ONLY valid JSON, no markdown formatting.`,
    },
};

// -----------------------------------------------------
// Prompt store — Supabase-backed, falls back to defaults
// -----------------------------------------------------
const promptStore = {
    _custom: {},        // prompt_key -> { system, user, updatedAt }
    loadError: null,    // set when the ai_prompts table can't be read

    async load() {
        this._custom = {};
        this.loadError = null;
        try {
            const rows = await sb.select('ai_prompts');
            for (const row of rows) {
                if (!PROMPT_DEFS[row.prompt_key]) continue;
                this._custom[row.prompt_key] = {
                    system: row.system_prompt,
                    user: row.user_prompt,
                    updatedAt: row.updated_at,
                };
            }
        } catch (err) {
            // Most likely the table hasn't been created yet — use defaults
            console.warn('Could not load AI prompts, using defaults:', err);
            this.loadError = err;
        }
    },

    get(key) {
        return this._custom[key] || { ...PROMPT_DEFS[key].defaults, updatedAt: null };
    },

    isCustom(key) {
        return Boolean(this._custom[key]);
    },

    async save(key, system, user) {
        const updatedAt = new Date().toISOString();
        await sb.upsert('ai_prompts', {
            user_id: auth.getUserId(),
            prompt_key: key,
            system_prompt: system,
            user_prompt: user,
            updated_at: updatedAt,
        });
        this._custom[key] = { system, user, updatedAt };
        this.loadError = null;
    },
};

// Returns a list of problems (empty = valid)
function validatePrompt(key, system, user) {
    const def = PROMPT_DEFS[key];
    const problems = [];
    if (!system.trim()) problems.push('System prompt is empty.');
    if (!user.trim()) problems.push('User prompt is empty.');
    for (const v of def.required) {
        if (!user.includes(`{${v}}`)) problems.push(`User prompt must contain {${v}}.`);
    }
    return problems;
}

// Replace {name} placeholders in a single pass (values are never re-scanned)
function fillTemplate(template, vars) {
    return template.replace(/\{(\w+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name] ?? '') : match
    );
}

// Build chat messages: editable prompt + locked output format.
// `override` ({system, user}) lets Settings test an unsaved draft.
function buildPromptMessages(key, vars, override = null) {
    const def = PROMPT_DEFS[key];
    const prompt = override || promptStore.get(key);
    return [
        { role: 'system', content: prompt.system },
        { role: 'user', content: `${fillTemplate(prompt.user, vars)}\n\n${def.outputFormat}` },
    ];
}

// -----------------------------------------------------
// AI call — returns { raw, json } (json is null if the reply isn't valid JSON)
// -----------------------------------------------------
async function callAI(messages, { maxTokens = 600, temperature = 0.7 } = {}) {
    const apiKey = getApiKey();
    if (!apiKey) {
        throw new Error('No API key set. Add your key in Settings → Study Preferences to enable AI feedback.');
    }

    const config = getAIConfig();
    const raw = config.provider === 'gemini'
        ? await callGemini(apiKey, config.geminiModel, messages, maxTokens, temperature)
        : await callOpenAICompatible(apiKey, config, messages, maxTokens, temperature);
    return { raw, json: parseAIJson(raw) };
}

// Google Gemini (generateContent). `messages` is the OpenAI-style [{role, content}] list.
async function callGemini(apiKey, model, messages, maxTokens, temperature) {
    if (!model) throw new Error('No Gemini model set. Choose a model in Settings → Study Preferences.');

    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const contents = messages
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));

    const body = {
        contents,
        generationConfig: {
            temperature,
            // Newer Gemini models may spend part of this budget on thinking, so leave headroom
            maxOutputTokens: Math.max(maxTokens * 2, 2000),
            responseMimeType: 'application/json',
        },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    const response = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        const errorText = await response.text();
        console.error('Gemini API Error:', response.status, errorText);
        let detail = errorText;
        try { detail = JSON.parse(errorText).error?.message || errorText; } catch (e) { /* keep raw text */ }
        if (response.status === 400 && /api key/i.test(detail)) {
            throw new Error('Invalid API key. Please check your Gemini key in Settings.');
        } else if (response.status === 401 || response.status === 403) {
            throw new Error('Gemini rejected the API key (not allowed). Check the key in Settings.');
        } else if (response.status === 404) {
            throw new Error(`Gemini model "${model}" was not found or is no longer available. Change the model in Settings.`);
        } else if (response.status === 429) {
            throw new Error('Gemini rate limit reached (free quota). Wait a minute, or try again tomorrow.');
        }
        throw new Error(`Gemini API failed: ${response.status} - ${detail}`);
    }

    const data = await response.json();
    const candidate = data.candidates?.[0];
    const text = (candidate?.content?.parts || []).map(p => p.text || '').join('').trim();
    if (!text) {
        const reason = data.promptFeedback?.blockReason || candidate?.finishReason || 'empty reply';
        throw new Error(`Gemini returned no text (${reason}). Try again or rephrase.`);
    }
    return text;
}

// Any OpenAI-compatible server (e.g. the ngrok proxy)
async function callOpenAICompatible(apiKey, config, messages, maxTokens, temperature) {
    if (!config.customEndpoint) throw new Error('No server address set. Enter it in Settings → Study Preferences.');

    const response = await fetch(config.customEndpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'ngrok-skip-browser-warning': 'true',
            'User-Agent': 'VocabTrainer/1.0'
        },
        body: JSON.stringify({
            model: config.customModel,
            messages,
            temperature,
            max_tokens: maxTokens
        })
    });

    if (!response.ok) {
        const errorText = await response.text();
        console.error('API Error:', response.status, errorText);
        if (response.status === 401) {
            throw new Error('Invalid API key. Please check your key in Settings.');
        } else if (response.status === 502 || response.status === 503) {
            throw new Error('AI server is offline. The ngrok tunnel may not be running.');
        }
        throw new Error(`API call failed: ${response.status} - ${errorText}`);
    }

    const data = await response.json();
    return data.choices[0].message.content;
}

function parseAIJson(text) {
    const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        // Retry with just the outermost {...} block, in case the model added prose
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start !== -1 && end > start) {
            try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (e2) { /* fall through */ }
        }
        return null;
    }
}

// Turn an AI error into a short user-facing message
function describeAIError(error) {
    const msg = error?.message || String(error);
    const isGemini = getAIConfig().provider === 'gemini';
    if (msg.includes('API key')) return msg;
    if (msg.includes('offline') || msg.includes('tunnel')) return 'AI server offline — check that ngrok is running';
    if (msg.includes('Failed to fetch')) {
        return isGemini
            ? 'Cannot reach Google Gemini — check your internet connection.'
            : 'Cannot reach AI server — is ngrok tunnel active?';
    }
    return `AI error: ${msg}`;
}

// Safe escaping for any value (escapeHtml in script.js expects a string)
function esc(value) {
    return escapeHtml(String(value ?? ''));
}

// =====================================================
// Settings → AI Prompts UI
// =====================================================
function initPromptSettings() {
    initAIProviderSettings();
    renderPromptSettings();
}

// Settings → Study Preferences: provider / model / server address
function initAIProviderSettings() {
    const providerEl = document.getElementById('aiProvider');
    if (!providerEl) return;
    const modelEl = document.getElementById('aiModel');
    const endpointEl = document.getElementById('aiEndpoint');
    const endpointRow = document.getElementById('aiEndpointRow');
    const keyEl = document.getElementById('apiKey');
    const hintEl = document.getElementById('aiProviderHint');

    // Show the fields that belong to the current provider
    const syncFields = () => {
        const config = getAIConfig();
        providerEl.value = config.provider;
        const isGemini = config.provider === 'gemini';
        modelEl.value = isGemini ? config.geminiModel : config.customModel;
        modelEl.placeholder = isGemini ? AI_DEFAULTS.gemini.model : AI_DEFAULTS.custom.model;
        endpointEl.value = config.customEndpoint;
        endpointRow.classList.toggle('hidden', isGemini);
        keyEl.value = localStorage.getItem(apiKeyStorageName()) || '';
        hintEl.innerHTML = isGemini
            ? 'Get a free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a>. Calls go straight from this browser to Google.'
            : 'Any OpenAI-compatible server (for example your ngrok proxy).';
    };

    providerEl.addEventListener('change', () => {
        const config = getAIConfig();
        config.provider = providerEl.value;
        saveAIConfig(config);
        syncFields();
        showNotification(`AI provider: ${providerEl.value === 'gemini' ? 'Google Gemini' : 'Custom server'}`, 'success');
    });

    modelEl.addEventListener('change', () => {
        const config = getAIConfig();
        const value = modelEl.value.trim();
        if (config.provider === 'gemini') config.geminiModel = value || AI_DEFAULTS.gemini.model;
        else config.customModel = value || AI_DEFAULTS.custom.model;
        saveAIConfig(config);
        syncFields();
        showNotification('Model saved', 'success');
    });

    endpointEl.addEventListener('change', () => {
        const config = getAIConfig();
        const value = endpointEl.value.trim();
        if (value && !/^https:\/\//i.test(value)) {
            showNotification('Server address must start with https://', 'error');
            endpointEl.value = config.customEndpoint;
            return;
        }
        config.customEndpoint = value || AI_DEFAULTS.custom.endpoint;
        saveAIConfig(config);
        syncFields();
        showNotification('Server address saved', 'success');
    });

    syncFields();
}

function renderPromptSettings() {
    const container = document.getElementById('aiPromptsContainer');
    if (!container) return;

    const warning = promptStore.loadError
        ? `<div class="prompt-warning">Couldn't load saved prompts from Supabase, so the defaults are shown.
             If you haven't yet, run <code>supabase-ai-prompts.sql</code> in Supabase → SQL Editor.</div>`
        : '';

    container.innerHTML = warning + Object.entries(PROMPT_DEFS).map(([key, def]) => {
        const p = promptStore.get(key);
        const vars = def.variables.map(v =>
            `<code class="prompt-var">{${v}}</code>${def.required.includes(v) ? '<span class="prompt-req" title="Required">*</span>' : ''}`
        ).join(' ');
        const testInputs = def.variables.map(v => `
            <label class="prompt-test-label">{${v}}
                <input type="text" class="prompt-test-input" data-var="${v}" value="${esc(def.sample[v])}">
            </label>`).join('');

        return `
        <div class="prompt-card" data-key="${key}">
            <div class="prompt-card-header">
                <strong>${def.label}</strong>
                <span class="prompt-badge">Used in: ${def.usedIn}</span>
                <span class="prompt-status ${promptStore.isCustom(key) ? 'custom' : ''}">${promptStore.isCustom(key) ? 'Custom' : 'Default'}</span>
            </div>

            <div class="setting-item">
                <label>System prompt</label>
                <textarea class="prompt-system" rows="7">${esc(p.system)}</textarea>
            </div>
            <div class="setting-item">
                <label>User prompt</label>
                <textarea class="prompt-user" rows="6">${esc(p.user)}</textarea>
                <small>Variables: ${vars} <span class="prompt-req">*</span> = required</small>
            </div>

            <details class="prompt-locked">
                <summary>Output format (added automatically, not editable)</summary>
                <pre>${esc(def.outputFormat)}</pre>
            </details>

            <details class="prompt-test">
                <summary>Test this prompt (uses the text above, even if not saved)</summary>
                <div class="prompt-test-inputs">${testInputs}</div>
                <pre class="prompt-test-output hidden"></pre>
            </details>

            <div class="prompt-error hidden"></div>

            <div class="button-group">
                <button type="button" class="btn btn-secondary prompt-test-btn">Test prompt</button>
                <button type="button" class="btn btn-secondary prompt-reset-btn">Restore default</button>
                <button type="button" class="btn btn-primary prompt-save-btn">Save</button>
            </div>
        </div>`;
    }).join('');

    container.querySelectorAll('.prompt-card').forEach(wirePromptCard);
}

function wirePromptCard(card) {
    const key = card.dataset.key;
    const def = PROMPT_DEFS[key];
    const systemEl = card.querySelector('.prompt-system');
    const userEl = card.querySelector('.prompt-user');
    const errorEl = card.querySelector('.prompt-error');

    const showProblems = (problems) => {
        errorEl.innerHTML = problems.map(p => `<div>${esc(p)}</div>`).join('');
        errorEl.classList.toggle('hidden', problems.length === 0);
    };

    card.querySelector('.prompt-reset-btn').addEventListener('click', () => {
        systemEl.value = def.defaults.system;
        userEl.value = def.defaults.user;
        showProblems([]);
        showNotification('Default restored — press Save to keep it', 'info');
    });

    card.querySelector('.prompt-save-btn').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const problems = validatePrompt(key, systemEl.value, userEl.value);
        showProblems(problems);
        if (problems.length) return;

        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Saving...';
        try {
            await promptStore.save(key, systemEl.value, userEl.value);
            const status = card.querySelector('.prompt-status');
            status.textContent = 'Custom';
            status.classList.add('custom');
            card.parentElement.querySelector('.prompt-warning')?.remove();
            showNotification(`${def.label} prompt saved`, 'success');
        } catch (err) {
            console.error('Failed to save prompt:', err);
            showProblems([`Could not save to Supabase: ${err.message}`]);
            showNotification('Failed to save prompt', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    });

    card.querySelector('.prompt-test-btn').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const problems = validatePrompt(key, systemEl.value, userEl.value);
        showProblems(problems);
        if (problems.length) return;

        const testDetails = card.querySelector('.prompt-test');
        const output = card.querySelector('.prompt-test-output');
        testDetails.open = true;

        const vars = {};
        card.querySelectorAll('.prompt-test-input').forEach(input => { vars[input.dataset.var] = input.value; });

        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Testing...';
        output.classList.remove('hidden');
        output.textContent = 'Waiting for AI...';
        try {
            const messages = buildPromptMessages(key, vars, { system: systemEl.value, user: userEl.value });
            const { raw, json } = await callAI(messages, { maxTokens: def.maxTokens });
            output.textContent = json
                ? JSON.stringify(json, null, 2)
                : `The reply is not valid JSON, so the app could not display it:\n\n${raw}`;
        } catch (err) {
            output.textContent = describeAIError(err);
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    });
}
