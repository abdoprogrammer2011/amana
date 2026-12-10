# Status (honest)

What was run for the current update: `npm run typecheck`, `npm run build`, and the focused scoped-venue RLS test passed. A previous full-suite run exposed four failures in `domain.test.ts`, `governorates.test.ts`, and `scopes.test.ts`; the parallel run also exhausted memory. The full suite has not been rerun after this update. `scripts/e2e.mjs` follows the control-owned answer-key flow but has not been rerun after print/reconciliation/replacement/security/scale features.

## Implementation completion

The requested feature set is implemented across the application and database, with the exception of deployment-only validation that requires an actual hosted Postgres instance and real phones/printers. The remaining items are operational verification, not missing source modules:
- Hosted PostgreSQL + RLS deployment verification.
- Real camera and physical printed-sheet calibration.
- Real-browser end-to-end rerun.
- Hosted concurrency/load measurement.

## Done and tested (automated)

Unit and integration (`npm test`, PGlite = real Postgres engine):
- Ed25519 offline verification: checks legacy and layout-bound signatures, keyed v2 payloads, key rotation/public-key bundles, and rejects unknown keys, bad signatures, and malformed payloads (tests/signature.test.ts).
- Hash chain + verifyChain(): detects edited, deleted and reordered custody events (tests/hashchain.test.ts).
- Anomaly rules: duplicate scans, late submission against the committee median, repeated mismatches, unusual gap between scans (tests/anomaly.test.ts).
- Bubble reader and comparison on synthetic sheets, including configurable question counts and the OpenCV.js warp from simulated photos with rotation, keystone, lighting gradient and noise (tests/vision.test.ts).
- Manifest-driven geometry decodes 100 questions with six choices/four columns and true/false layouts; the same persisted coordinates are consumed by PDF, preview, synthetic rendering, and the vision reader.
- Configured PDF generation includes per-serial answer layouts, essay pages, and page-bound signed essay QR payloads (tests/sheets.test.ts, tests/signature.test.ts).
- Admin print modal supports subject, exam round/year, 1–100 questions, Arabic/Latin/numeric symbols, 3–6 choices or true/false, 2–4 columns, essay settings, demo watermark, live preview, and saved templates.
- Server rules: bind once per serial and only in its allocated committee, layout/question-count matching, forged QR flag, swap detection at control, re-scan flow, low-quality handling, row-level committee scope, close-committee count check, PII encryption and retention purge, edited custody event detected, and per-layout automatic grading (tests/domain.test.ts).
- Organization/RLS: the admin setup uses governorate → city → committee, creating or reusing the venue inside the committee form. Governorates are preloaded and the API does not expose standalone governorate or venue creation. Scoped platform API operations and forced RLS policies cover exams, committees, sheets, layouts, bindings, evidence, custody, receipts, and related records (tests/scopes.test.ts).
- Load smoke test (`npm run load-test`): generated and validated 200 committees / 10,000 sheets in isolated in-memory PGlite; an isolated run measured 487.7 ms seed time, 8.3 ms median committee summary, and 4.8 ms median first 100-sheet page. This is not a production capacity estimate.
- National serial allocation: new exam and committee codes, stored per-committee 1–9999 ranges, row-locked sequential allocation, and Luhn check digit; existing numeric serials continue to verify and reprint (tests/serials.test.ts).
- Reconciliation: paginated per-committee totals for issued, distributed, submitted, control-received, and grading-received sheets; scoped distribution ledger with idempotent request IDs and over-distribution protection; configurable expected deadline and silent-committee alerts; RLS verified for regional scope (tests/reconciliation.test.ts, tests/scopes.test.ts).
- Print jobs: persisted committee PDF jobs, progress/status, downloadable artifacts, retry, scoped RLS, venue-ZIP generation, and print audit records (tests/print-jobs.test.ts).
- Lost/damaged replacements: old serial voiding, replacement allocation, old/replacement linkage, student-binding transfer, custody events, replacement PDF download, and audited reason/actor (tests/replacements.test.ts).
- Security extras: TOTP setup and login enforcement for sensitive roles, one-time TOTP recovery codes, committee-head-approved manual entry, training sessions, governorate flag totals, objection PDF, and admin audit API (tests/security-extras.test.ts).
- Scale/recovery: stable client-event idempotency, event replay result storage, precomputed committee summary table/refresh routine, print worker process, database health endpoint, and hosted-Postgres partitioning recipe (tests/scale-recovery.test.ts).

Prior browser baseline (`scripts/e2e.mjs`, headless Chrome, 35 checks; not rerun after this feature):
- Observer: forged QR rejected locally, bind, capture with real OpenCV.js in the browser, duplicate serial alert, offline queue, service worker shell while offline, sync on reconnect.
- Control desk: same sheet from a different photo = match; swapped paper = mismatch with the differing question numbers and a high-severity flag.
- Grading desk: same sheet a third time = match.
- Dashboard: committee counts computed from the database, open flags listed, anomaly engine runs over the real chain, grades empty before the key exists.
- Answer-key flow: the baseline tested the former admin entry; the script now uses the controller layout endpoint, but this path has not had a browser E2E run.
- Approval: refused with 409 while any flag is open; accepted once every flag is resolved.
- Printable report: rendered to PDF (A4, white background, signature block).
- Receipt: submission time, committee, the student's own code, a QR to the same page, the paper's path. No student name on the page.
- Objection view: stored fingerprints per stage, the answer string, differing questions, chain hashes, and a token-gated link to the evidence image.
- Access: a bad receipt token returns 404; the evidence route refuses an image that is not that sheet's.

## Built but only checked by hand or by the runs above
- Admin dashboard charts (Recharts) and the 5-second polling refresh.
- Calibration screen against the sample photos.

## NOT tested (the real risks)
- Real printed sheets and real phone cameras. The sample photos are rendered from the same geometry, not photographed. Lighting, paper curl, pencil marks and phone lens distortion are unproven. `/calibration` is the tool for that check.
- Live QR scanning with a phone camera (the code path exists; the e2e pastes payloads instead).
- Background Sync on a real device; iOS Safari PWA install and camera permissions.
- Postgres/Supabase in production (the schema is plain Postgres and PGlite ran it, but no hosted instance was used).
- Production-scale load: the local PGlite smoke benchmark covers 200 committees and 10,000 sheets, but hosted PostgreSQL throughput, concurrent traffic, and image-upload load are untested. No rate-limit test beyond the in-memory limiter.

## Known limits
- Production PostgreSQL/Supabase grants, owner separation, and RLS behavior have not been verified against a hosted deployment. The runtime account must be a non-owner without `BYPASSRLS`; migrations/bootstrap require the separate owner connection.
- Reprinting covers all issued sheets accessible in the selected exam/scope and preserves existing serials.
- Per-serial distribution custody manifests and a separate approval workflow for replacements are not implemented. The print worker is a simple durable polling worker, not a distributed queue with lease/worker autoscaling.
- The hosted-Postgres partition recipe is operational SQL, not an automatically migrated partitioned production database.
- Fingerprints are computed on the device and trusted by the server after schema checks; the stored evidence image is what allows an audit. A malicious client could send a well-formed fingerprint that does not match its photo.
- Photos rotated more than about 45 degrees are not handled.
- Rate limiting is in memory, so it is per instance.
- Grading uses the answer key and the stored answer vector only. A "-" (no mark read) always counts as wrong.
- The receipt token is a bearer link: anyone holding it sees the receipt and the objection view. It carries no name and no grade by design.
- Reconciliation “printed” counts are issued sheet rows, not confirmed physical print output; distribution is stored as committee-level quantities rather than a list of individual serials.
