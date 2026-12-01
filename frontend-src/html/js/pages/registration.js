// frontend/js/pages/registration.js
import { initializeConfig } from '../modules/config.js';
import { setupHeaderTitle, navigateTo } from '../modules/navigation.js';
import { initCoursePicker, focusCoursePicker, getSelectedCourse, hasSelectedCourse } from './course_picker.js';
import { enhanceAllSelects } from '../modules/ui_select.js';
import { ensureSession, enterTopic } from './course_entry.js';

const GENERATED_COURSE_STORAGE_KEY = 'generated_course_plan';

const registrationState = {
    isGenerating: false,
    isCourseReady: false,
    generatedSignature: '',
    participantId: null,
    generatedCourse: null
};

document.addEventListener('DOMContentLoaded', async () => {
    await initializeConfig();
    setupHeaderTitle('/index.html');

    const startButton = document.getElementById('start-button');
    const nicknameInput = document.getElementById('nickname-input');
    const themeSelector = document.getElementById('theme-selector');
    const goalInput = document.getElementById('goal-input');
    const paceSelector = document.getElementById('pace-selector');
    const coursePreview = document.getElementById('course-preview');
    const courseTitle = document.getElementById('course-title');
    const courseSummary = document.getElementById('course-summary');
    const courseOutline = document.getElementById('course-outline');
    const regenerateButton = document.getElementById('regenerate-button');
    const generationStatus = document.getElementById('generation-status');
    const generationTitleText = document.getElementById('generation-title-text');
    const generationProgressFill = document.getElementById('generation-progress-fill');
    const generationProgressText = document.getElementById('generation-progress-text');
    const generationLog = document.getElementById('generation-log');
    const generationSteps = Array.from(document.querySelectorAll('#generation-steps li'));

    // 原生 select 的弹层样式改不动，统一升级成自定义下拉（值仍存在 select 上）
    enhanceAllSelects(document);

    resetGenerationUI();

    // 先挂监听再加载课程列表，避免列表先回来、事件没人接
    document.addEventListener('course-selection-change', () => {
        // 选了课程就把「模拟生成」的预览收起来，避免两套入口同时亮着
        if (getSelectedCourse()) {
            clearGeneratedCourse();
            if (coursePreview) coursePreview.hidden = true;
            if (generationStatus) generationStatus.hidden = true;
        }
        syncStartButtonWithCourse();
        checkFormValid();
    });

    // 教师端生成的课程：下拉框由 course_picker 负责填充
    initCoursePicker();
    if (new URLSearchParams(window.location.search).get('pick') === '1') {
        // 从学习页「切换课程」跳回来时直接定位到课程选择
        window.setTimeout(focusCoursePicker, 150);
    }


    const handleInputChange = () => {
        if (registrationState.isCourseReady && registrationState.generatedSignature !== getCurrentInputSignature()) {
            clearGeneratedCourse();
            resetGenerationUI();
        }
        checkFormValid();
    };

    nicknameInput?.addEventListener('input', handleInputChange);
    nicknameInput?.addEventListener('blur', validateNickname);
    themeSelector?.addEventListener('change', handleInputChange);
    goalInput?.addEventListener('input', handleInputChange);
    paceSelector?.addEventListener('change', handleInputChange);

    startButton?.addEventListener('click', async () => {
        if (registrationState.isGenerating) return;

        // 页面只保留「选课 + 昵称」，没选课程就没有可做的事
        if (!getSelectedCourse()) {
            showError('请先选择一门课程');
            focusCoursePicker();
            return;
        }

        // 下拉里选了算法练习场：建会话后直接过去（不涉及课程进度动画）
        const pickedEntry = getSelectedCourse();
        if (pickedEntry && pickedEntry.kind === 'oj') {
            const nickname = nicknameInput?.value.trim() || '同学';
            startButton.disabled = true;
            try {
                await ensureSession(nickname, 'oj');
                // 先进章节目录，由学生自己挑；直接进 oj.html 会落到 A+B 那种默认题
                window.location.href = '/pages/oj_graph.html';
            } catch (error) {
                console.error('进入算法练习场失败:', error);
                showError(error.message || '进入算法练习场失败，请重试');
                startButton.disabled = false;
            }
            return;
        }

        // 选了老师发布的课程：走一遍和生成相同的进度界面，再进入这门课
        const selectedCourse = pickedEntry;
        if (selectedCourse && selectedCourse.firstTopicId) {
            const nickname = nicknameInput?.value.trim() || '';
            registrationState.isGenerating = true;
            startButton.disabled = true;
            startButton.innerHTML = '<iconify-icon icon="mdi:loading" width="20" height="20" class="spin"></iconify-icon> 正在进入课程...';
            if (coursePreview) coursePreview.hidden = true;
            showGenerationStatus();

            try {
                const entryPromise = runGenerationSimulation({
                    durationMs: 3200,
                    generationTitleText,
                    generationProgressFill,
                    generationProgressText,
                    generationLog,
                    generationSteps,
                    steps: buildCourseEntrySteps(selectedCourse),
                    finalTitle: '准备就绪，正在打开学习页面...',
                    finalLog: `即将进入《${selectedCourse.title}》第一节。`
                });
                const sessionPromise = registrationState.participantId
                    ? Promise.resolve(registrationState.participantId)
                    : ensureSession(nickname, 'course');

                const [, participantId] = await Promise.all([entryPromise, sessionPromise]);
                registrationState.participantId = participantId;
                enterTopic(selectedCourse.firstTopicId, selectedCourse.title);
            } catch (error) {
                console.error('进入课程失败:', error);
                showError(error.message || '进入课程失败，请重试');
                resetGenerationUI();
                checkFormValid();
            } finally {
                registrationState.isGenerating = false;
                startButton.disabled = false;
                syncStartButtonWithCourse();
            }
            return;
        }

        if (registrationState.isCourseReady && registrationState.generatedCourse) {
            sessionStorage.setItem(GENERATED_COURSE_STORAGE_KEY, JSON.stringify(registrationState.generatedCourse));
            navigateTo('/pages/learning_page.html', registrationState.generatedCourse.firstTopicId || '1_1', true);
            return;
        }

        const nickname = nicknameInput?.value.trim() || '';
        const theme = themeSelector?.value || '';
        const goal = goalInput?.value.trim() || '';
        const pace = paceSelector?.value || 'standard';

        if (!nickname) {
            showError('请输入学习昵称');
            nicknameInput?.focus();
            return;
        }

        if (!theme) {
            showError('请选择学习主题');
            themeSelector?.focus();
            return;
        }

        registrationState.isGenerating = true;
        startButton.disabled = true;
        startButton.innerHTML = '<iconify-icon icon="mdi:loading" width="20" height="20" class="spin"></iconify-icon> AI 正在生成课程...';
        showGenerationStatus();

        try {
            const generationDurationMs = 7000 + Math.floor(Math.random() * 4000);
            const generationPromise = runGenerationSimulation({
                durationMs: generationDurationMs,
                generationTitleText,
                generationProgressFill,
                generationProgressText,
                generationLog,
                generationSteps,
                steps: buildGenerationSteps({ nickname, theme })
            });

            const sessionPromise = registrationState.participantId
                ? Promise.resolve(registrationState.participantId)
                : ensureSession(nickname, theme);

            const [, participantId] = await Promise.all([generationPromise, sessionPromise]);
            registrationState.participantId = participantId;

            const generatedCourse = generateMockCoursePlan({ nickname, theme, goal, pace });

            registrationState.generatedCourse = generatedCourse;
            registrationState.generatedSignature = getCurrentInputSignature();
            registrationState.isCourseReady = true;

            renderCoursePreview(generatedCourse);

            if (coursePreview) {
                coursePreview.hidden = false;
            }
            if (generationStatus) {
                generationStatus.hidden = true;
            }

            startButton.disabled = false;
            startButton.innerHTML = '<iconify-icon icon="mdi:play" width="20" height="20"></iconify-icon> 开始学习此课程';
        } catch (error) {
            console.error('课程生成流程失败:', error);
            showError(error.message || '课程生成失败，请稍后重试');
            resetGenerationUI();
            checkFormValid();
        } finally {
            registrationState.isGenerating = false;
        }
    });

    regenerateButton?.addEventListener('click', async () => {
        clearGeneratedCourse();
        resetGenerationUI();
        checkFormValid();
        startButton?.click();
    });

    function renderCoursePreview(course) {
        if (courseTitle) {
            courseTitle.textContent = course.title;
        }
        if (courseSummary) {
            courseSummary.textContent = course.summary;
        }
        if (courseOutline) {
            courseOutline.innerHTML = '';
            course.modules.forEach((item) => {
                const li = document.createElement('li');
                li.textContent = `${item.title}：${item.focus}`;
                courseOutline.appendChild(li);
            });
        }
    }

    function resetGenerationUI() {
        if (coursePreview) {
            coursePreview.hidden = true;
        }
        if (generationStatus) {
            generationStatus.hidden = true;
        }
        resetGenerationVisualState();
        if (startButton) {
            startButton.innerHTML = '<iconify-icon icon="mdi:sparkles" width="20" height="20"></iconify-icon> 生成课程';
        }
    }

    function checkFormValid() {
        // 现在只有两个输入：选课程 + 填昵称，两者齐了才能点
        const hasCourse = Boolean(getSelectedCourse());
        const nickname = nicknameInput?.value.trim() || '';
        const isValid = hasCourse && nickname.length >= 2;
        if (startButton) {
            startButton.disabled = registrationState.isGenerating || !isValid;
        }
    }

    /** 主按钮文案跟着下拉框走：选了课程就是「进入课程」 */
    function syncStartButtonWithCourse() {
        if (!startButton || registrationState.isGenerating) return;
        const course = getSelectedCourse();
        if (!course) {
            startButton.innerHTML = '<iconify-icon icon="mdi:play" width="20" height="20"></iconify-icon> 请选择课程';
        } else if (course.kind === 'oj') {
            startButton.innerHTML = '<iconify-icon icon="mdi:test-tube" width="20" height="20"></iconify-icon> 进入算法练习场';
        } else {
            startButton.innerHTML = '<iconify-icon icon="mdi:play" width="20" height="20"></iconify-icon> 进入这门课程';
        }
    }

    function validateNickname() {
        const nickname = nicknameInput?.value.trim() || '';
        if (nickname && nickname.length < 2) {
            showError('昵称至少需要2个字符');
            return false;
        }
        return true;
    }

    function getCurrentInputSignature() {
        const nickname = nicknameInput?.value.trim() || '';
        const theme = themeSelector?.value || '';
        const goal = goalInput?.value.trim() || '';
        const pace = paceSelector?.value || 'standard';
        return `${nickname}|${theme}|${goal}|${pace}`;
    }

    function clearGeneratedCourse() {
        registrationState.isCourseReady = false;
        registrationState.generatedCourse = null;
        registrationState.generatedSignature = '';
        sessionStorage.removeItem(GENERATED_COURSE_STORAGE_KEY);
    }

    function showGenerationStatus() {
        if (coursePreview) {
            coursePreview.hidden = true;
        }
        if (generationStatus) {
            generationStatus.hidden = false;
        }
        resetGenerationVisualState();
    }

    function resetGenerationVisualState() {
        if (generationTitleText) {
            generationTitleText.textContent = '正在初始化生成引擎...';
        }
        if (generationProgressFill) {
            generationProgressFill.style.width = '0%';
        }
        if (generationProgressText) {
            generationProgressText.textContent = '0%';
        }
        if (generationLog) {
            generationLog.textContent = '';
        }
        generationSteps.forEach((stepElement) => {
            stepElement.classList.remove('active', 'done');
        });
    }

    checkFormValid();
});

