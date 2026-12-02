// 入口页「教师发布的课程」下拉：自定义列表（原生 select 的弹层由系统绘制，样式改不动）。
// 课程数据来自后端 /api/v1/student/courses（公开接口，学生端没有登录态）。
//
// 教师端一发布，后端立刻就能返回新课程。这里补上"前端也能立刻看到"的两层：
//   1. 页面重新可见 / 窗口聚焦时静默重拉（从教师端切回来就能看到新课）；
//   2. 每 25 秒轮询一次，列表没变化不动 DOM，避免用户正在选课时选项跳动。
import { buildBackendUrl } from '../modules/config.js';

const TRIGGER_ID = 'ui-select-trigger';
const LABEL_ID = 'ui-select-label';
const MENU_ID = 'ui-select-menu';
const POLL_INTERVAL_MS = 25000;

// 下拉框里的固定项：不是课程，但同属"去哪学"的选择，放一起更省心
const OJ_ENTRY = {
    courseId: '__oj__',
    title: '算法练习场',
    meta: '16 章 · 38 道题 · C / C++ / Java / Python',
    kind: 'oj'
};

let courses = [];
let selectedId = '';
let activeIndex = -1;
let lastSignature = '';
let loading = false;
let pollTimer = null;

const el = (id) => document.getElementById(id);

async function fetchCourses() {
    const response = await fetch(buildBackendUrl('/student/courses'), { credentials: 'same-origin' });
    return response.json();
}

/** 课程集合的指纹：只有课程增删或内容更新时间变了才重排列表 */
function signatureOf(list) {
    return list.map((course) => `${course.courseId}:${course.topicCount}:${course.updateTime || ''}`).join('|');
}

function syncLabel() {
    const label = el(LABEL_ID);
    const trigger = el(TRIGGER_ID);
    const course = courses.find((item) => String(item.courseId) === selectedId);
    if (label) {
        label.textContent = course ? course.title : '选择要学的课程';
        label.classList.toggle('is-placeholder', !course);
    }
    if (trigger) {
        if (!course) {
            trigger.title = '';
        } else if (course.meta) {
            trigger.title = `${course.title}（${course.meta}）`;
        } else {
            trigger.title = `${course.title}（${course.moduleCount || 0} 个模块 · ${course.topicCount || 0} 个小节）`;
        }
    }
}

function renderMenu() {
    const menu = el(MENU_ID);
    if (!menu) return;
    menu.innerHTML = '';

    if (!courses.length) {
        const empty = document.createElement('div');
        empty.className = 'ui-select-option';
        empty.style.cursor = 'default';
        empty.textContent = '暂无可用课程';
        menu.appendChild(empty);
        return;
    }

    courses.forEach((course, index) => {
        const item = document.createElement('div');
        item.className = 'ui-select-option';
        item.dataset.index = String(index);
        item.setAttribute('role', 'option');
        const isSelected = String(course.courseId) === selectedId;
        item.classList.toggle('is-selected', isSelected);
        item.setAttribute('aria-selected', String(isSelected));

        const text = document.createElement('span');
        text.className = 'ui-select-option-text';
        text.textContent = course.title;

        const metaParts = [];
        if (course.meta) {
            metaParts.push(course.meta);
        } else {
            if (course.moduleCount) metaParts.push(`${course.moduleCount} 个模块`);
            if (course.topicCount) metaParts.push(`${course.topicCount} 个小节`);
        }
        if (metaParts.length) {
            const meta = document.createElement('span');
            meta.className = 'ui-select-option-meta';
            meta.textContent = metaParts.join(' · ');
            text.appendChild(meta);
        }

        const check = document.createElement('iconify-icon');
        check.setAttribute('icon', 'mdi:check');
        check.setAttribute('width', '16');
        check.setAttribute('height', '16');
        check.className = 'ui-select-check';

        item.append(text, check);
        item.addEventListener('click', () => {
            selectCourse(String(course.courseId));
            closeMenu();
        });
        menu.appendChild(item);
    });
}

function setActive(index) {
    const items = Array.from(document.querySelectorAll('.ui-select-option'));
    items.forEach((item) => item.classList.remove('is-active'));
    if (index >= 0 && items[index]) {
        items[index].classList.add('is-active');
        items[index].scrollIntoView({ block: 'nearest' });
    }
    activeIndex = index;
}

