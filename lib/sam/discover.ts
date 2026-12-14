import { newId, q, q1, tx } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import { logActivity } from "@/lib/log";
import { getSettings, saveSettings } from "@/lib/repo/settings";
import { searchAll, type SamClientDeps } from "./client";
import { contentHash, diff, normalize } from "./normalize";
import { categorize, DEFAULT_KEYWORDS } from "./relevance";
import type { FieldChange, NormalizedOpportunity, SamRawOpportunity } from "./types";

export interface DiscoveryResult {
  fetched: number;
  relevant: number;
  created: number;
  changed: number;
  unchanged: number;
}

interface OppRow {
  id: string;
  version_no: number;
  content_hash: string;
}

/** Inserts a new opportunity or records a new version with a field-level diff. */
export async function upsertOpportunity(raw: SamRawOpportunity, category: string | null, now = new Date()): Promise<{ id: string; outcome: "created" | "changed" | "unchanged"; changes: FieldChange[] }> {
  const n = normalize(raw);
  const hash = contentHash(n);
  return tx(async (c) => {
    const existing = (await c.query<OppRow>("select id, version_no, content_hash from opportunities where notice_id = $1 for update", [n.noticeId])).rows[0];
    if (!existing) {
      const id = newId("opp");
      await c.query(
        `insert into opportunities (id, notice_id, solicitation_number, title, notice_type, base_type, agency_path, agency_path_code,
           department, subtier, office, posted_at, response_deadline_raw, response_deadline_utc, active, set_aside_code, set_aside,
           naics, psc, place_of_performance, office_address, points_of_contact, award, ui_link, description_url, resource_links,
           category, content_hash, first_seen_at, last_seen_at, last_changed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$29,$29)`,
        [id, ...rowValues(n), category, hash, now],
      );
      await c.query("insert into opportunity_versions (id, opportunity_id, version_no, content_hash, raw) values ($1,$2,1,$3,$4)", [
        newId("ver"),
        id,
        hash,
        JSON.stringify(raw),
      ]);
      return { id, outcome: "created" as const, changes: [] };
    }
    if (existing.content_hash === hash) {
      await c.query("update opportunities set last_seen_at = $2 where id = $1", [existing.id, now]);
      return { id: existing.id, outcome: "unchanged" as const, changes: [] };
    }
    const prev = (
      await c.query<{ raw: SamRawOpportunity }>("select raw from opportunity_versions where opportunity_id = $1 order by version_no desc limit 1", [existing.id])
    ).rows[0];
    const changes = prev ? diff(normalize(prev.raw), n) : [];
    const critical = changes.some((ch) => ch.critical);
    const version = existing.version_no + 1;
    await c.query("insert into opportunity_versions (id, opportunity_id, version_no, content_hash, raw, changes) values ($1,$2,$3,$4,$5,$6)", [
      newId("ver"),
      existing.id,
      version,
      hash,
      JSON.stringify(raw),
      JSON.stringify(changes),
    ]);
    await c.query(
      `update opportunities set solicitation_number=$2, title=$3, notice_type=$4, base_type=$5, agency_path=$6, agency_path_code=$7,
         department=$8, subtier=$9, office=$10, posted_at=$11, response_deadline_raw=$12, response_deadline_utc=$13, active=$14,
         set_aside_code=$15, set_aside=$16, naics=$17, psc=$18, place_of_performance=$19, office_address=$20, points_of_contact=$21,
         award=$22, ui_link=$23, description_url=$24, resource_links=$25, category = coalesce($26, category), content_hash=$27, version_no=$28,
         last_seen_at=$29, last_changed_at=$29, unacknowledged_changes = unacknowledged_changes or $30
       where id = $1`,
      [existing.id, ...rowValues(n).slice(1), category, hash, version, now, critical],
    );
    return { id: existing.id, outcome: "changed" as const, changes };
  });
}

function rowValues(n: NormalizedOpportunity): unknown[] {
  return [
    n.noticeId,
    n.solicitationNumber,
    n.title,
    n.noticeType,
    n.baseType,
    n.agencyPath,
    n.agencyPathCode,
    n.department,
    n.subtier,
    n.office,
    n.postedAt,
    n.responseDeadlineRaw,
    n.responseDeadlineUtc,
    n.active,
    n.setAsideCode,
    n.setAside,
    n.naics,
    n.psc,
    JSON.stringify(n.placeOfPerformance),
    JSON.stringify(n.officeAddress),
    JSON.stringify(n.pointsOfContact),
    JSON.stringify(n.award),
    n.uiLink,
    n.descriptionUrl,
    JSON.stringify(n.resourceLinks),
  ];
}

/**
 * One discovery sweep: pull recently posted notices from SAM.gov, keep the ones a product
 * reseller could fulfil, and queue document downloads for new or changed ones.
 */
export async function runDiscovery(deps: SamClientDeps, now = new Date()): Promise<DiscoveryResult> {
  const settings = await getSettings();
  const sp = settings.searchProfile;
  const last = sp.lastSweepAt ? new Date(sp.lastSweepAt) : null;
  const from = last ? new Date(Math.max(last.getTime() - 86_400_000, now.getTime() - 364 * 86_400_000)) : new Date(now.getTime() - sp.initialDaysBack * 86_400_000);
  const rdlfrom = new Date(now.getTime() + sp.minDaysToDeadline * 86_400_000);

  const raws = await searchAll(deps, { postedFrom: from, postedTo: now, ptype: sp.ptypes, rdlfrom, limit: 1000 });
  const keywords = [...DEFAULT_KEYWORDS, ...sp.extraKeywords.map((k) => k.toLowerCase())];
  const result: DiscoveryResult = { fetched: raws.length, relevant: 0, created: 0, changed: 0, unchanged: 0 };

  for (const raw of raws) {
    const n = normalize(raw);
    const rel = categorize(n, keywords);
    const known = await q1("select 1 from opportunities where notice_id = $1", [n.noticeId]);
    if (!rel.relevant && !known) continue;
    result.relevant++;
    const r = await upsertOpportunity(raw, rel.category, now);
    result[r.outcome]++;
    if (r.outcome === "created") {
      await logActivity("system", "Opportunity discovered", r.id, { title: n.title, reasons: rel.reasons });
      await flagSameSolicitation(r.id, n.solicitationNumber);
      await enqueue("fetch_documents", r.id);
    } else if (r.outcome === "changed") {
      await logActivity("system", "Opportunity changed on SAM.gov", r.id, {
        changes: r.changes.map((c) => ({ field: c.field, critical: c.critical })),
      });
      await enqueue("fetch_documents", r.id);
    }
  }
  await saveSettings({ searchProfile: { ...sp, lastSweepAt: now.toISOString() } });
  await logActivity("system", "Discovery sweep finished", null, { ...result });
  return result;
}

/** Amendments sometimes arrive as a new notice with the same solicitation number. */
async function flagSameSolicitation(id: string, solnum: string | null) {
  if (!solnum) return;
  const others = await q<{ id: string }>("select id from opportunities where solicitation_number = $1 and id <> $2", [solnum, id]);
  if (!others.length) return;
  const reason = `Another SAM.gov notice has the same solicitation number ${solnum}; it may be an amendment or a duplicate.`;
  await q(
    `update opportunities set needs_human_review = true,
       review_reasons = case when review_reasons @> $2::jsonb then review_reasons else review_reasons || $2::jsonb end
     where id = any($1)`,
    [[id, ...others.map((o) => o.id)], JSON.stringify([reason])],
  );
}
