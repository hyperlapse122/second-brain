import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const sql = readFileSync(new URL("../../../migrations/0012_teams_chat_triage_model.sql", import.meta.url), "utf8");

function migrate(rows: Array<[string, string, unknown]>) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE integrations (id text PRIMARY KEY, provider text NOT NULL, config text NOT NULL DEFAULT '{}')");
  const insert = db.prepare("INSERT INTO integrations (id, provider, config) VALUES (?, ?, ?)");
  for (const [id, provider, config] of rows) insert.run(id, provider, JSON.stringify(config));
  const read = () => Object.fromEntries((db.prepare("SELECT id, config FROM integrations").all() as Array<{ id: string; config: string }>).map((r) => [r.id, JSON.parse(r.config)]));
  return { db, read };
}

describe("0012_teams_chat_triage_model", () => {
  const rows: Array<[string, string, unknown]> = [
    ["bare", "teams", { tenantId: "t" }],
    ["partial", "teams", { chat: { triage: { threshold: 0.7 } } }],
    ["all", "teams", { chat: { triage: { mode: "all", instructions: "x" } } }],
    ["mail", "m365", { mail: { triage: { mode: "heuristic" } } }],
    ["nullChat", "teams", { chat: null }],
    ["stringChat", "teams", { chat: "x" }],
    ["nullTriage", "teams", { chat: { triage: null, other: 1 } }],
  ];

  it("sets chat.triage.mode to model on every Teams row, keeps its other fields, and leaves other providers alone", () => {
    const { db, read } = migrate(rows);
    db.exec(sql);
    expect(read()).toEqual({
      bare: { tenantId: "t", chat: { triage: { mode: "model" } } },
      partial: { chat: { triage: { threshold: 0.7, mode: "model" } } },
      all: { chat: { triage: { mode: "model", instructions: "x" } } },
      mail: { mail: { triage: { mode: "heuristic" } } },
      nullChat: { chat: { triage: { mode: "model" } } },
      stringChat: { chat: { triage: { mode: "model" } } },
      nullTriage: { chat: { triage: { mode: "model" }, other: 1 } },
    });
  });

  it("skips a row whose config is not valid JSON instead of failing", () => {
    const { db } = migrate([]);
    db.exec("INSERT INTO integrations (id, provider, config) VALUES ('broken', 'teams', 'not json')");
    db.exec(sql);
    expect(db.prepare("SELECT config FROM integrations").get()).toEqual({ config: "not json" });
  });

  it("gives the same result when it runs twice", () => {
    const { db, read } = migrate(rows);
    db.exec(sql);
    const once = read();
    db.exec(sql);
    expect(read()).toEqual(once);
  });
});
