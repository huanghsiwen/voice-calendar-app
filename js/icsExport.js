import { addOneDay, buildRRule, getLocalTimeZone, normalizeAttendees } from "./googleCalendar.js";
import { pad2 } from "./localParser.js";

function escapeIcsText(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function formatUtcStamp(date = new Date()) {
  return (
    date.getUTCFullYear() +
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) +
    "T" +
    pad2(date.getUTCHours()) +
    pad2(date.getUTCMinutes()) +
    pad2(date.getUTCSeconds()) +
    "Z"
  );
}

export function buildIcsContent(eventObj) {
  const tz = getLocalTimeZone();
  const uid = `voicecal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@voicecal.local`;
  const dtstamp = formatUtcStamp(new Date());
  const compactDate = (d) => d.replace(/-/g, "");
  const compactTime = (t) => t.replace(/:/g, "") + "00";

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//VoiceCal//Voice Calendar PWA//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `SUMMARY:${escapeIcsText(eventObj.title || "新日程")}`
  ];

  if (eventObj.allDay) {
    const endEx = addOneDay(eventObj.endDate || eventObj.date);
    lines.push(`DTSTART;VALUE=DATE:${compactDate(eventObj.date)}`);
    lines.push(`DTEND;VALUE=DATE:${compactDate(endEx)}`);
  } else {
    lines.push(
      `DTSTART;TZID=${tz}:${compactDate(eventObj.date)}T${compactTime(eventObj.startTime)}`
    );
    lines.push(
      `DTEND;TZID=${tz}:${compactDate(eventObj.endDate || eventObj.date)}T${compactTime(eventObj.endTime)}`
    );
  }

  if (eventObj.location) {
    lines.push(`LOCATION:${escapeIcsText(eventObj.location)}`);
  }
  if (eventObj.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(eventObj.description)}`);
  }

  const rrule = buildRRule(eventObj.recurrence, eventObj.recurrenceUntil);
  if (rrule) {
    lines.push(rrule);
  }

  const attendees = normalizeAttendees(eventObj.attendees);
  attendees.forEach((email) => {
    lines.push(`ATTENDEE;RSVP=TRUE:mailto:${email}`);
  });

  if (Number.isFinite(Number(eventObj.reminderMinutes)) && Number(eventObj.reminderMinutes) > 0) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(eventObj.title || "日程提醒")}`,
      `TRIGGER:-PT${Math.round(Number(eventObj.reminderMinutes))}M`,
      "END:VALARM"
    );
  }

  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

export function downloadIcsFile(eventObj) {
  const content = buildIcsContent(eventObj);
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const safeName = (eventObj.title || "event")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .slice(0, 40);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${eventObj.date || "calendar"}-${safeName}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
