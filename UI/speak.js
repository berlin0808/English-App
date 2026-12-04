// =====================================================
// Speak Tab — speech-to-text (Web Speech API) + AI correction
// =====================================================
const SPEAK_MAX_SECONDS = 30;
const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;

const speakState = {
    recognition: null,
    recording: false,
    finalText: '',
    startedAt: 0,
    timerId: null,
};

function initSpeakPractice() {
    const micBtn = document.getElementById('micBtn');
    const checkBtn = document.getElementById('speakCheckBtn');
    micBtn.innerHTML = ICON.mic;

    if (!SpeechRecognitionImpl) {
        document.getElementById('speakUnsupported').classList.remove('hidden');
        micBtn.disabled = true;
        document.getElementById('micStatus').textContent = 'Speech recognition unavailable — type your sentence below';
    }

    micBtn.addEventListener('click', () => {
        if (speakState.recording) stopRecording();
        else startRecording();
    });
    checkBtn.addEventListener('click', checkSpokenSentence);

    // Stop recording if the user leaves the Speak tab
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.dataset.tab !== 'speak' && speakState.recording) stopRecording();
        });
    });
}

// -----------------------------------------------------
// Recording
// -----------------------------------------------------
function startRecording() {
    if (!SpeechRecognitionImpl || speakState.recording) return;

    const transcriptEl = document.getElementById('speakTranscript');
    const recognition = new SpeechRecognitionImpl();
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;

    speakState.recognition = recognition;
    speakState.finalText = '';
    transcriptEl.value = '';
    document.getElementById('speakResult').classList.add('hidden');
    window.speechSynthesis?.cancel();

    recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const result = event.results[i];
            if (result.isFinal) speakState.finalText += result[0].transcript + ' ';
            else interim += result[0].transcript;
        }
        transcriptEl.value = (speakState.finalText + interim).replace(/\s+/g, ' ').trim();
    };

    recognition.onerror = (event) => {
        const messages = {
            'not-allowed': 'Microphone blocked. Allow mic access in the browser address bar, then try again.',
            'service-not-allowed': 'Microphone blocked. Allow mic access in the browser address bar, then try again.',
            'no-speech': "Didn't hear anything — try again a bit closer to the mic.",
            'audio-capture': 'No microphone found. Check that a mic is connected.',
            'network': 'Speech recognition needs an internet connection.',
        };
        if (event.error !== 'aborted') {
            showNotification(messages[event.error] || `Speech recognition error: ${event.error}`, 'error');
        }
    };

    recognition.onend = finishRecording;

    try {
        recognition.start();
    } catch (err) {
        showNotification(`Could not start the microphone: ${err.message}`, 'error');
        return;
    }

    speakState.recording = true;
    speakState.startedAt = Date.now();
    transcriptEl.readOnly = true;
    setRecordingUI(true);
    updateSpeakTimer();
    speakState.timerId = setInterval(updateSpeakTimer, 200);
}

function stopRecording() {
    if (speakState.recognition) speakState.recognition.stop(); // onend → finishRecording
}

function finishRecording() {
    clearInterval(speakState.timerId);
    speakState.timerId = null;
    speakState.recording = false;
    speakState.recognition = null;

    const transcriptEl = document.getElementById('speakTranscript');
    transcriptEl.readOnly = false;
    setRecordingUI(false);

    if (transcriptEl.value.trim()) {
        transcriptEl.focus();
        document.getElementById('micStatus').textContent = 'Check the transcript, then press "Fix my sentence"';
    } else {
        document.getElementById('micStatus').textContent = 'Press the mic and start speaking';
    }
}