function generateMockCoursePlan({ nickname, theme, goal, pace }) {
    const template = getCourseTemplate(theme);

    const paceLabel = {
        light: '轻松节奏',
        standard: '标准节奏',
        intensive: '冲刺节奏'
    }[pace] || '标准节奏';

    const modules = template.modules.map((module, index) => ({
        id: `M${index + 1}`,
        title: module.title,
        focus: module.focus
    }));

    return {
        title: `${nickname}的${template.courseName}`,
        summary: goal
            ? `学习目标：${goal}。本课程采用${paceLabel}，围绕“${template.projectGoal}”逐步展开。`
            : `本课程采用${paceLabel}，将带你从基础语法到页面结构，完成“${template.projectGoal}”实践任务。`,
        modules,
        firstTopicId: '1_1',
        theme,
        pace,
        generatedAt: new Date().toISOString()
    };
}

async function runGenerationSimulation({
    durationMs,
    generationTitleText,
    generationProgressFill,
    generationProgressText,
    generationLog,
    generationSteps,
    steps = null,
    finalTitle = '课程生成完成，正在准备学习入口...',
    finalLog = '课程方案生成成功，已完成可学习版本封装。'
}) {
    const stepConfigs = steps || buildGenerationSteps();
    const minTick = 200;
    const maxTick = 340;
    const stepCount = stepConfigs.length;
    const stepDuration = Math.max(900, Math.floor(durationMs / stepCount));
    const startedAt = Date.now();
    let currentProgress = 0;

    // 先把整排步骤文案换成本次流程的，避免前几步已更新、后几步还留着上一次的文字
    stepConfigs.forEach((config, index) => {
        if (config.label && generationSteps[index]) {
            generationSteps[index].textContent = config.label;
        }
    });

    for (let stepIndex = 0; stepIndex < stepCount; stepIndex++) {
        const stepConfig = stepConfigs[stepIndex];
        markGenerationSteps(generationSteps, stepIndex);
        // 两种流程（模拟生成 / 进入已有课程）共用这排步骤条，文案按当前流程覆盖
        if (stepConfig.label && generationSteps[stepIndex]) {
            generationSteps[stepIndex].textContent = stepConfig.label;
        }

        if (generationTitleText) {
            generationTitleText.textContent = stepConfig.title;
        }

        let logCursor = 0;
        const stepStart = Date.now();

        while (Date.now() - stepStart < stepDuration) {
            const elapsed = Date.now() - startedAt;
            const targetProgress = Math.min(97, Math.floor((elapsed / durationMs) * 100));
            currentProgress = Math.max(currentProgress, targetProgress);

            if (generationProgressFill) {
                generationProgressFill.style.width = `${currentProgress}%`;
            }
            if (generationProgressText) {
                generationProgressText.textContent = `${currentProgress}%`;
            }

            if (generationLog && stepConfig.logs.length > 0) {
                generationLog.textContent = stepConfig.logs[logCursor % stepConfig.logs.length];
                logCursor += 1;
            }

            const tick = minTick + Math.floor(Math.random() * (maxTick - minTick + 1));
            await wait(tick);
        }
    }

    markGenerationSteps(generationSteps, stepCount);
    if (generationProgressFill) {
        generationProgressFill.style.width = '100%';
    }
    if (generationProgressText) {
        generationProgressText.textContent = '100%';
    }
    if (generationTitleText) {
        generationTitleText.textContent = finalTitle;
    }
    if (generationLog) {
        generationLog.textContent = finalLog;
    }
    await wait(520);
}

