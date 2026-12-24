import { z } from "zod";

/**
 * Client-side record validation (C01 second boundary): a malformed row in a
 * snapshot or delta is skipped (and logged) instead of being inserted into
 * IndexedDB where it would crash components. The server validates first;
 * this guards against old servers and anything else on the wire.
 */

const iso = z
  .string()
  .min(1)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: "not a valid timestamp" });
const clockMap = z.record(z.string(), z.number());
const tagClocks = z.record(z.string(), z.object({ a: z.number(), r: z.number().optional() }));
const crdt = z.array(z.object({ p: z.string(), c: z.string(), d: z.literal(1).optional() }));
const meta = { _v: z.number().optional(), _f: clockMap.optional() };

const rowSchemas: Record<string, z.ZodType> = {
  projects: z
    .object({
      id: z.string().min(1),
      name: z.string(),
      description: z.string().optional(),
      descriptionCrdt: crdt.optional(),
      color: z.string().optional(),
      icon: z.string().optional(),
      tagIds: z.array(z.string()).optional(),
      tagClocks: tagClocks.optional(),
      sortOrder: z.string().optional(),
      createdAt: iso,
      updatedAt: iso,
      archivedAt: iso.optional(),
      ...meta,
    })
    .loose(),
  tasks: z
    .object({
      id: z.string().min(1),
      projectId: z.string().min(1),
      title: z.string(),
      status: z.enum(["backlog", "ready", "focus", "done"]),
      priority: z.enum(["none", "low", "medium", "high", "critical"]),
      difficulty: z.enum(["easy", "medium", "hard", "brutal", "boss"]).optional(),
      tagIds: z.array(z.string()),
      dueDate: z
        .string()
        .refine((v) => !Number.isNaN(Date.parse(v)), { message: "not a valid date" })
        .optional(),
      recurrence: z
        .object({
          freq: z.enum(["daily", "weekly", "monthly"]),
          interval: z.number().int().min(1).max(365),
        })
        .optional(),
      recurringSourceId: z.string().optional(),
      recurrenceSpawnedThrough: z.string().optional(),
      recurrencePausedUntil: z.string().optional(),
      sortOrder: z.union([z.string(), z.number()]),
      createdAt: iso,
      updatedAt: iso,
      ...meta,
    })
    .loose(),
  tags: z
    .object({
      id: z.string().min(1),
      name: z.string(),
      color: z.string().optional(),
      createdAt: iso,
      ...meta,
    })
    .loose(),
  focusSessions: z
    .object({
      id: z.string().min(1),
      taskId: z.string().min(1),
      projectId: z.string().min(1),
      startedAt: iso,
      endedAt: iso.optional(),
      durationMs: z.number().nonnegative().optional(),
      ...meta,
    })
    .loose(),
  taskActivities: z
    .object({ id: z.string().min(1), taskId: z.string().min(1), type: z.string(), createdAt: iso, ...meta })
    .loose(),
  attachments: z
    .object({
      id: z.string().min(1),
      taskId: z.string().min(1),
      projectId: z.string().min(1),
      name: z.string(),
      mimeType: z.string(),
      size: z.number().nonnegative(),
      storageKey: z.string().min(1),
      createdAt: iso,
      commentId: z.string().optional(),
      ...meta,
    })
    .loose(),
  comments: z
    .object({
      id: z.string().min(1),
      taskId: z.string().min(1),
      projectId: z.string().min(1),
      authorId: z.string().optional(),
      authorName: z.string().optional(),
      text: z.string(),
      createdAt: iso,
      editedAt: iso.optional(),
      ...meta,
    })
    .loose(),
  settings: z.object({ key: z.string().min(1), value: z.unknown(), ...meta }).loose(),
};

export function validateRemoteRow(table: string, row: unknown): boolean {
  const schema = rowSchemas[table];
  if (!schema) return false;
  const result = schema.safeParse(row);
  if (!result.success) {
    console.warn(`[focus-sync] skipped malformed ${table} row from server:`, result.error.message);
  }
  return result.success;
}
