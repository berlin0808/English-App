// =====================================================
// Quick Vocab Trainer - Main Application Script
// =====================================================

// Data Storage — backed by Supabase with an in-memory cache.
// Reads are synchronous (from cache); writes update the cache immediately
// and are pushed to Supabase in the background.
class VocabStore {
    constructor() {
        this.settingsKey = 'vocab_app_settings';
        // In-memory caches
        this._words = [];
        this._stats = null;
        this._categories = [];
        this._ready = false;
    }

    // Load everything from Supabase once, at startup. Must be awaited before use.
    // RLS ensures only the logged-in user's rows come back.
    async load() {
        try {
            const [words, stats, categories] = await Promise.all([
                sb.select('words', '&order=created_at.asc'),
                sb.select('stats'),
                sb.select('categories', '&order=name.asc'),
            ]);

            // Map DB column created_at -> JS createdAt
            this._words = words.map(w => ({
                id: w.id,
                word: w.word,
                meaning: w.meaning,
                example: w.example || '',
                source: w.source || '',
                category: w.category || '',
                mastery: w.mastery || 0,
                attempts: w.attempts || 0,
                correct: w.correct || 0,
                createdAt: w.created_at,
            }));

            const defaultStats = { totalSessions: 0, totalCorrect: 0, totalAnswered: 0, currentStreak: 0, longestStreak: 0, lastStudyDate: null, activityLog: [] };
            if (stats && stats[0] && stats[0].data) {
                this._stats = stats[0].data;
                if (!this._stats.activityLog) this._stats.activityLog = [];
            } else {
                // First login for this user — create their stats row
                this._stats = defaultStats;
                const uid = auth.getUserId();
                if (uid) {
                    sb.upsert('stats', { user_id: uid, data: defaultStats }).catch(err => {
                        console.error('Failed to create stats row:', err);
                    });
                }
            }

            this._categories = categories.map(c => c.name);
            this._ready = true;
        } catch (err) {
            console.error('Failed to load from Supabase:', err);
            showNotification('Could not connect to database. Check your internet.', 'error');
            // Fallback empties so the app still renders
            this._stats = { totalSessions: 0, totalCorrect: 0, totalAnswered: 0, currentStreak: 0, longestStreak: 0, lastStudyDate: null, activityLog: [] };
            throw err;
        }
    }

    // ---- Synchronous reads (from cache) ----
    getAll() {
        return this._words;
    }

    getStats() {
        return this._stats;
    }

    getSettings() {
        const settings = localStorage.getItem(this.settingsKey);
        return settings ? JSON.parse(settings) : null;
    }

    // ---- Writes: update cache + push to Supabase in background ----
    save(words) {
        // Kept for compatibility (import/clear). Replaces the whole cache.
        this._words = words;
        this.updateWordCount();
    }

    saveStats(stats) {
        this._stats = stats;
        const uid = auth.getUserId();
        if (!uid) return;
        // Upsert this user's stats row (primary key is user_id)
        sb.upsert('stats', { user_id: uid, data: stats }).catch(err => {
            console.error('Failed to save stats:', err);
        });
    }

    saveSettings(settings) {
        // Settings are device-specific — keep in localStorage
        localStorage.setItem(this.settingsKey, JSON.stringify(settings));
    }

    addWord(word, meaning, example = '', source = '', category = '') {
        const newWord = {
            id: Date.now().toString(),
            word: word.trim(),
            meaning: meaning.trim(),
            example: example.trim(),
            source: source.trim(),
            category: category.trim(),
            mastery: 0,
            createdAt: new Date().toISOString(),
            attempts: 0,
            correct: 0,
        };
        // Update cache immediately
        this._words.push(newWord);
        this.updateWordCount();
        this.logActivity('wordsAdded', 1);

        // Push to Supabase (map createdAt -> created_at, attach owner)
        sb.insert('words', {
            id: newWord.id,
            word: newWord.word,
            meaning: newWord.meaning,
            example: newWord.example,
            source: newWord.source,
            category: newWord.category,
            mastery: 0,
            attempts: 0,
            correct: 0,
            created_at: newWord.createdAt,
            user_id: auth.getUserId(),
        }).catch(err => {
            console.error('Failed to save word:', err);
            showNotification('Word saved locally but failed to sync to cloud', 'warning');
        });

        return newWord;
    }

    deleteWord(id) {
        this._words = this._words.filter(w => w.id !== id);
        this.updateWordCount();
        sb.remove('words', { id }).catch(err => {
            console.error('Failed to delete word:', err);
            showNotification('Failed to delete from cloud', 'warning');
        });
    }

    updateWord(id, updates) {
        const word = this._words.find(w => w.id === id);
        if (word) {
            Object.assign(word, updates);
            // Only send DB columns (drop createdAt naming mismatch — we don't update it)
            const dbUpdates = {};
            for (const key of ['word', 'meaning', 'example', 'source', 'category', 'mastery', 'attempts', 'correct']) {
                if (key in updates) dbUpdates[key] = updates[key];
            }
            if (Object.keys(dbUpdates).length > 0) {
                sb.update('words', { id }, dbUpdates).catch(err => {
                    console.error('Failed to update word:', err);
                });
            }
        }
    }

    updateWordCount() {
        const words = this.getAll();
        document.getElementById('wordCount').textContent = `${words.length} words`;
    }

    // Activity tracking helpers
    getTodayKey() {
        return new Date().toISOString().split('T')[0]; // "YYYY-MM-DD"
    }

    logActivity(type, count = 1) {
        const stats = this.getStats();
        const today = this.getTodayKey();
        let entry = stats.activityLog.find(e => e.date === today);
        if (!entry) {
            entry = { date: today, wordsAdded: 0, quizzesTaken: 0, wordsQuizzed: 0 };
            stats.activityLog.push(entry);
        }
        if (type === 'wordsAdded') entry.wordsAdded += count;
        if (type === 'quizzesTaken') entry.quizzesTaken += count;
        if (type === 'wordsQuizzed') entry.wordsQuizzed += count;

        // Keep only last 30 days of activity to avoid storage bloat
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - 30);
        const cutoffKey = cutoff.toISOString().split('T')[0];
        stats.activityLog = stats.activityLog.filter(e => e.date >= cutoffKey);

        this.saveStats(stats);
    }

    getActivityForWeek() {
        const stats = this.getStats();
        const result = [];
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        for (let i = 6; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const key = d.toISOString().split('T')[0];
            const dayName = dayNames[d.getDay()];
            const entry = stats.activityLog.find(e => e.date === key);
            const total = entry ? (entry.wordsAdded + entry.wordsQuizzed) : 0;
            result.push({ day: dayName, total });
        }
        return result;
    }

    // Category management
    getCategories() {
        return this._categories;
    }

    addCategory(name) {
        const trimmed = name.trim();
        if (trimmed && !this._categories.includes(trimmed)) {
            this._categories.push(trimmed);
            sb.insert('categories', { name: trimmed, user_id: auth.getUserId() }).catch(err => {
                console.error('Failed to add category:', err);
                showNotification('Failed to sync category to cloud', 'warning');
            });
            return true;
        }
        return false;
    }

    deleteCategory(name) {
        this._categories = this._categories.filter(c => c !== name);
        sb.remove('categories', { name }).catch(err => {
            console.error('Failed to delete category:', err);
        });
    }
}

// Initialize Store
const store = new VocabStore();

// =====================================================
// Tab Navigation
// =====================================================
function initTabNavigation() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    const tabContents = document.querySelectorAll('.tab-content');

    tabButtons.forEach(button => {
        button.addEventListener('click', () => {
            const tabName = button.dataset.tab;

            // Remove active class
            tabButtons.forEach(btn => btn.classList.remove('active'));
            tabContents.forEach(content => content.classList.remove('active'));

            // Add active class
            button.classList.add('active');
            document.getElementById(`${tabName}-tab`).classList.add('active');

            // Update progress when switching to progress tab
            if (tabName === 'progress') {
                updateProgressStats();
            }
        });
    });
}

