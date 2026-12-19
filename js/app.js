import {
  addHistoryItem,
  clearHistory,
  decodeSettingsSyncInput,
  encodeSettingsSyncCode,
  loadHistory,
  loadSettings,
  removeHistoryItem,
  saveSettings
} from "./storage.js";
import { renderQrSvg } from "./qrCode.js";
import { VoiceRecorder } from "./speech.js";
import { fetchAvailableGeminiModels, parseAudioToEvents, parseTranscriptToEvents, testGeminiApiKey } from "./geminiParser.js";
import { buildGoogleQuickAddUrl, GoogleCalendarClient } from "./googleCalendar.js";
import { downloadIcsFile } from "./icsExport.js";

const RECURRENCE_LABELS = {
  NONE: "不重复",
  DAILY: "每天",
  WEEKLY: "每周",
  WEEKDAYS: "每工作日 (一~五)",
  MONTHLY: "每月",
  YEARLY: "每年"
};

// --- State ---
let settings = loadSettings();
let stagedEvents = [];
let historyItems = loadHistory();
let calendars = [];
let isParsing = false;
let isSavingAll = false;

const gcal = new GoogleCalendarClient();

// --- DOM Elements ---
const els = {
  autoSaveToggle: document.getElementById("autoSaveToggle"),
  calendarSelect: document.getElementById("calendarSelect"),
  googleAuthBtn: document.getElementById("googleAuthBtn"),
  googleDot: document.getElementById("googleDot"),
  googleAuthLabel: document.getElementById("googleAuthLabel"),
  openSettingsBtn: document.getElementById("openSettingsBtn"),

  parserModeBadge: document.getElementById("parserModeBadge"),
  voiceModeSelect: document.getElementById("voiceModeSelect"),
  speechLangSelect: document.getElementById("speechLangSelect"),
  statusBanner: document.getElementById("statusBanner"),
  statusBannerText: document.getElementById("statusBannerText"),
  closeBannerBtn: document.getElementById("closeBannerBtn"),

  micStage: document.getElementById("micStage"),
  micBtn: document.getElementById("micBtn"),
  micStatus: document.getElementById("micStatus"),
  transcriptInput: document.getElementById("transcriptInput"),
  interimPreview: document.getElementById("interimPreview"),
  clearTranscriptBtn: document.getElementById("clearTranscriptBtn"),
  parseBtn: document.getElementById("parseBtn"),
  exampleChips: document.getElementById("exampleChips"),

  topSaveBar: document.getElementById("topSaveBar"),
  topSaveTitle: document.getElementById("topSaveTitle"),
  topSaveSummary: document.getElementById("topSaveSummary"),
  topSaveBtn: document.getElementById("topSaveBtn"),
  topScrollEditBtn: document.getElementById("topScrollEditBtn"),
  topClearBtn: document.getElementById("topClearBtn"),

  stagedSection: document.getElementById("stagedSection"),
  stagedCountBadge: document.getElementById("stagedCountBadge"),
  stagedList: document.getElementById("stagedList"),
  saveAllBtn: document.getElementById("saveAllBtn"),
  clearStagedBtn: document.getElementById("clearStagedBtn"),

  tabHistoryBtn: document.getElementById("tabHistoryBtn"),
  tabUpcomingBtn: document.getElementById("tabUpcomingBtn"),
  historyPanel: document.getElementById("historyPanel"),
  upcomingPanel: document.getElementById("upcomingPanel"),
  historyList: document.getElementById("historyList"),
  clearHistoryBtn: document.getElementById("clearHistoryBtn"),
  upcomingCalName: document.getElementById("upcomingCalName"),
  refreshUpcomingBtn: document.getElementById("refreshUpcomingBtn"),
  upcomingList: document.getElementById("upcomingList"),

  settingsModal: document.getElementById("settingsModal"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  cancelSettingsBtn: document.getElementById("cancelSettingsBtn"),
  modalTabConfig: document.getElementById("modalTabConfig"),
  modalTabSync: document.getElementById("modalTabSync"),
  modalTabGuide: document.getElementById("modalTabGuide"),
  settingsForm: document.getElementById("settingsForm"),
  mobileSyncPane: document.getElementById("mobileSyncPane"),
  setupGuidePane: document.getElementById("setupGuidePane"),
  mobileDeployUrlInput: document.getElementById("mobileDeployUrlInput"),
  syncQrBox: document.getElementById("syncQrBox"),
  syncQrHint: document.getElementById("syncQrHint"),
  copySyncUrlBtn: document.getElementById("copySyncUrlBtn"),
  copySyncCodeBtn: document.getElementById("copySyncCodeBtn"),
  importSyncInput: document.getElementById("importSyncInput"),
  importSyncBtn: document.getElementById("importSyncBtn"),
  geminiKeyInput: document.getElementById("geminiKeyInput"),
  testGeminiBtn: document.getElementById("testGeminiBtn"),
  geminiTestResult: document.getElementById("geminiTestResult"),
  geminiModelSelect: document.getElementById("geminiModelSelect"),
  refreshModelsBtn: document.getElementById("refreshModelsBtn"),
  defaultDurationInput: document.getElementById("defaultDurationInput"),
  googleClientIdInput: document.getElementById("googleClientIdInput"),
  defaultReminderInput: document.getElementById("defaultReminderInput"),
  modalAutoSaveCheck: document.getElementById("modalAutoSaveCheck"),
  currentOriginText: document.getElementById("currentOriginText"),
  copyOriginBtn: document.getElementById("copyOriginBtn"),

  toastStack: document.getElementById("toastStack")
};

// --- Voice Recorder ---
const recorder = new VoiceRecorder({
  onStatus: (text) => {
    els.micStatus.textContent = text;
  },
  onStart: (engine) => {
    els.micStage.classList.add("recording");
    els.micStatus.textContent =
      engine === "audio"
        ? "🔴 正在录音（AI 直传模式）…说完后再次点击麦克风停止"
        : "🔴 正在聆听…说完后再次点击结束";
    els.interimPreview.textContent = "";
    hideBanner();
  },
  onInterim: (finalText, interimText) => {
    if (finalText) {
      els.transcriptInput.value = finalText;
    }
    els.interimPreview.textContent = interimText ? `辨识中：${interimText}` : "";
  },
  onLevel: (level) => {
    els.micStage.style.setProperty("--mic-level", level.toFixed(3));
  },
  onEnd: (combined) => {
    els.micStage.classList.remove("recording");
    els.micStage.style.setProperty("--mic-level", "0");
    els.interimPreview.textContent = "";
    els.micStatus.textContent = "点击麦克风开始说话";
    if (combined) {
      els.transcriptInput.value = combined;
    }
  },
  onFinal: (combined) => {
    if (combined.trim()) {
      handleParseTranscript(combined.trim(), { fromVoice: true });
    }
  },
  onAudioReady: (audioBlob) => {
    handleParseAudioBlob(audioBlob);
  },
  onError: (msg, info = {}) => {
    els.micStage.classList.remove("recording");
    els.micStage.style.setProperty("--mic-level", "0");
    els.micStatus.textContent = "点击麦克风开始说话";
    const hasKey = Boolean((settings.geminiApiKey || "").trim());
    if (
      info?.suggestAudioFallback &&
      settings.voiceMode !== "audio" &&
      hasKey &&
      VoiceRecorder.isAudioRecordSupported()
    ) {
      settings = saveSettings({ voiceMode: "audio" });
      if (els.voiceModeSelect) els.voiceModeSelect.value = "audio";
      showBanner(
        "检测到当前手机浏览器内置语音识别受限，已自动为你切换为「🤖 AI 录音直传」模式！请再点一次麦克风说话，说完点停止即可由 Gemini 直接识别。",
        "info"
      );
      return;
    }
    showBanner(msg, "danger");
  }
});

// --- Banner & Toast Helpers ---
function showBanner(text, type = "info") {
  els.statusBanner.className = `banner banner-${type}`;
  els.statusBannerText.textContent = text;
  els.statusBanner.classList.remove("hidden");
}

function hideBanner() {
  els.statusBanner.classList.add("hidden");
}

function showToast(message, { undoAction, duration = 4500 } = {}) {
  const toast = document.createElement("div");
  toast.className = "toast";
  const span = document.createElement("span");
  span.textContent = message;
  toast.appendChild(span);

  if (typeof undoAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-undo";
    btn.textContent = "撤销";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await undoAction();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  els.toastStack.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, duration);
}

// --- UI Sync ---
function syncSettingsUI() {
  els.autoSaveToggle.checked = Boolean(settings.autoSave);
  els.speechLangSelect.value = settings.speechLang || "zh-TW";
  if (els.voiceModeSelect) {
    els.voiceModeSelect.value = settings.voiceMode || "auto";
  }

  if ((settings.geminiApiKey || "").trim()) {
    els.parserModeBadge.textContent = `✨ Gemini AI (${settings.geminiModel || "gemini-3.5-flash-lite"})`;
    els.parserModeBadge.className = "badge badge-ai";
  } else {
    els.parserModeBadge.textContent = "本地规则解析模式";
    els.parserModeBadge.className = "badge badge-local";
  }

  const origin = window.location.origin && window.location.origin !== "null"
    ? window.location.origin
    : "http://localhost:8765";
  els.currentOriginText.textContent = origin;
}

function syncGoogleAuthUI() {
  const signedIn = gcal.isSignedIn();
  els.googleDot.classList.toggle("connected", signedIn);
  els.googleAuthLabel.textContent = signedIn ? "已连结 Google（登出）" : "连结 Google 行事历";
  els.calendarSelect.classList.toggle("hidden", !signedIn || calendars.length === 0);

  if (!signedIn) {
    els.upcomingCalName.textContent = "尚未连结 Google 行事历";
    els.upcomingList.innerHTML = `<div class="empty-state">连结 Google 行事历后，将自动显示您即将到来的行程。</div>`;
  }
}

async function loadGoogleCalendarsAndEvents() {
  if (!gcal.isSignedIn()) return;
  try {
    calendars = await gcal.listCalendars();
    els.calendarSelect.innerHTML = "";
    calendars.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.primary ? `${c.summary} (主)` : c.summary;
      if (c.id === settings.selectedCalendarId || (settings.selectedCalendarId === "primary" && c.primary)) {
        opt.selected = true;
      }
      els.calendarSelect.appendChild(opt);
    });
    syncGoogleAuthUI();
    await refreshUpcomingEvents();
  } catch (err) {
    showBanner(`载入 Google 行事历清单失败：${err.message}`, "warning");
  }
}