function formatClock(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function updateSpeakTimer() {
    const elapsed = (Date.now() - speakState.startedAt) / 1000;
    const remaining = Math.max(0, SPEAK_MAX_SECONDS - elapsed);
    document.getElementById('speakTimerFill').style.width = `${Math.min(100, (elapsed / SPEAK_MAX_SECONDS) * 100)}%`;
    document.getElementById('speakTimerText').textContent = `${formatClock(Math.min(elapsed, SPEAK_MAX_SECONDS))} / ${formatClock(SPEAK_MAX_SECONDS)}`;
    if (remaining <= 0) stopRecording();
}

function setRecordingUI(recording) {
    const micBtn = document.getElementById('micBtn');
    micBtn.classList.toggle('recording', recording);
    micBtn.innerHTML = recording ? ICON.stop : ICON.mic;
    micBtn.setAttribute('aria-label', recording ? 'Stop recording' : 'Start recording');
    document.getElementById('speakCheckBtn').disabled = recording;
    if (recording) {
        document.getElementById('micStatus').textContent = 'Listening... press stop when you finish';
    } else {
        document.getElementById('speakTimerFill').style.width = '0%';
        document.getElementById('speakTimerText').textContent = formatClock(SPEAK_MAX_SECONDS);
    }
}

// -----------------------------------------------------
// AI correction
// -----------------------------------------------------
async function checkSpokenSentence() {
    const transcript = document.getElementById('speakTranscript').value.trim();
    if (!transcript) {
        showNotification('Say or type a sentence first', 'error');
        return;
    }
    const mode = document.querySelector('input[name="speakMode"]:checked')?.value || 'natural';

    const btn = document.getElementById('speakCheckBtn');
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Checking with AI...';

    try {
        const messages = buildPromptMessages('speaking_correction', { transcript, mode });
        const { raw, json } = await callAI(messages, {
            maxTokens: PROMPT_DEFS.speaking_correction.maxTokens,
        });
        renderSpeakResult(transcript, json, raw);
    } catch (err) {
        console.error('Speaking check failed:', err);
        showNotification(describeAIError(err), 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = original;
    }
}

function renderSpeakResult(transcript, data, raw) {
    const container = document.getElementById('speakResult');

    if (!data || typeof data.corrected !== 'string') {
        container.innerHTML = `
            <div class="notice warn">The AI reply wasn't in the expected format.
                <pre class="speak-raw">${esc(raw)}</pre>
            </div>`;
        container.classList.remove('hidden');
        return;
    }

    const changes = Array.isArray(data.changes) ? data.changes : [];
    const phrases = Array.isArray(data.useful_phrases) ? data.useful_phrases : [];
    const typeLabels = { grammar: 'Grammar', word_choice: 'Word choice', naturalness: 'Natural', linking: 'Linking', vietnamese: 'Vietnamese' };

    const sections = [];

    sections.push(`
        <div class="fb">
            <div class="panel panel-said">
                <div class="eyebrow">You said</div>
                <p class="panel-text">${esc(transcript)}</p>
            </div>
            <div class="panel panel-fixed">
                <div class="eyebrow">Corrected
                    <button type="button" class="icon-btn speak-listen" data-text="corrected" title="Listen" aria-label="Listen">${ICON.sound}</button>
                </div>
                <p class="panel-text">${renderWordDiff(transcript, data.corrected)}</p>
                <div class="legend"><span><del>removed</del></span><span><ins>added</ins></span></div>
            </div>
        </div>`);

    if (changes.length) {
        sections.push(`
        <div>
            <div class="eyebrow">What changed</div>
            <div class="change-list">
                ${changes.map(c => {
                    const typeKey = String(c.type || '').toLowerCase().replace(/[^a-z_]/g, '');
                    return `
                    <div class="change">
                        <span class="change-type type-${typeKey}">${esc(typeLabels[typeKey] || c.type || 'Change')}</span>
                        <div>
                            <div class="change-line">${esc(c.from)}<span class="arrow">→</span>${esc(c.to)}</div>
                            ${c.explanation ? `<div class="change-why">${esc(c.explanation)}</div>` : ''}
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>`);
    }

    if (data.natural_version) {
        sections.push(`
        <div>
            <div class="eyebrow">Native version
                <button type="button" class="icon-btn speak-listen" data-text="natural_version" title="Listen" aria-label="Listen">${ICON.sound}</button>
            </div>
            <div class="panel panel-plain"><p class="panel-text">${esc(data.natural_version)}</p></div>
        </div>`);
    }

    if (phrases.length) {
        sections.push(`
        <div>
            <div class="eyebrow">Useful phrases</div>
            <div class="phrase-list">
                ${phrases.map((p, i) => `
                    <div class="row">
                        <div><b>${esc(p.phrase)}</b>${p.meaning ? `<small>${esc(p.meaning)}</small>` : ''}</div>
                        ${isWordSaved(p.phrase)
                            ? `<span class="saved">${ICON.check}In Words</span>`
                            : `<button type="button" class="btn btn-secondary btn-small speak-save-phrase" data-index="${i}">Save to Words</button>`}
                    </div>`).join('')}
            </div>
        </div>`);
    }

    container.innerHTML = `
        <div class="card-head"><h2>Result</h2></div>
        ${sections.join('<div class="divider"></div>')}
        ${data.overall_feedback ? `<div class="verdict spaced">${ICON.chat}<div>${esc(data.overall_feedback)}</div></div>` : ''}
        <div class="btn-row end spaced">
            <button type="button" id="speakAgainBtn" class="btn btn-secondary">${ICON.redo}Speak again</button>
        </div>
    `;
    container.classList.remove('hidden');

    container.querySelectorAll('.speak-listen').forEach(btn => {
        btn.addEventListener('click', () => speakText(data[btn.dataset.text]));
    });
    container.querySelectorAll('.speak-save-phrase').forEach(btn => {
        btn.addEventListener('click', () => saveSpokenPhrase(phrases[Number(btn.dataset.index)], data.corrected, btn));
    });
    document.getElementById('speakAgainBtn').addEventListener('click', () => {
        if (SpeechRecognitionImpl) startRecording();
        else {
            document.getElementById('speakTranscript').value = '';
            container.classList.add('hidden');
            document.getElementById('speakTranscript').focus();
        }
    });
}

// -----------------------------------------------------
// Word diff: highlight what changed between transcript and corrected sentence.
// Comparison ignores case and punctuation (transcripts have none).
// -----------------------------------------------------
function renderWordDiff(original, corrected) {
    const a = original.split(/\s+/).filter(Boolean);
    const b = corrected.split(/\s+/).filter(Boolean);
    const norm = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

    // LCS table
    const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            dp[i][j] = norm(a[i]) === norm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }

    const out = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (norm(a[i]) === norm(b[j])) { out.push(esc(b[j])); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(`<del>${esc(a[i])}</del>`); i++; }
        else { out.push(`<ins>${esc(b[j])}</ins>`); j++; }
    }
    while (i < a.length) out.push(`<del>${esc(a[i++])}</del>`);
    while (j < b.length) out.push(`<ins>${esc(b[j++])}</ins>`);
    return out.join(' ');
}

// -----------------------------------------------------
// Helpers
// -----------------------------------------------------
function speakText(text) {
    if (!text || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
}

function isWordSaved(phrase) {
    const target = String(phrase || '').trim().toLowerCase();
    return store.getAll().some(w => w.word.trim().toLowerCase() === target);
}

function saveSpokenPhrase(phrase, exampleSentence, btn) {
    if (!phrase || !phrase.phrase) return;
    const markSaved = () => {
        const saved = document.createElement('span');
        saved.className = 'saved';
        saved.innerHTML = `${ICON.check}In Words`;
        btn.replaceWith(saved);
    };
    if (isWordSaved(phrase.phrase)) {
        markSaved();
        return;
    }
    store.addWord(phrase.phrase, phrase.meaning || '', exampleSentence || '', 'Speaking practice', '');
    displayWords('');
    markSaved();
    showNotification(`"${phrase.phrase}" added to your words`, 'success');
}