// =====================================================
// Category Dropdowns - populate all category selects
// =====================================================
function populateCategoryDropdowns() {
    const categories = store.getCategories();
    // Fill all <datalist> elements used by the searchable category inputs
    const datalists = document.querySelectorAll('datalist[id^="categoryList-"]');
    datalists.forEach(dl => {
        dl.innerHTML = categories.map(cat => `<option value="${escapeHtml(cat)}"></option>`).join('');
    });
}

// =====================================================
// Add Word Form
// =====================================================
function initAddWordForm() {
    const form = document.getElementById('addWordForm');
    const saveAndAddBtn = document.getElementById('saveAndAdd');

    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const word = document.getElementById('word').value;
        const meaning = document.getElementById('meaning').value;
        const example = document.getElementById('example').value;
        const source = document.getElementById('source').value;
        const category = document.getElementById('category').value;

        store.addWord(word, meaning, example, source, category);

        // Update the word list display
        displayWords('');

        // Show success message
        showNotification('Word added successfully! ✓', 'success');

        // Clear form
        form.reset();
        document.getElementById('word').focus();
    });

    saveAndAddBtn.addEventListener('click', () => {
        form.dispatchEvent(new Event('submit'));
    });
}

// =====================================================
// Word List
// =====================================================
function initWordList() {
    const searchInput = document.getElementById('searchInput');
    const wordList = document.getElementById('wordList');
    const catFilter = document.getElementById('listCategoryFilter');

    searchInput.addEventListener('input', (e) => {
        displayWords(e.target.value.toLowerCase());
    });

    if (catFilter) {
        catFilter.addEventListener('input', () => {
            displayWords(searchInput.value.toLowerCase());
        });
    }

    displayWords('');
}

function displayWords(query = '') {
    const words = store.getAll();
    const wordList = document.getElementById('wordList');
    const categoryFilter = document.getElementById('listCategoryFilter')?.value?.trim() || '';

    let filtered = words;
    if (query) {
        filtered = filtered.filter(w =>
            w.word.toLowerCase().includes(query) ||
            w.meaning.toLowerCase().includes(query)
        );
    }
    if (categoryFilter) {
        filtered = filtered.filter(w => w.category === categoryFilter);
    }

    if (filtered.length === 0) {
        wordList.innerHTML = '<div class="empty-state"><p>No words found. Try adding some vocabulary!</p></div>';
        return;
    }

    wordList.innerHTML = filtered.map(word => `
        <div class="word-item" data-id="${word.id}">
            <div class="word-summary" onclick="toggleWordItem('${word.id}')">
                <button type="button" class="word-toggle" aria-label="Expand">›</button>
                <div class="word-summary-text">
                    <div class="word-title">${escapeHtml(word.word)}</div>
                    <div class="word-meaning">${escapeHtml(word.meaning)}</div>
                </div>
            </div>
            <div class="word-details">
                ${word.example ? `<div style="margin-top: 0.5rem; font-size: 0.9rem; color: #6b7280; font-style: italic;">"${escapeHtml(word.example)}"</div>` : ''}
                <div class="word-meta">
                    ${word.category ? `<span style="background: #eef2ff; color: #4f46e5; padding: 0.1rem 0.5rem; border-radius: 4px; font-size: 0.8rem;">📁 ${escapeHtml(word.category)}</span>` : ''}
                    ${word.source ? `<span>📍 ${escapeHtml(word.source)}</span>` : ''}
                    <span>Added: ${new Date(word.createdAt).toLocaleDateString()}</span>
                    <span>Mastery: ${getMasteryLabel(word.mastery)}</span>
                </div>
                <div class="word-actions">
                    <button type="button" class="btn btn-secondary btn-edit" data-id="${word.id}" onclick="editWord('${word.id}')">✏️ Edit</button>
                    <button type="button" class="btn btn-danger btn-delete" data-id="${word.id}" onclick="deleteWord('${word.id}')">🗑️ Delete</button>
                </div>
            </div>
        </div>
    `).join('');
}

// Expand / collapse a word item
function toggleWordItem(id) {
    const item = document.querySelector(`.word-item[data-id="${id}"]`);
    if (item) item.classList.toggle('expanded');
}

function deleteWord(id) {
    // Use custom confirmation instead of confirm() which can be blocked on file:// protocol
    const modal = document.createElement('div');
    modal.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: rgba(0,0,0,0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
    `;
    modal.innerHTML = `
        <div style="
            background: white;
            padding: 2rem;
            border-radius: 12px;
            max-width: 350px;
            width: 90%;
            box-shadow: 0 10px 25px rgba(0,0,0,0.2);
            text-align: center;
        ">
            <h3 style="margin-top: 0; color: #ef4444;">🗑️ Delete Word</h3>
            <p style="color: #6b7280; margin-bottom: 1.5rem;">Are you sure you want to delete this word? This cannot be undone.</p>
            <div style="display: flex; gap: 0.5rem; justify-content: center;">
                <button id="confirmCancel" style="
                    padding: 0.5rem 1.5rem; border: 1px solid #d1d5db;
                    background: white; color: #6b7280; border-radius: 6px; cursor: pointer; font-size: 0.9rem;
                ">Cancel</button>
                <button id="confirmDelete" style="
                    padding: 0.5rem 1.5rem; border: none;
                    background: #ef4444; color: white; border-radius: 6px; cursor: pointer; font-size: 0.9rem;
                ">Delete</button>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    modal.querySelector('#confirmDelete').onclick = () => {
        document.body.removeChild(modal);
        store.deleteWord(id);
        displayWords(document.getElementById('searchInput').value.toLowerCase());
        showNotification('Word deleted!', 'info');
    };

    modal.querySelector('#confirmCancel').onclick = () => {
        document.body.removeChild(modal);
    };

    modal.onclick = (e) => {
        if (e.target === modal) document.body.removeChild(modal);
    };
}