async function refreshUpcomingEvents() {
  if (!gcal.isSignedIn()) {
    syncGoogleAuthUI();
    return;
  }
  const calId = settings.selectedCalendarId || "primary";
  const selectedCal = calendars.find((c) => c.id === calId);
  els.upcomingCalName.textContent = `行事历：${selectedCal ? selectedCal.summary : "主行事历"}`;
  els.upcomingList.innerHTML = `<div class="empty-state">载入中…</div>`;

  try {
    const items = await gcal.listUpcomingEvents(calId, 10);
    if (items.length === 0) {
      els.upcomingList.innerHTML = `<div class="empty-state">近期暂无即将到来的日程。</div>`;
      return;
    }
    els.upcomingList.innerHTML = "";
    items.forEach((ev) => {
      const card = document.createElement("div");
      card.className = "agenda-item";
      const timeLabel = formatGoogleEventRange(ev);
      card.innerHTML = `
        <div class="agenda-title">
          <span>${escapeHtml(ev.summary || "(无标题)")}</span>
        </div>
        <div class="agenda-meta">
          <span>🕒 ${escapeHtml(timeLabel)}</span>
          ${ev.location ? `<span>📍 ${escapeHtml(ev.location)}</span>` : ""}
        </div>
        ${ev.htmlLink ? `<div class="agenda-footer"><a class="btn btn-sm" href="${escapeAttr(ev.htmlLink)}" target="_blank" rel="noopener">在 Google 开启 ↗</a></div>` : ""}
      `;
      els.upcomingList.appendChild(card);
    });
  } catch (err) {
    els.upcomingList.innerHTML = `<div class="empty-state">载入失败：${escapeHtml(err.message)}</div>`;
  }
}

