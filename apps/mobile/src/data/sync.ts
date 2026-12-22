import { drain } from "./outbox";
import { importShares } from "./shares";

/** Takes in what was shared, then sends what is waiting. */
export async function sync(): Promise<void> {
  await importShares();
  await drain();
}
