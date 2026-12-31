# Push your own games to a test device

Send a build of your own game from your computer to a Steam Deck, Steam Machine or other Linux PC
running LoadKit, then play it from the LoadKit library. The files go straight to the device over SSH.
Nothing is uploaded to a server.

Works with native Linux x86-64 builds, such as Godot's Linux export. Windows builds can't be played yet.

## Set up the device once

1. In LoadKit, open **Settings > Developer** and turn on Developer mode.
2. Turn on **Push builds**. To start and stop games from your computer, turn on **Agent control** too.
3. Make sure your computer can reach it over SSH. **Remote shell** has the steps for Tailscale, and
   **LAN SSH** works on a home network (use `--port 2222` with that one).

## Push a build

You need Node 20 or later, `ssh` and `rsync` on your computer (on Windows, use WSL). The command is
one file, [`scripts/push-game.mjs`](scripts/push-game.mjs), so you can copy it into your game's repository.

```sh
# Godot: export first, using the name of your Linux export preset.
godot --headless --export-release "Linux" build/linux/MyGame.x86_64

node push-game.mjs push --to deck@steamdeck --game my-game --name "My Game" \
  --track dev --dir build/linux --exec MyGame.x86_64 --play
```

`--dir` is the folder that holds the whole export, and `--exec` is the file in it to start. Add
`--notes "..."` to say what to look at, and `--arg=--some-flag` (as often as you need) for start options.
The build is named after the time and your game's git commit.

After the first push, only the changed parts of files are sent. `--play` starts exactly the build you just
pushed, or fails and says why. It never falls back to an older one.

## Tracks

A track is a separate line of builds, such as `dev`, `beta` or `demo`. Use any short name with `--track`.

- Each device plays one track per game: the one you pushed to last, until you choose one on the device
  in **Settings > Developer > Push builds**.
- The library shows the game once, with its track: "My Game (beta)".
- The device keeps the last 3 working builds of each track and deletes older ones.

## Use it from a script or an AI agent

Every command prints JSON and exits with 0 when it worked. A failure prints `{"ok": false, "error": "..."}`.

| Command | What it does |
| --- | --- |
| `push ... [--play]` | Uploads a build, and starts it with `--play` |
| `list --to <host>` | Games, tracks and builds, what is running, and how the last run ended |
| `play --to <host> --game <id> [--track <track>]` | Starts the newest build, without changing the chosen track |
| `log --to <host> --game <id>` | The last 64 KB the game printed on its current or last run |
| `stop --to <host> --game <id>` | Closes the game, ends it after 5 seconds if it doesn't close, and answers once it is over |

A test loop for an agent: export, `push --play`, wait, `log`, `stop`, then `list` to read the exit code.

LoadKit has to be open on the device for everything except `push`. An agent can't see the game's picture
yet: Agent control's screenshot only shows LoadKit's own window.

## What it can and can't do

- It is off until you turn it on, and turning off Push builds closes any pushed game that is running and
  takes the games out of the library. The files stay until you press Remove.
- A pushed game never starts by itself. It starts when someone presses Play, or when a request with the
  agent's token asks for it while both switches are on.
- A running game keeps running when LoadKit restarts, and LoadKit picks it up again. A game counts as
  running until everything it started has closed, except programs that detached themselves.
- A pushed game runs as your normal user, with no sandbox, like any other program. Only push builds you trust.
