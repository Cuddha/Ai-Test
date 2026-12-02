// frontend/js/modules/chat_storage.js
// 简单的基于 localStorage 的聊天持久化

// 版本前缀变更后，旧版本的历史会被整体忽略并清理，保证演示时是干净对话
const CHAT_HISTORY_PREFIX = 'chat_history:v2:';
const LEGACY_PREFIXES = ['chat_history:'];
const SCHEMA_VERSION = 2;

// 上游模型不可用时后端会回一段英文报错，这类内容不落库也不回放
const UPSTREAM_ERROR_PATTERN = /(I apologize, but I encountered an error|Connection error|APIConnectionError)/i;

function isUpstreamError(message) {
  return !!message
    && message.role === 'assistant'
    && typeof message.content === 'string'
    && UPSTREAM_ERROR_PATTERN.test(message.content);
}

// 清掉旧版本遗留的记录，避免旧对话（包括报错）在演示时被翻出来
function _purgeLegacy() {
  try {
    const stale = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      const isLegacy = LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix)) && !key.startsWith(CHAT_HISTORY_PREFIX);
      if (isLegacy) stale.push(key);
    }
    stale.forEach((key) => localStorage.removeItem(key));
  } catch (e) {
    // 忽略
  }
}
const DEFAULT_MAX_MESSAGES = 200; // 每个用户保留的最大消息条数

function _key(participantId) {
  return `${CHAT_HISTORY_PREFIX}${participantId}`;
}

function _loadRaw(participantId) {
  try {
    const raw = localStorage.getItem(_key(participantId));
    if (!raw) return { version: SCHEMA_VERSION, items: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) {
      return { version: SCHEMA_VERSION, items: [] };
    }
    return parsed;
  } catch (e) {
    console.warn('[chat_storage] 解析历史失败，重置为空:', e);
    return { version: SCHEMA_VERSION, items: [] };
  }
}

function _saveRaw(participantId, data) {
  try {
    localStorage.setItem(_key(participantId), JSON.stringify(data));
  } catch (e) {
    console.warn('[chat_storage] 保存失败:', e);
  }
}

function load(participantId) {
  _purgeLegacy();
  const data = _loadRaw(participantId);
  const items = data.items || [];
  const cleaned = items.filter((item) => !isUpstreamError(item));
  if (cleaned.length !== items.length) {
    _saveRaw(participantId, { ...data, items: cleaned });
  }
  return cleaned;
}

function append(participantId, message, options = {}) {
  if (isUpstreamError(message)) return;
  const { maxMessages = DEFAULT_MAX_MESSAGES } = options;
  const data = _loadRaw(participantId);
  const item = {
    role: message.role, // 'user' | 'assistant'
    content: message.content,
    mode: message.mode || null,
    contentId: message.contentId || null,
    ts: message.ts || Date.now(),
  };
  data.items.push(item);
  // 裁剪为最近 maxMessages 条
  if (data.items.length > maxMessages) {
    data.items = data.items.slice(data.items.length - maxMessages);
  }
  _saveRaw(participantId, data);
}

function clear(participantId) {
  try {
    localStorage.removeItem(_key(participantId));
  } catch (e) {
    console.warn('[chat_storage] 清空失败:', e);
  }
}

function hasHistory(participantId) {
  const items = load(participantId);
  return items && items.length > 0;
}

export default {
  load,
  append,
  clear,
  hasHistory,
};

