# أمانة (Amana)

Signed digital identity for exam answer sheets, binding to a student, and a hash-chained chain of custody.
Implementation status: see `STATUS.md`. Arabic RTL UI, English code.

## Setup
```bash
npm install                 # also copies opencv.js to public/vendor
npm run keygen              # prints signing-key ring, public-key bundle, PII_KEY, SESSION_SECRET
# put them in .env.local (see .env.example). Never commit .env.local.
npm run migrate             # schema only; does not add demo/test records
npm run seed                # optional local PGlite demo data; refuses production/external databases
npm run load-test           # isolated in-memory benchmark: 200 committees / 10,000 sheets
npm run samples             # optional: simulated sample photos signed with YOUR key
npm run dev                 # http://localhost:3000   (camera needs https or localhost)
npm test                    # unit + integration tests
```
Database: set `DATABASE_URL` for Postgres/Supabase (SQL in `migrations/`), otherwise a local PGlite (real Postgres in WASM) is used in `.data/`. Local PGlite is selected only when `DATABASE_URL` is unset; the app never silently switches to an empty local database if the remote server is unavailable. If an API returns `database_unavailable`, verify that the Supabase project is active and the URL host matches that project, then retry after DNS/network connectivity is restored.
Migration `012_egypt_governorates.sql` seeds Egypt's 27 governorates under the ministry node; they appear in the platform hierarchy and the selected-exam governorate heatmap, including governorates with no committees yet.
Seed users (`obs1..3`, `head1..3`, `control1`, `grader1`, `admin`) use the password configured in `SEED_PASSWORD`. Set a unique secret in `.env.local` before running the seed command; there is no built-in default password.

## Platform administration
For a fresh deployment, set `PLATFORM_ADMIN_USERNAME`, `PLATFORM_ADMIN_PASSWORD` (16+ characters), and optionally `PLATFORM_ADMIN_NAME` in `.env.local`, then run `npm run bootstrap:admin` once. The command creates the initial `super_admin` and never resets an existing account's password.

The organization tree used in setup is governorate → city → committee. Governorates are preloaded; administrators add cities under an existing governorate, while a committee's venue is created or reused directly inside the committee form. The API does not expose standalone governorate or venue creation. Platform administrators can create exams and manage the national structure; scoped administrators manage records inside their assigned scope. Observers and committee heads can be assigned to multiple committees within one exam. A randomly generated temporary password is shown once after account creation; share it securely. The observer chooses one assigned committee as the active committee.

Production database access uses two credentials: `DATABASE_URL` is the application's dedicated non-owner role with no `BYPASSRLS`; `MIGRATION_DATABASE_URL` is a separate owner connection used only by migrations and bootstrap scripts. For plain PostgreSQL, create these roles (replace names/passwords with deployment-managed values), then allow the runtime role to use the schema and data. RLS still filters the granted table operations:

```sql
CREATE ROLE amana_owner LOGIN PASSWORD 'managed-owner-password';
CREATE ROLE amana_app LOGIN PASSWORD 'managed-runtime-password' NOBYPASSRLS;
GRANT CONNECT ON DATABASE amana TO amana_owner, amana_app;
GRANT USAGE ON SCHEMA public TO amana_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO amana_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO amana_app;
ALTER DEFAULT PRIVILEGES FOR ROLE amana_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO amana_app;
ALTER DEFAULT PRIVILEGES FOR ROLE amana_owner IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO amana_app;
```

Set `DATABASE_URL` to `amana_app` and `MIGRATION_DATABASE_URL` to `amana_owner`. Set `AUTO_MIGRATE=false`, run `npm run migrate` and `npm run bootstrap:admin` as deployment steps, then start the app. Do not provide the owner URL to the app runtime, and do not make `amana_app` an owner or grant it `BYPASSRLS`. Local PGlite remains the trusted development database. The RLS policies are tested locally with a non-owner role; hosted PostgreSQL/Supabase permissions still need deployment verification.