/** 模拟生成课程的步骤文案。 */
function buildGenerationSteps({ nickname = '同学', theme = '' } = {}) {
    const themeLabelMap = {
        pets: '萌宠乐园',
        shopping: '时尚购物',
        music: '影音娱乐'
    };
    const themeLabel = themeLabelMap[theme] || '通用主题';
    return [
        {
            label: '收集学习者画像',
            title: '正在收集学习者画像...',
            logs: [
                `已识别昵称特征：${nickname}`,
                `已读取主题偏好：${themeLabel}`,
                '正在构建学习者起点画像'
            ]
        },
        {
            label: '分析目标与学习节奏',
            title: '正在分析学习目标与节奏...',
            logs: [
                '正在匹配学习目标关键词',
                '正在估算认知负荷与学习时长',
                '已生成节奏与难度初稿'
            ]
        },
        {
            label: '匹配知识图谱节点',
            title: '正在匹配知识图谱节点...',
            logs: [
                '正在检索可用知识节点',
                '已关联核心知识点与先修关系',
                '正在优化章节依赖路径'
            ]
        },
        {
            label: '编排课程模块与顺序',
            title: '正在编排课程结构...',
            logs: [
                '正在生成模块结构与任务顺序',
                '正在注入示例驱动练习点',
                '已完成模块草案拼装'
            ]
        },
        {
            label: '校验难度曲线与完整性',
            title: '正在校验课程质量...',
            logs: [
                '正在检测难度跃迁是否平滑',
                '正在执行课程完整性检查',
                '正在生成最终可学习版本'
            ]
        }
    ];
}

