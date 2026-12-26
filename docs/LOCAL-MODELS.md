# Local models

A local model runs on your own computer, so your text does not have to leave it. It needs a strong computer, and small models write less well and follow instructions less reliably than large ones.

FictionWriter does not install or download models. You do that in another program first.

## Ollama

1. Install Ollama from its own website and download a model there.
2. In FictionWriter: **Settings**, **Add a connection**, **Ollama**. The address is already filled in.
3. Press **Choose a model**.

## LM Studio

1. Install LM Studio from its own website, download a model and start its local server.
2. In FictionWriter: **Settings**, **Add a connection**, **LM Studio**, then **Choose a model**.

## Other programs

Choose the kind for other services and enter the address, for example `http://127.0.0.1:8080/v1`.

## Three warnings

- **Local does not always mean offline.** Some local programs also offer models that run online. FictionWriter marks those it recognises, such as Ollama models whose name ends in `cloud`. It cannot see what another program does with your text. Look at that program's settings.
- **Long scenes may be cut without a word.** Some local programs drop the beginning of a text that is too long for the model. Enter the limit under **Change, Most tokens it can take**. FictionWriter then stops a request that is too long.
- **Another computer on your network** can hold the model too. FictionWriter then says that the text goes to that computer.
