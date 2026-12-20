import { prisma } from "../src/lib/db";
import { backfillWeeklySettlementsFromHistory } from "../src/lib/hero-power-settlement";

async function main() {
  const result = await backfillWeeklySettlementsFromHistory();
  console.log(
    `[backfill-weekly-settlements] scannedGroups=${result.scannedGroups} created=${result.created} updated=${result.updated}`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-weekly-settlements] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
