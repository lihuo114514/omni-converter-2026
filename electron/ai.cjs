'use strict';

/**
 * Optional OpenAI-compatible AI helper.
 *
 * The API account belongs to the person using the app: base URL, model and
 * key are configured locally. The key is encrypted with Electron safeStorage
 * and never written to settings.json, logs or source control.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class AiError extends Error {
  constructor(message, code = 'AI_ERROR') {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

const FEAT_RE = /\s*[\(（\[【]?\s*(feat\.?|ft\.?|featuring)\s+([^()（）\[\]【】]+?)\s*[\)）\]】]?\s*$/i;

/** Move a trailing "feat. ..." credit from TITLE to SUBTITLE. */
function extractFeatFromTitle(title) {
  const raw = String(title || '').trim();
  const m = FEAT_RE.exec(raw);
  if (!m) return null;
  const main = raw.slice(0, m.index).replace(/[\s\-–—:：]+$/g, '').trim();
  if (!main) return null;
  const guest = m[2].trim();
  if (!guest) return null;
  const marker = /^ft\b/i.test(m[1]) ? 'ft.' : 'feat.';
  return { title: main, subtitle: `${marker} ${guest}` };
}

function normalizeField(value, maxLength) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || /^(null|undefined|unknown|n\/a|none)$/i.test(text)) return '';
  return text.slice(0, maxLength || 180);
}

function normalizeReleaseDate(value) {
  const text = normalizeField(value, 30);
  if (!text) return '';
  const m = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?/.exec(text);
  if (!m) return '';
  const year = Number(m[1]);
  if (year < 1000 || year > 2200) return '';
  const pad = (n) => String(n).padStart(2, '0');
  if (m[2] && m[3]) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  if (m[2]) return `${m[1]}-${pad(Number(m[2]))}`;
  return m[1];
}

function normalizeConfidence(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1, n > 1 && n <= 100 ? n / 100 : n));
}

function parseJsonReply(text) {
  let body = String(text || '').trim();
  if (!body) throw new AiError('AI 返回了空内容', 'AI_EMPTY');
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(body);
  if (fenced) body = fenced[1].trim();
  try { return JSON.parse(body); } catch { /* try the outermost object */ }
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(body.slice(start, end + 1)); } catch { /* fall through */ }
  }
  throw new AiError('AI 返回的内容不是可用 JSON，可能是模型不支持该格式', 'AI_BAD_JSON');
}

const METADATA_SYSTEM = [
  '你是严谨的音乐标签补全助手。用户只提供歌名、歌手、专辑、时长等已知资料。',
  '请仅依据你对公开歌曲的可靠知识，补全以下四个字段：',
  '- subtitle：副标题。feat./ft./featuring/with 等合作嘉宾只写在这里，不要写进 title 或 artist；也可是版本说明。没有就 null。',
  '- releaseDate：首次发行日期，尽量 YYYY-MM-DD；只确定年份时写 YYYY。不知道就 null。',
  '- genre：流派，简短中文（如 华语流行、爵士嘻哈、J-Pop、古典）。不知道就 null。',
  '- language：演唱语言，简短中文（如 华语、英语、日语、韩语、纯音乐）。不知道就 null。',
  '只补用户 need 中列出的字段。不要编造；不确定时该字段填 null，并把字段名写进 uncertainFields。',
  '必须只输出严格 JSON，不要 Markdown、解释或额外文字。',
  '格式：{"results":[{"id":"原样返回","subtitle":null或字符串,"releaseDate":null或字符串,"genre":null或字符串,"language":null或字符串,"confidence":0到1,"uncertainFields":["不确定的字段名"]}]}',
].join('\n');

const ARTIST_SYSTEM = [
  '你要辅助本地音乐库整理歌手文件夹。判断给定歌手字段是一个整体组合名，还是多位歌手合作。',
  'group = 一个乐队/组合/固定艺名，不能拆（如 Simon & Garfunkel）；',
  'collaboration = 明确是两位或以上独立歌手合作，应拆成 names 里的多个歌手；',
  '不确定就返回 uncertain，绝不能乱猜。',
  '只输出严格 JSON：{"kind":"group|collaboration|uncertain","names":["拆出的歌手名"],"confidence":0到1}。',
].join('\n');

