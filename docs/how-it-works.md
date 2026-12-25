# How Whistle works

Notes for working on Whistle. For setup and how to use it, see the [README](../README.md).

## Developing

```sh
npm start                 # http://127.0.0.1:7717
npm test && npm run lint
npm run setup -- --check  # what this Mac has and what's missing
npm run deploy            # test, lint, install/restart the LaunchAgent, wait until it answers
tail -f ~/Library/Logs/whistle.log
```

The phone picks up a deploy by itself: the event stream reconnects with a new app version
(a fingerprint of `public/`), and the app reloads, or offers a Reload button if you're typing.
Pull down on either screen to reload by hand; the home-screen app has no browser controls.

`npm run deploy` reinstalls the LaunchAgent when `deploy/ai.whistle.server.plist` changed and
otherwise just restarts it. It stops before restarting if tests or lint fail.

UI changes in `public/` need no restart, just a reload. On the iPhone: open the URL in Safari,
Share → Add to Home Screen.

## Settings

| Env | Default | |
|---|---|---|
| `PORT` | `7717` | |
| `HOST` | `127.0.0.1` | keep it local; `tailscale serve` is the way in. Anything else refuses to start |
| `WHISTLE_ALLOW_REMOTE` | off | `1` lets `HOST` be non-local. Only with your own auth in front: the login header can be faked |
| `HERDR_CONFIG_DIR` | `~/.config/herdr` | default session + `sessions/<name>/` |
| `WHISTLE_CLAUDE_DIRS` | every `~/.claude` and `~/.claude-*` | comma-separated |
| `WHISTLE_ALLOWED_USERS` | anyone | checked against `Tailscale-User-Login` |
| `WHISTLE_STATE_DIR` | `~/.config/whistle` | per-user settings (`prefs.json`), seen/done marks (`marks.json`), queued messages (`queue.json`), cached Haiku suggestions (`nextsteps.json`), push subscriptions (`push.json`) and the key that signs pushes (`vapid.json`, made on first start), screenshots from the phone (`uploads/`, cleared after a week) |
| `WHISTLE_NEXT_STEPS` | on | `off` disables the Haiku next-step buttons |
| `WHISTLE_VOICE` | on | `off` turns hold-to-talk off |
| `WHISTLE_PUSH` | on | `off` turns notifications off |
| `WHISTLE_PUSH_SUBJECT` | the GitHub repo URL | contact sent to push services with each push (`mailto:` or `https:`) |
| `WHISTLE_WHISPER_MODEL` | `<state dir>/models/ggml-large-v3-turbo-q5_0.bin` | |
| `WHISTLE_WHISPER_BIN` | `whisper-cli` | |
| `WHISTLE_CODE_DIR` | `~/Code` | where New space finds folders and makes or clones repos |
| `WHISTLE_EXTRA_DIRS` | none | more folders to list, e.g. `work, /abs/path` (relative to the code dir) |
| `WHISTLE_CLONE_DIRS` | none | clone an owner's repos elsewhere, e.g. `YourOrg=work` |
| `WHISTLE_CLAUDE_BIN` | `claude` | CLI used for next steps |
| `WHISTLE_CLAUDE_CONFIG_DIR` | inherited | which Claude login the CLI uses |
| `CLAUDE_CODE_OAUTH_TOKEN` | none | year-long token from `claude setup-token`; the CLI uses it instead of a login that expires |

## How a pane becomes a transcript

`pane.process_info` gives the pane's `claude` pid. `<claude dir>/sessions/<pid>.json`
gives its `sessionId`. The transcript is `<claude dir>/projects/*/<sessionId>.jsonl`.
Each herdr session can use its own `CLAUDE_CONFIG_DIR`, so every `~/.claude*` folder is searched.

herdr's socket takes one JSON request per connection. Agent-status subscriptions are
per pane, so Whistle polls `agent.list` on every session every 1.5s and diffs.

## API