function editWord(id) {
    const words = store.getAll();
    const word = words.find(w => w.id === id);
    if (!word) return;

    // Create edit modal
    const modal = document.createElement('div');
    modal.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: rgba(0,0,0,0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
    `;

    modal.innerHTML = `
        <div style="
            background: white;
            padding: 2rem;
            border-radius: 12px;
            max-width: 500px;
            width: 90%;
            box-shadow: 0 10px 25px rgba(0,0,0,0.2);
            max-height: 90vh;
            overflow-y: auto;
        ">
            <h3 style="margin-top: 0; color: #4f46e5;">✏️ Edit Word</h3>
            <div style="display: flex; flex-direction: column; gap: 1rem;">
                <div>
                    <label style="display: block; font-weight: 600; margin-bottom: 0.25rem;">Word or Phrase</label>
                    <input type="text" id="editWord" value="${escapeHtml(word.word)}" style="
                        width: 100%; padding: 0.75rem; border: 2px solid #e5e7eb;
                        border-radius: 6px; font-size: 14px; box-sizing: border-box;
                    ">
                </div>
                <div>
                    <label style="display: block; font-weight: 600; margin-bottom: 0.25rem;">Meaning</label>
                    <textarea id="editMeaning" rows="2" style="
                        width: 100%; padding: 0.75rem; border: 2px solid #e5e7eb;
                        border-radius: 6px; font-size: 14px; box-sizing: border-box; resize: vertical;
                    ">${escapeHtml(word.meaning)}</textarea>
                </div>
                <div>
                    <label style="display: block; font-weight: 600; margin-bottom: 0.25rem;">Example Sentence</label>
                    <textarea id="editExample" rows="2" style="
                        width: 100%; padding: 0.75rem; border: 2px solid #e5e7eb;
                        border-radius: 6px; font-size: 14px; box-sizing: border-box; resize: vertical;
                    ">${escapeHtml(word.example || '')}</textarea>
                </div>
                <div>
                    <label style="display: block; font-weight: 600; margin-bottom: 0.25rem;">Source</label>
                    <input type="text" id="editSource" value="${escapeHtml(word.source || '')}" style="
                        width: 100%; padding: 0.75rem; border: 2px solid #e5e7eb;
                        border-radius: 6px; font-size: 14px; box-sizing: border-box;
                    ">
                </div>
                <div>
                    <label style="display: block; font-weight: 600; margin-bottom: 0.25rem;">Category</label>
                    <input type="text" id="editCategory" list="categoryList-edit" placeholder="Type to search or leave empty..." autocomplete="off" value="${escapeHtml(word.category || '')}" style="
                        width: 100%; padding: 0.75rem; border: 2px solid #e5e7eb;
                        border-radius: 6px; font-size: 14px; box-sizing: border-box;
                    ">
                    <datalist id="categoryList-edit">
                        ${store.getCategories().map(c => `<option value="${escapeHtml(c)}"></option>`).join('')}
                    </datalist>
                </div>
                <div style="display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 0.5rem;">
                    <button id="editCancelBtn" style="
                        padding: 0.5rem 1rem; border: 1px solid #d1d5db;
                        background: white; color: #6b7280; border-radius: 6px; cursor: pointer;
                    ">Cancel</button>
                    <button id="editSaveBtn" style="
                        padding: 0.5rem 1rem; border: none;
                        background: #4f46e5; color: white; border-radius: 6px; cursor: pointer;
                    ">💾 Save Changes</button>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    const cleanup = () => document.body.removeChild(modal);

    modal.querySelector('#editSaveBtn').onclick = () => {
        const newWord = modal.querySelector('#editWord').value.trim();
        const newMeaning = modal.querySelector('#editMeaning').value.trim();
        const newExample = modal.querySelector('#editExample').value.trim();
        const newSource = modal.querySelector('#editSource').value.trim();
        const newCategory = modal.querySelector('#editCategory').value.trim();

        if (!newWord || !newMeaning) {
            alert('Word and Meaning are required!');
            return;
        }

        store.updateWord(id, {
            word: newWord,
            meaning: newMeaning,
            example: newExample,
            source: newSource,
            category: newCategory,
        });

        cleanup();
        displayWords(document.getElementById('searchInput').value.toLowerCase());
        showNotification('Word updated! ✓', 'success');
    };

    modal.querySelector('#editCancelBtn').onclick = cleanup;

    // Close on backdrop click
    modal.onclick = (e) => {
        if (e.target === modal) cleanup();
    };
}

function getMasteryLabel(level) {
    const labels = ['Unknown', 'Recognized', 'Understood', 'Can Use', 'Mastered'];
    return labels[Math.min(level, 4)];
}

function escapeHtml(text) {
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;',
    };
    return text.replace(/[&<>"']/g, m => map[m]);
}

// =====================================================
// Quiz System
// =====================================================
class QuizGame {
    constructor() {
        this.words = [];
        this.currentIndex = 0;
        this.correct = 0;
        this.quizType = 'meaning';
        this.results = [];
    }

    start(quizType, quizSize, category = '', format = 'choice') {
        let allWords = store.getAll();
        if (category) {
            allWords = allWords.filter(w => w.category === category);
        }
        if (allWords.length === 0) {
            alert(category ? `No words in category "${category}". Add some words first!` : 'Add some words first!');
            return false;
        }

        this.quizType = quizType;
        this.format = format; // 'choice' | 'fill' | 'mixed'
        this.words = allWords.sort(() => Math.random() - 0.5).slice(0, quizSize);

        // Assign a question format to each word
        this.words = this.words.map((w, i) => {
            let qType;
            if (format === 'choice') qType = 'choice';
            else if (format === 'fill') qType = 'fill';
            else qType = (i % 2 === 0) ? 'choice' : 'fill'; // mixed: alternate ~50/50
            return { ...w, _qType: qType };
        });
        // Shuffle again so mixed types aren't a strict pattern
        if (format === 'mixed') {
            this.words.sort(() => Math.random() - 0.5);
        }

        this.currentIndex = 0;
        this.correct = 0;
        this.results = [];
        return true;
    }

    getCurrentQuestion() {
        return this.words[this.currentIndex];
    }

    // Format the example as a fill-in sentence with the target word blanked out.
    // Returns null if there's no usable example containing the word.
    getFillSentence(word) {
        if (!word.example) return null;
        const target = word.word.trim();
        // Case-insensitive whole-word match of the target inside the example
        const re = new RegExp(`\\b${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (!re.test(word.example)) return null;
        return word.example.replace(re, '______');
    }

    // Flexible comparison: trim + lowercase
    _normalize(s) {
        return (s || '').trim().toLowerCase();
    }

    getOptions() {
        const current = this.getCurrentQuestion();
        const allWords = store.getAll();

        if (this.quizType === 'meaning') {
            const options = [current.meaning];
            while (options.length < 4) {
                const random = allWords[Math.floor(Math.random() * allWords.length)];
                if (!options.includes(random.meaning)) {
                    options.push(random.meaning);
                }
            }
            return options.sort(() => Math.random() - 0.5);
        } else {
            const options = [current.word];
            while (options.length < 4) {
                const random = allWords[Math.floor(Math.random() * allWords.length)];
                if (!options.includes(random.word)) {
                    options.push(random.word);
                }
            }
            return options.sort(() => Math.random() - 0.5);
        }
    }

    checkAnswer(answer) {
        const current = this.getCurrentQuestion();
        let correct;

        if (current._qType === 'fill') {
            // Fill-in: user types the word — always check against the word (flexible)
            correct = this._normalize(answer) === this._normalize(current.word);
        } else if (this.quizType === 'meaning') {
            correct = answer === current.meaning;
        } else {
            correct = answer === current.word;
        }

        if (correct) {
            this.correct++;
            // Increase mastery (cap at 4)
            const newMastery = Math.min((current.mastery || 0) + 1, 4);
            store.updateWord(current.id, {
                mastery: newMastery,
                attempts: (current.attempts || 0) + 1,
                correct: (current.correct || 0) + 1,
            });
        } else {
            // Decrease mastery on wrong answer (floor at 0)
            const newMastery = Math.max((current.mastery || 0) - 1, 0);
            store.updateWord(current.id, {
                mastery: newMastery,
                attempts: (current.attempts || 0) + 1,
            });
        }

        // Record full result for review + read-only replay (indexed by question position)
        this.results[this.currentIndex] = {
            word: current.word,
            meaning: current.meaning,
            correct: correct,
            answer: answer,
            correctAnswer: current.word,   // for fill/meaning-word the word is the answer; for meaning-choice we show the meaning below
            qType: current._qType,
            quizType: this.quizType,
        };

        return correct;
    }

    // Has the question at a given index already been answered?
    isAnswered(index) {
        return !!this.results[index];
    }

    nextQuestion() {
        this.currentIndex++;
        return this.currentIndex < this.words.length;
    }

    isFinished() {
        return this.currentIndex >= this.words.length;
    }

    getScore() {
        return `${this.correct}/${this.words.length}`;
    }

    getPercentage() {
        return Math.round((this.correct / this.words.length) * 100);
    }
}

const quiz = new QuizGame();

function initQuiz() {
    const startQuizBtn = document.getElementById('startQuiz');
    const submitAnswerBtn = document.getElementById('submitAnswer');
    const nextQuestionBtn = document.getElementById('nextQuestion');
    const retakeQuizBtn = document.getElementById('retakeQuiz');

    startQuizBtn.addEventListener('click', startQuiz);
    submitAnswerBtn.addEventListener('click', submitAnswer);
    nextQuestionBtn.addEventListener('click', nextQuestion);
    // "Take Another Quiz" → go back to setup so the user can pick category/format again
    retakeQuizBtn.addEventListener('click', showQuizSetup);

    document.getElementById('prevQuestion').addEventListener('click', viewPreviousQuestion);
    document.getElementById('backToCurrent').addEventListener('click', backToCurrentQuestion);
    document.getElementById('reviewMissed').addEventListener('click', showMissedReview);
    document.getElementById('exitQuiz').addEventListener('click', exitQuiz);
}

// Show the quiz setup screen (and hide game/results)
function showQuizSetup() {
    document.getElementById('quizSetup').classList.remove('hidden');
    document.getElementById('quizGame').classList.add('hidden');
    document.getElementById('quizResults').classList.add('hidden');
    document.getElementById('missedReview').classList.add('hidden');
    viewingIndex = null;
}

// Exit the quiz mid-way (with confirmation) and return to setup
function exitQuiz() {
    const answered = quiz.results.filter(r => r).length;
    // Only confirm if the user has made progress
    if (answered > 0 && !confirm('Exit this quiz? Your progress in this quiz will be lost.')) {
        return;
    }
    showQuizSetup();
}

// Which question is currently being viewed (may differ from quiz.currentIndex when reviewing past questions)
let viewingIndex = null;

function startQuiz() {
    const quizType = document.querySelector('input[name="quizType"]:checked').value;
    const format = document.querySelector('input[name="quizFormat"]:checked')?.value || 'choice';
    const quizSize = parseInt(document.getElementById('quizCount')?.value) || 10;
    const category = document.getElementById('quizCategory').value;

    if (!quiz.start(quizType, quizSize, category, format)) return;

    viewingIndex = null;
    document.getElementById('quizSetup').classList.add('hidden');
    document.getElementById('quizGame').classList.remove('hidden');
    document.getElementById('quizResults').classList.add('hidden');
    document.getElementById('missedReview').classList.add('hidden');

    displayQuestion();
}

// Navigate to view a previously answered question (read-only)
// Go back to view an earlier question (read-only)
function viewPreviousQuestion() {
    const cur = viewingIndex === null ? quiz.currentIndex : viewingIndex;
    if (cur > 0) {
        viewingIndex = cur - 1;
        displayQuestion();
    }
}

// Jump straight back to the current (live) question from review mode
function backToCurrentQuestion() {
    viewingIndex = null;
    displayQuestion();
}

function displayQuestion() {
    // Determine which question we're showing: live current, or a past one being reviewed
    const isReviewing = viewingIndex !== null;
    const index = isReviewing ? viewingIndex : quiz.currentIndex;
    const current = quiz.words[index];
    const total = quiz.words.length;

    document.getElementById('questionNumber').textContent = `Question ${index + 1} of ${total}${isReviewing ? ' (reviewing)' : ''}`;
    document.getElementById('progressFill').style.width = `${((quiz.currentIndex + 1) / total) * 100}%`;

    const questionText = document.getElementById('questionText');
    const answerOptions = document.getElementById('answerOptions');
    const fillArea = document.getElementById('fillArea');
    const fillInput = document.getElementById('fillInput');
    const submitBtn = document.getElementById('submitAnswer');
    const prevBtn = document.getElementById('prevQuestion');
    const nextBtn = document.getElementById('nextQuestion');
    const backBtn = document.getElementById('backToCurrent');

    // Previous: visible only if there's an earlier question
    prevBtn.style.visibility = index > 0 ? 'visible' : 'hidden';
    // Back to current: only while reviewing a past question
    backBtn.classList.toggle('hidden', !isReviewing);

    // Next button state:
    // - When reviewing a past question: always enabled (moves forward toward current)
    // - When on the live current question: enabled only after the answer is submitted
    const answeredCurrent = quiz.isAnswered(quiz.currentIndex);
    nextBtn.disabled = isReviewing ? false : !answeredCurrent;
    // Label Next as "Finish" on the last live question once answered
    if (!isReviewing && quiz.currentIndex === total - 1) {
        nextBtn.textContent = 'Finish →';
    } else {
        nextBtn.textContent = 'Next →';
    }

    const past = quiz.results[index]; // the recorded answer if this question was answered

    if (current._qType === 'fill') {
        answerOptions.classList.add('hidden');
        answerOptions.innerHTML = '';
        fillArea.classList.remove('hidden');

        const sentence = quiz.getFillSentence(current);
        if (sentence) {
            questionText.innerHTML = `Fill in the blank:<br><span style="font-weight:400;">"${escapeHtml(sentence).replace('______', '<span class="fill-blank">______</span>')}"</span><br><small style="color:#6b7280;">(meaning: ${escapeHtml(current.meaning)})</small>`;
        } else {
            questionText.innerHTML = `Type the word that means:<br><span style="font-weight:400;">"${escapeHtml(current.meaning)}"</span>`;
        }

        if (isReviewing && past) {
            // Read-only: show what was typed + correct answer
            fillInput.value = past.answer;
            fillInput.disabled = true;
            fillInput.oninput = null;
            fillInput.onkeypress = null;
        } else {
            fillInput.value = '';
            fillInput.disabled = false;
            fillInput.oninput = () => { submitBtn.disabled = fillInput.value.trim().length === 0; };
            fillInput.onkeypress = (e) => {
                if (e.key === 'Enter' && !submitBtn.disabled) { e.preventDefault(); submitAnswer(); }
            };
            setTimeout(() => fillInput.focus(), 50);
        }
    } else {
        fillArea.classList.add('hidden');
        answerOptions.classList.remove('hidden');

        if (quiz.quizType === 'meaning') {
            questionText.textContent = `What does "${current.word}" mean?`;
        } else {
            questionText.textContent = `Which word means: "${current.meaning}"?`;
        }

        // Options: when reviewing, reuse stored options if any; otherwise generate.
        // For simplicity, when reviewing we show the chosen answer + correct answer as static rows.
        if (isReviewing && past) {
            const correctVal = quiz.quizType === 'meaning' ? current.meaning : current.word;
            const rows = [];
            rows.push({ text: past.answer, state: past.correct ? 'correct' : 'wrong' });
            if (!past.correct) rows.push({ text: correctVal, state: 'correct' });
            answerOptions.innerHTML = rows.map(r => `
                <label class="answer-option ${r.state === 'correct' ? 'review-correct' : 'review-wrong'}">
                    <span>${r.state === 'correct' ? '✓' : '✗'} ${escapeHtml(r.text)}</span>
                </label>
            `).join('');
        } else {
            const options = quiz.getOptions();
            answerOptions.innerHTML = options.map((option, i) => `
                <label class="answer-option">
                    <input type="radio" name="answer" value="${escapeHtml(option)}" data-index="${i}">
                    <span>${escapeHtml(option)}</span>
                </label>
            `).join('');
            answerOptions.querySelectorAll('input[type="radio"]').forEach(radio => {
                radio.addEventListener('change', () => { submitBtn.disabled = false; });
            });
        }
    }

    // Feedback + submit button visibility
    const feedback = document.getElementById('feedback');
    if (isReviewing) {
        // Read-only mode: hide submit + feedback box
        submitBtn.classList.add('hidden');
        feedback.classList.add('hidden');
    } else {
        submitBtn.classList.remove('hidden');
        feedback.classList.add('hidden');
        submitBtn.disabled = true;
    }
}

function submitAnswer() {
    const current = quiz.getCurrentQuestion();
    let answer;

    if (current._qType === 'fill') {
        answer = document.getElementById('fillInput').value.trim();
        if (!answer) return;
        document.getElementById('fillInput').disabled = true;
    } else {
        const selected = document.querySelector('input[name="answer"]:checked');
        if (!selected) return;
        answer = selected.value;
    }

    const isCorrect = quiz.checkAnswer(answer);

    // Show feedback
    const feedback = document.getElementById('feedback');
    const feedbackText = document.getElementById('feedbackText');

    if (isCorrect) {
        feedback.classList.add('correct');
        feedback.classList.remove('incorrect');
        feedbackText.innerHTML = `✓ Correct! "${escapeHtml(current.word)}" means "${escapeHtml(current.meaning)}"`;
    } else {
        feedback.classList.add('incorrect');
        feedback.classList.remove('correct');
        if (current._qType === 'fill') {
            feedbackText.innerHTML = `✗ Incorrect. The answer is "${escapeHtml(current.word)}" — you wrote "${escapeHtml(answer)}"`;
        } else {
            feedbackText.innerHTML = `✗ Incorrect. "${escapeHtml(current.word)}" means "${escapeHtml(current.meaning)}", not "${escapeHtml(answer)}"`;
        }
    }

    feedback.classList.remove('hidden');
    document.getElementById('submitAnswer').disabled = true;

    // Now that this question is answered, enable Next (and lock the answer)
    const nextBtn = document.getElementById('nextQuestion');
    nextBtn.disabled = false;
    if (quiz.currentIndex === quiz.words.length - 1) {
        nextBtn.textContent = 'Finish →';
    }
    // Lock the multiple-choice options so they can't be changed after submitting
    document.querySelectorAll('#answerOptions input[type="radio"]').forEach(r => { r.disabled = true; });
}

function nextQuestion() {
    if (viewingIndex !== null) {
        // We're reviewing a past question — move forward
        const next = viewingIndex + 1;
        if (next < quiz.currentIndex) {
            // Still an earlier answered question — keep reviewing
            viewingIndex = next;
        } else {
            // Reached the live current question — exit review mode
            viewingIndex = null;
        }
        displayQuestion();
        return;
    }

    // Live mode: advance to the next unanswered question (or finish)
    if (quiz.nextQuestion()) {
        displayQuestion();
    } else {
        showResults();
    }
}

function showResults() {
    document.getElementById('quizGame').classList.add('hidden');
    document.getElementById('quizResults').classList.remove('hidden');
    document.getElementById('missedReview').classList.add('hidden');

    const score = quiz.getScore();
    const percentage = quiz.getPercentage();

    document.getElementById('finalScore').textContent = score;

    let message = '';
    if (percentage === 100) {
        message = '🎉 Perfect! You got them all right!';
    } else if (percentage >= 80) {
        message = '🌟 Excellent! You\'re doing great!';
    } else if (percentage >= 60) {
        message = '👍 Good job! Keep practicing!';
    } else if (percentage >= 40) {
        message = '💪 You\'re getting there! Keep going!';
    } else {
        message = '📚 Keep learning! You\'ll improve with practice!';
    }

    document.getElementById('scoreMessage').textContent = message;

    // Update stats
    const stats = store.getStats();
    stats.totalSessions += 1;
    stats.totalCorrect += quiz.correct;
    stats.totalAnswered += quiz.words.length;

    // Update streaks
    const today = store.getTodayKey();
    if (stats.lastStudyDate !== today) {
        // Check if yesterday was a study day (consecutive)
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayKey = yesterday.toISOString().split('T')[0];

        if (stats.lastStudyDate === yesterdayKey) {
            stats.currentStreak += 1;
        } else if (stats.lastStudyDate === null) {
            // First ever session
            stats.currentStreak = 1;
        } else {
            // Gap in study — reset streak
            stats.currentStreak = 1;
        }
        stats.longestStreak = Math.max(stats.longestStreak, stats.currentStreak);
        stats.lastStudyDate = today;
    }

    store.saveStats(stats);

    // Log activity
    store.logActivity('quizzesTaken', 1);
    store.logActivity('wordsQuizzed', quiz.words.length);
}

// Show a table of the words answered incorrectly
function showMissedReview() {
    const container = document.getElementById('missedReview');
    const list = document.getElementById('missedList');

    // Collect wrong answers from results
    const missed = quiz.results.filter(r => r && !r.correct);

    if (missed.length === 0) {
        list.innerHTML = '<p style="color:#10b981; margin:0.5rem 0;">🎉 No mistakes — you got everything right!</p>';
        container.classList.remove('hidden');
        return;
    }

    list.innerHTML = `
        <table class="missed-table">
            <thead>
                <tr>
                    <th>Word</th>
                    <th>Meaning</th>
                    <th>Your answer</th>
                    <th>Correct answer</th>
                </tr>
            </thead>
            <tbody>
                ${missed.map(r => {
                    const correctVal = r.quizType === 'meaning' && r.qType !== 'fill' ? r.meaning : r.word;
                    return `
                        <tr>
                            <td>${escapeHtml(r.word)}</td>
                            <td>${escapeHtml(r.meaning)}</td>
                            <td class="missed-wrong">${escapeHtml(r.answer || '(blank)')}</td>
                            <td class="missed-right">${escapeHtml(correctVal)}</td>
                        </tr>
                    `;
                }).join('')}
            </tbody>
        </table>
    `;
    container.classList.remove('hidden');
}

// =====================================================
// Writing Practice
// =====================================================
function initWritingPractice() {
    const startBtn = document.getElementById('startWriting');
    const checkBtn = document.getElementById('checkSentence');
    const nextBtn = document.getElementById('nextWord');

    startBtn.addEventListener('click', startWritingPractice);
    checkBtn.addEventListener('click', checkSentence);
    nextBtn.addEventListener('click', nextWritingWord);
}

let currentWritingWord = null;

function startWritingPractice() {
    let words = store.getAll();
    const category = document.getElementById('writeCategory').value;
    if (category) {
        words = words.filter(w => w.category === category);
    }
    if (words.length === 0) {
        alert(category ? `No words in category "${category}". Add some words first!` : 'Add some words first!');
        return;
    }

    currentWritingWord = words[Math.floor(Math.random() * words.length)];

    document.getElementById('writeSetup').classList.add('hidden');
    document.getElementById('writePractice').classList.remove('hidden');

    document.getElementById('targetWord').textContent = currentWritingWord.word;
    document.getElementById('targetMeaning').textContent = currentWritingWord.meaning;
    document.getElementById('userSentence').value = '';
    document.getElementById('sentenceFeedback').classList.add('hidden');
    document.getElementById('userSentence').focus();
}

// API Key Management — prefer Settings (localStorage) over sessionStorage
function getApiKey() {
    // First check Settings input
    const settingsKey = document.getElementById('apiKey')?.value?.trim();
    if (settingsKey) return settingsKey;
    // Then check localStorage (saved from settings)
    const stored = localStorage.getItem('vocab_api_key');
    if (stored) return stored;
    // Fallback to sessionStorage
    return sessionStorage.getItem('vocab_api_key');
}

function setApiKey(apiKey) {
    localStorage.setItem('vocab_api_key', apiKey);
    sessionStorage.setItem('vocab_api_key', apiKey);
}

async function promptForApiKey() {
    return new Promise((resolve) => {
        // Create modal
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.5);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 1000;
        `;
        
        modal.innerHTML = `
            <div style="
                background: white;
                padding: 2rem;
                border-radius: 12px;
                max-width: 400px;
                width: 90%;
                box-shadow: 0 10px 25px rgba(0,0,0,0.2);
            ">
                <h3 style="margin-top: 0; color: #4f46e5;">🔑 API Key Required</h3>
                <p style="color: #6b7280; margin-bottom: 1rem;">To use AI sentence checking, please enter your API key. It will be stored securely for this session only.</p>
                <input type="password" id="apiKeyInput" placeholder="Enter your API key..." style="
                    width: 100%;
                    padding: 0.75rem;
                    border: 2px solid #e5e7eb;
                    border-radius: 6px;
                    margin-bottom: 1rem;
                    font-size: 14px;
                    box-sizing: border-box;
                ">
                <div style="display: flex; gap: 0.5rem; justify-content: flex-end;">
                    <button id="cancelBtn" style="
                        padding: 0.5rem 1rem;
                        border: 1px solid #d1d5db;
                        background: white;
                        color: #6b7280;
                        border-radius: 6px;
                        cursor: pointer;
                    ">Cancel</button>
                    <button id="saveBtn" style="
                        padding: 0.5rem 1rem;
                        border: none;
                        background: #4f46e5;
                        color: white;
                        border-radius: 6px;
                        cursor: pointer;
                    ">Save & Continue</button>
                </div>
            </div>
        `;
        
        document.body.appendChild(modal);
        
        const input = modal.querySelector('#apiKeyInput');
        const saveBtn = modal.querySelector('#saveBtn');
        const cancelBtn = modal.querySelector('#cancelBtn');
        
        input.focus();
        
        const cleanup = () => {
            document.body.removeChild(modal);
        };
        
        saveBtn.onclick = () => {
            const apiKey = input.value.trim();
            if (apiKey) {
                setApiKey(apiKey);
                cleanup();
                resolve(apiKey);
            } else {
                input.style.borderColor = '#ef4444';
                input.placeholder = 'API key is required';
            }
        };
        
        cancelBtn.onclick = () => {
            cleanup();
            resolve(null);
        };
        
        input.onkeypress = (e) => {
            if (e.key === 'Enter') {
                saveBtn.click();
            }
        };
        
        modal.onclick = (e) => {
            if (e.target === modal) {
                cleanup();
                resolve(null);
            }
        };
    });
}

async function getAIFeedback(sentence, word) {
    // Get API key from Settings (no hardcoded key — user must provide their own)
    const apiKey = getApiKey();
    if (!apiKey) {
        throw new Error('No API key set. Add your key in Settings → AI to enable AI feedback.');
    }

    const systemPrompt = `You are an expert English language tutor helping an intermediate (B1-B2) learner improve their writing. Your goal is to provide constructive, encouraging feedback that helps them write more naturally and accurately.

Guidelines:
- Focus on the most important improvements (don't overwhelm with minor issues)
- Explain WHY changes improve the sentence
- Provide alternative phrasings when helpful
- Maintain an encouraging, supportive tone
- Consider both grammar and naturalness`;

    const userPrompt = `Target word: "${word.word}"
Word meaning: "${word.meaning}"
Student's sentence: "${sentence}"

Please analyze this sentence and provide feedback in this JSON format:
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

Be encouraging but honest. Focus on helping them improve. Keep feedback concise but helpful.
IMPORTANT: Return ONLY valid JSON, no markdown formatting.`;

    const response = await fetch('https://carmella-overviolent-unsomberly.ngrok-free.dev/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'ngrok-skip-browser-warning': 'true',
            'User-Agent': 'VocabTrainer/1.0'
        },
        body: JSON.stringify({
            model: 'claude-sonnet-4',
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ],
            temperature: 0.7,
            max_tokens: 600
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
    const aiResponse = data.choices[0].message.content;
    
    // Try to parse JSON response (strip markdown code fences if present)
    try {
        const cleaned = aiResponse.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
        const feedback = JSON.parse(cleaned);
        return feedback;
    } catch (parseError) {
        // If JSON parsing fails, create structured feedback from text
        return {
            grammar: "✓ Analysis completed",
            naturalness: 3,
            naturalness_feedback: "See details below",
            wordUsage: "Word usage analyzed",
            suggestions: aiResponse,
            alternative: `Consider different phrasing with "${word.word}".`,
            issues: [],
            overall_feedback: aiResponse
        };
    }
}

async function checkSentence() {
    const sentence = document.getElementById('userSentence').value.trim();
    if (!sentence) {
        alert('Please write a sentence first!');
        return;
    }

    // Show loading state
    const checkBtn = document.getElementById('checkSentence');
    const originalText = checkBtn.textContent;
    checkBtn.textContent = '🔄 Checking with AI...';
    checkBtn.disabled = true;

    try {
        const feedback = await getAIFeedback(sentence, currentWritingWord);
        displaySentenceFeedback(feedback);
        showNotification('AI feedback received! ✨', 'success');
    } catch (error) {
        console.error('AI check failed:', error);
        
        if (error.message.includes('API key')) {
            showNotification(error.message, 'error');
        } else if (error.message.includes('offline') || error.message.includes('tunnel')) {
            showNotification('AI server offline — check that ngrok is running', 'error');
        } else if (error.message.includes('Failed to fetch')) {
            showNotification('Cannot reach AI server — is ngrok tunnel active?', 'error');
        } else {
            showNotification(`AI error: ${error.message}`, 'error');
        }
        
        // Show fallback feedback with clear message that AI was unavailable
        const feedback = generateMockFeedback(sentence, currentWritingWord);
        feedback.overall_feedback = '⚠️ AI is currently unavailable. This is basic offline feedback only.';
        displaySentenceFeedback(feedback);
    } finally {
        checkBtn.textContent = originalText;
        checkBtn.disabled = false;
    }
}

function generateMockFeedback(sentence, word) {
    const hasWord = sentence.toLowerCase().includes(word.word.toLowerCase());
    const length = sentence.split(' ').length;
    const endsWithPunctuation = /[.!?]$/.test(sentence);

    return {
        grammar: '✓ Grammar looks good!',
        naturalness: hasWord ? 5 : 3,
        alternative: `"It was ${word.word} to see such a perfect example."`,
        example: `Another way to use "${word.word}": ${word.example}`,
        issues: [],
    };
}

function displaySentenceFeedback(feedback) {
    const feedbackContent = document.getElementById('feedbackContent');
    
    // Build issues display
    let issuesHtml = '';
    if (feedback.issues && feedback.issues.length > 0) {
        issuesHtml = `
            <div class="feedback-item" style="border-left: 3px solid #ef4444; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>⚠️ Issues to fix:</strong>
                <ul style="margin: 0.25rem 0 0 1rem; padding: 0;">${feedback.issues.map(issue => `<li>${issue}</li>`).join('')}</ul>
            </div>
        `;
    }

    // Corrected sentence (if different from original)
    let correctedHtml = '';
    if (feedback.corrected_sentence && !feedback.corrected_sentence.toLowerCase().includes('correct')) {
        correctedHtml = `
            <div class="feedback-item" style="border-left: 3px solid #f59e0b; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>✏️ Corrected:</strong> "${feedback.corrected_sentence}"
            </div>
        `;
    }

    feedbackContent.innerHTML = `
        <div class="feedback-item" style="border-left: 3px solid #10b981; padding-left: 0.75rem; margin-bottom: 0.75rem;">
            <strong>Grammar:</strong> ${feedback.grammar || 'N/A'}
        </div>
        ${correctedHtml}
        <div class="feedback-item" style="border-left: 3px solid #3b82f6; padding-left: 0.75rem; margin-bottom: 0.75rem;">
            <strong>Naturalness:</strong> ${feedback.naturalness || '?'}/5
            ${feedback.naturalness_feedback ? `<br><small style="color: #6b7280;">${feedback.naturalness_feedback}</small>` : ''}
        </div>
        ${feedback.wordUsage ? `
            <div class="feedback-item" style="border-left: 3px solid #8b5cf6; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>Word Usage:</strong> ${feedback.wordUsage}
            </div>
        ` : ''}
        ${feedback.suggestions ? `
            <div class="feedback-item" style="border-left: 3px solid #f59e0b; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>💡 Suggestions:</strong> ${feedback.suggestions}
            </div>
        ` : ''}
        ${issuesHtml}
        ${feedback.alternative ? `
            <div class="feedback-item" style="border-left: 3px solid #6366f1; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>Alternative:</strong> "${feedback.alternative}"
            </div>
        ` : ''}
        ${feedback.additional_example ? `
            <div class="feedback-item" style="border-left: 3px solid #14b8a6; padding-left: 0.75rem; margin-bottom: 0.75rem;">
                <strong>📝 Another example:</strong> "${feedback.additional_example}"
            </div>
        ` : ''}
        ${feedback.overall_feedback ? `
            <div class="feedback-item" style="border-left: 3px solid #10b981; padding-left: 0.75rem; margin-bottom: 0.75rem; background: #f0fdf4; padding: 0.5rem 0.75rem; border-radius: 4px;">
                <strong>${feedback.overall_feedback}</strong>
            </div>
        ` : ''}
    `;

    document.getElementById('sentenceFeedback').classList.remove('hidden');
}

function nextWritingWord() {
    startWritingPractice();
}

// =====================================================
// Progress Statistics
// =====================================================
function updateProgressStats() {
    const words = store.getAll();
    const stats = store.getStats();

    // Update counts
    document.getElementById('totalWords').textContent = words.length;

    const mastered = words.filter(w => w.mastery >= 4).length;
    const learning = words.filter(w => w.mastery > 0 && w.mastery < 4).length;

    document.getElementById('masteredWords').textContent = mastered;
    document.getElementById('learningWords').textContent = learning;

    // Quiz accuracy
    const accuracy = stats.totalAnswered > 0
        ? Math.round((stats.totalCorrect / stats.totalAnswered) * 100)
        : 0;
    document.getElementById('quizAccuracy').textContent = `${accuracy}%`;

    // Streaks
    document.getElementById('currentStreak').textContent = `${stats.currentStreak} days`;
    document.getElementById('longestStreak').textContent = `${stats.longestStreak} days`;

    // Activity chart — render last 7 days dynamically
    const weekActivity = store.getActivityForWeek();
    const maxActivity = Math.max(...weekActivity.map(d => d.total), 1); // avoid division by 0
    const chartContainer = document.getElementById('activityChart');
    const bars = chartContainer.querySelectorAll('.activity-bar');

    bars.forEach((bar, index) => {
        const data = weekActivity[index];
        const fill = bar.querySelector('.bar-fill');
        const value = bar.querySelector('.bar-value');
        const label = bar.querySelector('.bar-label');

        const heightPercent = Math.round((data.total / maxActivity) * 100);
        fill.style.height = `${heightPercent}%`;
        value.textContent = data.total;
        label.textContent = data.day;
    });

    // Mastery distribution
    const unknown = words.filter(w => w.mastery === 0).length;
    const recognized = words.filter(w => w.mastery === 1).length;
    const understood = words.filter(w => w.mastery >= 2 && w.mastery <= 3).length;

    const total = words.length || 1;
    const unknownPct = Math.round((unknown / total) * 100);
    const recognizedPct = Math.round((recognized / total) * 100);
    const understoodPct = Math.round((understood / total) * 100);
    const masteredPct = Math.round((mastered / total) * 100);

    document.getElementById('masteryUnknown').textContent = `${unknownPct}%`;
    document.getElementById('masteryRecognized').textContent = `${recognizedPct}%`;
    document.getElementById('masteryUnderstood').textContent = `${understoodPct}%`;
    document.getElementById('masteryMastered').textContent = `${masteredPct}%`;

    // Update mastery bar widths
    document.querySelector('.mastery-fill.unknown').style.width = `${unknownPct}%`;
    document.querySelector('.mastery-fill.recognized').style.width = `${recognizedPct}%`;
    document.querySelector('.mastery-fill.understood').style.width = `${understoodPct}%`;
    document.querySelector('.mastery-fill.mastered').style.width = `${masteredPct}%`;
}

// =====================================================
// Appearance (theme + font size)
// =====================================================
function applyAppearance(settings) {
    const root = document.documentElement;

    // Font size
    root.setAttribute('data-font', settings.fontSize || 'normal');

    // Theme: light / dark / auto (follow system)
    let theme = settings.theme || 'auto';
    if (theme === 'auto') {
        const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        theme = prefersDark ? 'dark' : 'light';
    }
    root.setAttribute('data-theme', theme);
}

// =====================================================
// Settings
// =====================================================
function initSettings() {
    const exportBtn = document.getElementById('exportData');
    const importBtn = document.getElementById('importData');
    const importFile = document.getElementById('importFile');
    const resetBtn = document.getElementById('resetProgress');
    const clearBtn = document.getElementById('clearData');

    // Load current settings
    const settings = store.getSettings();
    document.getElementById('aiEnabled').checked = settings.aiEnabled;
    document.getElementById('theme').value = settings.theme;
    document.getElementById('fontSize').value = settings.fontSize;

    // Apply appearance now, and re-apply whenever changed
    applyAppearance(settings);

    document.getElementById('theme').addEventListener('change', (e) => {
        settings.theme = e.target.value;
        store.saveSettings(settings);
        applyAppearance(settings);
    });
    document.getElementById('fontSize').addEventListener('change', (e) => {
        settings.fontSize = e.target.value;
        store.saveSettings(settings);
        applyAppearance(settings);
    });
    document.getElementById('aiEnabled').addEventListener('change', (e) => {
        settings.aiEnabled = e.target.checked;
        store.saveSettings(settings);
    });

    // Account section — show email + wire change password
    const accountEmailEl = document.getElementById('accountEmail');
    if (accountEmailEl) accountEmailEl.textContent = auth.getEmail() || '—';

    const changePwBtn = document.getElementById('changePasswordBtn');
    if (changePwBtn) {
        changePwBtn.addEventListener('click', async () => {
            const newPw = document.getElementById('newPassword').value;
            const confirmPw = document.getElementById('confirmPassword').value;

            if (!newPw || newPw.length < 6) {
                showNotification('Password must be at least 6 characters', 'error');
                return;
            }
            if (newPw !== confirmPw) {
                showNotification('Passwords do not match', 'error');
                return;
            }

            const original = changePwBtn.textContent;
            changePwBtn.disabled = true;
            changePwBtn.textContent = 'Updating...';
            try {
                await auth.updatePassword(newPw);
                document.getElementById('newPassword').value = '';
                document.getElementById('confirmPassword').value = '';
                showNotification('Password changed successfully! ✓', 'success');
            } catch (err) {
                showNotification(err.message || 'Failed to change password', 'error');
            } finally {
                changePwBtn.disabled = false;
                changePwBtn.textContent = original;
            }
        });
    }

    // Event listeners
    exportBtn.addEventListener('click', exportData);
    importBtn.addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', handleImport);
    resetBtn.addEventListener('click', resetProgress);
    clearBtn.addEventListener('click', clearAllData);

    // Save API key to localStorage when changed
    const apiKeyInput = document.getElementById('apiKey');
    // Load saved API key
    const savedKey = localStorage.getItem('vocab_api_key');
    if (savedKey) {
        apiKeyInput.value = savedKey;
    }
    apiKeyInput.addEventListener('change', (e) => {
        const key = e.target.value.trim();
        if (key) {
            setApiKey(key);
            showNotification('API key saved!', 'success');
        }
    });

    // Category management
    renderCategoryList();
    document.getElementById('addCategoryBtn').addEventListener('click', () => {
        const input = document.getElementById('newCategoryInput');
        const name = input.value.trim();
        if (!name) return;
        if (store.addCategory(name)) {
            input.value = '';
            renderCategoryList();
            populateCategoryDropdowns();
            showNotification(`Category "${name}" added!`, 'success');
        } else {
            showNotification('Category already exists or invalid', 'error');
        }
    });
    // Allow Enter key to add category
    document.getElementById('newCategoryInput').addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('addCategoryBtn').click();
        }
    });
}

