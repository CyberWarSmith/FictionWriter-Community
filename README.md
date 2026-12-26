# FictionWriter

**Your story. Your world. Your choice of AI.**

FictionWriter is a workspace for novelists. It runs on your own computer and keeps your books as ordinary text files in a folder you choose. You can use it with no AI at all, with any assistant by copy and paste, or with one AI service or local model that you connect yourself.

This is a beta: `0.1.0-beta.3`. Keep backups, as you would with any beta.

![The writing desk, with the example story open](docs/images/write.png)

## What you can do

- Write scenes, arrange them in chapters, and go back to earlier versions.
- Keep characters, relationships, places, facts, secrets and a timeline beside the text.
- See when a character says something that character cannot know, once you have recorded the secret and the words that betray it.
- Share people and a world between several books.
- Bring in a Word, Markdown or text manuscript, and export the book to Word or Markdown.
- Ask an assistant for ideas, a scene, a revision of chosen paragraphs, an editorial review, or a table read in which each character knows only what that person knows.

## What it will not do

- It never puts an assistant's text into your book by itself. You compare it with your scene and decide.
- It never accepts a suggestion for you, and never goes on to the next scene by itself.
- It has no accounts, statistics, crash reports or automatic update checks.
- It never sends your text anywhere by itself. When you press Send, you have seen all of it first. The one other way out is an outside assistant, if you set one up: that program reads your library when you ask it something, and passes what it reads to its own company.

## Download

Get the installer, the portable package and the checksums from the [Releases page](../../releases). The [release notes](RELEASE-NOTES.md) say which file to take and what is not tested yet.

## Try it

1. Read [Installation](docs/INSTALLATION.md). Windows 10 or 11, 64 bit. No administrator rights and no other programs are needed.
2. Open FictionWriter and choose a folder for your library.
3. Press **Explore an example**, or start your own book with [Your first novel](docs/YOUR-FIRST-NOVEL.md).

## Which AI can I use?

One at a time, and you can change at any time. Your books do not change with it.

| Way to connect | What it needs | How far it has been tested |
|---|---|---|
| None | nothing | Used through the real window, in automated tests |
| Copy and paste with any assistant | an account with that assistant | Used through the real window; no assistant's website was tried |
| Anthropic, OpenAI, Google Gemini, OpenRouter | your own API key; most charge for use | Against a stand-in for each service. Not yet with the real services |
| Ollama, LM Studio | that program, with a model you have loaded | Against a stand-in. Not yet with the real programs |
| Other services with the common chat-completions format | their address, sometimes a key | Against a stand-in |
| Claude Code, OpenAI Codex, Gemini CLI, through MCP | that program and your account | The server works with the official MCP client software. The assistants themselves were not tried |

The full table is in [AI connections](docs/AI-CONNECTIONS.md). If you try one that is not verified yet, please tell us how it went.

## Guides

[Getting started](docs/GETTING-STARTED.md) | [Installation](docs/INSTALLATION.md) | [Your first novel](docs/YOUR-FIRST-NOVEL.md) | [Bringing in a manuscript](docs/IMPORTING-A-MANUSCRIPT.md) | [Universes](docs/CREATING-A-UNIVERSE.md) | [Characters and relationships](docs/CHARACTERS-AND-RELATIONSHIPS.md) | [Your preferences](docs/AUTHOR-PREFERENCES.md) | [AI connections](docs/AI-CONNECTIONS.md) | [Local models](docs/LOCAL-MODELS.md) | [Copy and paste](docs/MANUAL-AI-EXCHANGE.md) | [Outside assistants](docs/EXTERNAL-ASSISTANTS.md) | [Table reads](docs/CHARACTER-TABLE-READS.md) | [Backup and recovery](docs/BACKUP-AND-RECOVERY.md) | [Privacy](docs/PRIVACY.md) | [Security](SECURITY.md) | [Troubleshooting](docs/TROUBLESHOOTING.md) | [Questions and answers](docs/FAQ.md)

## Your writing is yours

The licence of this software covers the software. It makes no claim on the novels, characters, worlds or notes you create with it. What an AI service may do with text you send it depends on that service's terms.

## Licence

**In plain words:**

> The software is my design. Please don't change it without forking the repo. Anything you write using it is yours to do with as you please.

(To fork the repo is to make your own copy of this project on GitHub and work on that.)

**The licence itself** is the [Apache License 2.0](LICENSE). It lets you use, copy, change and share the software, also for money, as long as you keep the licence and the notices and mark the files you changed. The plain words above are a summary and a request. They add no conditions, and if the two ever differ, the licence counts.

Copyright 2026 The FictionWriter Project - A Project under Brain Itch Studios. FictionWriter is by William Battrick. If you pass the software on, keep the [NOTICE](NOTICE) file with it.

Parts made by others keep their own licences; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
