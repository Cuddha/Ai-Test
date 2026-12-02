// 编程练习页：课程里的编程题 + OJ 判题。
//
// 数据：GET  /api/v1/code-tasks/{topic}        题面（语言、描述、初始代码、测试点）
// 判题：POST /api/v1/submission/run-code-task  后端转发到 OJ 的 /api/run
// 判分结果同时落 submission / BKT / 进度（后端负责）
import { initializeConfig } from '../modules/config.js';
import { getUrlParam } from '../modules/navigation.js';
import '../api_client.js';
import chatModule from '../modules/chat.js';
import websocket from '../modules/websocket_client.js';

const MONACO_LANGUAGE = {
    C: 'c',
    'C++': 'cpp',
    Java: 'java',
    Python3: 'python'
};

const state = {
    topicId: '',
    task: null,
    editor: null,
    running: false
};

const el = (id) => document.getElementById(id);

function getTopicId() {
    const data = getUrlParam('topic');
    return data && data.id ? data.id : '';
}

function setStatus(text, kind = '') {
    const node = el('codeStatus');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-pass', kind === 'pass');
    node.classList.toggle('is-fail', kind === 'fail');
}

function renderResult(result) {
    const box = el('codeResult');
    const score = el('codeScore');
    if (!box) return;

    if (score) {
        score.textContent = `${result.passed_count}/${result.total}`;
    }

    box.innerHTML = '';
    const head = document.createElement('div');
    head.className = `code-result-line ${result.passed ? 'ok' : 'bad'}`;
    head.textContent = `${result.status} · ${result.message || ''}`;
    box.appendChild(head);

    (result.cases || []).forEach((item) => {
        const line = document.createElement('div');
        line.className = `code-result-line ${item.status === 'AC' ? 'ok' : 'bad'}`;
        const parts = [`测试点 #${item.index}：${item.status}`];
        if (item.time_ms) parts.push(`${item.time_ms} ms`);
        if (item.message) parts.push(item.message);
        line.textContent = parts.join(' · ');
        box.appendChild(line);

        if (item.status !== 'AC' && (item.actual || item.expected)) {
            const detail = document.createElement('div');
            detail.className = 'code-result-line';
            detail.style.whiteSpace = 'pre-wrap';
            detail.textContent = [
                item.actual ? `你的输出：${String(item.actual).slice(0, 200)}` : '',
                item.expected ? `期望输出：${String(item.expected).slice(0, 200)}` : ''
            ].filter(Boolean).join('\n');
            box.appendChild(detail);
        }
    });
}

function initEditor(task) {
    const language = MONACO_LANGUAGE[task.language] || 'plaintext';
    const container = el('monacoEditor');
    if (!container || !window.require) return;

    window.require(['vs/editor/editor.main'], () => {
        state.editor = window.monaco.editor.create(container, {
            value: task.initial_code || '',
            language,
            theme: 'vs',
            fontSize: 14,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            automaticLayout: true
        });
        el('runCodeBtn').disabled = false;

        // 让 AI 助教能拿到学生正在写的代码（跨课程时也能按语言回答）
        window.getTutorCodeContext = () => ({
            language: (task.language || 'java').toLowerCase(),
            code: state.editor ? state.editor.getValue() : ''
        });
    });
}

async function runCode() {
    if (state.running || !state.editor) return;
    state.running = true;
    const button = el('runCodeBtn');
    button.disabled = true;
    setStatus('正在判题…');

    try {
        const response = await window.apiClient.post('/submission/run-code-task', {
            topic_id: state.topicId,
            code: state.editor.getValue()
        });
        if (response.code !== 200 || !response.data) {
            throw new Error(response.message || '判题失败');
        }
        const result = response.data;
        renderResult(result);
        setStatus(
            result.passed ? `通过 ${result.passed_count}/${result.total}` : `未通过 ${result.passed_count}/${result.total}`,
            result.passed ? 'pass' : 'fail'
        );
    } catch (error) {
        console.error('[code] 判题失败:', error);
        setStatus(error.message || '判题失败，请重试', 'fail');
    } finally {
        state.running = false;
        button.disabled = false;
    }
}

function renderTask(task) {
    const title = el('headerTitle');
    if (title && task.title) title.textContent = task.title;

    el('codeLanguage').textContent = task.language_label || task.language;
    el('codeDescription').textContent = task.description || '（题目描述为空）';

    const expected = el('codeExpected');
    if (task.expected_output) {
        expected.hidden = false;
        expected.textContent = `期望结果：\n${task.expected_output}`;
    }
}

/** 本节同时有选择题时，给一个入口过去（否则学生只能做编程题） */
async function revealQuizLink() {
    const link = el('toQuizLink');
    if (!link) return;
    try {
        const response = await window.apiClient.get(`/learning-content/${encodeURIComponent(state.topicId)}`);
        if (response.code === 200 && response.data && response.data.has_quiz) {
            link.href = `/pages/quiz_page.html?topic=${encodeURIComponent(state.topicId)}`;
            link.hidden = false;
        }
    } catch (error) {
        console.warn('[code] 读取本节练习信息失败:', error);
    }
}

async function init() {
    await initializeConfig();
    state.topicId = getTopicId();

    el('backButton')?.addEventListener('click', () => {
        if (window.history.length > 1) window.history.back();
        else window.location.href = '/pages/index.html';
    });
    el('runCodeBtn')?.addEventListener('click', runCode);
    el('resetCodeBtn')?.addEventListener('click', () => {
        if (state.editor && state.task) state.editor.setValue(state.task.initial_code || '');
    });

    if (!state.topicId) {
        el('codeDescription').textContent = '链接缺少 topic 参数，无法加载题目。';
        return;
    }

    try {
        chatModule.init('learning', state.topicId, {
            enableEnterToSend: false,
            replayHistory: false
        });
        websocket.connect();
    } catch (error) {
        console.warn('[code] AI 助教初始化失败:', error);
    }

    try {
        const response = await window.apiClient.get(`/code-tasks/${encodeURIComponent(state.topicId)}`);
        if (response.code !== 200 || !response.data) {
            throw new Error(response.message || '题目加载失败');
        }
        state.task = response.data;
        renderTask(state.task);
        initEditor(state.task);
        revealQuizLink();
    } catch (error) {
        console.error('[code] 加载题目失败:', error);
        el('codeDescription').textContent = '本节还没有可判的编程题。';
        el('codeExpected').hidden = true;
    }
}

document.addEventListener('DOMContentLoaded', init);
