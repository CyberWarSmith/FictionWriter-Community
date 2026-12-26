# Security

## Reporting a weakness

Please do not open a public issue for a weakness that could harm people. Use **Report a vulnerability** on the Security page of this repository. If that is not available, open an issue that says only that you have found something and would like a private way to describe it.

## How the program protects you

- The window is a page served by a small program on your own computer. It listens only on the address 127.0.0.1, which other computers cannot reach.
- It opens with a link that works once. After that the browser holds a session that ends when FictionWriter closes. Other websites cannot use it: every request must come from FictionWriter's own page and carry a secret that only this page has.
- The page loads nothing from the internet. Text from books and assistants is shown as text and cannot run.
- No request from the window can name a command to run. Files are read only from the library, and from a backup folder that you name. To lock and unlock a stored key, FictionWriter starts Windows PowerShell with a fixed script.
- AI keys are held in memory, or, if you ask for it, stored locked to your Windows account. They are never put into a library, backup, export, log or report.
- An answer from an AI is treated as untrusted text. It cannot change a book, accept a suggestion or start anything.

## What it cannot protect against

- Another program or person using your Windows account. They can read your library, because it is made of ordinary files, and could use a stored key.
- An outside assistant that can open files by itself. See [Outside assistants](docs/EXTERNAL-ASSISTANTS.md).
- What an AI service does with text after you have sent it.
- Someone who has your backup. Backups are not encrypted.
- Pressing a button in FictionWriter shows that someone at your computer pressed it. It does not prove who it was.

## The download

This beta is not digitally signed, so Windows may warn you that the publisher is unknown. Compare the checksum before you open it; [Installation](docs/INSTALLATION.md) shows how. Do not switch off your antivirus or other protection to install FictionWriter.
