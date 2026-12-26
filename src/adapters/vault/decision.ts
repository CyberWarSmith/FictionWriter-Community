/**
 * Who made a decision, and how it was given. Three routes are kept apart in every record:
 *   terminal     typed by a person at an interactive terminal;
 *   app          confirmed by a person in the local application window, against the exact thing they were shown;
 *   transcribed  the author's own words, recorded by an assistant from a conversation.
 * None of them proves who the person was. Only the first two are direct acts; an assistant can never produce them.
 */
export type DecisionSource = { kind: "terminal"; who: string } | { kind: "app"; who: string } | { kind: "transcribed"; words: string };

export function decidedByText(src: DecisionSource, clock: () => Date): string {
  return src.kind === "transcribed" ? `assistant-transcribed:${clock().toISOString()}` : `author-${src.kind}:${src.who}`;
}
