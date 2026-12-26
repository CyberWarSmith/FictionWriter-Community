/** Ready-made settings that let an outside assistant start this program's MCP server for one library. They hold no key. */
import * as path from "node:path";
import { resourceRoot } from "../workflows/library.js";

export interface AssistantSetup { readonly id: string; readonly name: string; readonly file: string; readonly text: string; readonly guide: string; readonly steps: readonly string[]; readonly tested: string }
export function assistantSetups(library: string, book: string | null, node = process.execPath): AssistantSetup[] {
  const args = [path.join(resourceRoot(), "dist", "mcp", "main.js"), "--library", library, ...(book ? ["--book", book] : [])];
  const json = (extra: object) => `${JSON.stringify({ mcpServers: { fictionwriter: { ...extra, command: node, args } } }, null, 2)}\n`;
  // TOML basic strings use the same escapes as JSON for every character that can be in a path.
  const toml = `[mcp_servers.fictionwriter]\ncommand = ${JSON.stringify(node)}\nargs = [${args.map((a) => JSON.stringify(a)).join(", ")}]\n`;
  const empty = "Make a new, empty folder for this assistant. Do not use your library folder: an assistant can often open every file in the folder it is started in.";
  const from = path.join(resourceRoot(), "assistants");
  const guide = (n: string) => `Copy the file ${n} into that folder. It is in ${from}`;
  const dot = "Windows Notepad adds .txt to a name unless you choose All files under Save as type, and put the name in quotation marks.";
  const checked = "The settings format follows the maker's documentation. It has not been tried with a live account.";
  return [
    { id: "claude-code", name: "Claude Code", file: ".mcp.json", text: json({ type: "stdio" }), guide: "CLAUDE.md", steps: [empty, `Save the text below in it as ".mcp.json", with the dot. ${dot}`, guide("CLAUDE.md"), "Start Claude Code in that folder and allow the fictionwriter server when it asks."], tested: checked },
    { id: "codex", name: "OpenAI Codex", file: ".codex/config.toml", text: toml, guide: "AGENTS.md", steps: [empty, `Make a folder named .codex in it, with the dot, and save the text below there as "config.toml". ${dot}`, guide("AGENTS.md"), "Start Codex in that folder and mark the folder as trusted when it asks. It reads these settings only in trusted folders."], tested: checked },
    { id: "gemini", name: "Gemini CLI", file: ".gemini/settings.json", text: json({}), guide: "GEMINI.md", steps: [empty, `Make a folder named .gemini in it, with the dot, and save the text below there as "settings.json". ${dot}`, guide("GEMINI.md"), "Start Gemini CLI in that folder."], tested: checked },
    { id: "generic", name: "Another assistant that supports MCP", file: "its own settings", text: json({}), guide: "AGENTS.md", steps: ["Find where your assistant keeps its MCP servers.", "Add the server below. The names of the settings may differ; the command and its arguments stay the same.", `Give the assistant the text of AGENTS.md as its instructions. The file is in ${from}`], tested: "The server follows the published protocol. Your assistant has not been tried." },
  ];
}
