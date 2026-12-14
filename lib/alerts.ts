import { q } from "@/lib/db";
import { logActivity } from "@/lib/log";
import { dueAlerts } from "@/lib/deadlines/schedule";

export interface FiredAlert {
  opportunityId: string;
  title: string;
  label: string;
  offsetHours: number;
  dueUtc: Date;
}

/**
 * Marks alerts whose time has come. Until email is wired up (stage 9) they appear on the
 * dashboard and in the activity log.
 */
export async function fireDueAlerts(now = new Date()): Promise<FiredAlert[]> {
  const rows = await q<{ deadline_id: string; opportunity_id: string; title: string; label: string; due_utc: Date; offsets: number[]; fire_ats: Date[]; fired: number[] }>(
    `select d.id as deadline_id, d.opportunity_id, o.title, d.label, d.due_utc,
            array_agg(a.offset_hours) as offsets, array_agg(a.fire_at) as fire_ats,
            array_remove(array_agg(case when a.fired_at is not null then a.offset_hours end), null) as fired
       from deadlines d join alerts a on a.deadline_id = d.id join opportunities o on o.id = d.opportunity_id
      where d.status = 'open' and d.due_utc > $1 and o.status not in ('passed','lost')
      group by d.id, o.title`,
    [now],
  );
  const out: FiredAlert[] = [];
  for (const r of rows) {
    const slots = r.offsets.map((h, i) => ({ offsetHours: h, fireAt: new Date(r.fire_ats[i]) }));
    for (const s of dueAlerts(slots, new Date(r.due_utc), now, new Set(r.fired))) {
      await q("update alerts set fired_at = $3 where deadline_id = $1 and offset_hours >= $2 and fired_at is null", [r.deadline_id, s.offsetHours, now]);
      const a = { opportunityId: r.opportunity_id, title: r.title, label: r.label, offsetHours: s.offsetHours, dueUtc: new Date(r.due_utc) };
      out.push(a);
      await logActivity("system", `Deadline alert: ${r.label} in ${s.offsetHours >= 48 ? `${Math.round(s.offsetHours / 24)} days` : `${s.offsetHours} hours`}`, r.opportunity_id, { dueUtc: a.dueUtc });
    }
  }
  return out;
}