function formatGoogleEventRange(ev) {
  if (ev.start?.date) {
    return `${ev.start.date}（全天）`;
  }
  if (ev.start?.dateTime) {
    const s = new Date(ev.start.dateTime);
    const e = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
    const dateFmt = s.toLocaleDateString("zh-TW", { month: "numeric", day: "numeric", weekday: "short" });
    const startFmt = s.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
    const endFmt = e
      ? e.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
      : "";
    return `${dateFmt} ${startFmt}${endFmt ? `–${endFmt}` : ""}`;
  }
  return "";
}

// --- Parsing & Auto-Save Flow ---
async function handleParseTranscript(text, { fromVoice = false } = {}) {
  const cleaned = (text || els.transcriptInput.value || "").trim();
  if (!cleaned) {
    showBanner("请先透过麦克风说话或在文字框输入日程内容。", "warning");
    return;
  }
  if (isParsing) return;

  isParsing = true;
  els.parseBtn.disabled = true;
  els.parseBtn.textContent = "解析中…";
  hideBanner();

  try {
    const result = await parseTranscriptToEvents(cleaned, settings);
    if (result.warning) {
      showBanner(result.warning, "warning");
    }

    if (!result.events || result.events.length === 0) {
      showBanner("未能从内容中解析出日程，请试着补充日期或时间。", "warning");
      return;
    }

    stagedEvents = result.events.map((ev, idx) => ({
      ...ev,
      _localId: `stage_${Date.now()}_${idx}`
    }));
    renderStagedEvents();

    // Auto-save flow when enabled & signed in
    if (settings.autoSave && gcal.isSignedIn()) {
      await saveAllStagedToGoogle({ isAuto: true });
    } else if (settings.autoSave && !gcal.isSignedIn() && fromVoice) {
      showBanner(
        "已解析完成！因为尚未连结 Google 行事历，请先点右上角「连结 Google 行事历」以启用自动存入，或直接使用下方「网页一键新增」／「下载 .ics」。",
        "info"
      );
    }
  } finally {
    isParsing = false;
    els.parseBtn.disabled = false;
    els.parseBtn.textContent = "✨ 解析日程";
  }
}

async function handleParseAudioBlob(audioBlob) {
  if (isParsing) return;
  isParsing = true;
  els.parseBtn.disabled = true;
  els.parseBtn.textContent = "AI 识别语音中…";
  els.micStatus.textContent = "🤖 Gemini 正在听写并解析日程…";
  hideBanner();

  try {
    const result = await parseAudioToEvents(audioBlob, settings);
    if (result.transcript) {
      els.transcriptInput.value = result.transcript;
    }
    if (result.warning) {
      showBanner(result.warning, "warning");
    }
    if (!result.events || result.events.length === 0) {
      showBanner(
        result.transcript
          ? `已转写「${result.transcript}」，但未解析出日程时间，请在文字框补充后再点解析。`
          : "未能听清语音内容，请靠近麦克风再试一次。",
        "warning"
      );
      return;
    }

    stagedEvents = result.events.map((ev, idx) => ({
      ...ev,
      _localId: `stage_${Date.now()}_${idx}`
    }));
    renderStagedEvents();

    if (settings.autoSave && gcal.isSignedIn()) {
      await saveAllStagedToGoogle({ isAuto: true });
    } else if (settings.autoSave && !gcal.isSignedIn()) {
      showBanner(
        "已通过 AI 语音识别并解析完成！连结 Google 行事历后可自动存入，或直接使用下方「网页一键新增」。",
        "info"
      );
    }
  } catch (err) {
    showBanner(`AI 语音识别失败：${err.message || err}`, "danger");
  } finally {
    isParsing = false;
    els.parseBtn.disabled = false;
    els.parseBtn.textContent = "✨ 解析日程";
    els.micStatus.textContent = "点击麦克风开始说话";
  }
}

// --- Render Staged Event Editors ---
function updateTopSaveBar() {
  if (stagedEvents.length === 0) {
    els.topSaveBar.classList.add("hidden");
    return;
  }
  els.topSaveBar.classList.remove("hidden");
  const first = stagedEvents[0];
  const timeText = first.allDay
    ? `${first.date} 全天`
    : `${first.date} ${first.startTime}–${first.endTime}`;
  if (stagedEvents.length === 1) {
    els.topSaveTitle.textContent = `📋 待存入：${first.title || "新日程"}`;
    els.topSaveSummary.textContent = `🕒 ${timeText}${first.location ? ` · 📍 ${first.location}` : ""}`;
    els.topSaveBtn.textContent = "📅 存入 Google 行事历";
    els.saveAllBtn.textContent = "📅 存入 Google 行事历";
  } else {
    els.topSaveTitle.textContent = `📋 待存入 ${stagedEvents.length} 笔日程`;
    els.topSaveSummary.textContent = `首笔：${first.title || "新日程"}（${timeText}）等`;
    els.topSaveBtn.textContent = `📅 全部存入 Google 行事历 (${stagedEvents.length})`;
    els.saveAllBtn.textContent = `📅 全部存入 Google 行事历 (${stagedEvents.length})`;
  }
}

