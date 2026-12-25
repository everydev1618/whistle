# Whistle

**Steer your Claude Code agents from your phone.** Whistle is a small web app that runs on the
Mac where your agents run in [herdr](https://herdr.dev). From your phone you can see what each agent
is doing, answer its questions, reply with one tap, queue up what's next, send screenshots, and
talk to it.

It doesn't replace your terminal. Your agents keep running in herdr on the Mac, and the phone sends
its taps and words to them through herdr, so you can pick up at your desk where you left off.

<table>
  <tr>
    <td><img src="docs/images/home.png" width="250" alt="Home: spaces that need you on top"></td>
    <td><img src="docs/images/agent.png" width="250" alt="An agent's conversation with reply buttons"></td>
    <td><img src="docs/images/question.png" width="250" alt="Answering an agent's question"></td>
  </tr>
  <tr>
    <td align="center">Everything at a glance</td>
    <td align="center">One-tap replies</td>
    <td align="center">Answer questions</td>
  </tr>
</table>

## What you need

- **A Mac** running your agents in **[herdr](https://herdr.dev)**, with **[Claude Code](https://claude.com/claude-code)** signed in
- **Node 22** or newer
- **[Tailscale](https://tailscale.com)** on the Mac and your phone, with HTTPS turned on for your tailnet
- For voice: `brew install whisper-cpp ffmpeg` and a Whisper model (see below)
- Optional: the [GitHub CLI](https://cli.github.com) (`gh`), so New space can list and clone your repos

## Setup

**1. Run setup.**

```sh
git clone https://github.com/everydev1618/whistle.git ~/Code/whistle
cd ~/Code/whistle
npm run setup
```

Setup checks that this Mac has everything above and tells you how to fix what's missing. Then it
asks before it changes anything, and:

- writes your settings to `deploy/ai.whistle.server.plist`, which stays out of git, letting in only
  your own Tailscale login
- runs Whistle as a LaunchAgent, so it starts at login and restarts if it crashes
- gives it an HTTPS address that only your tailnet can reach, with `tailscale serve`
- shows a QR code to open it on your phone

It's safe to run again, and keeps the settings you have. `npm run setup -- --check` only checks.

Use the HTTPS address on the Mac too. `http://127.0.0.1:7717` answers "not allowed", because only
`tailscale serve` can tell Whistle who you are. To check that it's up, `curl http://127.0.0.1:7717/api/health`
needs no login and says only which app version is running.

<details>
<summary>Setting it up by hand</summary>

```sh
npm install        # only test and lint tools; Whistle itself has no dependencies
cp deploy/ai.whistle.server.plist.example deploy/ai.whistle.server.plist
# fill in your paths and Tailscale login, and remove the settings you don't use
npm run deploy     # runs the tests, then installs or restarts the LaunchAgent
tailscale serve --bg 7717
```

Set `WHISTLE_ALLOWED_USERS` in the plist to your Tailscale login. Without it, anyone on your
tailnet can drive your agents. To try Whistle on the Mac without installing it, run `npm start` and
open http://127.0.0.1:7717.

</details>

**2. Put it on your home screen.** On the iPhone, open `https://<your-mac>.<your-tailnet>.ts.net`
in Safari, then Share → **Add to Home Screen**. It opens full screen, like an app.

**3. Voice (optional).** Speech is turned into text on your Mac with Whisper. Nothing is sent to
an outside service.

```sh
brew install whisper-cpp ffmpeg
mkdir -p ~/.config/whistle/models
curl -L -o ~/.config/whistle/models/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
```

## Using it

### Spaces

The home screen shows your herdr workspaces as **spaces**. Conversations you **starred** come first,
then anything **asking you** a question. Below it, **active** spaces show what's running and what just finished. Quiet
spaces sit at the bottom as tiles.

- **Search** finds open agents by name, space, what you or Claude said, and files changed, across every
  session. Use quotes for an exact phrase. Tap a match to open the conversation right there.
- **Star** a conversation (the star at its top right, or long-press its card) to keep it at the top of
  home. With two or more starred, a strip under the title switches straight between them;
  long-press one there to rename it. Tap the star again when you're finished with it.
- Tap a space to see its agents. **+ New agent** starts Claude in a new tab there right away. Tap **…** next
  to it to set a name or a first message, or under **Works in** to give it **its own copy** of the
  project so it can't trip over the others (see below).
- The **+** at the top makes a new space from a folder in `~/Code`, a new repo, or a GitHub clone.
- Long-press a space to hide it from home or delete it.
- Tap an agent's title, or long-press its card, to rename it, mark it done, start a new session or close it.
- The chips under the title filter by herdr session.

<img src="docs/images/space.png" width="250" alt="A space with a working agent and a finished one" align="right">

### Agents

Each card shows the agent's status. **Working** shows the step it's on, **New** means it has
finished and you haven't looked yet, and **Asking** means it's waiting on you.

- **Reply buttons** send a whole message with one tap: *Push it*, *Deploy*, the options in an offer
  like "Want me to deploy it?", and next steps Claude Haiku suggests in your own words.
  Long-press a button to edit its text before it goes.
- **Swipe a card right** to send its first button, or **left** to mark it done.
- **Stop** interrupts a working agent. Tap it twice, so a stray tap can't stop one.
- **Queue:** typing to a working agent doesn't interrupt it. The message waits and goes out when
  the agent finishes its turn.

<br clear="right">

### Own copies

Agents in a space share one folder, so two of them can edit the same file or commit each other's
work. An agent with its **own copy** works in a separate folder on its own git branch, in the same
space. Its cards say **Own copy**.

- A copy starts from the last commit, so uncommitted edits in the shared folder aren't in it. Ignored
  `.env` files are copied along; dependencies such as `node_modules` aren't.
- **Bring its work in** (tap the agent's title) asks the agent to commit, sort out conflicts, run the
  tests and merge into the shared folder. It's told not to push.
- **Close** removes the copy and its branch once everything in it is merged. Otherwise the copy stays,
  and the **…** next to **+ New agent** offers it so another agent can carry on there.

Copies live in `.worktrees/<project>/` next to the project. Agents you start by talking use the shared folder.

### Conversations

Tap an agent to read its conversation: your messages, a strip showing each step it took, its
answer, and the last changes it made. While it works, a bar above the composer shows the step it's
on, how long it has been going, and **Stop**. If nothing new comes for a minute, the bar says so.

- **Tap a paragraph** of an answer to push back on it, ask for that part to be redone, or ask why.
- **Long-press a paragraph**, or one of your own messages, to copy it (or the whole answer) for an
  email, Slack or a text. To copy only a few words, select them in the preview.
- **Tap a file** an agent mentions to read it right there: web pages and mockups run, markdown reads as a
  document, and pictures, PDFs and code open too. **Share** sends it to another app.
- **Questions** show up as buttons. Tap one to answer. When an agent asks several questions at
  once, you'll see each one in turn, then a final Submit. If you can pick several, tap to tick them, then
  Submit. Permission requests and plans show the command, edit or plan above the buttons.
- **Screenshots:** the picture button attaches images from your phone, and the agent reads them. Tap one to see it full size,
  and tap again to zoom in.
- **Drafts:** what you type is saved as you go, separately for each agent, even if the phone closes the
  app. Cards show a **Draft** line until you send it. Attached screenshots aren't saved this way.
- **Review changes** shows everything a push would send: commits not pushed yet, uncommitted edits
  and new files, whoever made them. Tap a file for its diff, then push from the bottom of the page.
  If anything changed since you looked, it shows you the new state instead of pushing.
- **Show terminal** (tap the agent's title) is the tab as it looks in herdr, live and in color, with
  Esc, arrows, Enter, Tab and more. Use it for anything Whistle can't show as buttons. **Type** puts
  text in without pressing Enter; with nothing typed, the same button is Enter.
- **New session** clears the conversation (`/clear`), and asks you first.

### Talking

There's a mic on the home screen, at the bottom of every space, and next to every message box.

**Hold** to talk: let go and it sends, slide off to cancel. **Tap** for hands-free: talk as long
as you like, then pick **Do it** or **Think it through** (tapping the mic again lets Whistle guess).

| | Where it goes |
|---|---|
| **Home** | Say what *and where*: "in the blog, add an RSS feed." A card shows where it'll go. A brainstorm that fits none of your projects is offered as a **new repo** named for the idea. |
| **Space** | Starts a new agent in that space ("Brainstorm" if you're thinking it through). |
| **Agent** | Sends to that agent, after anything you typed. |

**Think it through** sends what you said with a note asking Claude to think it through with you, ask
questions, and change nothing until you say go. A new agent also starts in Claude's plan mode, so
nothing changes until you approve its plan. When you don't pick, Whistle guesses: starting with
"brainstorm" (the word is dropped) or a thinking-out-loud opener like "what if" or "let's think
about" counts. On the home screen Haiku guesses too, and the card has a Do it / Think it through
switch to flip it before it goes.

<table>
  <tr>
    <td><img src="docs/images/brainstorm.png" width="250" alt="Brainstorming hands-free"></td>
    <td><img src="docs/images/route.png" width="250" alt="A brainstorm becomes a new repo"></td>
  </tr>
  <tr>
    <td align="center">Thinking it through hands-free</td>
    <td align="center">An idea becomes a new repo</td>
  </tr>
</table>

### Notifications

Tap the **bell** at the top of the home screen to have your phone tell you when an agent starts
asking you something or finishes a turn. Tapping a notification opens that agent. Nothing is
pushed while you have Whistle open on screen, since you're already looking at it. The app icon
shows a badge with how many agents are asking you.

On iPhone this only works in the home-screen app (iOS 16.4 or newer), not in a Safari tab.
Notifications go out from your Mac through Apple's push service. The text is encrypted so only
your phone can read it.

### Staying current

The app updates live as your agents work. After `npm run deploy` the phone reloads itself, or
offers a Reload button if you're in the middle of typing. Pull down on any screen to reload by hand.

## Settings

Set these in the plist's `EnvironmentVariables`. The full list is in
[docs/how-it-works.md](docs/how-it-works.md#settings).

| | |
|---|---|
| `WHISTLE_ALLOWED_USERS` | Tailscale logins allowed in (comma-separated). Set this. |
| `WHISTLE_CODE_DIR` | Where New space looks for folders and puts new repos. Default `~/Code`. |
| `WHISTLE_CLAUDE_CONFIG_DIR` | Which Claude login to use for reply suggestions and routing. |
| `CLAUDE_CODE_OAUTH_TOKEN` | A long-lived token from `claude setup-token`. Normal logins expire, and the suggestions stop until you sign in again. |
| `WHISTLE_NEXT_STEPS=off` | Turns off the Haiku suggestions (and routing from the home mic). |
| `WHISTLE_VOICE=off` | Turns off the mics. |
| `WHISTLE_PUSH=off` | Turns off notifications. |

## How it works

Whistle reads each herdr session's socket to list agents, finds each Claude pane's transcript on
disk, and reads questions off the screen while an agent waits. It sends your replies back as
prompts and key presses through herdr. Details, the API and notes for hacking on it are in
[docs/how-it-works.md](docs/how-it-works.md).

## Security

Whistle can type into your agents, and your agents can run commands on your Mac, so treat access
to Whistle like access to your terminal.

- It listens on `127.0.0.1` only, and refuses to start on any other address unless you set
  `WHISTLE_ALLOW_REMOTE=1`. `tailscale serve` is the way in from your phone.
- It knows who you are from the `Tailscale-User-Login` header that `tailscale serve` adds. Set
  `WHISTLE_ALLOWED_USERS`, or anyone on your tailnet gets in.
- It turns away anything sent from another website, even one open on your own phone.
- A web page an agent made opens in a sandbox: its scripts run, but can't reach Whistle or your agents.
  Anyone you let in can open any file your account can read.
- Found a hole? Please open a [private security advisory](https://github.com/everydev1618/whistle/security/advisories/new)
  rather than a public issue.

## Contributing

Whistle is a personal tool shared as is. Issues and pull requests are welcome. Run `npm test`
and `npm run lint` before sending one.

## License

[MIT](LICENSE)
