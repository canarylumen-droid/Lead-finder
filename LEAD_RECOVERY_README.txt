LEAD FINDER — RECOVERED LEADS
Generated: 2026-12-28

ALSO RESTORED INSIDE THE APP
  Session #562 "Recovered archive — Dec 2026" was added to the main local account
  (user id 1 / test@leadfinder.local) with the 114 deleted leads. It is a normal
  completed session in the Dashboard, so they are visible/downloadable again.

MAIN CSV (open this one)
  Desktop:  C:\Users\Desire\Desktop\LeadFinder_ALL_RECOVERED_LEADS_2026-12-28.csv
  Project:  C:\Users\Desire\Desktop\Lead Finder\LeadFinder_ALL_RECOVERED_LEADS_2026-12-28.csv

WHAT IS INSIDE
  288 lead records in one CSV
  - 173 records still live in the app database (every user/session, not just one account)
  - 115 deleted/older records recovered from local exports and the deleted dashboard page
  - 285 have an email address; 120 are marked with a Quality Flag (junk/free-mail/off-target)
    so you can filter them out in Excel instead of losing them again.

RECOVERY SOURCES
  1. Live embedded database (.pgdata) — 173 records
  2. Deleted dashboard session rows (the 50 rows visible in "1-50 of 82") — 50 records
  3. Downloads export: emails_only_leads_healthcare_1_2026-12-23.csv — 28 records
  4. Downloads export: leads_healthcare_364_2026-12-22.csv — 32 records
  5. Downloads export: emails_only_leads_AI_365_2026-12-22.csv — 11 records
  6. Downloads export: emails_only_all_leads_2026-12-22.csv — 1 record
  7. Server log saved-lead lines — 6 records (already in the database)

  Deduplication: database rows keep their real lead IDs (so repeated runs are visible as
  separate records). Recovered exports/pastes are merged into a database row when the email
  matches; otherwise they are added once.

WHAT COULD NOT BE RECOVERED
  - The deleted database IDs 6..468 contain 295 missing IDs, but only the records above had
    data somewhere on this PC. The remaining rows were physically deleted and vacuumed out of
    PGlite; they are not in the database heap, WAL, server logs (logs are truncated on every
    restart), browser cache, Recycle Bin, or Downloads.
  - 32 of the 82 rows from that deleted dashboard page were never in any file we could find
    (only the first 50 rows were visible in the screenshot/paste). They cannot be rebuilt
    without inventing data, so they are not in this CSV.

FUTURE DELETES
  The app now writes a JSON backup to  <project>\backups\before-delete-user-<id>-<timestamp>.json
  BEFORE any "delete all leads" action, so the next accidental wipe can be restored.

COLUMNS
  Status ("live in app" / "recovered"), Lead ID, Session ID, User, Source, Name, Firm,
  Contact Person/Role, Investor Type, Email + type/status/verified/source, Phone,
  Website, LinkedIn/Twitter/Crunchbase/AngelList, City/Country, Stages/Sectors/Check Size,
  Pitch form, Bio, Quality Flags, Recovered From.