function renderStagedEvents() {
  updateTopSaveBar();
  if (stagedEvents.length === 0) {
    els.stagedSection.classList.add("hidden");
    els.stagedList.innerHTML = "";
    return;
  }

  els.stagedSection.classList.remove("hidden");
  els.stagedCountBadge.textContent = `${stagedEvents.length} 笔`;
  els.saveAllBtn.classList.remove("hidden");
  els.saveAllBtn.textContent =
    stagedEvents.length === 1
      ? "📅 存入 Google 行事历"
      : `📅 全部存入 Google 行事历 (${stagedEvents.length})`;
  els.stagedList.innerHTML = "";

  stagedEvents.forEach((ev, index) => {
    const wrapper = document.createElement("div");
    wrapper.className = "event-editor";
    wrapper.dataset.index = String(index);

    const engineBadge =
      ev.engine === "gemini"
        ? `<span class="badge badge-ai">✨ Gemini AI 解析</span>`
        : `<span class="badge badge-local">本地规则解析</span>`;

    wrapper.innerHTML = `
      <div class="event-editor-top">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong>日程 #${index + 1}</strong>
          ${engineBadge}
        </div>
        <label class="inline-check">
          <input type="checkbox" data-field="allDay" ${ev.allDay ? "checked" : ""} />
          <span>全天事件</span>
        </label>
      </div>

      <div class="event-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="save-google">
          📅 存入 Google 行事历
        </button>
        <button type="button" class="btn btn-sm" data-action="quick-google">
          ↗ 网页一键新增
        </button>
        <button type="button" class="btn btn-sm" data-action="download-ics">
          ⬇ 下载 .ics
        </button>
        <button type="button" class="btn btn-sm btn-danger-soft" data-action="remove" style="margin-left:auto;">
          移除
        </button>
      </div>

      <div class="form-grid">
        <div class="field full">
          <label>标题</label>
          <input type="text" data-field="title" value="${escapeAttr(ev.title)}" />
        </div>

        <div class="field">
          <label>开始日期</label>
          <input type="date" data-field="date" value="${escapeAttr(ev.date)}" />
        </div>

        <div class="field">
          <label>结束日期</label>
          <input type="date" data-field="endDate" value="${escapeAttr(ev.endDate || ev.date)}" />
        </div>

        <div class="field ${ev.allDay ? "hidden" : ""}" data-time-group>
          <label>开始时间</label>
          <input type="time" data-field="startTime" value="${escapeAttr(ev.startTime)}" />
        </div>

        <div class="field ${ev.allDay ? "hidden" : ""}" data-time-group>
          <label>结束时间</label>
          <input type="time" data-field="endTime" value="${escapeAttr(ev.endTime)}" />
        </div>

        <div class="field">
          <label>地点</label>
          <input type="text" data-field="location" value="${escapeAttr(ev.location || "")}" placeholder="选填" />
        </div>

        <div class="field">
          <label>提前提醒（分钟）</label>
          <input type="number" min="0" max="10080" data-field="reminderMinutes" value="${escapeAttr(ev.reminderMinutes ?? 15)}" />
        </div>

        <div class="field">
          <label>重复日程</label>
          <select data-field="recurrence">
            ${Object.entries(RECURRENCE_LABELS)
              .map(
                ([val, label]) =>
                  `<option value="${val}" ${(ev.recurrence || "NONE") === val ? "selected" : ""}>${label}</option>`
              )
              .join("")}
          </select>
        </div>

        <div class="field ${(!ev.recurrence || ev.recurrence === "NONE") ? "hidden" : ""}" data-recur-until-group>
          <label>重复截止日期（选填）</label>
          <input type="date" data-field="recurrenceUntil" value="${escapeAttr(ev.recurrenceUntil || "")}" />
        </div>

        <div class="field full">
          <label>邀请与会者 Email（多位请用逗号分隔，选填）</label>
          <input
            type="text"
            data-field="attendeesText"
            value="${escapeAttr(Array.isArray(ev.attendees) ? ev.attendees.join(", ") : ev.attendees || "")}"
            placeholder="例如：alice@example.com, bob@example.com"
          />
        </div>

        <div class="field full">
          <label>备注</label>
          <textarea rows="2" data-field="description">${escapeHtml(ev.description || "")}</textarea>
        </div>
      </div>
    `;

    // Field binding
    wrapper.querySelectorAll("[data-field]").forEach((input) => {
      const eventName =
        input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input";
      input.addEventListener(eventName, () => {
        const field = input.dataset.field;
        if (field === "allDay") {
          ev.allDay = input.checked;
          wrapper.querySelectorAll("[data-time-group]").forEach((el) => {
            el.classList.toggle("hidden", ev.allDay);
          });
        } else if (field === "reminderMinutes") {
          ev.reminderMinutes = Number(input.value) || 0;
        } else if (field === "recurrence") {
          ev.recurrence = input.value;
          const untilGroup = wrapper.querySelector("[data-recur-until-group]");
          if (untilGroup) {
            untilGroup.classList.toggle("hidden", ev.recurrence === "NONE");
          }
        } else if (field === "attendeesText") {
          ev.attendees = input.value
            .split(/[,\s;，；]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        } else {
          ev[field] = input.value;
          if (field === "date" && (!ev.endDate || ev.endDate < ev.date)) {
            ev.endDate = ev.date;
            const endDateInput = wrapper.querySelector('[data-field="endDate"]');
            if (endDateInput) endDateInput.value = ev.endDate;
          }
        }
        updateTopSaveBar();
      });
    });

    // Actions
    wrapper.querySelector('[data-action="save-google"]').addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      await saveSingleStagedToGoogle(ev._localId, btn);
    });

    wrapper.querySelector('[data-action="quick-google"]').addEventListener("click", () => {
      const url = buildGoogleQuickAddUrl(ev);
      window.open(url, "_blank", "noopener");
      recordHistory(ev, { method: "quick_link", htmlLink: url });
      showToast(`已在新分页开启「${ev.title}」的 Google 行事历新增画面`);
    });

    wrapper.querySelector('[data-action="download-ics"]').addEventListener("click", () => {
      downloadIcsFile(ev);
      recordHistory(ev, { method: "ics" });
      showToast(`已下载「${ev.title}」的 .ics 行事历档案`);
    });

    wrapper.querySelector('[data-action="remove"]').addEventListener("click", () => {
      stagedEvents = stagedEvents.filter((item) => item._localId !== ev._localId);
      renderStagedEvents();
    });

    els.stagedList.appendChild(wrapper);
  });
}