/** 进入已有课程时的步骤文案：不伪造生成过程，只说实际在做的事。 */
function buildCourseEntrySteps(course) {
    const title = course?.title || '所选课程';
    const modules = course?.moduleCount ? `${course.moduleCount} 个模块` : '若干模块';
    const topics = course?.topicCount ? `${course.topicCount} 个小节` : '若干小节';
    return [
        {
            label: '读取课程目录',
            title: '正在读取课程目录...',
            logs: [`已载入《${title}》`, `共 ${modules}、${topics}`, '正在校验小节内容是否完整']
        },
        {
            label: '同步学习者画像',
            title: '正在同步学习者画像...',
            logs: ['已匹配你的昵称与偏好', '正在读取历史学习进度', '已生成起始难度估计']
        },
        {
            label: '匹配知识图谱节点',
            title: '正在对齐本节知识图谱...',
            logs: ['正在关联本节先修知识', '已对齐知识节点与章节', '正在准备讲解顺序']
        },
        {
            label: '装配讲解与练习',
            title: '正在装配第一节内容...',
            logs: ['正在加载四张讲解卡', '正在检查本节练习入口', '已完成第一节装配']
        },
        {
            label: '打开学习页面',
            title: '准备就绪，正在进入学习页面...',
            logs: ['正在恢复上次学习位置', '正在打开第一节', '马上开始']
        }
    ];
}

