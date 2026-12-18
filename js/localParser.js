/**
 * Zero-API-key natural-language calendar parser (Chinese + English).
 * Used automatically when no Gemini API key is configured, or as a resilient fallback.
 */

const CN_DIGIT_MAP = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

const WEEKDAY_MAP = {
  日: 0,
  天: 0,
  七: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6
};

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function formatLocalDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTime(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function addMinutesToDateTime(dateStr, timeStr, minutes) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  dt.setMinutes(dt.getMinutes() + minutes);
  return {
    date: formatLocalDate(dt),
    time: formatLocalTime(dt)
  };
}

export function parseChineseNumber(str) {
  if (str == null || str === "") return NaN;
  const trimmed = String(str).trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed === "半") return 0.5;
  if (trimmed === "十") return 10;

  let total = 0;
  const tenIdx = trimmed.indexOf("十");
  if (tenIdx !== -1) {
    const left = trimmed.slice(0, tenIdx);
    const right = trimmed.slice(tenIdx + 1);
    const tens = left ? CN_DIGIT_MAP[left] : 1;
    const ones = right ? CN_DIGIT_MAP[right] : 0;
    if (tens === undefined || ones === undefined) return NaN;
    return tens * 10 + ones;
  }

  for (const ch of trimmed) {
    if (CN_DIGIT_MAP[ch] === undefined) return NaN;
    total = total * 10 + CN_DIGIT_MAP[ch];
  }
  return total;
}

function adjustHourByPeriod(hour, period) {
  if (!period) return hour;
  const p = period.toLowerCase();
  if (/(下午|傍晚|晚上|今晚|明晚|pm|p\.m\.)/.test(p)) {
    if (hour >= 1 && hour <= 11) return hour + 12;
  } else if (/(中午)/.test(p)) {
    if (hour >= 1 && hour <= 5) return hour + 12;
  } else if (/(凌晨|半夜)/.test(p)) {
    if (hour === 12) return 0;
  } else if (/(早上|上午|清晨|今早|明早|am|a\.m\.)/.test(p)) {
    if (hour === 12) return 0;
  }
  return hour;
}

