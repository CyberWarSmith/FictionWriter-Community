# Privacy

## In short

FictionWriter works on your computer. It has no server, no account and no statistics. Your text goes to someone else in three cases only: you press Send with an online connection, you copy it there yourself, or you set up an outside assistant that reads your library.

## What is stored, and where

| What | Where |
|---|---|
| Books, notes, preferences, conversations with an assistant | your library folder |
| Which libraries and connections you use, appearance | `%LOCALAPPDATA%\FictionWriter` |
| AI keys, only if you choose to keep them | the same folder, locked to your Windows account |

## What goes over the internet

- **To the AI service you connected**, when you press Send: exactly the text you were shown, the name of the model and your key. When you list models or test: your key, and for the last step of the test one made-up sentence.
- **To the company of an outside assistant**, only if you set one up (Claude Code, OpenAI Codex, Gemini CLI and others). That program asks FictionWriter for scenes and notes and passes them to its own company. FictionWriter does not show you this text first, and has no Send button for it. If you limit the setup to one book, FictionWriter gives it that book, and what the book shares with others through its universe: people, relationships and truths.
- **Nothing else.** No update check, no crash report, no fonts or pictures from elsewhere.

With OpenAI connections FictionWriter asks the service not to store the answer for later use. Services may still keep requests for a time, for example to look for abuse. Their own terms say how long, and whether they use text for training. Read them before you send a book you care about.

## Before anything is sent

This is about the connections inside FictionWriter. You see where it goes: over the internet, to another computer on your network, or to a program on this computer. You are asked once for each service and model, and again if the address or the model changes. A connection on your computer is never replaced by an online one.

## Secrets in your story

A scene's package leaves out settled facts that its viewpoint character does not know. Your plans and your notes about the people in the scene are included, and may give secrets away. The preview shows them, and you can leave out the optional ones. When you talk about a scene in the Writing Companion or ask for a continuity review, secrets are included, because they are needed there. The preview shows them.

## Reports

**Settings, Report a problem** shows a short text without names, titles, folders, addresses, keys or story text. It is not sent. You copy it if you want to.
