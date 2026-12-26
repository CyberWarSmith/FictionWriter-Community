# Troubleshooting

**Windows says it protected my PC.** The beta is not signed. See [Installation](INSTALLATION.md).

**My antivirus stopped a file.** Leave it stopped and keep the protection on. Report it with the name of the antivirus and the name it gave the finding. Your library is not affected.

**Nothing opens.** Wait a few seconds; the first start takes longer. If no browser opens, make sure that Windows has a default browser (Settings, Apps, Default apps).

**The page says to open FictionWriter from its shortcut.** The link was used already, or FictionWriter was restarted. Close the tab and use the shortcut.

**"FictionWriter is not running."** The program was closed, or closed itself after half an hour without a window. Open it from its shortcut. If your last words show as not saved, use **Copy my text** first.

**"This scene was changed somewhere else."** You have it open in two tabs, or another program changed the file. Press **Compare and choose**.

**My library cannot be found.** If it is on another drive, connect the drive and open FictionWriter again.

**A save did not finish.** Open **Backup and recovery** and press **Put this right**.

**The key was refused.** Check that you copied all of it, that it belongs to this service, and that the account can use the API. A chat subscription is often not enough.

**No credit, or too many requests.** This comes from the service. Look at your account there. FictionWriter does not try again by itself.

**The model is not found.** Press **Choose a model** again. Services withdraw models from time to time.

**The text is too long.** Leave out optional parts, revise a passage instead of a whole scene, or choose a model that takes more.

**The answer stops in the middle.** The model reached its limit. FictionWriter says so and keeps what arrived. Ask for a smaller piece, or raise **Longest answer** under **Settings, Change**.

**Ollama or LM Studio does not answer.** Start that program first. In LM Studio, its local server has to be running too.

**The reading copy cannot be made again.** You have edited it. Bring the edits back, or keep that file and make a new one.

**A backup is refused.** The place must not be inside your library, inside a synced folder such as OneDrive, inside a folder managed by Git, or reached through a link. A restore needs a new or empty folder. If a save was interrupted, press **Put this right** first.

**The outside assistant does not find FictionWriter.** After an update, copy its settings again from **Settings, Other assistants**; they contain the version's folder.

Still stuck? See [Getting help](../SUPPORT.md).
