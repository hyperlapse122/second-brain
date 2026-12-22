import { isEligible, type OutboxItem } from "./outbox";

/** A server as the owner typed it, without the scheme. */
export const serverName = (origin: string): string => origin.replace(/^https?:\/\//, "");

/** Whether the item goes to the server signed in to, `signedInTo`. One with no server yet goes to the next. */
export const isForServer = (item: OutboxItem, signedInTo: string | null): boolean => signedInTo !== null && (item.origin ?? signedInTo) === signedInTo;

/** Why an item is still on the device. */
export function outboxStatus(item: OutboxItem, signedInTo: string | null): string {
  if (item.state.kind === "failed" && !isEligible(item)) return item.state.message;
  if (!isForServer(item, signedInTo)) return item.origin === null ? "로그인하면 보내요" : `${serverName(item.origin)}에 로그인하면 보내요`;
  if (item.state.kind === "failed") return item.state.message;
  return item.state.kind === "sending" ? "보내는 중이에요" : "보내기를 기다려요";
}
