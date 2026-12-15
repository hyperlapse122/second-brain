import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../../migrations/${file}`, import.meta.url), "utf8");
const perWorkspace = read("0014_inbound_email_per_workspace.sql");
const dropLegacy = read("0016_drop_legacy_inbound_email.sql");

function migrated() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL, updated_at integer NOT NULL)");
  db.exec(`INSERT INTO settings VALUES ('inbound_email', '{"allow":["a@x.com"],"workspaceId":"ws_w"}', 1)`);
  db.exec(perWorkspace);
  db.exec(dropLegacy);
  const rows = () => db.prepare("SELECT key, value FROM settings ORDER BY key").all();
  return { db, rows };
}

describe("0016_drop_legacy_inbound_email", () => {
  it("removes the global row and keeps the per-workspace row", () => {
    const { rows } = migrated();
    expect(rows()).toEqual([{ key: "inbound_email:ws_w", value: '{"allow":["a@x.com"],"containerId":null}' }]);
  });

  it("stops mirroring a write to the global row", () => {
    const { db, rows } = migrated();
    db.exec(`INSERT INTO settings VALUES ('inbound_email', '{"allow":["b@x.com"],"workspaceId":"ws_other"}', 2)`);
    expect(rows().map((row) => (row as { key: string }).key)).toEqual(["inbound_email", "inbound_email:ws_w"]);
  });

  it("keeps the per-workspace row when the global row's destination changes", () => {
    const { db, rows } = migrated();
    db.exec(`INSERT INTO settings VALUES ('inbound_email', '{"allow":["a@x.com"],"workspaceId":"ws_w"}', 2)`);
    db.exec(`UPDATE settings SET value = '{"allow":["b@x.com"],"workspaceId":"ws_other"}' WHERE key = 'inbound_email'`);
    expect(rows()).toContainEqual({ key: "inbound_email:ws_w", value: '{"allow":["a@x.com"],"containerId":null}' });
    expect(rows()).not.toContainEqual(expect.objectContaining({ key: "inbound_email:ws_other" }));
  });

  it("changes nothing when run again", () => {
    const { db, rows } = migrated();
    const before = rows();
    db.exec(dropLegacy);
    expect(rows()).toEqual(before);
  });
});