## Env vars
| name | purpose |
|---|---|
| AMANA_SIGNING_KEYS | JSON array of `{id,seedB64}` signing keys. Private seeds are server-only. |
| AMANA_ACTIVE_KEY_ID | Key id selected for new signatures; must exist in `AMANA_SIGNING_KEYS`. |
| NEXT_PUBLIC_AMANA_PUBLIC_KEYS | JSON object mapping key IDs to base64url public keys; bundled for offline verification. Keep retired keys here while their sheets remain valid. |
| AMANA_PRIVATE_KEY | Legacy Ed25519 seed (base64), kept for backward compatibility with older scripts/configuration. |
| NEXT_PUBLIC_AMANA_PUBLIC_KEY | Legacy public key (base64url); kept in the client bundle to verify old v1/v2 payloads. |
| PII_KEY | AES-256-GCM key (base64, 32 bytes) for student names |
| SESSION_SECRET | HMAC key for session cookies |
| DATABASE_URL | optional Postgres connection string |
| MIGRATION_DATABASE_URL | separate owner connection for migrations and setup scripts; never expose to runtime |
| AUTO_MIGRATE | set to `false` in production and run migrations as a deployment step |
| PII_RETENTION_DAYS | names are deleted this many days after exam approval (default 30). Run `npm run purge` from cron |
| MISMATCH_K | confident differences tolerated before "mismatch" (default 2; per-exam override in `exams.mismatch_k`) |

## Calibration against a real printed sheet
The shared geometry builder is in `src/config/sheet.ts`: it generates a JSON manifest for 1–100 questions, 2–4 columns, and 2–6 choice bubbles. New layouts persist that manifest in `sheet_layouts.manifest`; `sheets.layout_id` points to the immutable layout/manifest identifier. The PDF generator, live preview, synthetic renderer, and vision reader use the same manifest coordinates. Newly created layouts use a 44 mm QR with a four-module quiet zone; saved layouts keep their original QR geometry for correct reprints. Reader thresholds are in `src/config/app.ts`.
Open `/calibration`, upload a photo of a real printed sheet: green circles = bubbles read as marked, yellow = ambiguous. If circles are off the printed bubbles, adjust the numbers.

## Generating sheets and grading
From the admin dashboard, open **إعداد وطباعة بابل شيت** to set the subject, exam round/year, 1–100 multiple-choice questions, 3–6 choices (Arabic, Latin, or numeric), true/false mode, 2–4 columns, essay page/line counts, and demo watermark. The modal includes a live geometry preview and saved templates. Each serial is signed and bound to an immutable layout manifest. Each essay page has a QR signature binding the sheet serial, layout, and page number/total.

The control account opens **/control/answer-key**, selects the printed layout and records one answer key per layout. Multiple-choice answers are then graded automatically when the sheet reaches the grading desk; essay questions remain for manual grading. `POST /api/admin/sheets` issues a batch for a selected committee, and `GET /api/admin/sheets` reprints the selected exam's accessible issued sheets with their original layouts, limited by the caller's scope. Newly issued sheets use `EXAM3-COMMITTEE5-SEQ4-CHECK1` serials with a Luhn check digit; each committee's 1–9999 allocation range and next sequence are stored in the database. New QR signatures use `v2.<keyId>.<serial>.<signature>` (with optional layout/page fields); the verifier selects from the bundled public-key set and keeps legacy payloads valid.

To rotate a signing key, add its `{id,seedB64}` entry to `AMANA_SIGNING_KEYS`, set `AMANA_ACTIVE_KEY_ID`, and add its public key to `NEXT_PUBLIC_AMANA_PUBLIC_KEYS`; deploy the updated public bundle with the server configuration. Keep previous public keys bundled until every sheet signed by those keys is retired. `npm run keygen` prints a ready-to-paste single-key configuration.

Direct batch generation remains synchronous for the existing modal. The dashboard also creates persisted committee-print jobs with status/progress, downloadable artifacts, retry, and an `admin_audit_log` entry. Venue ZIP packaging is available through the API; the dashboard currently exposes committee PDFs. Lost/damaged replacement links are implemented: the old serial is voided, a replacement serial is allocated, the old/replacement relation is stored, and void/replacement events are added to the custody chain. Per-serial distribution custody remains quantity-based.

## Reconciliation
Open **مصالحة اللجان** from the admin dashboard (or `/dashboard/reconciliation`) to compare issued/printed, distributed, submitted, control-received, and grading-received totals per committee. “Issued/printed” counts sheet records created for PDF issuance; it does not confirm that a physical printer completed the job. A scoped admin records each distribution quantity; the system prevents totals exceeding issued sheets and stores an idempotent audit event with actor and time. The page is paginated (25 committees per page). A global admin can set the expected submission deadline; after it passes, a committee is flagged silent only if it has no custody events. Distribution is quantity-based, not a per-serial custody manifest.

