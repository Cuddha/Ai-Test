// 受保护页面的访问守卫（本系统版）。
//
// 参考项目里这个函数要求"已登录 + 已选课程"；本系统学生端没有登录态，
// 身份就是一个昵称生成的 participant_id，所以这里只校验它存在，
// 缺失时退回入口页。保留同名导出，OJ 页面无需改动。
import { getParticipantId } from './session.js';

export function requireSessionAndCourse() {
    const participantId = getParticipantId();
    if (!participantId) {
        window.location.href = '/pages/index.html';
        return false;
    }
    return true;
}
