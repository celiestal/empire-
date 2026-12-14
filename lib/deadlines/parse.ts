import { DateTime } from "luxon";

/** Timezone words seen in solicitations, mapped to IANA zones. */
const ZONE_WORDS: Array<[RegExp, string, "standard" | "daylight" | "either"]> = [
  [/^(EST)$/i, "America/New_York", "standard"],
  [/^(EDT)$/i, "America/New_York", "daylight"],
  [/^(ET|EASTERN( TIME)?|EASTERN (STANDARD|DAYLIGHT) TIME)$/i, "America/New_York", "either"],
  [/^(CST)$/i, "America/Chicago", "standard"],
  [/^(CDT)$/i, "America/Chicago", "daylight"],
  [/^(CT|CENTRAL( TIME)?|CENTRAL (STANDARD|DAYLIGHT) TIME)$/i, "America/Chicago", "either"],
  [/^(MST)$/i, "America/Denver", "standard"],
  [/^(MDT)$/i, "America/Denver", "daylight"],
  [/^(MT|MOUNTAIN( TIME)?|MOUNTAIN (STANDARD|DAYLIGHT) TIME)$/i, "America/Denver", "either"],
  [/^(ARIZONA|MST ?\(ARIZONA\))$/i, "America/Phoenix", "either"],
  [/^(PST)$/i, "America/Los_Angeles", "standard"],
  [/^(PDT)$/i, "America/Los_Angeles", "daylight"],
  [/^(PT|PACIFIC( TIME)?|PACIFIC (STANDARD|DAYLIGHT) TIME)$/i, "America/Los_Angeles", "either"],
  [/^(AKST|AKDT|AKT|ALASKA( TIME)?)$/i, "America/Anchorage", "either"],
  [/^(HST|HAST|HAWAII( TIME)?|HAWAII-ALEUTIAN( TIME)?)$/i, "Pacific/Honolulu", "either"],
  [/^(CHST|CHAMORRO( STANDARD)?( TIME)?|GUAM( TIME)?)$/i, "Pacific/Guam", "either"],
  [/^(AST|ATLANTIC( TIME)?|PUERTO RICO)$/i, "America/Puerto_Rico", "either"],
  [/^(UTC|GMT|Z|ZULU)$/i, "UTC", "either"],
];

/** Main timezone per state, for "local time" deadlines. Split-zone states use the majority zone and are flagged. */
const STATE_ZONES: Record<string, string> = {
  AL: "America/Chicago", AK: "America/Anchorage", AZ: "America/Phoenix", AR: "America/Chicago", CA: "America/Los_Angeles",
  CO: "America/Denver", CT: "America/New_York", DE: "America/New_York", DC: "America/New_York", FL: "America/New_York",
  GA: "America/New_York", HI: "Pacific/Honolulu", ID: "America/Boise", IL: "America/Chicago", IN: "America/Indiana/Indianapolis",
  IA: "America/Chicago", KS: "America/Chicago", KY: "America/New_York", LA: "America/Chicago", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/Detroit", MN: "America/Chicago", MS: "America/Chicago",
  MO: "America/Chicago", MT: "America/Denver", NE: "America/Chicago", NV: "America/Los_Angeles", NH: "America/New_York",
  NJ: "America/New_York", NM: "America/Denver", NY: "America/New_York", NC: "America/New_York", ND: "America/Chicago",
  OH: "America/New_York", OK: "America/Chicago", OR: "America/Los_Angeles", PA: "America/New_York", RI: "America/New_York",
  SC: "America/New_York", SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago", UT: "America/Denver",
  VT: "America/New_York", VA: "America/New_York", WA: "America/Los_Angeles", WV: "America/New_York", WI: "America/Chicago",
  WY: "America/Denver", PR: "America/Puerto_Rico", GU: "Pacific/Guam", VI: "America/St_Thomas",
};
const SPLIT_ZONE_STATES = new Set(["FL", "ID", "IN", "KS", "KY", "MI", "NE", "ND", "OR", "SD", "TN", "TX", "AK"]);

export interface DeadlineInput {
  /** YYYY-MM-DD as written in the document. */
  date: string | null;
  /** HH:mm (24h) as written, or null when no time was given. */
  time: string | null;
  /** The timezone words exactly as written (e.g. "EST", "Central Time", "local time"), or null. */
  timezoneText: string | null;
  /** State of the place of performance, used only for "local time". */
  stateCode?: string | null;
}

