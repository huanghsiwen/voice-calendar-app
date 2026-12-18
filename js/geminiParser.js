import { addMinutesToDateTime, formatLocalDate, formatLocalTime, parseWithLocalRules } from "./localParser.js";

const WEEKDAY_NAMES = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

function getTimeZoneName() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Taipei";
  } catch {
    return "Asia/Taipei";
  }
}

/**
 * Parse natural speech into one or more calendar events using Gemini API structured output.
 * Automatically falls back to local rule-based parsing if API key is empty or call fails.
 */
export async function parseTranscriptToEvents(transcript, settings) {
  const cleaned = (transcript || "").trim();
  if (!cleaned) {
    return { events: [], engine: "none", warning: "请先说出或输入日程内容。" };
  }

  const now = new Date();
  const apiKey = (settings.geminiApiKey || "").trim();
  const defaultDuration = Number(settings.defaultDurationMinutes) || 60;
  const defaultReminder =
    settings.defaultReminderMinutes != null ? Number(settings.defaultReminderMinutes) : 15;

  if (!apiKey) {
    const events = parseWithLocalRules(cleaned, {
      now,
      defaultDurationMinutes: defaultDuration,
      defaultReminderMinutes: defaultReminder
    });
    return {
      events,
      engine: "local",
      warning: "尚未设定 Gemini API Key，已使用内建本地解析引擎（可在「设定」中填入免费 Gemini API Key 启用 AI 精准解析）。"
    };
  }

  const model = settings.geminiModel || "gemini-3.5-flash-lite";
  const tz = getTimeZoneName();
  const todayStr = formatLocalDate(now);
  const nowTimeStr = formatLocalTime(now);
  const weekdayStr = WEEKDAY_NAMES[now.getDay()];

  const prompt = [
    "你是一位精准的行事历助理。请将使用者的语音转文字内容解析成一个或多个结构化的行事历事件。",
    `目前本地日期：${todayStr}（${weekdayStr}）`,
    `目前本地时间：${nowTimeStr}`,
    `本地时区：${tz}`,
    `预设事件长度：${defaultDuration} 分钟`,
    `预设提醒时间：提前 ${defaultReminder} 分钟`,
    "",
    "解析规则：",
    "1. 如果一句话提到多个不同时间或事项，请拆分为多个 events 项目。",
    "2. 所有相对时间（例如「明天」「后天」「这周五」「下周一」「两小时后」）请根据目前本地日期与时间精确换算为 YYYY-MM-DD 与 24 小时制 HH:mm。",
    "3. 标题（title）请简洁清晰，去除日期时间、地点与「帮我记一下」等口语赘字；保持使用者原本的语言（繁中/简中/英文）。",
    "4. 若未提到结束时间，请自动加上预设事件长度。",
    "5. 若只提到日期且像是整天事项（如生日、休假、截稿日）则 allDay 设为 true。",
    "6. 若未明确提及地点或备注，请回传空字串；若提到提前多久提醒，请换算为分钟整数（reminderMinutes）。",
    "7. 若提到重复周期（如每天、每周、工作日、每月、每年），请设定 recurrence 为 NONE | DAILY | WEEKLY | WEEKDAYS | MONTHLY | YEARLY，若有结束日期请填 recurrenceUntil（YYYY-MM-DD，否则空字串）。",
    "8. 若提到受邀者的电子邮件信箱，请填入 attendees 字串阵列表（仅放合法 Email）。",
    "",
    `使用者语音内容："""${cleaned}"""`
  ].join("\n");

  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          events: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                title: { type: "STRING" },
                date: { type: "STRING", description: "Start date YYYY-MM-DD" },
                endDate: { type: "STRING", description: "End date YYYY-MM-DD" },
                startTime: { type: "STRING", description: "24h HH:mm" },
                endTime: { type: "STRING", description: "24h HH:mm" },
                allDay: { type: "BOOLEAN" },
                location: { type: "STRING" },
                description: { type: "STRING" },
                reminderMinutes: { type: "INTEGER" },
                recurrence: {
                  type: "STRING",
                  enum: ["NONE", "DAILY", "WEEKLY", "WEEKDAYS", "MONTHLY", "YEARLY"]
                },
                recurrenceUntil: { type: "STRING", description: "Optional end date YYYY-MM-DD" },
                attendees: {
                  type: "ARRAY",
                  items: { type: "STRING" }
                }
              },
              required: ["title", "date", "startTime", "endTime", "allDay"]
            }
          }
        },
        required: ["events"]
      }
    }
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      const detail = errData?.error?.message || `HTTP ${resp.status}`;
      throw new Error(detail);
    }

    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      throw new Error("Gemini 未回传可解析的内容");
    }

    const parsedJson = JSON.parse(rawText);
    const items = Array.isArray(parsedJson?.events) ? parsedJson.events : [];
    if (items.length === 0) {
      throw new Error("Gemini 回传的日程列表为空");
    }

    const normalized = items.map((ev) =>
      normalizeEvent(ev, cleaned, todayStr, defaultDuration, defaultReminder)
    );

    return { events: normalized, engine: "gemini", warning: null };
  } catch (err) {
    const fallbackEvents = parseWithLocalRules(cleaned, {
      now,
      defaultDurationMinutes: defaultDuration,
      defaultReminderMinutes: defaultReminder
    });
    return {
      events: fallbackEvents,
      engine: "local",
      warning: `Gemini 解析失败（${err.message || err}），已自动切换为本地解析引擎。`
    };
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("无法读取录音数据"));
    reader.readAsDataURL(blob);
  });
}

