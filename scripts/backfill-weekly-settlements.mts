import { prisma } from "../src/lib/db";
import {
  backfillMonthlySettlementsFromHistory,
  backfillWeeklySettlementsFromHistory,
} from "../src/lib/hero-power-settlement";

async function main() {
  const resetBackfill = process.argv.includes("--reset-backfill");
  const weekly = await backfillWeeklySettlementsFromHistory({ resetBackfill });
  console.log(
    `[backfill-weekly-settlements] deleted=${weekly.deleted} scannedGroups=${weekly.scannedGroups} created=${weekly.created} updated=${weekly.updated} prunedW=${weekly.prunedWeeks} prunedM=${weekly.prunedMonths}`,
  );
  const monthly = await backfillMonthlySettlementsFromHistory();
  console.log(
    `[backfill-monthly-settlements] scanned=${monthly.scanned} created=${monthly.created} updated=${monthly.updated} prunedM=${monthly.prunedMonths}`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-weekly-settlements] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