## Lost/damaged sheet replacement
Administrators can use **استبدال ورقة تالفة/مفقودة** to void an issued serial and immediately issue a replacement PDF. The old serial is marked voided, an immutable replacement link is stored, the reason and approving actor are audited, and a replacement-issue event plus a void event are appended to the custody hash chain. If the old sheet already had a student binding, the binding data is linked to the replacement sheet; the old binding remains on the voided sheet for the audit trail.

## Security and administrative extras
`GET /api/auth/2fa` creates a TOTP setup secret and `POST /api/auth/2fa` enables it. Admin, control, grader, super-admin, and regional-admin accounts may require a six-digit TOTP code at login. The dashboard also exposes training mode, exceptional manual entry with a committee-head approval, and an Egypt governorate flag heatmap. `/api/admin/audit` provides paginated administrative audit entries; `/api/admin/manual-entry` records reason, approver, student code, hash-chain event, and a high-severity flag. Public objection pages provide a downloadable evidence/chain report PDF.

## Scale and recovery operations
Run `npm run print-worker` as a separate process to process queued PDF/ZIP jobs. Run `npm run refresh-summary` to refresh the `exam_committee_summary` table for dashboards. Set `REFRESH_EXAM_ID` to refresh one exam. `/api/health` reports database reachability and print-job queue counts. Offline bind, submit, and receive requests accept a stable `clientId` and replay the original result. Recovery codes are shown once after 2FA enrollment and consumed after use.

Hosted PostgreSQL partitioning is scripted as an operator recipe in `scripts/partition-postgres.sql`; it is intentionally not run automatically against PGlite or an unknown production schema. The migration is a SQL procedure and must be reviewed and executed as a deployment step.

`npm run load-test` creates a disposable in-memory PGlite database, inserts 200 committees and 10,000 sheets, validates the generated counts, and measures a grouped committee summary and a 100-sheet page. One isolated local run on Node v24.16.0 / Windows x64 measured 487.7 ms to seed, 8.3 ms median for the summary, and 4.8 ms median for the first page (five reads each; migration time excluded). This is a local functional/load smoke test, not a production capacity estimate; hosted Postgres, concurrent traffic, and image uploads are not represented.

## Layout
`src/lib/crypto` signature/AES/keys, `src/lib/hashchain.ts` chain + `verifyChain()`, `src/lib/vision` reader/compare/OpenCV pipeline/synthetic renderer,
`src/server/domain.ts` all authorization and flag logic, `src/app/api` routes, `public/sw.js` service worker, `scripts/e2e.mjs` real-browser check.

## Android application

For EdgeOne hosting, production database setup, GitHub Actions secrets, and Android releases, see [edgeone.md](./edgeone.md).

The Android wrapper loads the deployed Amana web application through Capacitor. Configure `AMANA_APP_URL` with the public HTTPS deployment URL before syncing or building. The app requires network access to use Amana; the bundled fallback only explains that the server is unreachable. Release metadata is cached in the app's Cache API, and a downloaded APK is stored in the app-private Android cache before the system installer opens it.

