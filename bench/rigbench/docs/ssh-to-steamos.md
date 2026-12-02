# SSH into a SteamOS device (Steam Machine / Steam Deck)

Why this matters for rigbench: **game mode has no terminal.** Game mode is the configuration
worth benchmarking (see the findings log — desktop mode is a different platform), so the only way to
drive a capture, copy a binary over, or harvest logs while the device is in game mode is over
the network.

SSH is **off by default** on SteamOS and the `deck` user has **no password**, so `sudo` fails
until you set one. Both are done once, at the device, in desktop mode.

---

## On the device — desktop mode, once

Switch to desktop mode (Steam button → Power → Switch to Desktop) and open **Konsole**.

### 1. Give `deck` a password

```bash
passwd
```

Without this, `sudo` refuses with "no password set" — it is the step everyone trips on. This
password is only for `sudo` and console login; you will not use it to SSH once keys are set up.

### 2. Turn on the SSH daemon

```bash
sudo systemctl enable --now sshd
systemctl status sshd --no-pager
```

Expect `active (running)`.

> If `enable` fails complaining the filesystem is read-only, SteamOS's immutable root is in the
> way. Unlock it, retry, then re-lock:
> ```bash
> sudo steamos-readonly disable
> sudo systemctl enable --now sshd
> sudo steamos-readonly enable
> ```
> Try **without** unlocking first — `/etc` is normally writable and unlocking is not usually
> needed.

### 3. Get the address

```bash
ip -4 addr show scope global | grep inet
hostname
```

Note the `192.168.x.x`. Consider giving the device a **DHCP reservation** on your router — the
address changing mid-project is a needless irritation, and every script you write will hardcode
it otherwise.

---

## On the Mac — once

### 4. Make a key if you have none

```bash
ls ~/.ssh/id_ed25519.pub 2>/dev/null || ssh-keygen -t ed25519 -C "mac-studio"
```

### 5. Install it on the device

```bash
ssh-copy-id deck@192.168.x.x      # asks for the password from step 1
```

### 6. Add a shortcut

Append to `~/.ssh/config`:

```
Host steammachine
    HostName 192.168.x.x
    User deck
    IdentityFile ~/.ssh/id_ed25519
    ServerAliveInterval 30
```

`ServerAliveInterval` keeps a long benchmark run from dropping on an idle connection.

### 7. Check it

```bash
ssh steammachine 'hostname; uname -r'
```

No password prompt = keys are working.

---

## Harden it (worth the two minutes)

Once key login works, turn off password login so an open SSH port on your LAN is not a
guessable one. On the device:

```bash
sudo sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart sshd
```

**Confirm you can still log in from the Mac before closing that Konsole window.** If the key
is not actually installed, this locks you out of SSH and you have to fix it at the device.

---

## The rigbench workflow over SSH

```bash
# Copy a freshly built binary to the device
make build-linux
scp dist/rigbench-linux-amd64 steammachine:~/rigbench

# Probe the environment
ssh steammachine './rigbench doctor'

# Harvest captures made in game mode, without leaving the Mac
scp scripts/harvest-capture.sh steammachine:~/
ssh steammachine 'chmod +x harvest-capture.sh && ./harvest-capture.sh'
scp steammachine:~/rigbench-harvest/*.tar.gz ~/Downloads/
```

**Capturing in game mode:** set the per-game Steam launch options while in desktop mode, then
switch to game mode and play. Launch options persist across both modes. Harvest afterwards over
SSH — the device never has to leave game mode.

```
MANGOHUD=1 MANGOHUD_CONFIG=output_folder=/home/deck/rigbench-fixtures,log_duration=120,autostart_log=1,log_interval=0 %command%
```

`log_interval=0` is mandatory. Without it MangoHud writes ~10 Hz aggregated rows instead of
per-frame frametimes, and every percentile derived from them is meaningless.

---

## Gotchas

- **A SteamOS update can undo this.** System updates replace the root filesystem. `/etc`
  changes usually survive, but anything installed with `pacman` does not. If SSH stops working
  after an update, re-run step 2 — that is the expected fix, not a sign something broke.
- **`sudo` needs the password from step 1**, even over a key-authenticated SSH session.
- **Game mode does not stop sshd.** It is a system service and keeps running, which is the
  entire point.
- **Wi-Fi may sleep.** If the device becomes unreachable while idle mid-run, disable Wi-Fi
  power management or use Ethernet. Ethernet is the better answer for a benchmarking box
  anyway — one less variable during a capture.

---

## Moving files back and forth

### One-offs — `scp`

```bash
scp localfile steammachine:~/                 # Mac  -> device
scp steammachine:~/remotefile ~/Downloads/    # device -> Mac
scp -r steammachine:~/rigbench-fixtures ~/Downloads/   # whole directory
```

### Repeated transfers — `rsync`

Prefer this once you are moving capture sets. It skips unchanged files, resumes a broken
transfer instead of restarting, and shows progress:

```bash
rsync -avhP dist/rigbench-linux-amd64 steammachine:~/rigbench
rsync -avhP steammachine:~/rigbench-harvest ~/Downloads/
```

The trailing slash matters: `src/` copies the *contents*, `src` copies the *directory*.

### The wrapper — `scripts/rig`

Wraps the above for the workflows you actually repeat:

```bash
./scripts/rig push       # build linux/amd64, copy binary + scripts + recipes over
./scripts/rig doctor     # run rigbench doctor on the device
./scripts/rig harvest    # run harvest-capture.sh there, pull the tarball back
./scripts/rig pull       # fetch captures, harvests and bundles into ~/Downloads
./scripts/rig shell      # ssh in
./scripts/rig send FILE  # push an arbitrary file
./scripts/rig get PATH   # pull an arbitrary path
```

It uses `rsync` when present and falls back to `scp` otherwise. Point it at another machine
with `RIG_HOST=otherbox ./scripts/rig push`.

### Mounting the device as a folder (optional)

`sshfs` via macFUSE lets you browse the device in Finder. Convenient for poking around, but
**do not run a benchmark against a mounted path** — the network filesystem becomes part of
what you are measuring.

---

## Onboarding a new device in one command

Everything above — key, config entry, key install, verification — is what `rig link` does for
you. For the second device onward:

```bash
./scripts/rig link deck 192.168.1.42          # user defaults to `deck`
./scripts/rig link mybox 192.168.1.50 james   # or name the remote user
```

It generates a key if you have none, adds the `~/.ssh/config` entry (leaving an existing one
alone), installs the key, **proves key login actually works before continuing**, pushes
rigbench, runs `doctor --json`, and registers the device locally.

If any doctor check FAILED it says so explicitly, because a plan will refuse to run on that
machine until it is fixed.

```bash
./scripts/rig devices     # every registered device and its id
```

Two details worth knowing:

- **`device_id` is the identity, not the alias.** Re-linking the same machine under a second
  alias updates the existing entry instead of creating a duplicate — the same box cannot become
  two devices in the registry.
- **The address recorded is the one ssh actually resolves**, not the one you typed. If a config
  entry already exists, `rig link` reads `ssh -G` and records the working address, so a stale
  argument cannot poison the registry.

The registry lives at `~/.rigbench/devices.json`, deliberately outside the repo — which machines
you own is your setup, not part of the project. Nothing downstream depends on it: every sealed
bundle already carries its own `device_id`, so the registry is a convenience index, not a source
of truth.

Still only the device's *first* setup needs a keyboard: SSH has to be enabled on the device
itself before anything can reach it (steps 1–2 above).