async function saveSingleStagedToGoogle(localId, buttonEl = null) {
  const ev = stagedEvents.find((item) => item._localId === localId);
  if (!ev) return;

  if (!gcal.isSignedIn()) {
    if (!settings.googleClientId) {
      showBanner("请先在「设定与教学」中填入 Google OAuth Client ID，才能直接写入 Google 行事历；或者可直接点「网页一键新增」免设定使用！", "info");
      openSettingsModal("guide");
      return;
    }
    try {
      await handleGoogleSignIn();
    } catch {
      return;
    }
  }

  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = "存入中…";
  }

  const calId = settings.selectedCalendarId || "primary";
  try {
    const created = await gcal.createEvent(calId, ev);
    stagedEvents = stagedEvents.filter((item) => item._localId !== localId);
    renderStagedEvents();

    const histEntry = recordHistory(ev, {
      method: "google_api",
      calendarId: calId,
      googleEventId: created.id,
      htmlLink: created.htmlLink || ""
    });

    showToast(`✅ 已存入 Google 行事历：${ev.title}`, {
      duration: 6000,
      undoAction: async () => {
        await undoGoogleEvent(histEntry);
      }
    });

    refreshUpcomingEvents();
  } catch (err) {
    showBanner(`存入 Google 行事历失败：${err.message}`, "danger");
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.textContent = "📅 存入 Google 行事历";
    }
  }
}

async function saveAllStagedToGoogle({ isAuto = false } = {}) {
  if (stagedEvents.length === 0 || isSavingAll) return;
  if (!gcal.isSignedIn()) {
    await handleGoogleSignIn();
    if (!gcal.isSignedIn()) return;
  }

  isSavingAll = true;
  els.topSaveBtn.disabled = true;
  els.saveAllBtn.disabled = true;
  els.topSaveBtn.textContent = "存入中…";
  els.saveAllBtn.textContent = "存入中…";

  try {
    const calId = settings.selectedCalendarId || "primary";
    const snapshot = [...stagedEvents];
    const createdHistEntries = [];
    const failed = [];

    for (const ev of snapshot) {
      try {
        const created = await gcal.createEvent(calId, ev);
        const hist = recordHistory(ev, {
          method: "google_api",
          calendarId: calId,
          googleEventId: created.id,
          htmlLink: created.htmlLink || ""
        });
        createdHistEntries.push(hist);
      } catch (err) {
        failed.push({ ev, error: err.message });
      }
    }

    stagedEvents = failed.map((f) => f.ev);
    renderStagedEvents();

    if (createdHistEntries.length > 0) {
      const prefix = isAuto ? "⚡ 已自动存入" : "✅ 已存入";
      const summary =
        createdHistEntries.length === 1
          ? `${prefix}「${createdHistEntries[0].title}」`
          : `${prefix} ${createdHistEntries.length} 笔日程至 Google 行事历`;
      showBanner(summary, "success");
      showToast(summary, {
        duration: 7000,
        undoAction: async () => {
          for (const h of createdHistEntries) {
            await undoGoogleEvent(h);
          }
        }
      });
      refreshUpcomingEvents();
    }

    if (failed.length > 0) {
      showBanner(`有 ${failed.length} 笔日程存入失败：${failed[0].error}`, "danger");
    }
  } finally {
    isSavingAll = false;
    els.topSaveBtn.disabled = false;
    els.saveAllBtn.disabled = false;
    updateTopSaveBar();
  }
}

async function undoGoogleEvent(histEntry) {
  if (!histEntry?.googleEventId) return;
  try {
    await gcal.deleteEvent(histEntry.calendarId || "primary", histEntry.googleEventId);
    historyItems = removeHistoryItem(histEntry.id);
    renderHistory();
    refreshUpcomingEvents();
    showToast(`已从 Google 行事历撤销「${histEntry.title}」`);
  } catch (err) {
    showBanner(`撤销失败：${err.message}`, "danger");
  }
}

// --- History Rendering ---
function recordHistory(ev, extra = {}) {
  const entry = addHistoryItem({
    title: ev.title,
    date: ev.date,
    endDate: ev.endDate || ev.date,
    startTime: ev.startTime,
    endTime: ev.endTime,
    allDay: ev.allDay,
    location: ev.location || "",
    description: ev.description || "",
    reminderMinutes: ev.reminderMinutes,
    recurrence: ev.recurrence || "NONE",
    recurrenceUntil: ev.recurrenceUntil || "",
    attendees: Array.isArray(ev.attendees) ? ev.attendees : [],
    ...extra
  });
  historyItems = loadHistory();
  renderHistory();
  return entry;
}

function renderHistory() {
  if (historyItems.length === 0) {
    els.historyList.innerHTML = `<div class="empty-state">尚未建立任何日程。<br/>点击左侧麦克风说出您的第一个行程吧！</div>`;
    return;
  }

  els.historyList.innerHTML = "";
  historyItems.forEach((item) => {
    const div = document.createElement("div");
    div.className = "agenda-item";
    const timeText = item.allDay
      ? `${item.date}（全天）`
      : `${item.date} ${item.startTime}–${item.endTime}`;

    const methodBadge =
      item.method === "google_api"
        ? `<span class="badge badge-synced">已同步 Google</span>`
        : item.method === "quick_link"
          ? `<span class="badge badge-ai">网页新增</span>`
          : `<span class="badge badge-local">.ics 汇出</span>`;

    div.innerHTML = `
      <div class="agenda-title">
        <span>${escapeHtml(item.title)}</span>
        ${methodBadge}
      </div>
      <div class="agenda-meta">
        <span>🕒 ${escapeHtml(timeText)}</span>
        ${item.recurrence && item.recurrence !== "NONE" ? `<span>🔁 ${escapeHtml(RECURRENCE_LABELS[item.recurrence] || item.recurrence)}</span>` : ""}
        ${item.location ? `<span>📍 ${escapeHtml(item.location)}</span>` : ""}
        ${Array.isArray(item.attendees) && item.attendees.length > 0 ? `<span>👥 ${item.attendees.length} 位与会者</span>` : ""}
      </div>
      <div class="agenda-footer">
        ${item.htmlLink ? `<a class="btn btn-sm" href="${escapeAttr(item.htmlLink)}" target="_blank" rel="noopener">开启 ↗</a>` : ""}
        <button type="button" class="btn btn-sm" data-hist-ics>⬇ .ics</button>
        ${item.googleEventId && gcal.isSignedIn() ? `<button type="button" class="btn btn-sm btn-danger-soft" data-hist-undo>撤销同步</button>` : ""}
      </div>
    `;

    div.querySelector("[data-hist-ics]").addEventListener("click", () => {
      downloadIcsFile(item);
    });

    const undoBtn = div.querySelector("[data-hist-undo]");
    if (undoBtn) {
      undoBtn.addEventListener("click", () => undoGoogleEvent(item));
    }

    els.historyList.appendChild(div);
  });
}

