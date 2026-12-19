import { pad2 } from "./localParser.js";

const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly"
].join(" ");

const TOKEN_STORAGE_KEY = "voicecal_google_token_v1";
const CONSENTED_CLIENT_KEY = "voicecal_google_consented_client_v1";

export function buildRRule(recurrence, recurrenceUntil = "") {
  if (!recurrence || recurrence === "NONE") return null;
  let rule = "";
  switch (recurrence) {
    case "DAILY":
      rule = "RRULE:FREQ=DAILY";
      break;
    case "WEEKLY":
      rule = "RRULE:FREQ=WEEKLY";
      break;
    case "WEEKDAYS":
      rule = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
      break;
    case "MONTHLY":
      rule = "RRULE:FREQ=MONTHLY";
      break;
    case "YEARLY":
      rule = "RRULE:FREQ=YEARLY";
      break;
    default:
      return null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(recurrenceUntil || "")) {
    const compact = recurrenceUntil.replace(/-/g, "");
    rule += `;UNTIL=${compact}T235959Z`;
  }
  return rule;
}

export function normalizeAttendees(attendees) {
  if (!attendees) return [];
  const raw = Array.isArray(attendees)
    ? attendees
    : String(attendees).split(/[,\s;，；]+/);
  return [...new Set(raw.map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))];
}

export function getLocalTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Taipei";
  } catch {
    return "Asia/Taipei";
  }
}

export function addOneDay(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + 1);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function toLocalRfc3339(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  const offsetMin = -dt.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const offH = pad2(Math.floor(absMin / 60));
  const offM = pad2(absMin % 60);
  return `${dateStr}T${pad2(hh)}:${pad2(mm)}:00${sign}${offH}:${offM}`;
}

function loadGisScript() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("无法载入 Google 登入模组")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("无法载入 Google 登入模组，请检查网路连线。"));
    document.head.appendChild(script);
  });
}

export class GoogleCalendarClient {
  constructor() {
    this.accessToken = null;
    this.expiresAt = 0;
    this.clientId = "";
    this._restoreToken();
  }