function cleanAudioMimeType(rawMime) {
  const base = String(rawMime || "audio/webm").split(";")[0].trim().toLowerCase();
  if (base === "audio/webm" || base === "audio/mp4" || base === "audio/ogg" || base === "audio/wav" || base === "audio/mpeg") {
    return base;
  }
  return "audio/webm";
}

/**
 * Directly transcribe and parse a recorded audio Blob into calendar events using Gemini Multimodal Audio.
 * Works on any Android/iOS browser even when Web Speech API / Google Speech Services is unavailable.
 */
export async function parseAudioToEvents(audioBlob, settings) {
  const apiKey = (settings.geminiApiKey || "").trim();
  if (!apiKey) {
    return {
      transcript: "",
      events: [],
      engine: "none",
      warning: "「AI 录音直传」模式需要先在右上角「设定与教学」填入 Gemini API Key。"
    };
  }

  const now = new Date();
  const defaultDuration = Number(settings.defaultDurationMinutes) || 60;
  const defaultReminder =
    settings.defaultReminderMinutes != null ? Number(settings.defaultReminderMinutes) : 15;
  const model = settings.geminiModel || "gemini-3.5-flash-lite";
  const tz = getTimeZoneName();
  const todayStr = formatLocalDate(now);
  const nowTimeStr = formatLocalTime(now);
  const weekdayStr = WEEKDAY_NAMES[now.getDay()];

  const base64Audio = await blobToBase64(audioBlob);
  const mimeType = cleanAudioMimeType(audioBlob.type);

  const prompt = [
    "你是一位精准的行事历助理。请聆听这段语音录音，先准确转写成文字（transcript），再将其解析成一个或多个结构化的行事历事件（events）。",
    `目前本地日期：${todayStr}（${weekdayStr}）`,
    `目前本地时间：${nowTimeStr}`,
    `本地时区：${tz}`,
    `预设事件长度：${defaultDuration} 分钟`,
    `预设提醒时间：提前 ${defaultReminder} 分钟`,
    `使用者偏好语言：${settings.speechLang || "zh-TW"}`,
    "",
    "解析规则：",
    "1. transcript 字段请忠实转写使用者说的内容（若无清晰语音则回传空字串）。",
    "2. 如果一句话提到多个不同时间或事项，请拆分为多个 events 项目。",
    "3. 所有相对时间（例如「明天」「后天」「这周五」「下周一」「两小时后」）请根据目前本地日期与时间精确换算为 YYYY-MM-DD 与 24 小时制 HH:mm。",
    "4. 标题（title）请简洁清晰，去除日期时间、地点与「帮我记一下」等口语赘字；保持使用者原本的语言。",
    "5. 若未提到结束时间，请自动加上预设事件长度；若只提到日期且像是整天事项则 allDay 设为 true。",
    "6. 若未明确提及地点或备注，请回传空字串；若提到提前多久提醒，请换算为分钟整数（reminderMinutes）。",
    "7. 若提到重复周期（每天/每周/工作日/每月/每年），请设定 recurrence 为 NONE | DAILY | WEEKLY | WEEKDAYS | MONTHLY | YEARLY，若有结束日期请填 recurrenceUntil（YYYY-MM-DD，否则空字串）。",
    "8. 若提到受邀者电子邮件信箱，请填入 attendees 字串阵列（仅放合法 Email）。"
  ].join("\n");

  const body = {
    contents: [
      {
        role: "user",
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType,
              data: base64Audio
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          transcript: { type: "STRING", description: "Transcribed speech text" },
          events: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                title: { type: "STRING" },
                date: { type: "STRING", description: "Start date YYYY-MM-DD" },
                endDate: { type: "STRING", description: "End date YYYY-MM-DD" },
                startTime: { type: "STRING", description: "24h HH:mm" },
                endTime: { type: "STRING", description: "24h HH:mm" },
                allDay: { type: "BOOLEAN" },
                location: { type: "STRING" },
                description: { type: "STRING" },
                reminderMinutes: { type: "INTEGER" },
                recurrence: {
                  type: "STRING",
                  enum: ["NONE", "DAILY", "WEEKLY", "WEEKDAYS", "MONTHLY", "YEARLY"]
                },
                recurrenceUntil: { type: "STRING", description: "Optional end date YYYY-MM-DD" },
                attendees: {
                  type: "ARRAY",
                  items: { type: "STRING" }
                }
              },
              required: ["title", "date", "startTime", "endTime", "allDay"]
            }
          }
        },
        required: ["transcript", "events"]
      }
    }
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    const detail = errData?.error?.message || `HTTP ${resp.status}`;
    throw new Error(detail);
  }

  const data = await resp.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Gemini 未回传音频解析结果");
  }

  const parsedJson = JSON.parse(rawText);
  const transcript = String(parsedJson?.transcript || "").trim();
  const items = Array.isArray(parsedJson?.events) ? parsedJson.events : [];

  if (items.length === 0 && transcript) {
    const fallbackEvents = parseWithLocalRules(transcript, {
      now,
      defaultDurationMinutes: defaultDuration,
      defaultReminderMinutes: defaultReminder
    });
    return {
      transcript,
      events: fallbackEvents,
      engine: "local",
      warning: null
    };
  }

  const normalized = items.map((ev) =>
    normalizeEvent(ev, transcript || "语音录音", todayStr, defaultDuration, defaultReminder)
  );
  return {
    transcript,
    events: normalized,
    engine: "gemini",
    warning: null
  };
}