// --- Google Auth Actions ---
async function handleGoogleSignIn() {
  if (!settings.googleClientId) {
    openSettingsModal("guide");
    showBanner("请先按照教学填入 Google OAuth Client ID 后再连结。", "info");
    return;
  }
  try {
    els.googleAuthBtn.disabled = true;
    await gcal.signIn(settings.googleClientId);
    syncGoogleAuthUI();
    renderHistory();
    showToast("✅ 已成功连结 Google 行事历！");
    await loadGoogleCalendarsAndEvents();
  } catch (err) {
    showBanner(err.message || "Google 登入失败", "danger");
  } finally {
    els.googleAuthBtn.disabled = false;
  }
}

// --- Settings Modal ---
function openSettingsModal(initialTab = "config") {
  els.geminiKeyInput.value = settings.geminiApiKey || "";
  const targetModel = settings.geminiModel || "gemini-3.5-flash-lite";
  if (![...els.geminiModelSelect.options].some((o) => o.value === targetModel)) {
    const opt = document.createElement("option");
    opt.value = targetModel;
    opt.textContent = targetModel;
    els.geminiModelSelect.appendChild(opt);
  }
  els.geminiModelSelect.value = targetModel;
  els.defaultDurationInput.value = String(settings.defaultDurationMinutes || 60);
  els.googleClientIdInput.value = settings.googleClientId || "";
  els.defaultReminderInput.value = String(settings.defaultReminderMinutes ?? 15);
  els.modalAutoSaveCheck.checked = Boolean(settings.autoSave);
  els.geminiTestResult.textContent = "仅储存在您的浏览器 localStorage，不会上传至任何第三方伺服器。";

  const defaultDeployUrl =
    settings.mobileDeployUrl ||
    (window.location.protocol === "https:" ? `${window.location.origin}${window.location.pathname}` : "");
  els.mobileDeployUrlInput.value = defaultDeployUrl;
  els.importSyncInput.value = "";

  switchModalTab(initialTab);
  els.settingsModal.hidden = false;
}

function closeSettingsModal() {
  els.settingsModal.hidden = true;
}

function switchModalTab(tab) {
  const isConfig = tab === "config";
  const isSync = tab === "sync";
  const isGuide = tab === "guide";
  els.modalTabConfig.classList.toggle("active", isConfig);
  els.modalTabSync.classList.toggle("active", isSync);
  els.modalTabGuide.classList.toggle("active", isGuide);
  els.settingsForm.classList.toggle("hidden", !isConfig);
  els.mobileSyncPane.classList.toggle("hidden", !isSync);
  els.setupGuidePane.classList.toggle("hidden", !isGuide);
  if (isSync) {
    refreshMobileSyncUI();
  }
}

function getEffectiveSettingsForSync() {
  if (!els.settingsModal.hidden) {
    return {
      ...settings,
      geminiApiKey: els.geminiKeyInput.value.trim(),
      geminiModel: els.geminiModelSelect.value || settings.geminiModel,
      defaultDurationMinutes: Math.max(5, Number(els.defaultDurationInput.value) || 60),
      googleClientId: els.googleClientIdInput.value.trim(),
      defaultReminderMinutes: Math.max(0, Number(els.defaultReminderInput.value) || 0),
      autoSave: els.modalAutoSaveCheck.checked
    };
  }
  return settings;
}

function normalizeDeployUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function refreshMobileSyncUI() {
  const effective = getEffectiveSettingsForSync();
  const syncCode = encodeSettingsSyncCode(effective);
  const cleanUrl = normalizeDeployUrl(els.mobileDeployUrlInput.value);
  const hasSecrets = Boolean(effective.geminiApiKey || effective.googleClientId);

  if (!cleanUrl) {
    els.syncQrBox.innerHTML = `<div class="helper-text" style="padding:14px;text-align:center;">填入上方 HTTPS 部署网址后<br/>将在此自动生成二维码</div>`;
    els.syncQrHint.textContent = hasSecrets
      ? "提示：也可以不填网址，直接点下方「复制纯配置码」发到手机后粘贴导入。"
      : "提示：你目前尚未填入 Gemini Key 或 Google Client ID，建议先在「基本与 API 设定」填好再同步。";
    els.copySyncUrlBtn.disabled = true;
    return;
  }

  const syncUrl = `${cleanUrl}#sync=${syncCode}`;
  try {
    els.syncQrBox.innerHTML = renderQrSvg(syncUrl);
    els.copySyncUrlBtn.disabled = false;
    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(cleanUrl);
    if (isLocal) {
      els.syncQrHint.textContent = "⚠️ 检测到 localhost 网址，手机无法直接扫码打开，请改为部署后的 HTTPS 网址。";
    } else if (!hasSecrets) {
      els.syncQrHint.textContent = "二维码已生成（提示：目前尚未填入 API Key / Client ID，仅同步基本偏好）。";
    } else {
      els.syncQrHint.textContent = "📱 用手机相机扫码打开，即可自动导入全部 API 与日历设定！";
    }
  } catch (err) {
    els.syncQrBox.innerHTML = `<div class="helper-text" style="padding:14px;text-align:center;">${escapeHtml(err.message)}</div>`;
    els.syncQrHint.textContent = "请改用下方「复制同步链接」或「复制纯配置码」。";
    els.copySyncUrlBtn.disabled = false;
  }
}