  _restoreToken() {
    try {
      const raw =
        localStorage.getItem(TOKEN_STORAGE_KEY) || sessionStorage.getItem(TOKEN_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed.accessToken && parsed.expiresAt > Date.now() + 30000) {
        this.accessToken = parsed.accessToken;
        this.expiresAt = parsed.expiresAt;
        this.clientId = parsed.clientId || "";
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    } catch {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }

  _persistToken(token, expiresInSec, clientId) {
    this.accessToken = token;
    this.expiresAt = Date.now() + Math.max(60, Number(expiresInSec || 3600) - 60) * 1000;
    this.clientId = clientId;
    const serialized = JSON.stringify({
      accessToken: this.accessToken,
      expiresAt: this.expiresAt,
      clientId: this.clientId
    });
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, serialized);
      localStorage.setItem(CONSENTED_CLIENT_KEY, clientId);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, serialized);
    }
  }

  _hasConsentedBefore(clientId) {
    try {
      return localStorage.getItem(CONSENTED_CLIENT_KEY) === clientId;
    } catch {
      return false;
    }
  }

  isSignedIn() {
    return Boolean(this.accessToken && this.expiresAt > Date.now() + 15000);
  }

  signIn(clientId, { forceAccountSelect = false } = {}) {
    const trimmed = (clientId || "").trim();
    if (!trimmed) {
      return Promise.reject(new Error("请先在「设定」中填入 Google OAuth Client ID。"));
    }

    // Only request full "consent" on the very first authorization for this Client ID.
    // On subsequent renewals, use prompt="" so Google skips the "unverified app" & consent screen!
    const hasConsented = this._hasConsentedBefore(trimmed);
    const promptMode = forceAccountSelect ? "select_account" : hasConsented ? "" : "consent";

    const startOAuth = () =>
      new Promise((resolve, reject) => {
        if (!window.google?.accounts?.oauth2) {
          reject(new Error("Google 登入模组尚未载入完成，请稍候 2 秒再点一次，或检查网路连线。"));
          return;
        }
        try {
          const tokenClient = window.google.accounts.oauth2.initTokenClient({
            client_id: trimmed,
            scope: OAUTH_SCOPES,
            callback: (resp) => {
              if (resp.error) {
                reject(new Error(`Google 授权失败：${resp.error_description || resp.error}`));
                return;
              }
              this._persistToken(resp.access_token, resp.expires_in, trimmed);
              resolve({ accessToken: this.accessToken, expiresAt: this.expiresAt });
            },
            error_callback: (err) => {
              const reason = err?.type || "unknown";
              const hint =
                reason === "popup_failed_to_open"
                  ? "浏览器封锁了弹出视窗，请点网址列右侧允许弹出视窗后再试。"
                  : reason === "popup_closed"
                    ? "您关闭了 Google 登入视窗。"
                    : `Google 登入发生错误（${reason}）。`;
              reject(new Error(hint));
            }
          });
          tokenClient.requestAccessToken({ prompt: promptMode });
        } catch (err) {
          reject(err);
        }
      });

    // If GIS is already preloaded (normal case), invoke synchronously to preserve browser popup gesture!
    if (window.google?.accounts?.oauth2) {
      return startOAuth();
    }
    return loadGisScript().then(startOAuth);
  }

  signOut({ revoke = false } = {}) {
    const token = this.accessToken;
    this.accessToken = null;
    this.expiresAt = 0;
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    if (revoke) {
      localStorage.removeItem(CONSENTED_CLIENT_KEY);
    }
    if (revoke && token && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(token, () => {});
      } catch {
        // ignore revoke failures
      }
    }
  }

  async _fetchApi(path, options = {}) {
    if (!this.isSignedIn()) {
      throw new Error("尚未连结 Google 行事历或授权已过期，请重新登入。");
    }
    const resp = await fetch(`${CALENDAR_API_BASE}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    });

    if (resp.status === 401) {
      this.signOut();
      throw new Error("Google 授权已过期，请重新点选「连结 Google 行事历」。");
    }

    if (resp.status === 204) {
      return null;
    }

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `Google Calendar API 错误（HTTP ${resp.status}）`);
    }
    return data;
  }

  async listCalendars() {
    const data = await this._fetchApi("/users/me/calendarList?minAccessRole=writer");
    const items = Array.isArray(data?.items) ? data.items : [];
    return items.map((c) => ({
      id: c.id,
      summary: c.summaryOverride || c.summary || c.id,
      primary: Boolean(c.primary),
      backgroundColor: c.backgroundColor || "#4f46e5"
    }));
  }

  async listUpcomingEvents(calendarId = "primary", maxResults = 8) {
    const nowIso = new Date().toISOString();
    const params = new URLSearchParams({
      timeMin: nowIso,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(maxResults)
    });
    const data = await this._fetchApi(
      `/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`
    );
    return Array.isArray(data?.items) ? data.items : [];
  }

  async createEvent(calendarId = "primary", eventObj) {
    const tz = getLocalTimeZone();
    const body = {
      summary: eventObj.title || "新日程",
      location: eventObj.location || undefined,
      description: eventObj.description || undefined
    };

    if (eventObj.allDay) {
      const endExclusive = addOneDay(eventObj.endDate || eventObj.date);
      body.start = { date: eventObj.date };
      body.end = { date: endExclusive };
    } else {
      body.start = {
        dateTime: toLocalRfc3339(eventObj.date, eventObj.startTime),
        timeZone: tz
      };
      body.end = {
        dateTime: toLocalRfc3339(eventObj.endDate || eventObj.date, eventObj.endTime),
        timeZone: tz
      };
    }

    if (Number.isFinite(Number(eventObj.reminderMinutes)) && Number(eventObj.reminderMinutes) >= 0) {
      body.reminders = {
        useDefault: false,
        overrides: [{ method: "popup", minutes: Number(eventObj.reminderMinutes) }]
      };
    }

    const rrule = buildRRule(eventObj.recurrence, eventObj.recurrenceUntil);
    if (rrule) {
      body.recurrence = [rrule];
    }

    const attendees = normalizeAttendees(eventObj.attendees);
    if (attendees.length > 0) {
      body.attendees = attendees.map((email) => ({ email }));
    }

    const query = attendees.length > 0 ? "?sendUpdates=all" : "";
    return this._fetchApi(`/calendars/${encodeURIComponent(calendarId)}/events${query}`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  }

  async deleteEvent(calendarId = "primary", eventId) {
    if (!eventId) return;
    await this._fetchApi(
      `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: "DELETE" }
    );
  }
}

/**
 * Zero-OAuth fallback: builds a prefilled Google Calendar "Create Event" link.
 */
export function buildGoogleQuickAddUrl(eventObj) {
  const tz = getLocalTimeZone();
  const compactDate = (d) => d.replace(/-/g, "");
  const compactTime = (t) => t.replace(/:/g, "") + "00";

  let datesParam = "";
  if (eventObj.allDay) {
    const endEx = addOneDay(eventObj.endDate || eventObj.date);
    datesParam = `${compactDate(eventObj.date)}/${compactDate(endEx)}`;
  } else {
    const startPart = `${compactDate(eventObj.date)}T${compactTime(eventObj.startTime)}`;
    const endPart = `${compactDate(eventObj.endDate || eventObj.date)}T${compactTime(eventObj.endTime)}`;
    datesParam = `${startPart}/${endPart}`;
  }

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: eventObj.title || "新日程",
    dates: datesParam,
    ctz: tz
  });
  if (eventObj.location) params.set("location", eventObj.location);
  if (eventObj.description) params.set("details", eventObj.description);
  const rrule = buildRRule(eventObj.recurrence, eventObj.recurrenceUntil);
  if (rrule) params.set("recur", rrule);
  const attendees = normalizeAttendees(eventObj.attendees);
  if (attendees.length > 0) params.set("add", attendees.join(","));

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
