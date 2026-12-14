import { saveSettingsAction, toggleKillSwitch } from "@/app/actions";
import { aiConfigured } from "@/lib/extraction/extract";
import { getSettings, samCallsToday } from "@/lib/repo/settings";
import { samApiKey } from "@/lib/sam/budget";
import { DEFAULT_PTYPES } from "@/lib/sam/relevance";
import { requireOwner } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Shows which integrations are configured without ever showing the secret values. */
const configured = (v: string | undefined | null) => (v ? <span className="pill good">configured</span> : <span className="pill bad">missing</span>);

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  await requireOwner();
  const { saved } = await searchParams;
  const [s, calls] = await Promise.all([getSettings(), samCallsToday()]);
  const p = s.businessProfile;
  return (
    <div className="stack">
      <h1 style={{ fontSize: 28 }}>Settings</h1>
      {saved && <p className="notice ok small">Saved.</p>}

      <section className="card small">
        <h2>Integrations</h2>
        <table>
          <tbody>
            <tr><th>SAM.gov API key (SAM_API_KEY)</th><td>{configured(samApiKey())}</td><td className="muted">{calls} of {s.samDailyCallBudget} calls used today (UTC)</td></tr>
            <tr><th>Claude API key (ANTHROPIC_API_KEY)</th><td>{configured(aiConfigured() ? "y" : null)}</td><td className="muted">Needed for document extraction</td></tr>
            <tr><th>Cron secret (CRON_SECRET)</th><td>{configured(process.env.CRON_SECRET)}</td><td className="muted">Protects /api/jobs/run</td></tr>
            <tr><th>Supplier email sending</th><td><span className="pill">not built yet</span></td><td className="muted">Will require your approval per message</td></tr>
          </tbody>
        </table>
      </section>

      <section className="card highlight small">
        <h2>Kill switch</h2>
        <p>{s.killSwitch ? "Automation is STOPPED. No SAM.gov searches, downloads or analysis will run." : "Automation is running."}</p>
        <form action={toggleKillSwitch}>
          <button className={s.killSwitch ? "good" : "danger"}>{s.killSwitch ? "Turn automation back on" : "Stop all automation"}</button>
        </form>
      </section>

      <form action={saveSettingsAction} className="stack">
        <section className="card small">
          <h2>Business profile (used for eligibility gates)</h2>
          <div className="filters">
            <div><label>Legal business name</label><input type="text" name="legalName" defaultValue={p.legalName ?? ""} /></div>
            <div><label>UEI</label><input type="text" name="uei" defaultValue={p.uei ?? ""} /></div>
            <div><label>CAGE code</label><input type="text" name="cageCode" defaultValue={p.cageCode ?? ""} /></div>
            <div><label>Certifications (comma separated: small, wosb, edwosb, sdvosb, vosb, hubzone, 8a)</label><input type="text" name="certifications" defaultValue={(p.certifications ?? []).join(", ")} /></div>
            <div><label>NAICS codes</label><input type="text" name="naics" defaultValue={(p.naics ?? []).join(", ")} /></div>
            <div><label>Max cash up front per order ($)</label><input type="text" name="maxUpfront" defaultValue={p.maxUpfrontCents ? (p.maxUpfrontCents / 100).toFixed(0) : ""} /></div>
          </div>
          <div className="checks" style={{ marginTop: 12 }}>
            <label><input type="checkbox" name="samRegistered" defaultChecked={!!p.samRegistered} /> Active SAM.gov registration</label>
            <label><input type="checkbox" name="smallBusiness" defaultChecked={!!p.smallBusiness} /> Small business</label>
            <label><input type="checkbox" name="hasPieeAccess" defaultChecked={!!p.hasPieeAccess} /> PIEE / WAWF access</label>
          </div>
        </section>

        <section className="card small">
          <h2>Search and alerts</h2>
          <div className="filters">
            <div><label>Notice types (ptype codes; default {DEFAULT_PTYPES.join(", ")})</label><input type="text" name="ptypes" defaultValue={s.searchProfile.ptypes.join(", ")} /></div>
            <div><label>Extra title keywords</label><input type="text" name="keywords" defaultValue={s.searchProfile.extraKeywords.join(", ")} /></div>
            <div><label>First sweep looks back (days)</label><input type="number" name="daysBack" defaultValue={s.searchProfile.initialDaysBack} /></div>
            <div><label>SAM.gov calls per day</label><input type="number" name="samBudget" defaultValue={s.samDailyCallBudget} /></div>
            <div><label>Alert hours before deadline</label><input type="text" name="alertOffsets" defaultValue={s.alertOffsetsHours.join(", ")} /></div>
          </div>
          <p className="muted">
            Without an entity role SAM.gov allows about 10 calls a day, so keep the budget below that. Last sweep: {s.searchProfile.lastSweepAt ?? "never"}.
          </p>
        </section>
        <div><button className="primary">Save settings</button></div>
      </form>
    </div>
  );
}