| | |
|---|---|
| `GET /api/agents` | all agents and spaces (herdr workspaces) across sessions, plus which sessions are running |
| `GET /api/search?q=` | `{ terms, results: [{ id, hits: [{ who, at, text }], more }] }` over every agent's whole conversation |
| `POST /api/spaces/:id/agents` | `{ "label", "prompt" }` → new tab in that space, in its agents' folder, starts Claude, sends the first prompt; `{ "id" }` |
| `GET /api/agents/:id` | agent + parsed transcript (turns, steps, answer, files, pending question). The last 20 turns, or every one with `?turns=all` |
| `GET /api/agents/:id/changes` | what a push from the agent's folder would send: `{ repo, name, branch, remote, files, more, commits, uncommitted, rev, push }`. With `?file=<path>`, that file's `{ patch, truncated, binary }`; only changed files can be asked for |
| `POST /api/agents/:id/prompt` | `{ "text": "push it" }` → `agent.prompt` |
| `POST /api/agents/:id/keys` | `{ "keys": ["esc"] }` → `agent.send_keys` |
| `GET /api/agents/:id/screen` | `{ text }`: the visible screen with ANSI colors. `?lines=N` (up to 1000) adds scrollback |
| `POST /api/agents/:id/type` | `{ "text" }` → `pane.send_text`: one line typed as is, no Enter |
| `PATCH /api/agents/:id` | `{ "name" }` → `pane.rename`; the pane label is shown as the agent's title. Without one it's the herdr tab's name, or Claude's title if the tab is only numbered or holds several agents. An empty name clears it |
| `DELETE /api/agents/:id` | `pane.close`: ends the Claude session; herdr closes the tab with its last pane |
| `POST /api/agents/:id/queue` | `{ "text" }` → held until the agent finishes its turn, then sent |
| `DELETE /api/agents/:id/queue/:item` | cancel a queued message |
| `POST /api/transcribe` | raw audio body (`audio/mp4` from iPhone, `audio/webm`, ≤25 MB) → `{ "text" }`, via whisper.cpp on this Mac. Empty text means nothing was said |
| `POST /api/route` | `{ "text" }` → where something said on the home screen goes, picked by Haiku and checked against what's here: `{ kind: "space", spaceId }`, `{ kind: "folder", cwd }`, `{ kind: "init" }`, `{ kind: "clone", repo }` or `{ kind: "unsure" }`, each with `where`, `label` and `prompt` (what you said minus the routing words). Off when voice or next steps are off |
| `POST /api/uploads` | raw image body (`content-type: image/png\|jpeg\|gif\|webp`, ≤25 MB) → `{ "path" }` on this Mac. The app adds `[Image: <path>]` lines to the prompt so the agent reads it |
| `GET /api/files/<full path>` | a file on this Mac, for reading one an agent mentions. Served with a sandboxing `Content-Security-Policy`; 25 MB at most, and 400 `bad_doc` for binaries it can't show. Each turn's `docs` maps what the answer says to the full path, for files that exist (`src/docs.js`) |
| `GET /api/uploads/:name` | a screenshot sent from the phone, so the conversation shows it instead of its path. 404 once it's cleared out |
| `GET /api/push` | `{ key, subscribed }`: the VAPID public key, and whether the caller has a phone signed up. 503 `push_off` when off |
| `POST /api/push/subscribe`, `/unsubscribe` | a `PushSubscription` as JSON / `{ endpoint }` |
| `POST /api/push/presence` | `{ visible }`: the app is on screen, so hold pushes for this user. Lapses after a minute without another |
| `POST /api/push/test` | push "Notifications are on." to the caller's phones → `{ sent }` |
| `GET /api/events` | SSE: `snapshot`, then `change` (added / changed / removed / spaces) |
| `GET /api/marks`, `POST /api/marks` | which agents you've seen / marked done, per turn: `{ "id", "kind": "seen"\|"done"\|"undone", "turn" }` |
| `GET` / `PUT /api/prefs` | the caller's settings, e.g. `{ "filter": "Work", "starred": ["default/w1:p2"] }`, keyed by Tailscale login |

Each agent carries `summary`, `lastPrompt`, `live` (current step), `question` (when blocked)
and `suggestions` (buttons that send `text` as a prompt or `keys` as key presses).

## Reply buttons

Three layers, merged in this order (max 4, no repeats):

1. **The agent's state** (`src/suggest.js`): question options (sent as number keys), offers
   ("Want me to deploy it?" → **Yes, deploy it**; "push now or wait?" → one button each),
   push when files changed and nothing was pushed, deploy once pushed.
2. **Your wording** (`src/vocab.js`): learned from every `history.jsonl`, e.g. how you say push,
   and how each project gets deployed ("deploy it to vercel at pace.example.com", "ship it").
