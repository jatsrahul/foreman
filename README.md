# Foreman

Small jobs go to small models, every time. For Claude Code, Cowork and Codex.

You can ask Claude to "use Haiku for the easy parts", and sometimes it will.
Foreman does not ask. It sits between the AI and its helpers, looks at every
helper before it starts, and sets the model itself. That makes it an
enforcement, not a skill.

> Unofficial community tool. Not made by or affiliated with Anthropic or OpenAI.

## Install

**Mac**: open Terminal, paste this line, press Return.

```bash
curl -fsSL https://raw.githubusercontent.com/jatsrahul/foreman/main/install.sh | bash
```

**Windows**: open PowerShell, paste this line, press Enter.

```powershell
irm https://raw.githubusercontent.com/jatsrahul/foreman/main/install.ps1 | iex
```

It finds Claude Code and Codex on your machine and sets up the ones you have.
No administrator password is needed. Then:

- **Claude Code**: open a new session. That is all.
- **Codex**: open it, type `/hooks` and approve Foreman once. Codex asks this for
  every new hook.
- **Cowork**: in the Claude app, go to **Customize > Plugins > Add marketplace**,
  enter `jatsrahul/foreman`, and install Foreman. Start a new chat and ask
  "Is Foreman active?" to check.

## What it does

| | Claude Code and Cowork | Codex |
| --- | --- | --- |
| Sets the model of every helper by the size of its job | Enforced | Enforced |
| Limits how many helpers one message can start | Enforced | Enforced |
| Stops the big model doing browser steps, app lookups and web lookups itself | Enforced | No |
| Splits big tasks into parallel helpers, and has the work checked | Guided | Guided |
| Tells you afterwards what ran on which model | Yes | Yes |

**Enforced** means the AI cannot skip it. **Guided** means Foreman tells the AI
to do it at the start of each session, but the AI decides.

After a task you see a line like this:

```text
Foreman: 4 helpers ran (3 Haiku, 1 Sonnet), 2 moved to a smaller model.
```

## Three modes

| Job | Saver | Balanced (default) | Best |
| --- | --- | --- | --- |
| Small: search, read, click, copy, check | Haiku | Haiku | Sonnet |
| Medium: build, fix, write, research | Sonnet | Sonnet | Opus |
| Large: architecture, root causes, security | Sonnet | Opus | Opus |
| Browser, app and web steps in the main chat | Almost none | A few per message | No limit |

Codex uses its own three sizes in the same way (`aiforeman status` shows them).
If the AI picks something cheaper than the limit, Foreman leaves it alone.

## You stay in charge

Type these in any chat. Only your own messages count; the AI cannot lift a limit
for itself.

| You type | What happens |
| --- | --- |
| `use opus` (or any model) anywhere in a message | Helpers may use it for that message |
| `foreman off` anywhere in a message | Foreman stays out of that message |
| `foreman saver`, `foreman balanced`, `foreman best` | Changes the mode for that chat |

## Commands

| Command | What it does |
| --- | --- |
| `aiforeman status` | What is on, which mode, which models |
| `aiforeman mode saver` | Change the mode for good (`saver`, `balanced`, `best`) |
| `aiforeman report` | What Foreman did in the last 7 days |
| `aiforeman doctor` | Runs a real check of every part |
| `aiforeman off` and `aiforeman on` | Pause and bring back |
| `aiforeman uninstall` | Remove it and put your settings back |

## Make it yours

`~/.foreman/config.json` takes your own models and limits:

```json
{
  "mode": "balanced",
  "neverBlock": ["my-browser"],
  "modes": {
    "balanced": {
      "claude": { "medium": "haiku" },
      "codex": { "small": "gpt-6-luna" },
      "free": { "browser": 5, "lookup": 10, "web": 10 },
      "maxHelpers": 8
    }
  }
}
```

`neverBlock` lists parts of tool names the main chat may always use.

## Good to know

- **It judges a job by its short description**, using plain word rules. It will
  sometimes be wrong; name a model in your message when it matters. Newer Codex
  versions hide the helper's instructions, so there it goes by the task name.
- **It cannot change the model of the main chat.** You pick that. Foreman works
  best with a strong main model that hands out the work.
- **More helpers is not always cheaper.** Each one starts from zero, so Foreman
  tells the AI to keep single small steps to itself.
- **Your own agents** that name a model in their file keep it. Forks run on the
  main chat's model; saver mode refuses them.
- **Safety valve**: where no helper can be started, the third refusal in a row
  opens the gate, so you are never stuck. The report shows when that happened.
- **If Foreman itself fails**, it steps aside and your work goes on.
- **ChatGPT on the web** has no place to plug in something like this.

## What it touches

Three small helper agents and five entries in `~/.claude/settings.json`; the same
in `~/.codex` (`hooks.json`, and a marked block in `config.toml` unless you have
your own `[agents]` settings). Copies of what it changed are kept in
`~/.foreman/backups`. Nothing leaves your machine: Foreman makes no network calls
after the install. Its notes hold job descriptions and model names, not your
chats, and are deleted after 30 days.

## Check it yourself

```bash
git clone https://github.com/jatsrahul/foreman.git && cd foreman
node --test "test/*.test.mjs"
```

The live tests drive the real Claude Code and Codex programs with a pretend
model behind them and look at which model each helper asks for. They need no
account.

## Licence

MIT. See [LICENSE](LICENSE).
