import { z } from "zod";
import { NOTE_KINDS, NOTE_STATUSES } from "../../db/schema.ts";
import type { Access } from "../../domain/access.ts";

export const GET_CHARS = 6000;
export const kind = z.enum(NOTE_KINDS);
export const status = z.enum(NOTE_STATUSES);
export const workspace = z.string().optional().describe("Workspace slug or id. Omit to use the default workspace (for reads: every workspace you may access).");
export const due = z.string().describe("ISO 8601 date or date-time, such as 2026-12-31 or 2026-12-31T09:00:00+09:00");

export interface Output {
  text: string;
  data?: Record<string, unknown>;
}

export interface ToolConfig<S extends z.ZodObject<z.ZodRawShape>> {
  title: string;
  description: string;
  input: S;
  write?: boolean;
  manage?: boolean;
  when?: boolean;
  idempotent?: boolean;
  destructive?: boolean;
  alwaysLoad?: boolean;
}

export type ToolFn = <S extends z.ZodObject<z.ZodRawShape>>(name: string, config: ToolConfig<S>, run: (args: z.infer<S>) => Promise<Output>) => void;

export interface ToolContext {
  access: Access;
  tool: ToolFn;
}
