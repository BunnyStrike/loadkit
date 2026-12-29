# Recorded input sessions

Each `.jsonl` file is one controller session, and the `.expected` file next to it lists the intents
it must produce. `cargo test` replays all of them.

To record one on a Linux machine (LoadKit can keep running):

```sh
loadkit-engine record > my-session.jsonl
```

Add `--steam-slots FILE` when Steam didn't start your shell. FILE is the value of
`SteamVirtualGamepadInfo` in the environment of anything Steam did start. Without it the session
can't show which pads Steam wraps.

`loadkit-engine replay my-session.jsonl` prints what the session produces. Read the output and check
it is what should have happened before you save it as the expected result. Start the file with a
`{"note":"..."}` line that says which controller and machine it came from.

A recording holds controller names, ids and button events, and Steam's list of the pads it wraps.
Nothing else from the machine is in it.