function parseSingleSegment(segment, now, defaultDurationMinutes, defaultReminderMinutes) {
  let working = segment.trim();
  const baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), 0, 0);
  let targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let dateExplicit = false;
  let timeExplicit = false;
  let startHour = null;
  let startMinute = 0;
  let endHour = null;
  let endMinute = null;
  let durationMinutes = defaultDurationMinutes;
  let reminderMinutes = defaultReminderMinutes;
  let location = "";
  let recurrence = "NONE";
  let recurrenceUntil = "";
  const attendees = [];

  // 0. Attendees emails extraction
  const emailMatches = working.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
  if (emailMatches) {
    emailMatches.forEach((em) => {
      if (!attendees.includes(em)) attendees.push(em);
      working = working.replace(em, " ");
    });
    working = working.replace(/(?:邀请|邀請|寄给|寄給|通知)\s*(?:和|、|,|，|\s)*/g, " ");
  }

  // 0.5 Recurrence extraction: 每天 / 每周一到周五 / 工作日 / 每周 / 每月 / 每年
  if (/(?:每个?工作日|每[周週]一[到至-]五|平日每[天日]|weekdays)/i.test(working)) {
    recurrence = "WEEKDAYS";
    working = working.replace(/(?:每个?工作日|每[周週]一[到至-]五|平日每[天日]|weekdays)/gi, " ");
  } else if (/(?:每[天日]|daily|every\s+day)/i.test(working)) {
    recurrence = "DAILY";
    working = working.replace(/(?:每[天日]|daily|every\s+day)/gi, " ");
  } else if (/(?:每(?:[周週]|星期|礼拜|禮拜)\s*[一二三四五六日天七]?|weekly|every\s+week)/i.test(working)) {
    recurrence = "WEEKLY";
    // Keep weekday word if present so date still resolves to that weekday!
    working = working.replace(/每(?=(?:[周週]|星期|礼拜|禮拜)\s*[一二三四五六日天七])/g, "");
    working = working.replace(/(?:每(?:[周週]|星期|礼拜|禮拜)|weekly|every\s+week)/gi, " ");
  } else if (/(?:每个?月|monthly|every\s+month)/i.test(working)) {
    recurrence = "MONTHLY";
    working = working.replace(/(?:每个?月|monthly|every\s+month)/gi, " ");
  } else if (/(?:每年|yearly|every\s+year)/i.test(working)) {
    recurrence = "YEARLY";
    working = working.replace(/(?:每年|yearly|every\s+year)/gi, " ");
  }

  // 1. Reminder extraction: 提前15分钟提醒 / 前半小时提醒
  const reminderMatch = working.match(
    /(?:提前|前)\s*([零〇一二两兩三四五六七八九十半\d.]+)\s*(分钟|分鐘|小时|小時|个小时|個小時|天)\s*提醒?/
  );
  if (reminderMatch) {
    const val = parseChineseNumber(reminderMatch[1]);
    const unit = reminderMatch[2];
    if (!Number.isNaN(val)) {
      if (unit.includes("小时") || unit.includes("小時")) {
        reminderMinutes = Math.round(val * 60);
      } else if (unit === "天") {
        reminderMinutes = Math.round(val * 1440);
      } else {
        reminderMinutes = Math.round(val);
      }
    }
    working = working.replace(reminderMatch[0], " ");
  }

  // 2. Relative offset: 30分钟后 / 两小时后 / 半小时后
  const offsetMatch = working.match(
    /([零〇一二两兩三四五六七八九十半\d.]+)\s*(分钟|分鐘|小时|小時|个小时|個小時)\s*(?:后|後|以后|以後)/
  );
  if (offsetMatch) {
    const val = parseChineseNumber(offsetMatch[1]);
    if (!Number.isNaN(val)) {
      const addMins = offsetMatch[2].includes("小时") || offsetMatch[2].includes("小時")
        ? Math.round(val * 60)
        : Math.round(val);
      const dt = new Date(baseDate.getTime() + addMins * 60000);
      targetDate = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
      startHour = dt.getHours();
      startMinute = dt.getMinutes();
      dateExplicit = true;
      timeExplicit = true;
      working = working.replace(offsetMatch[0], " ");
    }
  }

  // 3. Explicit calendar date: 2026年12月25日 / 12月25号 / 2026-12-25 / 12/25
  if (!dateExplicit) {
    const ymdMatch = working.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号號]?/);
    const mdMatch = working.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号號]?/);
    const slashMatch = working.match(/\b(\d{1,2})\/(\d{1,2})\b/);

    if (ymdMatch) {
      targetDate = new Date(Number(ymdMatch[1]), Number(ymdMatch[2]) - 1, Number(ymdMatch[3]));
      dateExplicit = true;
      working = working.replace(ymdMatch[0], " ");
    } else if (mdMatch) {
      const m = Number(mdMatch[1]);
      const d = Number(mdMatch[2]);
      let y = now.getFullYear();
      const candidate = new Date(y, m - 1, d);
      if (candidate < new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)) {
        y += 1;
      }
      targetDate = new Date(y, m - 1, d);
      dateExplicit = true;
      working = working.replace(mdMatch[0], " ");
    } else if (slashMatch) {
      const m = Number(slashMatch[1]);
      const d = Number(slashMatch[2]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        let y = now.getFullYear();
        const candidate = new Date(y, m - 1, d);
        if (candidate < new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)) {
          y += 1;
        }
        targetDate = new Date(y, m - 1, d);
        dateExplicit = true;
        working = working.replace(slashMatch[0], " ");
      }
    }
  }

  // 4. Relative day words: 大后天 / 后天 / 明天 / 今天 / 今晚 / 明晚 / 明早
  if (!dateExplicit) {
    const relDayMatch = working.match(/(大后天|大後天|后天|後天|明天|明日|明早|明晚|今天|今日|今早|今晚|tomorrow|today)/i);
    if (relDayMatch) {
      const tok = relDayMatch[1].toLowerCase();
      let delta = 0;
      if (tok.includes("大后") || tok.includes("大後")) delta = 3;
      else if (tok.includes("后") || tok.includes("後")) delta = 2;
      else if (tok.includes("明") || tok === "tomorrow") delta = 1;
      targetDate.setDate(targetDate.getDate() + delta);
      dateExplicit = true;

      if (tok === "今晚" || tok === "明晚") {
        // preserve period clue
        working = working.replace(relDayMatch[0], " 晚上 ");
      } else if (tok === "今早" || tok === "明早") {
        working = working.replace(relDayMatch[0], " 早上 ");
      } else {
        working = working.replace(relDayMatch[0], " ");
      }
    }
  }

  // 5. Weekday expressions: 这周五 / 下周三 / 下下周一 / 星期五 / 礼拜天
  if (!dateExplicit) {
    const wdMatch = working.match(/(下下|下|这|這|本)?\s*(?:周|週|星期|礼拜|禮拜)\s*([一二三四五六日天七])/);
    if (wdMatch) {
      const prefix = wdMatch[1] || "";
      const desiredDow = WEEKDAY_MAP[wdMatch[2]];
      const currentDow = now.getDay();
      // Convert Sunday=0 to 7 for Monday-start week calculations
      const curMon = currentDow === 0 ? 7 : currentDow;
      const targetMon = desiredDow === 0 ? 7 : desiredDow;
      let diff = targetMon - curMon;

      if (prefix === "下") {
        diff += 7;
      } else if (prefix === "下下") {
        diff += 14;
      } else if (prefix === "" && diff < 0) {
        diff += 7;
      }
      targetDate.setDate(targetDate.getDate() + diff);
      dateExplicit = true;
      working = working.replace(wdMatch[0], " ");
    }
  }

  // 6. Time range: 下午3点到5点 / 14:00-16:30 / 三点半至五点
  if (!timeExplicit) {
    const rangeColon = working.match(
      /(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2})[:：](\d{2})\s*(?:到|至|-|~|—)\s*(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2})[:：](\d{2})/
    );
    const rangeCn = working.match(
      /(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*([零〇一二两兩三四五六七八九十\d]{1,3})\s*[点點時时]\s*(半|一刻|三刻|\d{1,2}\s*分?|[零〇一二三四五六七八九十]{1,3}\s*分|[零〇][一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)?\s*(?:到|至|-|~)\s*(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*([零〇一二两兩三四五六七八九十\d]{1,3})\s*[点點時时]\s*(半|一刻|三刻|\d{1,2}\s*分?|[零〇一二三四五六七八九十]{1,3}\s*分|[零〇][一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)?/
    );

    if (rangeColon) {
      startHour = adjustHourByPeriod(Number(rangeColon[2]), rangeColon[1]);
      startMinute = Number(rangeColon[3]);
      endHour = adjustHourByPeriod(Number(rangeColon[5]), rangeColon[4] || rangeColon[1]);
      endMinute = Number(rangeColon[6]);
      timeExplicit = true;
      working = working.replace(rangeColon[0], " ");
    } else if (rangeCn) {
      const sh = parseChineseNumber(rangeCn[2]);
      const eh = parseChineseNumber(rangeCn[5]);
      if (!Number.isNaN(sh) && !Number.isNaN(eh)) {
        startHour = adjustHourByPeriod(sh, rangeCn[1]);
        startMinute = parseMinuteToken(rangeCn[3]);
        endHour = adjustHourByPeriod(eh, rangeCn[4] || rangeCn[1]);
        endMinute = parseMinuteToken(rangeCn[6]);
        timeExplicit = true;
        working = working.replace(rangeCn[0], " ");
      }
    }
  }

  // 7. Single time: 下午3点半 / 14:30 / 3:30pm / 晚上八点十五分
  if (!timeExplicit) {
    const colonTime = working.match(
      /(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2})[:：](\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/i
    );
    const cnTime = working.match(
      /(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*([零〇一二两兩三四五六七八九十\d]{1,3})\s*[点點時时]\s*(半|一刻|三刻|\d{1,2}\s*分?|[零〇一二三四五六七八九十]{1,3}\s*分|[零〇][一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)?/
    );
    const enTime = working.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);

    if (colonTime) {
      startHour = adjustHourByPeriod(Number(colonTime[2]), colonTime[1] || colonTime[4]);
      startMinute = Number(colonTime[3]);
      timeExplicit = true;
      working = working.replace(colonTime[0], " ");
    } else if (cnTime) {
      const h = parseChineseNumber(cnTime[2]);
      if (!Number.isNaN(h) && h <= 24) {
        startHour = adjustHourByPeriod(h, cnTime[1]);
        startMinute = parseMinuteToken(cnTime[3]);
        timeExplicit = true;
        working = working.replace(cnTime[0], " ");
      }
    } else if (enTime) {
      startHour = adjustHourByPeriod(Number(enTime[1]), enTime[3]);
      startMinute = enTime[2] ? Number(enTime[2]) : 0;
      timeExplicit = true;
      working = working.replace(enTime[0], " ");
    } else {
      // Period without explicit clock hour
      const periodOnly = working.match(/(早上|上午|中午|下午|傍晚|晚上)/);
      if (periodOnly) {
        const defaultHourMap = {
          早上: 9,
          上午: 10,
          中午: 12,
          下午: 14,
          傍晚: 17,
          晚上: 19
        };
        startHour = defaultHourMap[periodOnly[1]];
        startMinute = 0;
        timeExplicit = true;
        working = working.replace(periodOnly[0], " ");
      }
    }
  }

  // 8. Duration: 两小时 / 1.5小时 / 半小时 / 45分钟
  const durMatch = working.match(
    /(?:大约|大概|约|約|共|持续|持續|历时|歷時|时长|時長)?\s*([零〇一二两兩三四五六七八九十半\d.]+)\s*(个?小时|個?小時|分钟|分鐘)/
  );
  if (durMatch) {
    const val = parseChineseNumber(durMatch[1]);
    if (!Number.isNaN(val) && val > 0) {
      durationMinutes = durMatch[2].includes("小时") || durMatch[2].includes("小時")
        ? Math.round(val * 60)
        : Math.round(val);
      working = working.replace(durMatch[0], " ");
    }
  }

  // 9. Location: 地点在鼎泰丰 / 地点：台北101 / 在星巴克 / @会议室A
  const locMatch = working.match(
    /(?:地点|地點|位置)\s*(?:[:：]|在|是)\s*([^，,。；;\s]+)|(?:在|@)\s*([\u4e00-\u9fa5A-Za-z0-9_-]{2,18}?)(?=(?:和|跟|与|與|开|開|吃|见|見|做|讨论|討論|上课|上課|参加|參加|聚餐|会议|會議|约|約|，|,|。|；|;|\s|$))/
  );
  if (locMatch) {
    location = (locMatch[1] || locMatch[2] || "").trim();
    if (locMatch[1]) {
      working = working.replace(locMatch[0], " ");
    } else if (locMatch[2]) {
      working = working.replace(locMatch[0], " ");
    }
  }

  // Clean up title
  let title = working
    .replace(/^(?:帮我|幫我|请|請|记一下|記一下|安排|新增|添加|建立|预约|預約|提醒我|记得|記得|要去|去|有)\s*/g, "")
    .replace(/(?:的?日程|的?行程|的?活动|的?活動|加入行事历|加入行事曆|存入行事历|存入行事曆)$/g, "")
    .replace(/^[，,。；;、\s]+|[，,。；;、\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!title) {
    title = segment.trim().slice(0, 32) || "新日程";
  }

  const allDay = dateExplicit && !timeExplicit;
  const dateStr = formatLocalDate(targetDate);

  let startTime = "09:00";
  let endTime = "10:00";
  let endDate = dateStr;

  if (!allDay) {
    if (startHour === null) {
      // Next rounded half hour
      const next = new Date(now.getTime());
      next.setMinutes(next.getMinutes() < 30 ? 30 : 60, 0, 0);
      startHour = next.getHours();
      startMinute = next.getMinutes();
    }
    startTime = `${pad2(startHour % 24)}:${pad2(startMinute % 60)}`;
    if (endHour !== null && endMinute !== null) {
      endTime = `${pad2(endHour % 24)}:${pad2(endMinute % 60)}`;
      if (endHour * 60 + endMinute <= startHour * 60 + startMinute) {
        const nextDay = new Date(targetDate.getTime());
        nextDay.setDate(nextDay.getDate() + 1);
        endDate = formatLocalDate(nextDay);
      }
    } else {
      const endObj = addMinutesToDateTime(dateStr, startTime, durationMinutes);
      endDate = endObj.date;
      endTime = endObj.time;
    }
  }

  return {
    title,
    date: dateStr,
    endDate,
    startTime,
    endTime,
    allDay,
    location,
    description: `语音原文：${segment.trim()}`,
    reminderMinutes,
    recurrence,
    recurrenceUntil,
    attendees,
    engine: "local"
  };
}

function parseMinuteToken(tok) {
  if (!tok) return 0;
  const t = tok.replace(/分$/, "").trim();
  if (t === "半") return 30;
  if (t === "一刻") return 15;
  if (t === "三刻") return 45;
  const num = parseChineseNumber(t);
  return Number.isNaN(num) ? 0 : Math.min(59, Math.max(0, num));
}

function splitCandidateSegments(text) {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/[；;。\n]+|(?:\s*(?:还有|還有|另外|然后|然後)\s*)|[，,](?=\s*(?:今天|明天|后天|後天|大后天|这周|這週|下周|下週|星期|礼拜|禮拜|\d{1,2}月|\d{1,2}[:：]\d{2}|早上|上午|中午|下午|傍晚|晚上))/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  return rawParts.length > 0 ? rawParts : [cleaned];
}

export function parseWithLocalRules(transcript, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const defaultDurationMinutes = options.defaultDurationMinutes || 60;
  const defaultReminderMinutes =
    options.defaultReminderMinutes != null ? options.defaultReminderMinutes : 15;

  const segments = splitCandidateSegments(transcript);
  let carryDate = null;

  return segments.map((seg) => {
    const parsed = parseSingleSegment(
      seg,
      now,
      defaultDurationMinutes,
      defaultReminderMinutes
    );

    // If second event omitted the day (e.g. "明天上午十点牙医，下午两点开会"), inherit date from first segment
    const hasOwnDateWord = /(今天|今日|明天|明日|后天|後天|大后天|周|週|星期|礼拜|禮拜|\d+月|\d{4}-|\d+\/\d+|today|tomorrow)/i.test(seg);
    if (!hasOwnDateWord && carryDate) {
      parsed.date = carryDate;
      if (!parsed.allDay) {
        const diffMins = computeDurationMinutes(parsed.startTime, parsed.endTime);
        const endObj = addMinutesToDateTime(parsed.date, parsed.startTime, diffMins);
        parsed.endDate = endObj.date;
        parsed.endTime = endObj.time;
      } else {
        parsed.endDate = carryDate;
      }
    } else {
      carryDate = parsed.date;
    }

    return parsed;
  });
}

function computeDurationMinutes(startTime, endTime) {
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  let diff = eh * 60 + em - (sh * 60 + sm);
  if (diff <= 0) diff += 1440;
  return diff;
}