3. **Next steps from Claude Haiku 5.5** (`src/nextsteps.js`): when an agent finishes a turn, one
   `claude -p` call (structured JSON, no tools, no session saved) reads the turn and suggests up
   to 3 prompts in your voice. Cached per turn on disk (survives restarts; failures are retried), 2 at a time. About 2s and $0.0003 each.

In the session view a model button shows the prompt it will send; long-press any button to
edit its text before sending.

## Drafts

`public/drafts.js` keeps unsent text per agent in the phone's local storage, saved on every change,
for 14 days and up to 50 agents. Sending empties the box at once but forgets the draft only when the Mac
accepts the message; if that fails, the text goes back to the agent it was written for, even if you've
moved on. Screenshots also belong to one agent, but only until the app closes.

## Search

`src/search.js` looks through each open agent's whole transcript: your messages, Claude's final answer
for each turn (not what it says between steps), and the names of files it edited. Every word must
be somewhere in the agent. Title matches come first, then the most recent mention. The first search
after a restart reads every transcript (0.2s for 85 MB); the text is then kept in memory and only
changed files are read again. Conversations from before `/clear`, and closed agents, aren't searched.

## Terminal

The terminal page reads the pane's visible screen about once a second while it's open and on
screen, and right after each key. `public/term.js` turns the ANSI colors into styled rows. Lines
wrap to the phone by default; **Exact** keeps the pane's own layout and scrolls sideways.

Earlier lines load once, when you ask, and pause the live view: to collect them herdr may scroll
the app inside the pane, which you'd notice at the desk. Keys and text go out one at a time, in
the order tapped, and if one fails the ones right behind it are dropped. Ctrl-C takes two taps.
Typing here skips the open-menu check that prompts get, since you can see where it lands.

## Reviewing changes

`src/changes.js` asks git, not the transcript, so files changed by a shell command count too. It
compares the working tree with where the branch left its upstream (or `origin`'s main branch if it
has none; the last commit if there's no remote) and adds untracked files that aren't ignored. It
never fetches, so "not pushed" means as of the last fetch or push. The list is the whole repo's:
agents sharing a folder see the same one, and the page says so. It stops at 300 files, and a
file's patch at 2,000 lines.

`rev` is a fingerprint of the commits and of each file's size and time. **Push it** reads it again and
sends only if it still matches what's on the page. The agent does the push, so anything it changes
after that isn't covered.

## Voice

A space's page has a **Hold to talk** bar; each agent's composer has a mic. Hold, talk, let go.
The phone records, `POST /api/transcribe` runs ffmpeg (to 16 kHz wav) then whisper.cpp, and the text
goes out: in a space it starts a new agent with it as the first message; in an agent it's added
after anything typed and sent (or queued, if the agent is working). Slide off the button to cancel.
About 1s for a short message once the model is warm. Whisper's usual words for silence ("you",
"Thank you.") count as nothing said.

**Tap for hands-free.** Tap any of the three mics instead of holding it and it keeps listening
until you pick **Do it** or **Think it through** (Cancel throws it away; tapping the mic again
sends with a guess). The screen stays awake meanwhile, since a locked phone stops the mic.

