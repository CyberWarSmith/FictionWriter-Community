# FictionWriter 0.1.0-beta.3

**Your story. Your world. Your choice of AI.**

The first public beta of a workspace for novelists that runs on your own computer. Your books stay in a folder you choose, as ordinary text files. AI is optional: use none, use any assistant by copy and paste, or connect one service or local model yourself.

## Which file?

- `FictionWriter-0.1.0-beta.3-Windows-x64-Setup.exe`: the installer, best for most people
- `FictionWriter-0.1.0-beta.3-Windows-x64.zip`: the same program without an installer
- `FictionWriter-0.1.0-beta.3-Source.zip`: the source, for technical readers
- `SHA256SUMS.txt`: numbers to check your download with

For 64-bit Windows 10 and 11. No administrator rights and no other programs are needed.

## Please know before you start

- **It is a beta. Make backups**, and try it with something other than your only copy of a book.
- **It is not digitally signed.** Windows may warn you about an unknown publisher. The installation guide says how to check the file. Please do not switch off any protection.
- **No connection has been tried with a real AI service yet.** They were built from the services' documentation and tested against stand-ins. Something may not work at first. Your reports will help most here.
- **Installing was tested on one Windows 11 computer**, in separate folders, without development tools in the path. It was not tested on a freshly installed Windows, or on Windows 10.
- Nobody outside the project has tested yet how easy it is to learn.

## Known limits

- Only in English. Checks of who knows a secret go by exact words.
- Pictures, footnotes, comments, equations and layout of a Word file are not brought in. Tables arrive as plain paragraphs.
- No PDF or e-book export. Use the Word file to make one.
- Backups are not encrypted, and none are made automatically.
- Each save also writes a small record file, so a library grows slowly while you write.
- One person at a time. A library in a synced folder can get two copies of one file; FictionWriter notices but cannot join them.
- After an update, an outside assistant connected through MCP needs its settings copied again.

## Privacy

No account, no statistics, no crash reports, no update check. FictionWriter sends text only when you press Send, after you have seen it. If you set up an outside assistant such as Claude Code, that assistant reads your library itself and passes what it reads to its own company.
