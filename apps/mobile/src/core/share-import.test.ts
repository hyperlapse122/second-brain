import { describe, expect, it } from "vitest";
import type { OutboxItem } from "./outbox";
import { importShareQueue, type ShareQueue } from "./share-import";

const key = (n: number) => `0b6c2a9e-3f1d-4c8a-9b21-5e7d0f4a6c3${n}`;
const text = (n: number) => ({ v: 1, key: key(n), at: "2026-12-22T01:02:03.004Z", source: "ios-share", content: `글 ${n}` });
const file = (n: number) => ({ ...text(n), file: { name: "[공지] 일정.pdf", mimeType: "application/pdf", size: 1 } });

function setup(records: Record<string, unknown>, abandoned: string[] = []) {
  const entries = new Map(Object.entries(records));
  const outbox = new Map<string, OutboxItem>();
  const files = new Set<string>();
  const queue: ShareQueue = {
    entries: () => [...entries.keys()].map((name) => ({ name, abandoned: abandoned.includes(name) })),
    async record(name) {
      if (entries.get(name) === undefined) throw new Error("no item.json");
      return entries.get(name);
    },
    async keepFile(_name, item) {
      files.add(item.key);
    },
    insert(item) {
      if (!outbox.has(item.key)) outbox.set(item.key, item);
    },
    remove: (name) => void entries.delete(name),
  };
  return { entries, outbox, files, queue };
}

const full = async () => {
  throw new Error("ENOSPC");
};

describe("importShareQueue", () => {
  it("moves items and their files into the outbox", async () => {
    const { entries, outbox, files, queue } = setup({ [key(1)]: text(1), [key(2)]: file(2) });
    expect(await importShareQueue(queue)).toEqual([]);
    expect([...outbox.keys()]).toEqual([key(1), key(2)]);
    expect([...files]).toEqual([key(2)]);
    expect(entries.size).toBe(0);
  });

  it("reports an item it could not keep, takes the others, and takes it on a later run", async () => {
    const { entries, outbox, queue } = setup({ [key(1)]: file(1), [key(2)]: text(2) });
    expect(await importShareQueue({ ...queue, keepFile: full })).toMatchObject([{ name: key(1) }]);
    expect([...outbox.keys()]).toEqual([key(2)]);
    expect([...entries.keys()]).toEqual([key(1)]);
    expect(await importShareQueue(queue)).toEqual([]);
    expect([...outbox.keys()]).toEqual([key(2), key(1)]);
  });

  it("reports a record it cannot read or that says what went wrong, and leaves it for the owner", async () => {
    const { entries, queue } = setup({ broken: undefined, odd: { v: 1 }, large: { problem: "10MB보다 큰 파일" } });
    const problems = await importShareQueue(queue);
    expect(problems.map((problem) => problem.name)).toEqual(["broken", "odd", "large"]);
    expect(problems[2]!.message).toBe("10MB보다 큰 파일");
    expect(entries.size).toBe(3);
  });

  it("imports an entry it could not delete only once", async () => {
    const { outbox, queue } = setup({ [key(1)]: text(1) });
    const stuck: ShareQueue = {
      ...queue,
      remove() {
        throw new Error("EPERM");
      },
    };
    expect(await importShareQueue(stuck)).toEqual([]);
    expect(await importShareQueue(stuck)).toEqual([]);
    expect(outbox.size).toBe(1);
  });

  it("leaves what is still being written and reports what was abandoned", async () => {
    const { entries, outbox, queue } = setup({ ".tmp-new": text(1), ".tmp-old": text(2) }, [".tmp-old"]);
    expect(await importShareQueue(queue)).toMatchObject([{ name: ".tmp-old" }]);
    expect(entries.size).toBe(2);
    expect(outbox.size).toBe(0);
  });
});
