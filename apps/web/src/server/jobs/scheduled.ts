import { withQueryBudget } from "../db/query-budget.ts";
import { CRON } from "../../shared/cron.ts";
import { enrichPending } from "../domain/enrich.ts";
import { syncDueIntegrations } from "../integrations/service.ts";
import { purgeTrash, runWeeklyReviews } from "./maintenance.ts";
import { sendDueReminders } from "./reminders.ts";


async function step(name: string, job: () => Promise<unknown>): Promise<void> {
  try {
    console.log(`cron ${name}`, await job());
  } catch (error) {
    console.error(`cron ${name} failed`, error);
  }
}

export function runScheduled(cron: string, at: number): Promise<void> {
  return withQueryBudget(() => run(cron, at));
}

async function run(cron: string, at: number): Promise<void> {
  switch (cron) {
    case CRON.frequent:
      await step("reminders", () => sendDueReminders(at));
      await step("enrich", () => enrichPending());
      await step("integrations", () => syncDueIntegrations());
      return;
    case CRON.nightly:
      await step("purge-trash", () => purgeTrash(at));
      return;
    case CRON.weekly:
      await step("weekly-review", () => runWeeklyReviews(at));
      return;
    default:
      console.warn("cron: no job for schedule", cron);
  }
}