function renderCategoryList() {
    const categories = store.getCategories();
    const container = document.getElementById('categoryList');
    if (categories.length === 0) {
        container.innerHTML = '<p style="color: #9ca3af; font-size: 0.9rem;">No categories yet.</p>';
        return;
    }
    container.innerHTML = categories.map(cat => `
        <div style="display: flex; align-items: center; justify-content: space-between; padding: 0.5rem 0.75rem; background: #f9fafb; border-radius: 6px; margin-bottom: 0.5rem;">
            <span style="font-size: 0.95rem;">📁 ${escapeHtml(cat)}</span>
            <button type="button" onclick="removeCategoryItem('${escapeHtml(cat)}')" style="
                background: none; border: none; color: #ef4444; cursor: pointer; font-size: 1.1rem; padding: 0.25rem;
            ">✕</button>
        </div>
    `).join('');
}

function removeCategoryItem(name) {
    store.deleteCategory(name);
    renderCategoryList();
    populateCategoryDropdowns();
    showNotification(`Category "${name}" removed`, 'info');
}

function exportData() {
    const words = store.getAll();
    const stats = store.getStats();
    const data = { words, stats, exportDate: new Date().toISOString() };

    const dataStr = JSON.stringify(data, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);

    const link = document.createElement('a');
    link.href = url;
    link.download = `vocab-backup-${new Date().toISOString().split('T')[0]}.json`;
    link.click();

    showNotification('Data exported successfully!', 'success');
}

