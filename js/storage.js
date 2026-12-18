const SETTINGS_KEY = "voicecal_settings_v1";
const HISTORY_KEY = "voicecal_history_v1";
const MAX_HISTORY = 80;

export const DEFAULT_SETTINGS = {
  geminiApiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  googleClientId: "",
  speechLang: "zh-TW",
  voiceMode: "auto",
  defaultDurationMinutes: 60,
  defaultReminderMinutes: 15,
  autoSave: false,
  selectedCalendarId: "primary",
  selectedCalendarName: "主行事历 (Primary)",
  mobileDeployUrl: ""
};

const RETIRED_MODELS = new Set([
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-2.0-flash"
]);

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    if (RETIRED_MODELS.has(merged.geminiModel)) {
      merged.geminiModel = DEFAULT_SETTINGS.geminiModel;
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const merged = { ...loadSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addHistoryItem(item) {
  const list = loadHistory();
  const entry = {
    id: item.id || `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    ...item
  };
  const updated = [entry, ...list].slice(0, MAX_HISTORY);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
  return entry;
}

export function removeHistoryItem(id) {
  const list = loadHistory().filter((item) => item.id !== id);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  return list;
}

export function clearHistory() {
  localStorage.setItem(HISTORY_KEY, "[]");
  return [];
}

const SYNC_PREFIX = "VC1.";

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeSettingsSyncCode(settings) {
  const payload = {};
  if ((settings.geminiApiKey || "").trim()) payload.k = settings.geminiApiKey.trim();
  if ((settings.geminiModel || "").trim()) payload.m = settings.geminiModel.trim();
  if ((settings.googleClientId || "").trim()) payload.c = settings.googleClientId.trim();
  if ((settings.speechLang || "").trim()) payload.l = settings.speechLang.trim();
  if (Number.isFinite(Number(settings.defaultDurationMinutes))) {
    payload.d = Math.max(5, Number(settings.defaultDurationMinutes));
  }
  if (Number.isFinite(Number(settings.defaultReminderMinutes))) {
    payload.r = Math.max(0, Number(settings.defaultReminderMinutes));
  }
  if (settings.autoSave) payload.a = 1;

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return SYNC_PREFIX + bytesToBase64Url(bytes);
}

export function decodeSettingsSyncInput(rawInput) {
  const text = String(rawInput || "").trim();
  if (!text) {
    throw new Error("请先粘贴同步配置码或同步链接。");
  }

  let code = text;
  const hashMatch = text.match(/#sync=([A-Za-z0-9._-]+)/);
  if (hashMatch) {
    code = hashMatch[1];
  } else if (code.startsWith("sync=")) {
    code = code.slice(5);
  }

  if (!code.startsWith(SYNC_PREFIX)) {
    throw new Error("配置码格式无效（应以 VC1. 开头或包含 #sync=VC1.）。");
  }

  let parsed;
  try {
    const bytes = base64UrlToBytes(code.slice(SYNC_PREFIX.length));
    const json = new TextDecoder().decode(bytes);
    parsed = JSON.parse(json);
  } catch {
    throw new Error("配置码解析失败，请确认是否完整复制。");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("配置内容无效。");
  }

  const patch = {};
  if (typeof parsed.k === "string") patch.geminiApiKey = parsed.k.trim();
  if (typeof parsed.m === "string" && parsed.m.trim()) {
    patch.geminiModel = RETIRED_MODELS.has(parsed.m.trim())
      ? DEFAULT_SETTINGS.geminiModel
      : parsed.m.trim();
  }
  if (typeof parsed.c === "string") patch.googleClientId = parsed.c.trim();
  if (typeof parsed.l === "string" && parsed.l.trim()) patch.speechLang = parsed.l.trim();
  if (Number.isFinite(Number(parsed.d))) {
    patch.defaultDurationMinutes = Math.max(5, Number(parsed.d));
  }
  if (Number.isFinite(Number(parsed.r))) {
    patch.defaultReminderMinutes = Math.max(0, Number(parsed.r));
  }
  if (parsed.a !== undefined) {
    patch.autoSave = Boolean(parsed.a);
  }

  return patch;
}