export interface ResolvedDeadline {
  /** The instant used for alerts. When anything is uncertain this is the earliest plausible instant. */
  utc: string | null;
  zone: string | null;
  problems: string[];
}

export function zoneFromText(text: string): { zone: string; kind: "standard" | "daylight" | "either" } | null {
  const t = text.trim().replace(/[().]/g, "").replace(/\s+/g, " ");
  for (const [re, zone, kind] of ZONE_WORDS) if (re.test(t)) return { zone, kind };
  return null;
}

export function resolveDeadline(input: DeadlineInput): ResolvedDeadline {
  const problems: string[] = [];
  if (!input.date || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    return { utc: null, zone: null, problems: ["No readable date. Needs human review."] };
  }
  let time = input.time;
  if (!time || !/^\d{2}:\d{2}$/.test(time)) {
    problems.push("No time of day given. Alerts assume the start of that day; confirm the exact time with the contracting officer.");
    time = "00:00";
  }

  let zone: string | null = null;
  let kind: "standard" | "daylight" | "either" = "either";
  const tzText = input.timezoneText?.trim() ?? "";
  if (/local/i.test(tzText)) {
    const st = input.stateCode?.toUpperCase() ?? "";
    zone = STATE_ZONES[st] ?? null;
    if (!zone) problems.push(`Deadline says "${tzText}" but the location's timezone is unknown.`);
    else if (SPLIT_ZONE_STATES.has(st)) problems.push(`"${tzText}" in ${st}, a state with more than one timezone. Confirm which zone applies.`);
  } else if (tzText) {
    const z = zoneFromText(tzText);
    if (z) {
      zone = z.zone;
      kind = z.kind;
    } else {
      problems.push(`Unrecognized timezone "${tzText}".`);
    }
  } else {
    problems.push("No timezone stated.");
  }

  if (!zone) {
    // Earliest plausible instant among the continental US zones is Eastern.
    problems.push("Alerts assume Eastern time, the earliest continental US zone.");
    zone = "America/New_York";
  }

  const local = DateTime.fromISO(`${input.date}T${time}`, { zone });
  if (!local.isValid) return { utc: null, zone, problems: [...problems, "Date or time could not be read."] };

  let instant: DateTime = local;
  if (kind !== "either") {
    // "EST" means UTC-5 strictly. If the date falls in daylight time (or vice versa), the
    // writer probably meant local clock time. Use whichever reading comes first and flag it.
    const inDst = local.isInDST;
    if ((kind === "standard" && inDst) || (kind === "daylight" && !inDst)) {
      const fixedOffset = kind === "standard" ? local.offset - 60 : local.offset + 60;
      const strict = DateTime.fromISO(`${input.date}T${time}`, { zone: `UTC${fmtOffset(fixedOffset)}` });
      instant = strict.toMillis() < local.toMillis() ? strict : local;
      problems.push(
        `Says "${tzText}" but ${input.date} is in ${inDst ? "daylight" : "standard"} time there. Alerts use the earlier reading; confirm with the contracting officer.`,
      );
    }
  }
  return { utc: instant.toUTC().toISO(), zone, problems };
}

function fmtOffset(mins: number): string {
  const sign = mins >= 0 ? "+" : "-";
  const a = Math.abs(mins);
  return `${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
}

/** Shows an instant in the solicitation's own timezone, e.g. "Wed Dec 23, 2026 2:00 PM EST". */
export function formatInZone(utc: string | Date | null, zone: string | null): string {
  if (!utc) return "unknown";
  const dt = (typeof utc === "string" ? DateTime.fromISO(utc) : DateTime.fromJSDate(utc)).setZone(zone ?? "America/New_York");
  return dt.toFormat("ccc LLL d, yyyy h:mm a ZZZZ");
}

/**
 * Compares the SAM.gov deadline with the one in the documents. They should agree;
 * when they don't, both are kept and the earlier one drives alerts.
 */
export function reconcile(samUtc: string | null, docUtc: string | null, zone: string | null = null): { utc: string | null; conflict: string | null } {
  if (!samUtc) return { utc: docUtc, conflict: null };
  if (!docUtc) return { utc: samUtc, conflict: null };
  const a = Date.parse(samUtc);
  const b = Date.parse(docUtc);
  if (Math.abs(a - b) < 60_000) return { utc: samUtc, conflict: null };
  return {
    utc: new Date(Math.min(a, b)).toISOString(),
    conflict: `SAM.gov says ${formatInZone(samUtc, zone)} but the documents say ${formatInZone(docUtc, zone)}. Alerts use the earlier one; check the latest amendment.`,
  };
}
