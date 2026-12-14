# Procurement Agent

A private web app that finds federal product contracts on SAM.gov, reads the solicitation documents, and works out whether a small reseller can fill them at a profit. It never submits bids, emails suppliers, accepts quotes, orders, or pays: those stay with the owner, and any future automation of them goes through the Approvals page.

## What it does today (first milestone)

| Stage | What works |
|---|---|
| 0. Foundation | Next.js 16 + Postgres, owner-only login, activity log, error log, background job queue, kill switch |
| 1. Discovery | Official SAM.gov Get Opportunities API (v2). Solicitations, combined synopsis, sources sought and presolicitations for product PSCs. Daily API-call budget. Every version is stored with a field-level diff, and changes to deadlines, attachments, set-aside or place of performance are flagged until you acknowledge them. |
| 2. Documents and extraction | Downloads every attachment (PDF, DOCX, XLSX, HTML, text). Claude extracts line items, delivery addresses (verbatim), deadlines, submission instructions and compliance requirements. Every value carries a document/page/quote citation, and the app checks each quote against the page text. Anything unverified is marked NEEDS HUMAN REVIEW. |
| 3. Deadlines | Deadlines resolved in the solicitation's own time zone (EST/EDT mix-ups and "local time" handled conservatively). Conflicts between SAM.gov and the documents use the earlier time. Alerts at 14 days, 7 days, 72h, 24h and 6h (configurable). Internal back-schedule: supplier quotes, pricing, review, submission. A bid deadline is only marked done after you confirm the government acknowledged receipt. |
| 5. Profit and scoring | Calculator in cents with contingency, margin table (minimum bid per target margin, maximum supplier cost), conservative/moderate/optimistic scenarios, cheapest supplier combination. Revenue is never invented. Score 0–100 (profit 30, feasibility 25, competition 15, availability 15, deadline 10, risk 5) with every reason labelled fact, estimate or assumption. Eligibility gates (set-aside you don't qualify for, AbilityOne, broker exclusions, PIEE without CAGE, inactive or expired notices) force DO NOT PURSUE regardless of score. |
| 7. Spreadsheet | One .xlsx per opportunity with 8 tabs: Overview, Products, Delivery, Compliance, Suppliers, Calculator, Deadlines, Execution. Live formulas, conditional formatting, filters, and every line item. |

Not built yet: supplier discovery (stage 4), supplier email with per-message approval and inbox monitoring (stage 6), bid-package drafting, email/SMS alert delivery, and the remaining stages in the plan.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env` and fill it in. You need Postgres, `AUTH_SECRET` (32+ characters), `OWNER_EMAIL`, a SAM.gov public API key, and an Anthropic API key for extraction.
3. `npm run migrate`
4. `npm run dev`, then sign in at http://localhost:3000 with `OWNER_EMAIL`. The first sign-in sets your password.

Run one discovery/analysis cycle from the command line with `npm run discover -- --force`.

## Deploying on Railway

1. Create a project from this repository (it builds with the Dockerfile).
2. Add a Postgres service and set `DATABASE_URL=${{Postgres.DATABASE_URL}}` on the app.
3. Set `AUTH_SECRET`, `OWNER_EMAIL`, `SAM_API_KEY`, `ANTHROPIC_API_KEY`, `CRON_SECRET`.
4. Add a cron service (for example every 30 minutes) that runs:
   `curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<your-app>/api/jobs/run`
   Each run checks the kill switch, searches SAM.gov at most once every 20 hours, fires due alerts, then downloads and analyzes new or changed notices.

SAM.gov allows about 10 API calls a day without an entity role, so the default budget is 8. Raise it in Settings if your key allows more.

## Tests

`npm test` runs the unit tests (calculations, deadline parsing, extraction verification, scoring gates, spreadsheet completeness). Set `TEST_DATABASE_URL` to a throwaway Postgres database to also run the end-to-end pipeline test. The spreadsheet formula test recalculates the workbook with LibreOffice when `soffice` is installed.

## Safety rules built into the code

- The owner approves every outbound email, bid, quote acceptance, order, payment and signature. Approvals are tied to a hash of the exact content, so any edit needs a new approval.
- Supplier names, prices, lead times and contacts only come from the owner or a cited source. Nothing is generated.
- Government values that aren't in the documents stay blank and are flagged, never estimated.
- Secrets are only reported as configured or missing, and the SAM.gov key is redacted from every log.
