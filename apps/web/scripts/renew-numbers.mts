// The daily renewal of platform-supplied numbers (SPEC-platform.md, "Platform-supplied numbers"): each number whose
// rent is due is charged a month from its workspace's credits, or taken from the workspace at once when they can't
// cover it; and numbers given back are unassigned from the sub-account on Vobiz, asked again each run until Vobiz's
// 15-day cool-off ends, then back in stock. Safe to run more than once a day: a period is charged once.
//
//   npx tsx scripts/renew-numbers.mts      → prints {"renewed", "released", "release_pending", "settled", "skipped", "calls_closed"} as JSON
//
// Run from apps/web once a day (e.g. cron `15 3 * * *`), with the dashboard's settings: it reads the repo-root .env
// like the dashboard does. tsx comes with drizzle-kit and resolves the app's @/ imports.
import { db } from "@/db";
import { renewalsReady, renewDueNumbers } from "@/server/telephony/numbers";

try {
  if (!(await renewalsReady())) {
    console.error(
      "due_managed_numbers or stale_managed_calls can't see every workspace yet. After all migrations, as the database superuser, run " +
        "infra/postgres/route-phone-number.sql (see SPEC-platform.md).",
    );
    process.exitCode = 1;
  } else console.log(JSON.stringify(await renewDueNumbers()));
} finally {
  await db.$client.end();
}
