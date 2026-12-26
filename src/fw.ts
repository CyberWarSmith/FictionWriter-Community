/**
 * Entry point for the author-facing vault commands: `node dist/fw.js <command> ...`.
 * Deterministic; never calls a model or a network service. See src/adapters/vault/cli.ts.
 */
import { runFw, nodeIo } from "./adapters/vault/cli.js";

process.exitCode = runFw(process.argv.slice(2), nodeIo(), process.cwd());
