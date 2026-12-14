"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { analyzeOpportunity } from "@/lib/analyze";
import { decideApproval as decide } from "@/lib/approvals";
import { createSessionToken, hashPassword, isOwnerEmail, normalizeEmail, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, verifyPassword } from "@/lib/auth";
import { runCycle } from "@/lib/cycle";
import { ensureMigrated, newId, q, q1 } from "@/lib/db";
import { logActivity, recordError } from "@/lib/log";
import { saveCalcInputs, type StoredCalcInputs } from "@/lib/repo/calc";
import { getSettings, saveSettings } from "@/lib/repo/settings";
import { requireOwner } from "@/lib/session";
import { STATUSES } from "@/lib/statuses";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
/** Dollars typed by the owner → cents; blank → undefined. */
const cents = (fd: FormData, k: string): number | undefined => {
  const s = str(fd, k).replace(/[$,\s]/g, "");
  if (!s) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`"${k}" is not a number`);
  return Math.round(n * 100);
};
const pct = (fd: FormData, k: string): number | undefined => {
  const s = str(fd, k).replace(/[%\s]/g, "");
  return s ? Number(s) / 100 : undefined;
};

// --- Login ------------------------------------------------------------------

export async function login(fd: FormData) {
  await ensureMigrated();
  const email = normalizeEmail(str(fd, "email"));
  const password = str(fd, "password");
  if (!isOwnerEmail(email)) redirect("/login?error=Only+the+owner+account+(OWNER_EMAIL)+can+sign+in");
  let user = await q1<{ id: string; password_hash: string }>("select id, password_hash from users where email = $1", [email]);
  if (!user) {
    // First sign-in creates the owner account.
    if (password.length < 10) redirect("/login?error=Choose+a+password+of+at+least+10+characters");
    const id = newId("usr");
    await q("insert into users (id, email, password_hash) values ($1,$2,$3)", [id, email, await hashPassword(password)]);
    user = { id, password_hash: "" };
    await logActivity("owner", "Owner account created");
  } else if (!(await verifyPassword(password, user.password_hash))) {
    redirect("/login?error=Wrong+password");
  }
  (await cookies()).set(SESSION_COOKIE, createSessionToken(user.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  redirect("/");
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}

// --- Discovery and analysis --------------------------------------------------

export async function runNow() {
  await requireOwner();
  await logActivity("owner", "Ran discovery manually");
  const report = await runCycle({ forceDiscovery: true, timeBudgetMs: 50_000 });
  revalidatePath("/");
  redirect(`/?ran=${encodeURIComponent(JSON.stringify(report))}`);
}

export async function reanalyze(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  try {
    await analyzeOpportunity(id);
    await logActivity("owner", "Re-ran analysis", id);
  } catch (e) {
    await recordError("analyze", e, { opportunityId: id });
  }
  revalidatePath(`/opportunities/${id}`);
}

export async function setStatus(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const status = str(fd, "status");
  if (!(STATUSES as readonly string[]).includes(status)) throw new Error("Unknown status");
  if (status === "bid_submitted" && str(fd, "confirm") !== "yes") {
    redirect(`/opportunities/${id}?error=${encodeURIComponent("Tick the box confirming you submitted the bid yourself.")}`);
  }
  await q("update opportunities set status = $2 where id = $1", [id, status]);
  await logActivity("owner", `Status set to ${status}`, id);
  revalidatePath(`/opportunities/${id}`);
}

export async function acknowledgeChanges(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  await q("update opportunities set unacknowledged_changes = false where id = $1", [id]);
  await logActivity("owner", "Reviewed SAM.gov changes", id);
  revalidatePath(`/opportunities/${id}`);
}

// --- Calculator and quotes -----------------------------------------------------

export async function saveCalculator(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const inputs: StoredCalcInputs = {
    revenueCents: cents(fd, "revenue") ?? null,
    manualProductCents: cents(fd, "manualProduct") ?? 0,
    manualShippingCents: cents(fd, "manualShipping") ?? 0,
    freightCents: cents(fd, "freight") ?? 0,
    packagingCents: cents(fd, "packaging") ?? 0,
    insuranceCents: cents(fd, "insurance") ?? 0,
    adminCents: cents(fd, "admin") ?? 0,
    subcontractCents: cents(fd, "subcontract") ?? 0,
    otherCents: cents(fd, "other") ?? 0,
    contingencyPct: pct(fd, "contingency") ?? 0.05,
  };
  await saveCalcInputs(id, inputs);
  await logActivity("owner", "Updated calculator inputs", id, { ...inputs });
  await analyzeOpportunity(id).catch((e) => recordError("analyze", e, { opportunityId: id }));
  revalidatePath(`/opportunities/${id}`);
}

/** Records a quote the owner received. Supplier details come from the owner, not invented. */
export async function addQuote(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const name = str(fd, "supplier");
  if (!name) redirect(`/opportunities/${id}?error=Supplier+name+is+required#quotes`);
  let supplier = await q1<{ id: string }>("select id from suppliers where lower(name) = lower($1)", [name]);
  if (!supplier) {
    supplier = { id: newId("sup") };
    await q("insert into suppliers (id, name, website, email, phone, source_url, accessed_at) values ($1,$2,$3,$4,$5,$6, now())", [
      supplier.id,
      name,
      str(fd, "website") || null,
      str(fd, "email") || null,
      str(fd, "phone") || null,
      str(fd, "website") || "entered by owner",
    ]);
  }
  await q(
    `insert into quotes (id, opportunity_id, supplier_id, line_item_id, product_cost_cents, shipping_cents, lead_days, moq, payment_terms, expires_on, status, source, notes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'received','manual',$11)`,
    [
      newId("quo"),
      id,
      supplier.id,
      str(fd, "lineItem") || null,
      cents(fd, "productCost") ?? null,
      cents(fd, "shipping") ?? null,
      str(fd, "leadDays") ? Number(str(fd, "leadDays")) : null,
      str(fd, "moq") ? Number(str(fd, "moq")) : null,
      str(fd, "terms") || null,
      str(fd, "expires") || null,
      str(fd, "notes") || null,
    ],
  );
  await logActivity("owner", `Recorded quote from ${name}`, id);
  await q("update opportunities set status = 'quotes_received' where id = $1 and status in ('new','analyzed','pursuing','awaiting_quotes')", [id]);
  revalidatePath(`/opportunities/${id}`);
}

/** "Selected" only means "use in my calculator". It does not accept the quote with the supplier. */
export async function setQuoteStatus(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const quoteId = str(fd, "quoteId");
  const status = str(fd, "status");
  if (!["received", "selected", "rejected"].includes(status)) throw new Error("Unknown quote status");
  await q("update quotes set status = $3 where id = $2 and opportunity_id = $1", [id, quoteId, status]);
  await logActivity("owner", `Quote marked ${status} (calculator only)`, id, { quoteId });
  await analyzeOpportunity(id).catch((e) => recordError("analyze", e, { opportunityId: id }));
  revalidatePath(`/opportunities/${id}`);
}

// --- Checklists ---------------------------------------------------------------

export async function setRequirementStatus(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const status = str(fd, "status");
  if (!["open", "done", "n_a"].includes(status)) throw new Error("Unknown status");
  await q("update requirements set status = $3 where id = $2 and opportunity_id = $1", [id, str(fd, "reqId"), status]);
  await logActivity("owner", `Requirement marked ${status}`, id, { reqId: str(fd, "reqId") });
  revalidatePath(`/opportunities/${id}`);
}

/**
 * Deadline status. Marking the bid deadline done needs explicit confirmation that the
 * government acknowledged receipt: a sent email or upload is not proof of receipt.
 */
export async function setDeadlineStatus(fd: FormData) {
  await requireOwner();
  const id = str(fd, "id");
  const deadlineId = str(fd, "deadlineId");
  const status = str(fd, "status");
  if (!["open", "done", "missed"].includes(status)) throw new Error("Unknown status");
  const dl = await q1<{ kind: string }>("select kind from deadlines where id = $1 and opportunity_id = $2", [deadlineId, id]);
  if (dl?.kind === "bid_submission" && status === "done" && str(fd, "receipt") !== "yes") {
    redirect(`/opportunities/${id}?error=${encodeURIComponent("Confirm that the government acknowledged receipt before marking the bid deadline done.")}#deadlines`);
  }
  await q("update deadlines set status = $3, confirmed_at = case when $3 = 'done' then now() else null end where id = $2 and opportunity_id = $1", [id, deadlineId, status]);
  await logActivity("owner", `Deadline marked ${status}`, id, { deadlineId, kind: dl?.kind });
  revalidatePath(`/opportunities/${id}`);
}

// --- Settings and approvals -----------------------------------------------------

export async function saveSettingsAction(fd: FormData) {
  await requireOwner();
  const cur = await getSettings();
  const list = (k: string) =>
    str(fd, k)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  const offsets = list("alertOffsets").map(Number).filter((n) => Number.isFinite(n) && n > 0);
  await saveSettings({
    businessProfile: {
      ...cur.businessProfile,
      legalName: str(fd, "legalName"),
      samRegistered: fd.get("samRegistered") === "on",
      uei: str(fd, "uei") || null,
      cageCode: str(fd, "cageCode") || null,
      smallBusiness: fd.get("smallBusiness") === "on",
      certifications: list("certifications").map((c) => c.toLowerCase()),
      naics: list("naics"),
      maxUpfrontCents: cents(fd, "maxUpfront") ?? null,
      hasPieeAccess: fd.get("hasPieeAccess") === "on",
    },
    alertOffsetsHours: offsets.length ? offsets : cur.alertOffsetsHours,
    samDailyCallBudget: Math.max(1, Number(str(fd, "samBudget")) || cur.samDailyCallBudget),
    searchProfile: {
      ...cur.searchProfile,
      ptypes: list("ptypes").map((p) => p.toLowerCase()),
      extraKeywords: list("keywords"),
      initialDaysBack: Math.min(364, Math.max(1, Number(str(fd, "daysBack")) || cur.searchProfile.initialDaysBack)),
    },
  });
  await logActivity("owner", "Settings saved");
  revalidatePath("/settings");
  redirect("/settings?saved=1");
}

export async function toggleKillSwitch() {
  await requireOwner();
  const s = await getSettings();
  await saveSettings({ killSwitch: !s.killSwitch });
  await logActivity("owner", s.killSwitch ? "Automation turned back on" : "Kill switch: automation stopped");
  revalidatePath("/settings");
}

export async function decideApprovalAction(fd: FormData) {
  await requireOwner();
  await decide(str(fd, "approvalId"), str(fd, "decision") === "approve");
  revalidatePath("/approvals");
}
