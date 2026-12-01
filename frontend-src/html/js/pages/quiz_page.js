// 非 Web 学科的练习页：选择题为主，判分在本地完成，右侧同时给本节讲义。
// 数据来源：GET /quiz-tasks/{topic}（教师端生成课程时把 quiz 场景落成题目）
//          GET /learning-content/{topic}（四张讲解卡的内容，这里拼成一篇讲义）
import { marked } from '../vendor/marked.esm.js';
import { buildBackendUrl, initializeConfig } from '../modules/config.js';
import { getUrlParam } from '../modules/navigation.js';
import '../api_client.js';
import chatModule from '../modules/chat.js';
import websocket from '../modules/websocket_client.js';

const state = {
    topicId: '',
    questions: [],
    answers: new Map(),
    submitted: false
};

const el = (id) => document.getElementById(id);

// 结果区空态（提交前 / 点「再做一次」后）
const RESULT_EMPTY_HTML = `
  <div class="quiz-result-empty">
    <iconify-icon icon="mdi:progress-clock" width="28" height="28"></iconify-icon>
    <div>选好答案后点「提交答案」，<br>这里会显示每题的对错与解析</div>
  </div>`;

function extractTopicId() {
    const data = getUrlParam('topic');
    return data && data.id ? data.id : '';
}

async function fetchJson(path) {
    const response = await fetch(buildBackendUrl(path), { credentials: 'same-origin' });
    return response.json();
}

function renderQuestions() {
    const container = el('quiz-questions');
    if (!container) return;
    container.innerHTML = '';

    if (!state.questions.length) {
        container.innerHTML = '<div class="quiz-empty">本节还没有练习题。</div>';
        return;
    }

    state.questions.forEach((question, index) => {
        const card = document.createElement('div');
        card.className = 'quiz-question';
        card.dataset.index = String(index);

        const stem = document.createElement('div');
        stem.className = 'quiz-stem';
        stem.textContent = `${index + 1}. ${question.stem}`;
        card.appendChild(stem);

        const options = document.createElement('div');
        options.className = 'quiz-options';
        question.options.forEach((text, optionIndex) => {
            const label = document.createElement('label');
            label.className = 'quiz-option';

            const input = document.createElement('input');
            input.type = 'radio';
            input.name = `q${index}`;
            input.value = String(optionIndex);
            input.addEventListener('change', () => {
                if (state.submitted) return;
                state.answers.set(index, optionIndex);
                updateSubmitState();
            });

            const span = document.createElement('span');
            span.textContent = text;

            label.append(input, span);
            options.appendChild(label);
        });
        card.appendChild(options);

        const tip = document.createElement('div');
        tip.className = 'quiz-tip';
        tip.hidden = true;
        card.appendChild(tip);

        container.appendChild(card);
    });
    updateSubmitState();
}

function updateSubmitState() {
    const button = el('quiz-submit');
    if (!button) return;
    button.disabled = state.submitted || state.answers.size !== state.questions.length;
}

function submitQuiz() {
    if (state.submitted) return;
    state.submitted = true;

    const cards = document.querySelectorAll('.quiz-question');
    let correctCount = 0;
    const resultLines = [];

    state.questions.forEach((question, index) => {
        const picked = state.answers.get(index);
        const isCorrect = picked === question.answer;
        if (isCorrect) correctCount += 1;

        const card = cards[index];
        if (card) {
            card.classList.toggle('is-correct', isCorrect);
            card.classList.toggle('is-wrong', !isCorrect);
            const options = card.querySelectorAll('.quiz-option');
            options.forEach((option, optionIndex) => {
                const input = option.querySelector('input');
                if (input) input.disabled = true;
                if (optionIndex === question.answer) option.classList.add('is-answer');
            });
            const tip = card.querySelector('.quiz-tip');
            if (tip) {
                tip.hidden = false;
                const pickedText = picked === undefined ? '未作答' : question.options[picked];
                const answerText = question.options[question.answer];
                tip.innerHTML = '';
                const head = document.createElement('div');
                head.textContent = isCorrect
                    ? `答对了。正确答案：${answerText}`
                    : `答错了。你选的是「${pickedText}」，正确答案：${answerText}`;
                tip.appendChild(head);
                if (question.explanation) {
                    const detail = document.createElement('div');
                    detail.style.marginTop = '4px';
                    detail.textContent = `解析：${question.explanation}`;
                    tip.appendChild(detail);
                }
            }
        }

        resultLines.push({ index, isCorrect, explanation: question.explanation || '' });
    });

    const total = state.questions.length;
    const score = el('quiz-score');
    if (score) {
        score.textContent = `得分 ${correctCount} / ${total}`;
    }

    const results = el('quiz-results');
    if (results) {
        results.innerHTML = '';
        resultLines.forEach((line) => {
            const item = document.createElement('div');
            item.className = `quiz-result-line ${line.isCorrect ? 'ok' : 'bad'}`;
            item.textContent = `第 ${line.index + 1} 题：${line.isCorrect ? '正确' : '错误'}`;
            results.appendChild(item);
            if (line.explanation) {
                const detail = document.createElement('div');
                detail.className = 'quiz-result-line';
                detail.style.color = 'var(--text-light)';
                detail.textContent = line.explanation;
                results.appendChild(detail);
            }
        });
    }

    document.querySelectorAll('.quiz-question input').forEach((input) => { input.disabled = true; });
    const submit = el('quiz-submit');
    if (submit) submit.hidden = true;
    const reset = el('quiz-reset');
    if (reset) reset.hidden = false;

    // 回写后端：落提交记录 + 更新 BKT + 及格记进度，这样学情分析里才看得到
    syncQuizResult(correctCount, total);
}

