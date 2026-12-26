# Contributing

Thank you for thinking about it. Problem reports and ideas are as welcome as code.

To change something, fork the repository, make the change in your copy and open a pull request. FictionWriter is under the [Apache License 2.0](LICENSE). What you send in comes under the same licence, unless you say otherwise. Send only what you have the right to give.

## Never include your story

Problem reports are public. Do not attach your manuscript, character notes or library. Make a small invented example instead. The report made by **Settings, Report a problem** holds no names, titles, folders or text.

## Working on the program

You need Node.js 24. Then:

```
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm start
```

The browser tests use an installed Microsoft Edge and are skipped without it.

Where things are:

- `src/core` checks a book. It knows no files, network or AI.
- `src/adapters/vault` reads and writes a library and holds every rule about who may decide what.
- `src/app` is what the window can ask for. `src/mcp` is what an outside assistant can ask for.
- `src/ai` holds one adapter for each AI service. An adapter only translates.
- `ui` is the window: plain JavaScript with no framework.
- `workflows` describes each kind of work in words. It is the same for every AI.

Rules that a change must keep:

1. Everything works without AI, and FictionWriter sends nothing without the author pressing Send. An outside assistant that the author has set up is the only other reader.
2. Only the author accepts, approves, or puts text into a scene. No model and no tool can.
3. A failed request is never repeated without asking.
4. A file that changed in the meantime is never written over.
5. Keys never reach a library, a log, an export or the window.
6. Text from a book, a file or a model is shown as text, never run and never obeyed.

Tests use invented text only. This repository holds the tests of the application. The engine beneath it has more tests that are not in this repository yet, so please say so when a change touches `src/core` or `src/adapters`.