function isOpen() {
    const menu = el(MENU_ID);
    return Boolean(menu && !menu.hidden);
}

function openMenu() {
    const menu = el(MENU_ID);
    const trigger = el(TRIGGER_ID);
    if (!menu || !trigger) return;
    renderMenu();
    menu.hidden = false;
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    // 没选中任何项时不要预高亮第一项，否则看起来像"已经选了"
    const selectedIndex = courses.findIndex((item) => String(item.courseId) === selectedId);
    setActive(selectedIndex);
}

function closeMenu() {
    const menu = el(MENU_ID);
    const trigger = el(TRIGGER_ID);
    if (!menu || !trigger) return;
    menu.hidden = true;
    trigger.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
    setActive(-1);
}

function selectCourse(courseId) {
    selectedId = courseId;
    syncLabel();
    renderMenu();
    document.dispatchEvent(new CustomEvent('course-selection-change'));
}

export function getSelectedCourse() {
    if (!selectedId) return null;
    return courses.find((course) => String(course.courseId) === selectedId) || null;
}

export function hasSelectedCourse() {
    return Boolean(getSelectedCourse());
}

/**
 * 拉取课程并更新列表。
 * @param {Object} options
 * @param {boolean} options.silent 静默模式：失败不提示、列表没变化不重排（轮询用）
 * @param {boolean} options.force  强制重排，忽略指纹（首次加载用）
 */
export async function loadCourses({ silent = false, force = false } = {}) {
    if (loading) return;
    loading = true;
    try {
        const result = await fetchCourses();
        if (result.code !== 200) {
            throw new Error(result.message || '课程目录返回异常');
        }
        const remote = (result.data && result.data.courses) || [];
        const next = [...remote, OJ_ENTRY];
        const signature = signatureOf(next);
        if (!force && signature === lastSignature) {
            return;  // 没变化：不重排，用户的选择和滚动位置都不受影响
        }

        courses = next;
        lastSignature = signature;
        // 选中的课程被删掉了就退回占位
        if (selectedId && !courses.some((course) => String(course.courseId) === selectedId)) {
            selectedId = '';
        }
        syncLabel();
        if (isOpen()) renderMenu();
        document.dispatchEvent(new CustomEvent('course-selection-change'));
    } catch (error) {
        console.error('[course_picker] 读取课程失败:', error);
        if (!silent || !courses.length) {
            courses = [];
            syncLabel();
            if (isOpen()) renderMenu();
        }
    } finally {
        loading = false;
    }
}

function startPolling() {
    if (pollTimer) return;
    pollTimer = window.setInterval(() => {
        // 页面在后台时不发请求，切回来会走 visibilitychange 立即补一次
        if (document.hidden) return;
        loadCourses({ silent: true });
    }, POLL_INTERVAL_MS);
}

/** 从别的窗口/标签切回来时补一次，教师刚发布的课能马上出现 */
function refreshWhenVisible() {
    if (document.hidden) return;
    loadCourses({ silent: true });
}

export function initCoursePicker() {
    const trigger = el(TRIGGER_ID);
    if (!trigger) return;

    trigger.addEventListener('click', () => {
        if (isOpen()) closeMenu();
        else openMenu();
    });

    trigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!isOpen()) {
                openMenu();
                return;
            }
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            const next = Math.min(courses.length - 1, Math.max(0, activeIndex + delta));
            setActive(next);
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (!isOpen()) {
                openMenu();
                return;
            }
            const course = courses[activeIndex];
            if (course) {
                selectCourse(String(course.courseId));
                closeMenu();
            }
        } else if (event.key === 'Escape') {
            closeMenu();
        }
    });

    document.addEventListener('click', (event) => {
        if (!isOpen()) return;
        if (!event.target.closest('.select-group')) closeMenu();
    });

    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);

    syncLabel();
    loadCourses({ force: true });
    startPolling();
}

/** 从学习页「切换课程」跳回来时，把表单滚进视野并聚焦下拉。 */
export function focusCoursePicker() {
    const trigger = el(TRIGGER_ID);
    const form = document.querySelector('.entry-card') || document.querySelector('.form-section');
    if (form) {
        form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (trigger) {
        window.setTimeout(() => trigger.focus(), 300);
    }
}