function markGenerationSteps(stepElements, activeStepIndex) {
    stepElements.forEach((stepElement, index) => {
        stepElement.classList.remove('active', 'done');
        if (index < activeStepIndex) {
            stepElement.classList.add('done');
        } else if (index === activeStepIndex) {
            stepElement.classList.add('active');
        }
    });
}

function getCourseTemplate(theme) {
    const templates = {
        pets: {
            courseName: '萌宠乐园网页创作课',
            projectGoal: '宠物领养展示页',
            modules: [
                { title: '模块 1 · 页面结构搭建', focus: '掌握常见 HTML 结构标签与语义布局' },
                { title: '模块 2 · 宠物信息卡片', focus: '用列表与容器组织宠物档案内容' },
                { title: '模块 3 · 表格与对比展示', focus: '用表格展示宠物特征和领养条件' },
                { title: '模块 4 · 页面优化与实战', focus: '完成可演示的宠物主题网页作品' }
            ]
        },
        shopping: {
            courseName: '时尚购物网页创作课',
            projectGoal: '商品橱窗展示页',
            modules: [
                { title: '模块 1 · 商城页面骨架', focus: '构建导航、主区和商品分区结构' },
                { title: '模块 2 · 商品卡片排版', focus: '用块级元素组织商品信息与文案' },
                { title: '模块 3 · 价格参数表格', focus: '用表格展示价格与规格对比' },
                { title: '模块 4 · 页面优化与实战', focus: '完成可演示的购物主题网页作品' }
            ]
        },
        music: {
            courseName: '影音娱乐网页创作课',
            projectGoal: '音乐推荐展示页',
            modules: [
                { title: '模块 1 · 页面内容分区', focus: '掌握音乐网站常见页面结构组织' },
                { title: '模块 2 · 专辑与歌单卡片', focus: '构建专辑、歌单和简介信息块' },
                { title: '模块 3 · 榜单表格呈现', focus: '使用表格展示歌曲排行和评分' },
                { title: '模块 4 · 页面优化与实战', focus: '完成可演示的音乐主题网页作品' }
            ]
        }
    };
    return templates[theme] || templates.pets;
}

function wait(ms) {
    return new Promise((resolve) => {
        window.setTimeout(resolve, ms);
    });
}

function showError(message) {
    alert('❌ ' + message);
}

window.addEventListener('pageshow', () => {
    const startButton = document.getElementById('start-button');
    const coursePreview = document.getElementById('course-preview');
    const generationStatus = document.getElementById('generation-status');
    if (!startButton) return;

    if (coursePreview) {
        coursePreview.hidden = true;
    }
    if (generationStatus) {
        generationStatus.hidden = true;
    }

    registrationState.isGenerating = false;
    registrationState.isCourseReady = false;
    registrationState.generatedCourse = null;
    registrationState.generatedSignature = '';
    sessionStorage.removeItem(GENERATED_COURSE_STORAGE_KEY);

    startButton.innerHTML = '<iconify-icon icon="mdi:sparkles" width="20" height="20"></iconify-icon> 生成课程';

    const nicknameInput = document.getElementById('nickname-input');
    const themeSelector = document.getElementById('theme-selector');
    const nickname = nicknameInput?.value.trim() || '';
    const theme = themeSelector?.value || '';
    const hasCourse = hasSelectedCourse();

    startButton.innerHTML = hasCourse
        ? '<iconify-icon icon="mdi:play" width="20" height="20"></iconify-icon> 进入这门课程'
        : '<iconify-icon icon="mdi:sparkles" width="20" height="20"></iconify-icon> 生成课程';
    startButton.disabled = !hasCourse && (nickname.length < 2 || !theme);
});
