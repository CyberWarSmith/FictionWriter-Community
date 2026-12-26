/**
 * Keys for AI services. A key is either held in memory until the program closes, or, if the author asks,
 * kept encrypted for this Windows user by Windows itself (the Data Protection API). There is no other place, and
 * no unencrypted fallback. The window can say that a key exists, but the key is never sent back to it.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface Protector { readonly name: string; readonly available: boolean; readonly protect: (plain: string) => string; readonly unprotect: (blob: string) => string }

function dpapi(mode: "Protect" | "Unprotect", input: Buffer): Buffer {
  const exe = path.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // The text travels through standard input, never on a command line, where other programs could see it.
  const script = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${mode}($b,[Text.Encoding]::UTF8.GetBytes('FictionWriter-1'),'CurrentUser')))`;
  const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { input: input.toString("base64"), windowsHide: true, timeout: 30_000, encoding: "utf8" });
  if (r.status !== 0 || !r.stdout) throw new Error("KEY_STORE_FAILED: Windows could not protect or read the key");
  return Buffer.from(r.stdout, "base64");
}
export const windowsProtector: Protector = {
  name: "Windows, for your Windows account only", available: process.platform === "win32",
  protect: (p) => dpapi("Protect", Buffer.from(p, "utf8")).toString("base64"),
  unprotect: (b) => dpapi("Unprotect", Buffer.from(b, "base64")).toString("utf8"),
};

export class Secrets {
  private readonly held = new Map<string, string>();
  constructor(private readonly dir: string, private readonly protector: Protector = windowsProtector) {}
  private file(id: string): string { if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error("KEY_ID_INVALID"); return path.join(this.dir, "keys", `${id}.dat`); }
  get canKeep(): boolean { return this.protector.available; }
  set(id: string, key: string, keep: boolean): void {
    const k = key.trim();
    if (!k || k.length > 4000 || /[\r\n]/.test(k)) throw new Error("KEY_INVALID: that does not look like a key");
    const f = this.file(id);
    if (keep) {
      if (!this.canKeep) throw new Error("KEY_STORE_FAILED: this computer has no protected place for keys that this program can use. You can enter the key each time instead");
      const blob = this.protector.protect(k);
      if (this.protector.unprotect(blob) !== k) throw new Error("KEY_STORE_FAILED: the key did not read back correctly, so it was not kept");
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, blob);
    } else fs.rmSync(f, { force: true });
    this.held.set(id, k);
  }
  state(id: string): "none" | "this-session" | "kept" { return fs.existsSync(this.file(id)) ? "kept" : this.held.has(id) ? "this-session" : "none"; }
  get(id: string): string | null {
    const h = this.held.get(id);
    if (h) return h;
    const f = this.file(id);
    if (!fs.existsSync(f)) return null;
    let k: string;
    try { k = this.protector.unprotect(fs.readFileSync(f, "utf8")); } catch { throw new Error("KEY_UNREADABLE: Windows could not open the saved key. This happens when it was saved by another Windows account. Enter it again in Settings"); }
    this.held.set(id, k);
    return k;
  }
  forget(id: string): void { this.held.delete(id); fs.rmSync(this.file(id), { force: true }); }
}
