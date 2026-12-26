/** Starts the MCP server: node dist/mcp/main.js --library <folder> [--book <book>]. An assistant starts this itself. */
import { openLibrary, run } from "./server.js";
try { await run(openLibrary(process.argv.slice(2)), process.stdin, process.stdout); } catch (e) { process.stderr.write(`FictionWriter MCP: ${e instanceof Error ? e.message : "could not start"}\n`); process.exitCode = 1; }