**Do it or think it through.** How long you press only decides hands-free or not; whether Claude
should act or just talk is separate. Think it through sends what you said with a note asking Claude
to think it through with you and change nothing until you say go; in a space the new tab is named
Brainstorm. A brainstorm that starts a new agent also starts Claude in plan mode (`--permission-mode
plan`, passed through herdr's `agent.start`), so it really can't change anything until you approve its
plan from the phone. Sent to an agent that's already running, it's only the note. When you didn't pick (hold-to-talk, or a second tap), `spokenIntent` in `voice.js`
guesses from the words: "brainstorm" said first (and dropped), or an opener like "what if", "let's
think about", "what do you think". On the home screen Haiku also returns `think` with the route,
and the card shows a Do it / Think it through switch, preset to your pick or the guess, that you can
flip before it starts. A brainstorm that fits no space, folder or repo comes back as a new repo
named for the idea ("New repo ~/Code/tide-alerts"); change the name on the card, then tap to start it.
Two minutes of talk transcribes in about 3s; the limit is 15 minutes per step.

The home screen has one too, for anything: "in whistle, make the toast stay longer", "start a new
repo called tide tables and scaffold a node server", "clone hop and add a high score". Haiku gets
what you said plus every space, folder in ~/Code and GitHub repo (`POST /api/route`), and a card
says where it'll go with the message minus the routing words. A space, or a folder that gets a new
space, starts by itself after 3 seconds unless you touch the card; a new repo or a clone waits for
a tap. If it can't tell, the card asks you to pick a space or make a new one.

## Notifications

`src/webpush.js` does Web Push with only `node:crypto`: a VAPID JWT (ES256) for the push
service and the aes128gcm payload encryption from RFC 8291. `src/notify.js` watches the hub's
change events and pushes when an agent goes from working to done ("finished") or from any
known status to blocked ("asking you"). Agents seen for the first time after a restart don't
push. A subscription the push service answers 404 or 410 for is dropped. Each push carries `badge`,
the number of agents asking, which the service worker puts on the app icon; the app keeps it
current while open (`badgeCount` in `public/herd.js`).

The phone's service worker (`public/sw.js`) only handles `push` and `notificationclick`; it
has no fetch handler, so it caches nothing. While the home-screen app is on screen it posts
`presence` every 30s and on every visibility change, and pushes for that user are held. Only a
device with notifications on reports presence, so a Whistle tab open on the Mac doesn't hold
back pushes to the phone.

## Queue

While an agent is working, the composer queues instead of sending, so a message never
lands in the middle of a turn. The hub sends the first queued message once the agent is
done or idle, then waits until it has seen the agent working again (or a minute passes)
before sending the next. Queues are saved to `queue.json` in the state dir, wait while the
agent asks a question, and are dropped only when the agent's pane is gone from a running
herdr session.

## Reading Claude's menus

Claude doesn't write a question to its transcript until it's answered, so `src/screen.js` reads it off
the pane. A menu is recognised by the key hints on the last line; herdr sometimes reports a pane with an
open menu as done, and that line is then all that stops Whistle typing a queued message into it. Claude
Code 2.1.358 redrew every menu (lowercase hints, `Ask · Header`, number keys for permissions and plans);
both looks are supported. Pick-several questions carry `multi` and `on` per option, and permissions and
plans carry `detail` (the command, diff or plan). Neither gets buttons on a card, so you see what
you're answering. Anything else is shown as it is, with buttons for its keys.

When an update breaks this, save the new screens to `test/fixtures/` and start from there.

## Own copies

`src/copies.js` gives an agent its own git worktree at `<parent>/.worktrees/<project>/<name>`, on a new
branch of the same name from the project's current commit. The path alone says which project a copy
belongs to (`copyOf`, `homeFolder`), and everything that treats an agent's folder as its project goes
through that: the project name, voice routing, the folder a new agent starts in, and the Deploy
button, which copies don't get. Claude keys folder trust to the main repo, so a copy of a project you
trust doesn't ask again.

`GET /api/spaces/:id/copies` lists a space's copies for the New agent sheet, `POST …/agents` takes
`copy: { make: true }` or `{ name }`, and `GET /api/agents/:id/copy` counts what isn't in the project's
branch yet: uncommitted files, and commits not reachable from its HEAD (so a squash merge still counts
as unmerged). `DELETE /api/agents/:id?copy=remove` checks that again before closing anything, and
refuses if there's work left or another agent is in the copy. Neither `git worktree remove` nor
`git branch -d` is forced. Files git ignores in the copy do go with it. Only worktrees under
`.worktrees/<project>/` are ever listed or removed.

## Starting Claude in a new tab

`agent.start` types `claude` into the new tab's shell and returns right away; Whistle then
polls `agent.get` until Claude is ready for input and sends the first prompt. Three ways out:

- **Ready** (about 4s): the first prompt is sent.
- **Blocked on a question** (e.g. "trust this folder?"): the first prompt is queued until you answer.
- **Never started**: herdr sees Claude within a second when it launches, so if it hasn't
  after 8s the shell never ran it. The phone gets `agent_did_not_start` with the last lines
  of the tab's screen. The usual cause is the shell asking something at startup that eats
  the typed command (oh-my-zsh's `Would you like to update? [Y/n]` turns `claude` into
  `laude`); `zstyle ':omz:update' mode reminder` in `~/.zshrc` stops that one.

Messages queued for a pane where Claude never showed up are dropped after 5 minutes.
Failed actions are written to the log along with who tried them.

## Questions

Claude writes an AskUserQuestion to its transcript only after it is answered. While it waits,
herdr reports `blocked` and Whistle parses the question off the screen (`src/screen.js`).
Pressing the option's number answers it, so a tap sends that one key.

`:id` is `<session>/<pane>`, URL-encoded, e.g. `default%2FwY%3Ap1`.
