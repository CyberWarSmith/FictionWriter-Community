/**
 * Confirmations. An act that only the author may perform needs a token that this program issued together
 * with the exact thing it showed. The token works once, for that act on that content, for a limited time. If the
 * thing has changed since, the token does not fit. It shows that the act came from this window, not who was sitting
 * at it. Tokens are never given to an AI model or to an outside assistant.
 */
import { createHash, randomBytes } from "node:crypto";
import { AuthorPresence } from "../adapters/vault/authoring.js";

export const digest = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const LIFE_MS = 60 * 60_000;

export class Confirmations {
  private readonly live = new Map<string, { act: string; content: string; until: number }>();
  constructor(private readonly now: () => number = Date.now) {}
  issue(act: string, content: unknown): string {
    if (this.live.size > 4000) for (const [k, v] of this.live) if (v.until < this.now() || this.live.size > 3000) this.live.delete(k);
    const t = randomBytes(24).toString("base64url");
    this.live.set(t, { act, content: digest(content), until: this.now() + LIFE_MS });
    return t;
  }
  /** Uses the token up, whether or not it fits. */
  use(token: unknown, act: string, content: unknown): AuthorPresence {
    const t = typeof token === "string" ? token : "";
    const c = this.live.get(t);
    this.live.delete(t);
    if (!c) throw new Error("CONFIRMATION_NEEDED: this was already used or was not shown to you in this window. Look at it again and confirm once more");
    if (c.until < this.now()) throw new Error("CONFIRMATION_EXPIRED: that was shown to you more than an hour ago. Look at it again and confirm once more");
    if (c.act !== act || c.content !== digest(content)) throw new Error("CONFIRMATION_STALE: this has changed since it was shown to you. Look at it again and confirm once more");
    return AuthorPresence.fromAppConfirmation(t, t);
  }
}
