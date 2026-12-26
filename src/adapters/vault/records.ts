/**
 * Record schemas for FW-VAULT-1. Each reader takes a parsed FW-YAML-1 node and
 * returns either a typed record or field errors. No coercion: integers must be written as
 * plain digits; every other value is a string; unknown keys are errors (they would otherwise
 * be silently ignored and the author would believe a check exists).
 */
import type { YamlMap, YamlNode } from "./yaml.js";

export class FieldError extends Error {
  constructor(readonly line: number, readonly field: string, readonly reason: string) {
    super(`${field}: ${reason}`);
  }
}

export function asMap(node: YamlNode, field: string): YamlMap {
  if (node.kind !== "map") throw new FieldError(node.line, field, "expected a mapping");
  return node;
}

export function checkKeys(map: YamlMap, allowed: readonly string[], where: string): void {
  for (const [k] of map.entries) {
    if (!allowed.includes(k)) throw new FieldError(map.keyLines.get(k) ?? map.line, `${where}.${k}`, "unknown field");
  }
}

export function str(map: YamlMap, key: string, where: string): string {
  const n = map.entries.get(key);
  if (!n) throw new FieldError(map.line, `${where}.${key}`, "required");
  if (n.kind !== "scalar" || n.empty || n.value.trim() === "") throw new FieldError(n.line, `${where}.${key}`, "must be nonblank text");
  return n.value;
}

export function optStr(map: YamlMap, key: string, where: string): string | null {
  return map.entries.has(key) ? str(map, key, where) : null;
}

export function int(map: YamlMap, key: string, where: string, positive = false): number {
  const n = map.entries.get(key);
  if (!n) throw new FieldError(map.line, `${where}.${key}`, "required");
  if (n.kind !== "scalar" || n.quoted || !/^-?\d{1,9}$/.test(n.value)) throw new FieldError(n.line, `${where}.${key}`, "must be a whole number written without quotes");
  const v = Number(n.value);
  if (positive && v < 1) throw new FieldError(n.line, `${where}.${key}`, "must be 1 or more");
  return v;
}

export function optInt(map: YamlMap, key: string, where: string): number | null {
  return map.entries.has(key) ? int(map, key, where) : null;
}

export function strList(map: YamlMap, key: string, where: string): string[] | null {
  const n = map.entries.get(key);
  if (!n) return null;
  if (n.kind === "scalar" && n.empty) return [];
  if (n.kind !== "seq") throw new FieldError(n.line, `${where}.${key}`, "expected a list");
  return n.items.map((it, i) => {
    if (it.kind !== "scalar" || it.value.trim() === "") throw new FieldError(it.line, `${where}.${key}[${i}]`, "must be nonblank text");
    return it.value;
  });
}

export function enumStr<T extends string>(map: YamlMap, key: string, where: string, values: readonly T[]): T {
  const v = str(map, key, where);
  if (!(values as readonly string[]).includes(v)) throw new FieldError(map.keyLines.get(key) ?? map.line, `${where}.${key}`, `must be one of ${values.join(", ")}`);
  return v as T;
}

export function seqOfMaps(node: YamlNode, where: string): YamlMap[] {
  if (node.kind === "map" && node.entries.size === 0) return [];
  if (node.kind !== "seq") throw new FieldError(node.line, where, "expected a list of records");
  return node.items.map((it, i) => asMap(it, `${where}[${i}]`));
}

export function strMap(map: YamlMap, key: string, where: string): Record<string, string> | null {
  const n = map.entries.get(key);
  if (!n) return null;
  const m = asMap(n, `${where}.${key}`);
  const out: Record<string, string> = {};
  for (const [k] of m.entries) out[k] = str(m, k, `${where}.${key}`);
  return out;
}