function applyImportedSync(rawInput, { fromUrlHash = false } = {}) {
  const patch = decodeSettingsSyncInput(rawInput);
  settings = saveSettings(patch);
  syncSettingsUI();
  if (!els.settingsModal.hidden) {
    els.geminiKeyInput.value = settings.geminiApiKey || "";
    els.googleClientIdInput.value = settings.googleClientId || "";
    els.defaultDurationInput.value = String(settings.defaultDurationMinutes || 60);
    els.defaultReminderInput.value = String(settings.defaultReminderMinutes ?? 15);
    els.modalAutoSaveCheck.checked = Boolean(settings.autoSave);
  }

  const importedParts = [];
  if (patch.geminiApiKey) importedParts.push("Gemini API Key");
  if (patch.googleClientId) importedParts.push("Google Client ID");
  const detail = importedParts.length > 0 ? `（含 ${importedParts.join(" + ")}）` : "";
  const nextStep = patch.googleClientId && !gcal.isSignedIn()
    ? "，请点右上角「连结 Google 行事历」完成授权！"
    : "！";
  const msg = `✅ 已${fromUrlHash ? "从同步链接" : ""}成功导入设定${detail}${nextStep}`;
  showBanner(msg, "success");
  showToast("✅ 设定导入成功");
}

function tryImportFromUrlHash() {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#sync=")) return;
  try {
    applyImportedSync(hash, { fromUrlHash: true });
  } catch (err) {
    showBanner(`同步链接导入失败：${err.message}`, "warning");
  } finally {
    try {
      history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch {
      window.location.hash = "";
    }
  }
}

// --- Escape Helpers ---
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}

function toggleVoiceRecording() {
  if (recorder.isRecording || recorder.isStarting) {
    recorder.stop();
  } else {
    const mode = settings.voiceMode || "auto";
    const hasGeminiKey = Boolean((settings.geminiApiKey || "").trim());
    if (mode === "audio" && !hasGeminiKey) {
      showBanner("「🤖 AI 录音直传」模式需要先在右上角「设定与教学」填入 Gemini API Key。", "warning");
      return;
    }
    recorder.start(settings.speechLang || "zh-TW", { mode, hasGeminiKey });
  }
}

// --- Event Listeners ---
els.micBtn.addEventListener("click", toggleVoiceRecording);

if (els.voiceModeSelect) {
  els.voiceModeSelect.addEventListener("change", () => {
    settings = saveSettings({ voiceMode: els.voiceModeSelect.value });
    if (settings.voiceMode === "audio") {
      showToast("已切换为「🤖 AI 录音直传」：点麦克风说话，说完再点一次停止");
    }
  });
}

els.speechLangSelect.addEventListener("change", () => {
  settings = saveSettings({ speechLang: els.speechLangSelect.value });
});

els.autoSaveToggle.addEventListener("change", () => {
  settings = saveSettings({ autoSave: els.autoSaveToggle.checked });
  if (settings.autoSave && !gcal.isSignedIn()) {
    showToast("已开启「自动存入」，连结 Google 行事历后即可全自动写入。");
  }
});

els.calendarSelect.addEventListener("change", () => {
  const sel = calendars.find((c) => c.id === els.calendarSelect.value);
  settings = saveSettings({
    selectedCalendarId: els.calendarSelect.value,
    selectedCalendarName: sel ? sel.summary : "主行事历"
  });
  refreshUpcomingEvents();
});

els.googleAuthBtn.addEventListener("click", () => {
  if (gcal.isSignedIn()) {
    gcal.signOut();
    calendars = [];
    syncGoogleAuthUI();
    renderHistory();
    showToast("已登出 Google 行事历");
  } else {
    handleGoogleSignIn();
  }
});

els.parseBtn.addEventListener("click", () => handleParseTranscript());

els.clearTranscriptBtn.addEventListener("click", () => {
  els.transcriptInput.value = "";
  els.interimPreview.textContent = "";
  hideBanner();
});

els.transcriptInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    handleParseTranscript();
  }
});

els.exampleChips.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const sample = chip.dataset.text || "";
    els.transcriptInput.value = sample;
    handleParseTranscript(sample);
  });
});

els.saveAllBtn.addEventListener("click", () => saveAllStagedToGoogle({ isAuto: false }));
els.topSaveBtn.addEventListener("click", () => saveAllStagedToGoogle({ isAuto: false }));

els.topScrollEditBtn.addEventListener("click", () => {
  els.stagedSection.scrollIntoView({ behavior: "smooth", block: "start" });
});

els.topClearBtn.addEventListener("click", () => {
  stagedEvents = [];
  renderStagedEvents();
});

els.clearStagedBtn.addEventListener("click", () => {
  stagedEvents = [];
  renderStagedEvents();
});

els.closeBannerBtn.addEventListener("click", hideBanner);

// Sidebar tabs
els.tabHistoryBtn.addEventListener("click", () => {
  els.tabHistoryBtn.classList.add("active");
  els.tabUpcomingBtn.classList.remove("active");
  els.historyPanel.classList.remove("hidden");
  els.upcomingPanel.classList.add("hidden");
});

els.tabUpcomingBtn.addEventListener("click", () => {
  els.tabUpcomingBtn.classList.add("active");
  els.tabHistoryBtn.classList.remove("active");
  els.upcomingPanel.classList.remove("hidden");
  els.historyPanel.classList.add("hidden");
  if (gcal.isSignedIn()) {
    refreshUpcomingEvents();
  }
});

els.clearHistoryBtn.addEventListener("click", () => {
  historyItems = clearHistory();
  renderHistory();
  showToast("已清除本地建立记录");
});

