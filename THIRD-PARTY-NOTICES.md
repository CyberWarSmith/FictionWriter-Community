# Third-party notices

FictionWriter itself is under the Apache License 2.0. It includes or uses the parts below. Each keeps its own licence. The icon, the page's design and the example story were made for this project. No fonts, pictures or music by others are included; the page uses fonts already on your computer.

## Included in the Windows package

| Part | Version | Licence | What it does |
|---|---|---|---|
| Node.js | 24.24.0 | MIT; the libraries inside it have licences of their own | Runs the program |
| Zod | 4.6.7 | MIT | Checks the form of stored records |

Node.js is included unchanged, as downloaded from nodejs.org. Its complete licence text, with those of the libraries inside it, is in `runtime/LICENSE-node.txt` of the Windows package.

The installer was made for this project. It uses the .NET Framework that is part of Windows and does not contain it.

### Zod

    MIT License
    
    Copyright (c) 2025 Colin McDonnell
    
    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:
    
    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.
    
    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

## Used only to develop FictionWriter

These are not in the Windows package or the source package. `npm ci` downloads them. Exact versions are in `package-lock.json`; `node release/sbom.mjs` writes a complete list in the CycloneDX format.

| Part | Licence |
|---|---|
| TypeScript | Apache-2.0 |
| Vitest, Vite, Rolldown and most of what they need | MIT |
| Lightning CSS (used by Vite) | MPL-2.0 |
| Playwright Core | Apache-2.0 |
| detect-libc, expect-type | Apache-2.0 |
| picocolors | ISC |
| source-map-js | BSD-3-Clause |

## Names

Anthropic, Claude, OpenAI, Codex, Google, Gemini, OpenRouter, Ollama, LM Studio, Microsoft, Windows, Word and GitHub are names or marks of their owners. They are used here only to say what FictionWriter can work with. None of these companies has made, checked or approved FictionWriter.