function normalizeEvent(ev, transcript, todayStr, defaultDuration, defaultReminder) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(ev.date || "") ? ev.date : todayStr;
  const allDay = Boolean(ev.allDay);
  const startTime = /^\d{2}:\d{2}$/.test(ev.startTime || "") ? ev.startTime : "09:00";

  let endDate = /^\d{4}-\d{2}-\d{2}$/.test(ev.endDate || "") ? ev.endDate : date;
  let endTime = /^\d{2}:\d{2}$/.test(ev.endTime || "") ? ev.endTime : "";

  if (!allDay) {
    if (!endTime) {
      const computed = addMinutesToDateTime(date, startTime, defaultDuration);
      endDate = computed.date;
      endTime = computed.time;
    } else if (endDate === date && endTime <= startTime) {
      const computed = addMinutesToDateTime(date, startTime, defaultDuration);
      endDate = computed.date;
      endTime = computed.time;
    }
  } else {
    endTime = "23:59";
  }

  const descParts = [];
  if (ev.description && ev.description.trim()) {
    descParts.push(ev.description.trim());
  }
  if (!descParts.join(" ").includes(transcript)) {
    descParts.push(`语音原文：${transcript}`);
  }

  const validRecurrences = new Set(["NONE", "DAILY", "WEEKLY", "WEEKDAYS", "MONTHLY", "YEARLY"]);
  const recurrence = validRecurrences.has(ev.recurrence) ? ev.recurrence : "NONE";
  const recurrenceUntil = /^\d{4}-\d{2}-\d{2}$/.test(ev.recurrenceUntil || "")
    ? ev.recurrenceUntil
    : "";
  const attendees = Array.isArray(ev.attendees)
    ? ev.attendees
        .map((s) => String(s || "").trim())
        .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))
    : [];

  return {
    title: (ev.title || "新日程").trim(),
    date,
    endDate,
    startTime,
    endTime,
    allDay,
    location: (ev.location || "").trim(),
    description: descParts.join("\n"),
    reminderMinutes:
      Number.isFinite(Number(ev.reminderMinutes)) && Number(ev.reminderMinutes) >= 0
        ? Number(ev.reminderMinutes)
        : defaultReminder,
    recurrence,
    recurrenceUntil,
    attendees,
    engine: "gemini"
  };
}

export async function testGeminiApiKey(apiKey, model = "gemini-3.5-flash-lite") {
  const key = (apiKey || "").trim();
  if (!key) {
    return { ok: false, message: "请先输入 Gemini API Key。" };
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "请仅回复 OK" }] }],
        generationConfig: { maxOutputTokens: 16 }
      })
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      return {
        ok: false,
        message: `验证失败：${errData?.error?.message || `HTTP ${resp.status}`}`
      };
    }
    return { ok: true, message: `✅ 连线成功！（模型：${model}）` };
  } catch (err) {
    return { ok: false, message: `网路连线失败：${err.message || err}` };
  }
}

export async function fetchAvailableGeminiModels(apiKey) {
  const key = (apiKey || "").trim();
  if (!key) {
    throw new Error("请先输入 Gemini API Key。");
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData?.error?.message || `HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const models = Array.isArray(data?.models) ? data.models : [];
  return models
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent") &&
        /^models\/gemini-/i.test(m.name || "")
    )
    .map((m) => ({
      id: m.name.replace(/^models\//, ""),
      displayName: m.displayName || m.name.replace(/^models\//, "")
    }));
}
