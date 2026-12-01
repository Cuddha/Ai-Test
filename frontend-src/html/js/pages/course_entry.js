// 学生端进入课程的公共入口：入口页的课程卡片与「切换课程」都走这里。
// 会话（participant_id）与课程标题的传递放在一起，避免两处各写一套。
import { getParticipantId, saveParticipantId } from '../modules/session.js';
import { navigateTo } from '../modules/navigation.js';
import apiClient from '../api_client.js';

// 学习页 getGeneratedCourseMeta() 读这个键来显示课程名
const GENERATED_COURSE_STORAGE_KEY = 'generated_course_plan';

export function generateParticipantId(nickname) {
    const clean = String(nickname || '').replace(/[^\w\u4e00-\u9fa5]/g, '').trim();
    return clean || `user_${Date.now()}`;
}

/**
 * 确保本地有 participant_id；没有就调 /session/initiate 建一个。
 * 后端不可达时退化为本地生成的 id，不阻塞进入课程。
 */
export async function ensureSession(nickname, theme = 'general') {
    const existing = getParticipantId();
    if (existing) return existing;

    const participantId = generateParticipantId(nickname);
    try {
        const result = await apiClient.postWithoutAuth('/session/initiate', {
            participant_id: participantId,
            nickname: nickname || participantId,
            theme
        });
        const resolvedId = result?.data?.participant_id || participantId;
        saveParticipantId(resolvedId);
        return resolvedId;
    } catch (error) {
        console.warn('[course_entry] 会话初始化失败，使用本地 id:', error);
        saveParticipantId(participantId);
        return participantId;
    }
}

/**
 * 进入某个小节。
 * @param {string} topicId 小节 topic id（教师课程形如 GEN-xxxx_1_1，内置课程形如 1_1）
 * @param {string} courseTitle 课程名，仅用于学习页顶部标题
 */
export function enterTopic(topicId, courseTitle = '') {
    if (!topicId) {
        console.warn('[course_entry] 缺少 topicId，无法进入学习页');
        return;
    }
    try {
        sessionStorage.setItem(GENERATED_COURSE_STORAGE_KEY, JSON.stringify({
            title: courseTitle || '',
            firstTopicId: topicId
        }));
    } catch (error) {
        console.warn('[course_entry] 课程信息写入 sessionStorage 失败:', error);
    }
    // 走 navigateTo 是为了复用既有的参数加密/时间戳校验
    navigateTo('/pages/learning_page.html', topicId, true);
}
