/**
 * Canonical entry point: `node dist/cli.js <mode> <input.json> [output]`.
 * Wires the local adapter to the real filesystem and the process streams.
 */
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { run, type FileSystem } from "./adapters/local/cli.js";

const fs: FileSystem = {
  readFileSync: (p) => nodeFs.readFileSync(p),
  existsSync: (p) => nodeFs.existsSync(p),
  openNewSync: (p) => nodeFs.openSync(p, "wx"),
  writeSync: (fd, data) => nodeFs.writeSync(fd, data),
  fsyncSync: (fd) => nodeFs.fsyncSync(fd),
  closeSync: (fd) => nodeFs.closeSync(fd),
  linkSync: (a, b) => nodeFs.linkSync(a, b),
  unlinkSync: (p) => nodeFs.unlinkSync(p),
  dirname: (p) => nodePath.dirname(nodePath.resolve(p)),
  basename: (p) => nodePath.basename(p),
  join: (d, n) => nodePath.join(d, n),
  isDirectory: (p) => {
    try {
      return nodeFs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  pid: process.pid,
};

const outcome = run(process.argv.slice(2), fs);
process.stdout.write(outcome.stdout);
process.stderr.write(outcome.stderr);
// Set the code instead of calling process.exit, so the streams always flush.
process.exitCode = outcome.exitCode;
