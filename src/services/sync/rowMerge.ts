import type { TagClocks, TextCrdtElement } from "../../shared/types";
import { mergeCrdt, textOf } from "../textCrdt";

type Row = Record<string, unknown>;

/**
 * Client mirror of the server's field-LWW merge (merge.go), used to rebase
 * a still-pending local edit onto a merged server row (R03): each field is
 * taken from whichever side wrote it later, the server winning ties -
 * exactly the outcome the server itself would produce.
 */
export function mergeLwwRows(server: Row, local: Row): Row {
  const serverClocks = (server._f as Record<string, number> | undefined) ?? {};
  const localClocks = (local._f as Record<string, number> | undefined) ?? {};
  const fields = new Set([
    ...Object.keys(server),
    ...Object.keys(local),
    ...Object.keys(serverClocks),
    ...Object.keys(localClocks),
  ]);
  fields.delete("_f");
  fields.delete("_v");

  const merged: Row = {};
  const mergedClocks: Record<string, number> = {};
  for (const f of fields) {
    const st = serverClocks[f] ?? 0;
    const ct = localClocks[f] ?? 0;
    const src = ct > st ? local : server;
    if (f in src) merged[f] = src[f];
    mergedClocks[f] = Math.max(st, ct);
  }

  const sCrdt = server.descriptionCrdt as TextCrdtElement[] | undefined;
  const lCrdt = local.descriptionCrdt as TextCrdtElement[] | undefined;
  if (Array.isArray(sCrdt) && Array.isArray(lCrdt)) {
    const combined = mergeCrdt(sCrdt, lCrdt);
    merged.descriptionCrdt = combined;
    const text = textOf(combined);
    if (text === "") delete merged.description;
    else merged.description = text;
  }

  const sTags = server.tagClocks as TagClocks | undefined;
  const lTags = local.tagClocks as TagClocks | undefined;
  if (sTags && lTags) {
    const clocks: TagClocks = {};
    const members: string[] = [];
    for (const id of new Set([...Object.keys(sTags), ...Object.keys(lTags)])) {
      const a = Math.max(sTags[id]?.a ?? 0, lTags[id]?.a ?? 0);
      const r = Math.max(sTags[id]?.r ?? 0, lTags[id]?.r ?? 0);
      clocks[id] = r > 0 ? { a, r } : { a };
      if (a >= r && a > 0) members.push(id);
    }
    merged.tagClocks = clocks;
    merged.tagIds = members;
  }

  merged._f = mergedClocks;
  return merged;
}
