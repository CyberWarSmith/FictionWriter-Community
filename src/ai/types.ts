/**
 * The provider-neutral AI connection interface, version 1.
 *
 * The engine and the author's files never depend on this layer. A connection is an optional service that is
 * given some text and returns some text. Everything a provider returns is untrusted data: it is shown to the
 * author, never executed, and never saved into a manuscript without the author's decision.
 *
 * One connection and one model are active at a time. Nothing here chooses a model, retries a request that may
 * cost money, or moves a request to another provider.
 */
export const AI_INTERFACE_VERSION = 1;

export const PROVIDER_IDS = ["anthropic", "openai", "gemini", "openrouter", "openai-compatible", "ollama", "lmstudio"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Where the text goes, as far as this program can establish it. */
export type Privacy =
  | "remote" // sent over the internet to a service
  | "this-computer" // sent to a program on this computer; that program decides what happens next
  | "local-network"; // sent to another machine on a private network address

export interface Connection {
  readonly id: string;
  readonly provider: ProviderId;
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string | null;
  /** Set by the author when the program cannot find it out. */
  readonly contextTokens: number | null;
  readonly maxOutputTokens: number | null;
}

/** The key is passed separately and only for the duration of a call. It is never part of a Connection. */
export type Secret = string | null;

export interface Message { readonly role: "user" | "assistant"; readonly text: string }

export interface GenerateRequest {
  readonly instructions: string;
  readonly messages: readonly Message[];
  readonly maxOutputTokens: number;
  readonly signal?: AbortSignal;
  readonly onText?: (piece: string) => void;
}

export type FinishReason = "complete" | "length" | "refused" | "context-full" | "cancelled" | "interrupted" | "other";

export interface Usage { readonly inputTokens: number | null; readonly outputTokens: number | null; readonly cost: number | null }

export interface GenerateResult {
  readonly text: string;
  readonly finish: FinishReason;
  /** The provider's own word for why it stopped, for diagnostics. */
  readonly providerReason: string | null;
  readonly model: string | null;
  readonly usage: Usage;
  readonly requestId: string | null;
}

export interface ModelInfo {
  readonly id: string;
  readonly name: string;
  readonly contextTokens: number | null;
  readonly maxOutputTokens: number | null;
  /** Reported by the local program: this "local" model really runs somewhere else. */
  readonly runsRemotely: boolean;
  readonly note: string | null;
}

export type Known = "yes" | "no" | "unknown";
export interface Capabilities {
  readonly textGeneration: Known;
  readonly streaming: Known;
  readonly structuredOutput: Known;
  readonly toolCalling: Known;
  readonly modelDiscovery: Known;
  readonly cancellation: Known;
  readonly usageReporting: Known;
  readonly costReporting: Known;
  readonly tokenCounting: Known;
  /** Every request stands alone: nothing is remembered between requests unless this program sends it again. */
  readonly independentRequests: Known;
}

export type AiErrorKind =
  | "missing-credentials" | "invalid-credentials" | "expired-credentials" | "unavailable" | "unsupported-model" | "connection" | "timeout" | "cancelled"
  | "context-overflow" | "malformed" | "truncated" | "refused" | "rate-limited" | "exhausted-balance" | "account-restricted" | "bad-request" | "not-configured";

/** A failure in plain words. `mayHaveCost` says whether the provider may still have charged for the request. */
export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind, message: string,
    readonly detail: { readonly status?: number; readonly providerCode?: string; readonly retryAfterSeconds?: number; readonly mayHaveCost?: boolean; readonly partial?: string } = {},
  ) { super(message); }
}

export interface Adapter {
  readonly id: ProviderId;
  readonly name: string;
  readonly defaultBaseUrl: string;
  readonly auth: "required" | "optional";
  readonly capabilities: Capabilities;
  /** True when listing models costs nothing according to the provider's documentation. */
  readonly listModels: (c: Connection, secret: Secret, signal?: AbortSignal) => Promise<ModelInfo[]>;
  readonly generate: (c: Connection, secret: Secret, req: GenerateRequest) => Promise<GenerateResult>;
}