Capacitor 9 requires JDK 21 or later. The build compiles against the [Android API 37 SDK](https://developer.android.com/about/versions/17/setup-sdk) for the current AndroidX dependencies, while keeping target SDK at 36.

```bash
# Windows PowerShell; use your deployed HTTPS URL
$env:AMANA_APP_URL = "https://your-amana-deployment.example"
npm run android:sync
npm run android:open
npm run android:build
```

The APK is built by `.github/workflows/android-release.yml` when a `v*` tag is pushed or the workflow is run manually. With a release signing keystore configured, the workflow publishes that APK as a GitHub Release. Without it, it only uploads a debug APK artifact; debug builds are not suitable for updating a previously installed release.

Required GitHub Secrets:

| secret | purpose |
|---|---|
| `AMANA_APP_URL` | Public deployed web-app URL loaded by the Android WebView |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore, not the keystore text |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Android signing key alias |
| `ANDROID_KEY_PASSWORD` | Android signing key password |

Optional GitHub Secret: `UPDATE_RELEASE_TOKEN` is a fine-grained token with repository `contents: write`, used by the workflow to publish releases. If omitted, the workflow uses its built-in `GITHUB_TOKEN` with `contents: write`. The Android app never contains this token. This repository's public Releases are checked through `/api/mobile/release`; the APK download is public.

Generate the release keystore once and keep it securely backed up; losing it prevents updates to already-installed copies:

```powershell
keytool -genkeypair -v -keystore amana-release.jks -alias amana -keyalg RSA -keysize 2048 -validity 10000
$env:ANDROID_KEYSTORE_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\amana-release.jks"))
```

Copy the printed base64 value into the `ANDROID_KEYSTORE_BASE64` GitHub Secret and add the three password/alias values as separate secrets. Do not commit the keystore or base64 value. Keep the same keystore and secrets for every production release.

At startup, the app checks for a newer GitHub Release. Any newer release is mandatory: the app blocks access and automatically downloads its APK to the Android app cache before opening Android's installer. The user must approve installation in Android; it cannot be silent. If Android asks for permission to install apps from Amana, grant it and retry from the blocking update screen. `/mobile/update` remains available for checking the installed/latest versions. If the release check is unavailable, the app stays usable and retries on the next launch. The metadata endpoint caches GitHub's latest-release response for five minutes; the APK itself is not cached by the service worker.

## Demo in three minutes
Prerequisite: `npm install && npm run keygen` (put the generated keys and a unique `SEED_PASSWORD` in `.env.local`), then `npm run migrate && npm run seed && npm run samples && npm run build && npm start`.

1. **0:00 observer (phone width).** Open `http://localhost:3000/login`, sign in as `obs1`. Open "إدخال يدوي", paste a signed payload from `scripts/e2e.mjs`'s `payload()` helper (or scan the QR on a printed sheet), type the student code and name, press "ربط". Then photograph the sheet with the camera button. Two cards appear: bound, then submitted, each with a fingerprint hash.
2. **0:40 forgery.** Paste the same payload with one character of the signature changed, press "تحقق". The app answers "مرفوضة" without asking the server: verification is local, Ed25519, on the public key shipped in the bundle.
3. **1:00 offline.** In DevTools set Network to Offline, reload. The service worker serves the shell. Bind another serial: the card says it will be sent when the connection returns. Go back online; the queue drains and the card turns green.
4. **1:30 control desk (desktop).** Sign in as `control1`, open **استلام أوراق الكنترول**, and upload `public/samples/sample-100001-b.png`: "مطابقة: الورقة سليمة". Then upload `sample-SWAPPED-qr100002-paper100001.png`: the QR says 100002 while the paper is 100001's answers and code, and the desk gets "عدم تطابق" with the differing question numbers and a high-severity flag. Nothing is silently accepted.
5. **2:15 grading and the dashboard.** Sign in as `control1` and enter the answer key from `/control/answer-key`. Sign in as `grader1` and upload `sample-100001-c.png`; the multiple-choice grade appears automatically when the key is set. Sign in as `admin`, open `/dashboard`: committee progress, open flags, anomalies, the recent timeline, and grade totals. Press "التحقق من سلامة السلسلة" to verify the custody chain.
6. **2:45 student side.** Open `/dashboard/report` and print it (a clean document with a signature block). Copy a receipt link from the dashboard data or open `/r/<token>`: submission time, committee, the student's own code, a QR to the same page, the paper's path, and a link to the objection view, which shows every stored fingerprint, the questions that differ between stages, the evidence image and the chain hashes.
7. **3:00 tamper.** Edit one custody row in the database (`UPDATE custody_events SET payload = ... WHERE seq = 3`), press the verify button again: the dashboard reports the exact broken event number.

## Honest notes
- The sample photos are rendered from the sheet geometry, not real camera photos. Real paper, real pencil and real phone cameras are the main open risk; `/calibration` is the tool for that.
- Grades come only from the answer key and the stored answer vector. Nothing is pre-filled and no result is hardcoded.
- The normal seed demonstrates one exam with a small set of committees. `npm run load-test` separately exercises a disposable in-memory dataset of 200 committees and 10,000 sheets; it does not establish hosted-database or nationwide production capacity. A hash chain can expose recorded changes, but cannot by itself prevent coordinated misconduct.

## What is and is not done
See STATUS.md.