/**
 * 把整份作答交给后端判分并落库。
 * 本地已经判过一次用于即时反馈，这里以后端结果为准（避免前后端口径不一致）。
 */
async function syncQuizResult(localCorrect, total) {
    const results = el('quiz-results');
    const note = document.createElement('div');
    note.className = 'quiz-result-line';
    note.style.marginTop = '10px';
    note.style.color = 'var(--text-light)';
    note.textContent = '正在记录本次练习…';
    if (results) results.appendChild(note);

    try {
        const payload = {
            topic_id: state.topicId,
            answers: state.questions.map((question, index) => ({
                index,
                answer: state.answers.has(index) ? state.answers.get(index) : null
            }))
        };
        const response = await window.apiClient.post('/submission/submit-quiz', payload);
        if (response.code !== 200 || !response.data) {
            throw new Error(response.message || '记录失败');
        }
        const data = response.data;
        note.textContent = data.passed
            ? `已记录：${data.correct}/${data.total}，已计入掌握度与学习进度`
            : `已记录：${data.correct}/${data.total}，未达 60%，本次不计入学习进度`;
        note.style.color = data.passed ? '#15803d' : 'var(--text-light)';
    } catch (error) {
        console.warn('[quiz] 提交记录失败:', error);
        note.textContent = `本次练习未同步到后台（本地判分 ${localCorrect}/${total}）`;
    }
}

function resetQuiz() {
    state.submitted = false;
    state.answers.clear();
    document.querySelectorAll('.quiz-question').forEach((card) => {
        card.classList.remove('is-correct', 'is-wrong');
        card.querySelectorAll('.quiz-option').forEach((option) => {
            option.classList.remove('is-answer');
            const input = option.querySelector('input');
            if (input) {
                input.disabled = false;
                input.checked = false;
            }
        });
        const tip = card.querySelector('.quiz-tip');
        if (tip) tip.hidden = true;
    });
    const score = el('quiz-score');
    if (score) score.textContent = '';
    const results = el('quiz-results');
    if (results) results.innerHTML = RESULT_EMPTY_HTML;
    const submit = el('quiz-submit');
    if (submit) submit.hidden = false;
    const reset = el('quiz-reset');
    if (reset) reset.hidden = true;
    updateSubmitState();
}

function renderNotes(content) {
    const container = el('quiz-notes');
    if (!container) return;

    // 新版课程把小节正文单独存下来（detail），测试页展示的就是这份详细内容；
    // 学习页的四张卡只是纲要。老数据没有 detail，退回按四张卡拼。
    const detail = (content && content.detail) || '';
    if (detail.trim()) {
        const outline = ((content && content.levels) || [])
            .map((level, index) => `<li>${marked.parse(level.description || '').replace(/^<p>|<\/p>$/g, '')}</li>`)
            .join('');
        const outlineHtml = outline
            ? `<div class="quiz-outline"><h2>本节纲要</h2><ol>${outline}</ol></div>`
            : '';
        container.innerHTML = `<div class="markdown-content">${outlineHtml}${marked(detail)}</div>`;
        container.scrollTop = 0;
        return;
    }

    const levels = (content && content.levels) || [];
    if (!levels.length) {
        container.innerHTML = '<div class="quiz-empty">本节还没有讲义内容。</div>';
        return;
    }
    const titles = ['基础', '进阶', '高级', '挑战'];
    const html = levels.map((level, index) => {
        const heading = `<h2>${titles[index] || `第 ${index + 1} 段`}</h2>`;
        return heading + marked(level.description || '');
    }).join('\n');
    container.innerHTML = `<div class="markdown-content">${html}</div>`;
    container.scrollTop = 0;
}

async function init() {
    await initializeConfig();
    state.topicId = extractTopicId();

    const back = el('backButton');
    if (back) {
        back.addEventListener('click', () => {
            if (window.history.length > 1) window.history.back();
            else window.location.href = '/pages/index.html';
        });
    }

    if (!state.topicId) {
        el('quiz-questions').innerHTML = '<div class="quiz-empty">链接缺少 topic 参数，无法加载题目。</div>';
        return;
    }

    el('quiz-submit')?.addEventListener('click', submitQuiz);
    el('quiz-reset')?.addEventListener('click', resetQuiz);

    // AI 助教：mode 用 learning，让它带着本节讲义回答，而不是去找不存在的编程题
    try {
        chatModule.init('learning', state.topicId, { enableEnterToSend: false });
        websocket.connect();
    } catch (error) {
        console.warn('[quiz] AI 助教初始化失败:', error);
    }

    try {
        const [quizResult, contentResult] = await Promise.all([
            fetchJson(`/quiz-tasks/${encodeURIComponent(state.topicId)}`),
            fetchJson(`/learning-content/${encodeURIComponent(state.topicId)}`)
        ]);

        if (quizResult.code === 200 && quizResult.data) {
            state.questions = quizResult.data.questions || [];
            const title = el('headerTitle');
            if (title && quizResult.data.title) {
                title.textContent = `练习 · ${quizResult.data.title}`;
            }
        }
        renderQuestions();

        if (contentResult.code === 200 && contentResult.data) {
            renderNotes(contentResult.data);
            const codeLink = el('toCodeLink');
            if (codeLink && contentResult.data.has_code) {
                codeLink.href = `/pages/code_practice.html?topic=${encodeURIComponent(state.topicId)}`;
                codeLink.hidden = false;
            }
        } else {
            renderNotes(null);
        }
    } catch (error) {
        console.error('[quiz] 加载失败:', error);
        el('quiz-questions').innerHTML = '<div class="quiz-empty">题目加载失败，请返回重试。</div>';
        renderNotes(null);
    }
}

document.addEventListener('DOMContentLoaded', init);
