import { prisma } from "../src/lib/db";
import { backfillWeeklySettlementsFromHistory } from "../src/lib/hero-power-settlement";

async function main() {
  const resetBackfill = process.argv.includes("--reset-backfill");
  const result = await backfillWeeklySettlementsFromHistory({ resetBackfill });
  console.log(
    `[backfill-weekly-settlements] deleted=${result.deleted} scannedGroups=${result.scannedGroups} created=${result.created} updated=${result.updated}`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-weekly-settlements] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
