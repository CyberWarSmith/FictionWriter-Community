# AI connections

An AI connection is optional. One is in use at a time. FictionWriter never changes it, and never sends the same request to a second service when the first one fails.

## Setting one up

1. Open **Settings** and press **Add a connection**.
2. Choose the kind. For an online service, paste your **API key**. You get one on the service's website, in your own account. A chat subscription usually does not include one, and most services charge for use.
3. Decide whether to keep the key. If you do not, it is forgotten when FictionWriter closes. If you do, Windows locks it to your user account.
4. Press **Choose a model**. The list comes from the service at that moment. You can also type a name under **Change**.
5. Press **Test**. Steps 1 and 2 send no text. Step 3 sends one made-up sentence and may cost a very small amount, so it happens only if you tick it.

## Using it

Open **Writing assistant**, choose what to do and which scene, and say what you want. Then:

1. **See what will be sent** shows all of it, in parts. You can leave out the optional ones.
2. **Send** sends exactly that. The first time for each service and model you are asked whether your text may go there.
3. The answer appears as it is written. **Stop** ends it. The service may still charge for what it had already done.
4. Story text is shown against your scene. It goes in only when you press **Put it into the scene**. For a suggestion, press **Keep it to decide later**; it then waits under **Story, Waiting**.

If a request fails, FictionWriter says why and stops. It does not try again by itself, because that could cost money twice.

## Is it too long?

FictionWriter estimates how many tokens a request has. Estimates are deliberately a little high. If the service says how much the model can take, a request that is too long is stopped before it is sent, and you choose what to leave out. The limit comes from the service's list of models, so press **Choose a model** at least once. If the limit is not known, FictionWriter says so. You can enter it under **Change**.

## What has been tested

| Connection | Settings and list of models | A made-up sentence | Drafting | Table read | With the real service |
|---|---|---|---|---|---|
| Anthropic | stand-in | stand-in | stand-in | stand-in | not yet |
| OpenAI | stand-in | stand-in | stand-in | stand-in | not yet |
| Google Gemini | stand-in | stand-in | stand-in | stand-in | not yet |
| OpenRouter | stand-in | stand-in | stand-in | stand-in | not yet |
| Ollama | stand-in | stand-in | stand-in | stand-in | not yet |
| LM Studio | stand-in | stand-in | stand-in | stand-in | not yet |
| Other, chat-completions format | stand-in | window and stand-in | window and stand-in | stand-in | not yet |

"Stand-in" means a program made for the tests that answers as the service's documentation describes. That shows that FictionWriter follows the documentation. It does not show that the real service behaves the same. Drafting and table reads run through the same code for every connection; the complete path was tried with the last one.

How well a model writes, and how well it keeps to the instructions, differs a great deal. FictionWriter checks the form of an answer, not its quality.

## Rules of the services

Your account is between you and the service. You need to follow its rules and pay its charges. FictionWriter does not get around refusals, limits or age rules.