els.refreshUpcomingBtn.addEventListener("click", () => {
  if (!gcal.isSignedIn()) {
    handleGoogleSignIn();
  } else {
    refreshUpcomingEvents();
  }
});

// Modal controls
els.openSettingsBtn.addEventListener("click", () => openSettingsModal("config"));
els.closeSettingsBtn.addEventListener("click", closeSettingsModal);
els.cancelSettingsBtn.addEventListener("click", closeSettingsModal);
els.settingsModal.addEventListener("click", (e) => {
  if (e.target === els.settingsModal) closeSettingsModal();
});
els.modalTabConfig.addEventListener("click", () => switchModalTab("config"));
els.modalTabSync.addEventListener("click", () => switchModalTab("sync"));
els.modalTabGuide.addEventListener("click", () => switchModalTab("guide"));

els.mobileDeployUrlInput.addEventListener("input", () => {
  const raw = els.mobileDeployUrlInput.value.trim();
  settings = saveSettings({ mobileDeployUrl: raw });
  refreshMobileSyncUI();
});

els.copySyncUrlBtn.addEventListener("click", async () => {
  const cleanUrl = normalizeDeployUrl(els.mobileDeployUrlInput.value);
  if (!cleanUrl) {
    showToast("请先填入有效的 HTTPS 网址");
    return;
  }
  const syncCode = encodeSettingsSyncCode(getEffectiveSettingsForSync());
  const syncUrl = `${cleanUrl}#sync=${syncCode}`;
  try {
    await navigator.clipboard.writeText(syncUrl);
    showToast("✅ 已复制同步链接，发到手机打开即可自动导入");
  } catch {
    showToast("复制失败，请检查浏览器剪贴板权限");
  }
});

els.copySyncCodeBtn.addEventListener("click", async () => {
  const syncCode = encodeSettingsSyncCode(getEffectiveSettingsForSync());
  try {
    await navigator.clipboard.writeText(syncCode);
    showToast("✅ 已复制纯配置码，在手机「同步到手机」中粘贴导入即可");
  } catch {
    showToast("复制失败，请检查浏览器剪贴板权限");
  }
});

els.importSyncBtn.addEventListener("click", () => {
  try {
    applyImportedSync(els.importSyncInput.value, { fromUrlHash: false });
    els.importSyncInput.value = "";
    closeSettingsModal();
  } catch (err) {
    showToast(`导入失败：${err.message}`);
  }
});

els.testGeminiBtn.addEventListener("click", async () => {
  els.testGeminiBtn.disabled = true;
  els.geminiTestResult.textContent = "测试连线中…";
  const res = await testGeminiApiKey(els.geminiKeyInput.value, els.geminiModelSelect.value);
  els.geminiTestResult.textContent = res.message;
  els.testGeminiBtn.disabled = false;
});

els.refreshModelsBtn.addEventListener("click", async () => {
  const key = els.geminiKeyInput.value.trim();
  if (!key) {
    els.geminiTestResult.textContent = "请先填入 Gemini API Key 再载入可用模型清单。";
    return;
  }
  els.refreshModelsBtn.disabled = true;
  els.geminiTestResult.textContent = "正在查询您帐号可用的 Gemini 模型…";
  try {
    const list = await fetchAvailableGeminiModels(key);
    if (list.length === 0) {
      els.geminiTestResult.textContent = "未查到支援文字生成的 Gemini 模型。";
      return;
    }
    const prev = els.geminiModelSelect.value;
    els.geminiModelSelect.innerHTML = "";
    list.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.displayName !== m.id ? `${m.id} (${m.displayName})` : m.id;
      els.geminiModelSelect.appendChild(opt);
    });
    if (list.some((m) => m.id === prev)) {
      els.geminiModelSelect.value = prev;
    } else if (list.some((m) => m.id === "gemini-3.5-flash-lite")) {
      els.geminiModelSelect.value = "gemini-3.5-flash-lite";
    }
    els.geminiTestResult.textContent = `已载入 ${list.length} 个可用模型，请选择后按「测试连线」。`;
  } catch (err) {
    els.geminiTestResult.textContent = `查询模型清单失败：${err.message || err}`;
  } finally {
    els.refreshModelsBtn.disabled = false;
  }
});

els.settingsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  settings = saveSettings({
    geminiApiKey: els.geminiKeyInput.value.trim(),
    geminiModel: els.geminiModelSelect.value,
    defaultDurationMinutes: Math.max(5, Number(els.defaultDurationInput.value) || 60),
    googleClientId: els.googleClientIdInput.value.trim(),
    defaultReminderMinutes: Math.max(0, Number(els.defaultReminderInput.value) || 0),
    autoSave: els.modalAutoSaveCheck.checked
  });
  syncSettingsUI();
  closeSettingsModal();
  showToast("✅ 设定已储存");
});

els.copyOriginBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.currentOriginText.textContent);
    showToast("已复制网址至剪贴簿");
  } catch {
    showToast("请手动选取复制网址");
  }
});

// Keyboard shortcut: Space to toggle voice recording when not typing
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space") return;
  const tag = document.activeElement?.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select" || !els.settingsModal.hidden) {
    return;
  }
  e.preventDefault();
  toggleVoiceRecording();
});

// --- Init ---
function init() {
  tryImportFromUrlHash();
  syncSettingsUI();
  syncGoogleAuthUI();
  renderHistory();

  if (!VoiceRecorder.isSupported() && !VoiceRecorder.isAudioRecordSupported()) {
    showBanner(
      "提醒：目前浏览器不支援语音输入，请使用最新版 Chrome、Edge 或 Safari（仍可透过下方文字框测试解析）。",
      "warning"
    );
  } else if (!VoiceRecorder.isSupported() && (settings.geminiApiKey || "").trim()) {
    settings = saveSettings({ voiceMode: "audio" });
    if (els.voiceModeSelect) els.voiceModeSelect.value = "audio";
  }

  if (gcal.isSignedIn()) {
    loadGoogleCalendarsAndEvents();
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

init();