function handleImport(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
        try {
            const data = JSON.parse(event.target.result);
            if (!Array.isArray(data.words)) throw new Error('Invalid file format');

            showNotification('Importing to cloud...', 'info');
            const uid = auth.getUserId();

            // Auto-create any categories referenced by the imported words
            const existingCats = new Set(store.getCategories());
            const newCats = new Set();
            for (const w of data.words) {
                if (w.category && !existingCats.has(w.category)) newCats.add(w.category);
            }
            for (const cat of newCats) {
                await sb.upsert('categories', { name: cat, user_id: uid });
            }

            // Upsert each word into Supabase (attach owner)
            let idCounter = 0;
            for (const w of data.words) {
                await sb.upsert('words', {
                    id: w.id || (Date.now().toString() + '-' + (idCounter++)),
                    word: w.word,
                    meaning: w.meaning,
                    example: w.example || '',
                    source: w.source || '',
                    category: w.category || '',
                    mastery: w.mastery || 0,
                    attempts: w.attempts || 0,
                    correct: w.correct || 0,
                    created_at: w.createdAt || new Date().toISOString(),
                    user_id: uid,
                });
            }
            if (data.stats) {
                await sb.upsert('stats', { user_id: uid, data: data.stats });
            }
            // Reload cache from cloud
            await store.load();
            displayWords('');
            store.updateWordCount();
            populateCategoryDropdowns();
            renderCategoryList();
            showNotification(`Imported ${data.words.length} words successfully!`, 'success');
        } catch (err) {
            alert('Error importing file: ' + err.message);
        }
    };
    reader.readAsText(file);
}