function createAiService({ userData, safeStorage, fetchImpl = globalThis.fetch }) {
  const configFile = path.join(userData, 'ai-config.json');
  const cacheFile = path.join(userData, 'ai-cache.json');
  let config = { baseUrl: '', model: '', keyEnc: '' };
  let metadataCache = {};

  function load() {
    try {
      if (!fs.existsSync(configFile)) return;
      const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config = {
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
        model: typeof raw.model === 'string' ? raw.model : '',
        keyEnc: typeof raw.keyEnc === 'string' ? raw.keyEnc : '',
      };
    } catch { config = { baseUrl: '', model: '', keyEnc: '' }; }
  }

  function persist() {
    fs.mkdirSync(userData, { recursive: true });
    const tmp = `${configFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...config }, null, 2), 'utf8');
    fs.renameSync(tmp, configFile);
  }

  function loadCache() {
    try {
      if (!fs.existsSync(cacheFile)) return;
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (raw && typeof raw === 'object') metadataCache = raw;
    } catch { metadataCache = {}; }
  }

  function persistCache() {
    try {
      fs.mkdirSync(userData, { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(metadataCache), 'utf8');
      fs.renameSync(tmp, cacheFile);
    } catch { /* cache is optional */ }
  }

  function metadataCacheKey(input) {
    return crypto.createHash('sha256').update(JSON.stringify([config.model, 'meta-v1', input])).digest('hex');
  }

  function encrypt(apiKey) {
    if (!safeStorage || typeof safeStorage.encryptString !== 'function' || !safeStorage.isEncryptionAvailable()) {
      throw new AiError('系统加密服务不可用，无法安全保存 API Key', 'NO_SAFE_STORAGE');
    }
    return safeStorage.encryptString(apiKey).toString('base64');
  }

  function decryptKey() {
    if (!config.keyEnc) return '';
    try {
      if (!safeStorage || typeof safeStorage.decryptString !== 'function') return '';
      return safeStorage.decryptString(Buffer.from(config.keyEnc, 'base64'));
    } catch { return ''; }
  }

  function endpointFor(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    return /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
  }

  function publicConfig() {
    return {
      baseUrl: config.baseUrl,
      model: config.model,
      hasKey: Boolean(config.keyEnc),
      configured: Boolean(config.baseUrl && config.model && config.keyEnc),
      endpoint: endpointFor(config.baseUrl),
    };
  }

  function updateConfig(patch = {}) {
    if (typeof patch.baseUrl === 'string') {
      const base = patch.baseUrl.trim().slice(0, 500);
      if (base && !/^https?:\/\//i.test(base)) throw new AiError('API 地址需以 http:// 或 https:// 开头', 'BAD_BASE_URL');
      config.baseUrl = base;
    }
    if (typeof patch.model === 'string') config.model = patch.model.trim().slice(0, 200);
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      if (!config.baseUrl) throw new AiError('请先填写 API 地址', 'BAD_BASE_URL');
      config.keyEnc = encrypt(patch.apiKey.trim().slice(0, 500));
    }
    if (patch.clearKey) config.keyEnc = '';
    if (patch.clear) config = { baseUrl: '', model: '', keyEnc: '' };
    persist();
    return publicConfig();
  }

  async function chatRaw(messages, { maxTokens = 900, temperature = 0, timeoutMs = 60000, signal } = {}) {
    if (!fetchImpl) throw new AiError('当前环境不支持网络请求', 'NO_FETCH');
    const key = decryptKey();
    if (!config.baseUrl || !config.model || !key) {
      throw new AiError('尚未配置 AI API：请到「设置 → AI 歌曲信息补全」填写 API 地址、模型和 API Key', 'AI_NOT_CONFIGURED');
    }
    const endpoint = endpointFor(config.baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5000, timeoutMs));
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    let response;
    const requestBody = { model: config.model, messages, max_tokens: maxTokens, temperature, stream: false };
    // deepseek-flash enables thinking mode by default. Thinking tokens count
    // against max_tokens and can consume the whole small budget, leaving
    // message.content empty ("AI 没有返回内容"). Tag completion only needs a
    // short JSON answer, so turn thinking off for DeepSeek targets.
    let host = '';
    try { host = new URL(endpoint).hostname.toLowerCase(); } catch { /* endpointFor already validated */ }
    if (/(^|\.)deepseek\.com$/i.test(host) || /^deepseek-/i.test(String(config.model || ''))) {
      requestBody.thinking = { type: 'disabled' };
    }
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort);
      if (err && err.name === 'AbortError') throw new AiError('AI 请求超时或已取消', 'AI_TIMEOUT');
      throw new AiError(`无法连接 AI API：${err && err.message ? err.message : err}`, 'AI_NETWORK');
    }
    let rawText = '';
    try { rawText = await response.text(); } catch { /* ignore */ }
    clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort);
    let payload = null;
    try { payload = rawText ? JSON.parse(rawText) : null; } catch { /* ignore */ }
    if (!response.ok) {
      const msg = (payload && payload.error && (payload.error.message || payload.error)) || payload?.message || `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) throw new AiError('AI API 鉴权失败：请检查 API Key 是否有效以及绑定账户余额', 'AI_AUTH');
      if (response.status === 429) throw new AiError('AI API 返回限流或余额不足，请稍后再试并检查账户余额', 'AI_LIMIT');
      throw new AiError(`AI API 请求失败：${String(msg).slice(0, 300)}`, 'AI_HTTP');
    }
    const choice = payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
    const message = choice && choice.message ? choice.message : null;
    const content = message ? message.content : '';
    if (!content) {
      const hints = [];
      if (message && message.reasoning_content) hints.push('模型只返回了思考内容');
      if (choice && choice.finish_reason === 'length') hints.push(`输出达到 max_tokens 上限（${maxTokens}）`);
      else if (choice && choice.finish_reason) hints.push(`finish_reason=${choice.finish_reason}`);
      throw new AiError(`AI 没有返回最终回答${hints.length ? `：${hints.join('，')}` : ''}。请关闭模型的思考模式或提高输出额度后重试`, 'AI_EMPTY');
    }
    return { content: String(content), usage: (payload && payload.usage) || null, model: config.model };
  }

  async function completeMetadata(items, { batchSize = 6, signal, timeoutMs = 90000, onProgress } = {}) {
    if (!Array.isArray(items) || !items.length) return { results: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, model: config.model, batches: 0 };
    const all = []; const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let batches = 0;
    let cachedCount = 0;
    const misses = []; const missKeys = new Map();
    for (const it of items) {
      const input = {
        title: it.title || '', artist: it.artist || '', album: it.album || '',
        durationSec: Math.round((Number(it.durationMs) || 0) / 1000), need: it.need || [],
      };
      const key = metadataCacheKey(input);
      const hit = metadataCache[key];
      if (hit && hit.value && Date.now() - (Number(hit.at) || 0) < 30 * 24 * 3600 * 1000) {
        all.push({ ...hit.value, id: String(it.id), cached: true });
        cachedCount += 1;
      } else {
        misses.push(it); missKeys.set(String(it.id), key);
      }
    }
    for (let offset = 0; offset < misses.length; offset += batchSize) {
      if (signal && signal.aborted) throw new AiError('已取消 AI 补全', 'AI_CANCELLED');
      const chunk = misses.slice(offset, offset + batchSize);
      const input = chunk.map((it) => ({
        id: String(it.id), title: it.title || '', artist: it.artist || '', album: it.album || '',
        durationSec: Math.round((Number(it.durationMs) || 0) / 1000), need: it.need || [],
      }));
      const reply = await chatRaw([
        { role: 'system', content: METADATA_SYSTEM },
        { role: 'user', content: JSON.stringify({ songs: input }) },
      ], { maxTokens: Math.max(500, chunk.length * 160), timeoutMs, signal });
      batches += 1;
      if (reply.usage) {
        usage.prompt_tokens += Number(reply.usage.prompt_tokens) || 0;
        usage.completion_tokens += Number(reply.usage.completion_tokens) || 0;
        usage.total_tokens += Number(reply.usage.total_tokens) || 0;
      }
      const parsed = parseJsonReply(reply.content);
      const list = parsed && Array.isArray(parsed.results) ? parsed.results : Array.isArray(parsed) ? parsed : [];
      for (const r of list) {
        if (!r || typeof r !== 'object') continue;
        const confidence = normalizeConfidence(r.confidence);
        const uncertainFields = Array.isArray(r.uncertainFields) ? r.uncertainFields.map((x) => String(x)) : [];
        const value = {
          id: String(r.id), subtitle: normalizeField(r.subtitle, 180), releaseDate: normalizeReleaseDate(r.releaseDate),
          genre: normalizeField(r.genre, 80), language: normalizeField(r.language, 40), confidence, uncertainFields,
        };
        all.push({ ...value, cached: false });
        const ck = missKeys.get(String(r.id));
        if (ck) metadataCache[ck] = { at: Date.now(), value };
      }
      if (typeof onProgress === 'function') {
        try { onProgress({ done: Math.min(offset + batchSize, misses.length), total: misses.length, batch: batches, totalBatches: Math.ceil(misses.length / batchSize) }); } catch { /* ignore */ }
      }
    }
    if (batches > 0) persistCache();
    return { results: all, usage, model: config.model, batches, cachedCount };
  }

  async function classifyArtistName(name, { timeoutMs = 30000 } = {}) {
    const text = String(name || '').trim();
    if (!text) return { kind: 'group', names: [text], confidence: 1 };
    const reply = await chatRaw([
      { role: 'system', content: ARTIST_SYSTEM },
      { role: 'user', content: `歌手字段：${text}` },
    ], { maxTokens: 180, timeoutMs });
    const parsed = parseJsonReply(reply.content);
    const kind = ['group', 'collaboration', 'uncertain'].includes(parsed.kind) ? parsed.kind : 'uncertain';
    const confidence = normalizeConfidence(parsed.confidence);
    let names = Array.isArray(parsed.names) ? parsed.names.map((x) => normalizeField(x, 120)).filter(Boolean) : [];
    if (kind === 'collaboration' && names.length < 2) names = text.split(/\s*[&＆+＋]\s*/).map((x) => x.trim()).filter(Boolean);
    return { kind, names: kind === 'collaboration' ? names : [text], confidence, raw: text };
  }

  async function testConnection() {
    const reply = await chatRaw([{ role: 'user', content: '只回复：OK' }], { maxTokens: 8, timeoutMs: 30000 });
    return { ok: Boolean(reply.content.trim()), model: config.model };
  }

  load();
  loadCache();
  return { getConfig: publicConfig, updateConfig, completeMetadata, classifyArtistName, testConnection, _extractFeatFromTitle: extractFeatFromTitle };
}

module.exports = { createAiService, AiError, extractFeatFromTitle, parseJsonReply, normalizeReleaseDate };
