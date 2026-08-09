import { db } from "../db/database";
import { DEFAULT_SETTINGS, type AppSettings } from "../shared/types";

const KEY = "app";

export async function getSettings(): Promise<AppSettings> {
  const row = await db.settings.get(KEY);
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<AppSettings>) ?? {}) };
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  const current = await getSettings();
  await db.settings.put({ key: KEY, value: { ...current, ...patch } });
}