function resetProgress() {
    if (confirm('Are you sure? This will reset all your quiz progress but keep your vocabulary.')) {
        store.saveStats({
            totalSessions: 0,
            totalCorrect: 0,
            totalAnswered: 0,
            currentStreak: 0,
            longestStreak: 0,
            lastStudyDate: null,
        });
        showNotification('Progress reset!', 'success');
    }
}

async function clearAllData() {
    if (confirm('WARNING: This will delete ALL data permanently. Are you sure?')) {
        if (confirm('This cannot be undone. Are you really sure?')) {
            try {
                showNotification('Deleting all data...', 'info');
                // Delete every word from Supabase
                const words = store.getAll().slice();
                for (const w of words) {
                    await sb.remove('words', { id: w.id });
                }
                // Reset stats for this user
                await sb.upsert('stats', {
                    user_id: auth.getUserId(),
                    data: { totalSessions: 0, totalCorrect: 0, totalAnswered: 0, currentStreak: 0, longestStreak: 0, lastStudyDate: null, activityLog: [] }
                });
                location.reload();
            } catch (err) {
                showNotification('Failed to clear cloud data: ' + err.message, 'error');
            }
        }
    }
}

// =====================================================
// Notifications
// =====================================================
function showNotification(message, type = 'info') {
    const notification = document.createElement('div');
    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        padding: 1rem 1.5rem;
        border-radius: 8px;
        color: white;
        z-index: 1000;
        animation: slideIn 0.3s ease;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    `;

    if (type === 'success') {
        notification.style.background = '#10b981';
    } else if (type === 'error') {
        notification.style.background = '#ef4444';
    } else {
        notification.style.background = '#4f46e5';
    }

    notification.textContent = message;
    document.body.appendChild(notification);

    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => notification.remove(), 300);
    }, 3000);
}

// =====================================================
// Initialization
// =====================================================
// =====================================================
// Auth screen wiring
// =====================================================
let appInitialized = false;
let authMode = 'login'; // 'login' | 'signup'

function showAuthScreen() {
    document.getElementById('authScreen').style.display = 'flex';
    document.getElementById('appContainer').style.display = 'none';
}

function showApp() {
    document.getElementById('authScreen').style.display = 'none';
    document.getElementById('appContainer').style.display = '';
    document.getElementById('userEmail').textContent = auth.getEmail() || '';
}

function setAuthError(msg) {
    const el = document.getElementById('authError');
    if (msg) {
        el.textContent = msg;
        el.style.display = 'block';
    } else {
        el.style.display = 'none';
    }
}

function toggleAuthMode() {
    authMode = authMode === 'login' ? 'signup' : 'login';
    const isLogin = authMode === 'login';
    document.getElementById('authSubtitle').textContent = isLogin ? 'Log in to access your vocabulary' : 'Create an account to get started';
    document.getElementById('authSubmitBtn').textContent = isLogin ? 'Log In' : 'Sign Up';
    document.getElementById('authToggleText').textContent = isLogin ? "Don't have an account?" : 'Already have an account?';
    document.getElementById('authToggleLink').textContent = isLogin ? 'Sign up' : 'Log in';
    document.getElementById('authPassword').setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
    setAuthError('');
}

function initAuthScreen() {
    const form = document.getElementById('authForm');
    const toggleLink = document.getElementById('authToggleLink');
    const submitBtn = document.getElementById('authSubmitBtn');

    toggleLink.addEventListener('click', (e) => {
        e.preventDefault();
        toggleAuthMode();
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        setAuthError('');
        const email = document.getElementById('authEmail').value.trim();
        const password = document.getElementById('authPassword').value;
        const originalLabel = submitBtn.textContent;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Please wait...';

        try {
            if (authMode === 'signup') {
                const result = await auth.signUp(email, password);
                if (!result.session) {
                    // Email confirmation required
                    setAuthError('Check your email to confirm your account, then log in.');
                    toggleAuthMode(); // switch to login mode
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Log In';
                    return;
                }
            } else {
                await auth.signIn(email, password);
            }
            // Logged in — start the app
            await startApp();
        } catch (err) {
            setAuthError(err.message || 'Authentication failed');
            submitBtn.disabled = false;
            submitBtn.textContent = originalLabel;
        }
    });

    // Logout button (in header)
    document.getElementById('logoutBtn').addEventListener('click', async () => {
        await auth.signOut();
        location.reload();
    });
}

// Load data + initialize the whole app (only once)
async function startApp() {
    showApp();

    // Ensure device settings exist
    if (!store.getSettings()) {
        store.saveSettings({ aiEnabled: true, theme: 'auto', fontSize: 'normal' });
    }
    // Apply saved appearance immediately (also affects the login screen)
    applyAppearance(store.getSettings());
    // React to OS theme changes when in "auto" mode
    if (window.matchMedia) {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
            applyAppearance(store.getSettings());
        });
    }

    // Load this user's data from Supabase
    try {
        await store.load();
    } catch (err) {
        // load() already notified the user; continue so UI still renders
    }

    if (!appInitialized) {
        initTabNavigation();
        initAddWordForm();
        initWordList();
        initQuiz();
        initWritingPractice();
        initSettings();
        appInitialized = true;
    }
    populateCategoryDropdowns();
    store.updateWordCount();
    displayWords('');
}

// =====================================================
// Initialization
// =====================================================
document.addEventListener('DOMContentLoaded', async () => {
    // Apply saved appearance right away (themes the login screen too)
    if (!store.getSettings()) {
        store.saveSettings({ aiEnabled: true, theme: 'auto', fontSize: 'normal' });
    }
    applyAppearance(store.getSettings());

    initAuthScreen();

    // Restore a saved session if present
    auth.loadSession();
    if (auth.isLoggedIn()) {
        await startApp();
    } else {
        showAuthScreen();
    }
});

// Animation keyframes
const style = document.createElement('style');
style.textContent = `
    @keyframes slideIn {
        from {
            transform: translateX(400px);
            opacity: 0;
        }
        to {
            transform: translateX(0);
            opacity: 1;
        }
    }

    @keyframes slideOut {
        from {
            transform: translateX(0);
            opacity: 1;
        }
        to {
            transform: translateX(400px);
            opacity: 0;
        }
    }
`;
document.head.appendChild(style);
