// Writes a software bill of materials in the CycloneDX format from the lock file: node release/sbom.mjs > sbom.cdx.json
import * as fs from "node:fs";
import * as path from "node:path";
const root = path.resolve(import.meta.dirname, ".."), lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")), pkg = lock.packages[""];
const node = /const NODE = "([^"]+)"/.exec(fs.readFileSync(path.join(root, "release", "build.mjs"), "utf8"))[1];
const comp = Object.entries(lock.packages).filter(([k]) => k).map(([k, v]) => { const name = k.replace(/^.*node_modules\//, ""); return { type: "library", "bom-ref": `pkg:npm/${name.replace("@", "%40")}@${v.version}`, name, version: v.version, purl: `pkg:npm/${name.replace("@", "%40")}@${v.version}`, scope: v.dev || v.devOptional || v.optional ? "excluded" : "required", ...(v.license ? { licenses: [{ expression: v.license }] } : {}), ...(v.integrity ? { hashes: [{ alg: "SHA-512", content: Buffer.from(v.integrity.replace("sha512-", ""), "base64").toString("hex") }] } : {}) }; });
comp.unshift({ type: "application", "bom-ref": `node@${node}`, name: "Node.js", version: node, scope: "required", licenses: [{ license: { name: "MIT and the licences listed in LICENSE-node.txt" } }], purl: `pkg:generic/node@${node}` });
console.log(JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.6", version: 1, metadata: { component: { type: "application", name: pkg.name, version: pkg.version, licenses: [{ expression: pkg.license }] } }, components: comp }, null, 1));
