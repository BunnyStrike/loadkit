import os
import signal
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

import procs

# Command lines from the facts file, section 7.
LOADKIT_REAPER = '/home/deck/.local/share/Steam/ubuntu12_32/steam-runtime-sniper/steamrt64/reaper SteamLaunch AppId=3219050300 -- "/home/deck/Loadkit-0.1.0.AppImage" --no-sandbox'
LOADKIT_MAIN = '/tmp/.mount_Loadki9aZxQ/Loadkit --no-sandbox'
LOADKIT_CHILD = '/tmp/.mount_Loadki9aZxQ/Loadkit --type=renderer --user-data-dir=/home/deck/.config/@novalite/loadkit-desktop --no-sandbox'
HL = 'reaper SteamLaunch AppId=70 -- /home/deck/.local/share/Steam/steamapps/common/Half-Life/hl.sh'
MANUAL = 'reaper SteamLaunch AppId=2693985366 -- python3 -I /tmp/loadkit-device-suite/probe_game.py --log /tmp/loadkit-device-suite/probe.log'
PROBE = 'python3 -I /tmp/loadkit-device-suite/probe_game.py'
# Another session's shell that merely mentions the files, and its ssh wrappers:
BASH_C = '/bin/bash -c readlink ~/Loadkit-0.1.0.AppImage'
BASH_PROBE = '/bin/bash -c cat /tmp/loadkit-device-suite/probe_game.py'
SH_C = 'sh -c ln -sfn /x ~/Loadkit-0.1.0.AppImage'
LOGIN_BASH = '-bash -c cat Loadkit-0.1.0.AppImage'
ZSH = '/usr/bin/zsh -c echo Loadkit-0.1.0.AppImage'
DASH = 'dash -c echo Loadkit-0.1.0.AppImage'
TAILSCALED = '/usr/bin/tailscaled be-child ssh --cmd=readlink ~/Loadkit-0.1.0.AppImage'
SSHD = 'sshd: deck@notty Loadkit-0.1.0.AppImage'
SSH = 'ssh steammachine-ts readlink Loadkit-0.1.0.AppImage'
# What a shell leaves behind: `bash -c '<one simple command>'` execs the command, so argv[0] is the command.
READLINK = '/usr/bin/readlink /home/deck/Loadkit-0.1.0.AppImage'
PY_C = 'python3 -c print(open("/home/deck/Loadkit-0.1.0.AppImage"))'
PY_C_PROBE = 'python3 -c probe_game.py'
WATCH = 'watch -n1 readlink /home/deck/Loadkit-0.1.0.AppImage'
SUDO_BASH = 'sudo -u deck /bin/bash -c readlink /home/deck/Loadkit-0.1.0.AppImage'
TAIL = 'tail -f /tmp/loadkit-device-suite/probe_game.py'
VIM = 'vim /tmp/loadkit-device-suite/probe_game.py'
PY_OTHER = 'python3 /tmp/other.py probe_game.py'
EDEN = '/tmp/.mount_Eden9aZxQ/Eden --x --user-data-dir=/home/deck/.config/loadkit-desktop-not'
# A Proton game Steam started (Castle Crashers, AppID 204360) as the device showed it in the first runs: no `reaper` in the
# list, but Steam's runtime launcher carrying `SteamLaunch AppId=` and pressure-vessel's processes under it. The exact argv
# is rebuilt from the run-3 report, not captured; what is pinned is its shape (the runtime launcher's name and the two tokens).
STEAM_RT = '/home/deck/.local/share/Steam/ubuntu12_32/steam-runtime-sniper/pressure-vessel/bin'
PROTON_LAUNCH_CLIENT = f'{STEAM_RT}/steam-runtime-launch-client --alongside-steam --host --bus-name=com.steampowered.App204360 -- reaper SteamLaunch AppId=204360 -- /home/deck/.local/share/Steam/compatibilitytools.d/proton/proton waitforexitandrun /home/deck/.local/share/Steam/steamapps/common/Castle Crashers/CastleCrashers.exe'
PROTON_SUPERVISOR = f'{STEAM_RT}/steam-runtime-supervisor --subreaper --terminate-timeout=0.5 -- SteamLaunch AppId=204360 -- proton waitforexitandrun CastleCrashers.exe'
PROTON_WINE = 'Z:\\home\\deck\\.local\\share\\Steam\\steamapps\\common\\Castle Crashers\\CastleCrashers.exe'
LAUNCH_CLIENT_FOR_LOADKIT = f'{STEAM_RT}/steam-runtime-launch-client --alongside-steam -- reaper SteamLaunch AppId=3219050300 -- /home/deck/Loadkit-0.1.0.AppImage'


def fake_proc(cmdlines, ancestors_of=None):
    """A /proc with the given {pid: cmdline}; `ancestors_of` is {pid: parent pid}."""
    root = tempfile.mkdtemp()
    for pid, cmd in cmdlines.items():
        d = os.path.join(root, str(pid))
        os.makedirs(d)
        with open(os.path.join(d, 'cmdline'), 'wb') as f:
            f.write(cmd.replace(' ', '\0').encode() + b'\0' if cmd else b'')
        with open(os.path.join(d, 'stat'), 'w') as f:
            f.write(f'{pid} (x) S {(ancestors_of or {}).get(pid, 1)} 0 0\n')
    os.makedirs(os.path.join(root, 'self'), exist_ok=True)  # not a pid directory
    return root


LOADKIT_PROCESS = r'--user-data-dir=\S*loadkit-desktop|Loadkit-[^ ]*\.AppImage|/tmp/\.mount_[^ /]*/Loadkit( |$)'
GAME_PROCESS = r'SteamLaunch AppId=|probe_game\.py'
RUNNING_GAME_PROCESS = r'SteamLaunch AppId=(?!3219050300\b)|probe_game\.py'


class FindTest(unittest.TestCase):
    def find(self, pattern, cmds, **kw):
        root = fake_proc(cmds, kw.pop('ancestors_of', None))
        return procs.find(pattern, proc_root=root, exclude=kw.pop('exclude', set()))

    def test_matches_real_launch_lines(self):
        cmds = {10: LOADKIT_REAPER, 11: LOADKIT_MAIN, 12: LOADKIT_CHILD, 13: HL, 14: MANUAL, 15: PROBE}
        self.assertEqual(self.find(LOADKIT_PROCESS, cmds), [10, 11, 12])
        self.assertEqual(self.find(GAME_PROCESS, cmds), [10, 13, 14, 15])
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, cmds), [13, 14, 15])

    def test_the_main_process_alone_matches_through_the_mount_alternative(self):
        self.assertEqual(self.find(LOADKIT_PROCESS, {11: LOADKIT_MAIN}), [11])
        self.assertEqual(self.find(LOADKIT_PROCESS, {11: '/tmp/.mount_Eden9/Eden --x'}), [])

    def test_never_matches_shells_or_ssh_wrappers_that_only_mention_the_files(self):
        cmds = {20: BASH_C, 21: BASH_PROBE, 22: SH_C, 23: LOGIN_BASH, 24: ZSH, 25: DASH, 26: TAILSCALED, 27: SSHD, 28: SSH}
        self.assertEqual(self.find(LOADKIT_PROCESS, cmds), [])
        self.assertEqual(self.find(GAME_PROCESS, cmds), [])
        self.assertEqual(self.find('probe_game', cmds), [])

    def test_never_matches_a_command_that_only_mentions_the_files_whatever_its_argv0(self):
        cmds = {30: READLINK, 31: PY_C, 32: PY_C_PROBE, 33: WATCH, 34: SUDO_BASH, 35: TAIL, 36: VIM, 37: PY_OTHER}
        self.assertEqual(self.find(LOADKIT_PROCESS, cmds), [])
        self.assertEqual(self.find(GAME_PROCESS, cmds), [])
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, cmds), [])
        self.assertEqual(self.find('probe_game', cmds), [])

    def test_a_scenarios_own_pattern_only_finds_our_processes_too(self):
        # the handoff scenario looks the game up by a pattern of its own, then waits for its focus
        cmds = {40: 'reaper SteamLaunch AppId=70 -- hl2_linux -game hl', 41: 'hl2_linux -game hl', 42: 'less hl2_linux'}
        root = fake_proc(cmds, ancestors_of={41: 40, 40: 1, 42: 1})
        self.assertEqual(procs.find('hl2_linux', proc_root=root, exclude=set()), [40, 41])

    def test_a_game_Loadkit_started_is_found_through_its_parent(self):
        cmds = {50: LOADKIT_MAIN, 51: 'flatpak run com.google.Chrome --kiosk https://example.test', 52: 'vim --kiosk'}
        root = fake_proc(cmds, ancestors_of={51: 50, 50: 1, 52: 1})
        self.assertEqual(procs.find(r'com\.google\.Chrome.*--kiosk', proc_root=root, exclude=set()), [51])

    def test_another_appimages_main_process_is_not_ours(self):
        self.assertEqual(self.find('Eden', {60: EDEN}), [])
        self.assertEqual(self.find(LOADKIT_PROCESS, {60: '/tmp/.mount_Eden9/Eden --x'}), [])

    def test_the_probe_game_is_ours_when_python_runs_it_as_a_script(self):
        cmds = {70: 'python3 -I /tmp/loadkit-device-suite/probe_game.py --log x', 71: 'python3.14 -u probe_game.py', 72: 'python3 -m probe_game.py'}
        self.assertEqual(self.find(GAME_PROCESS, cmds), [70, 71])

    def test_a_process_is_ours_by_its_exe_link_too(self):
        root = fake_proc({80: '/proc/self/exe --x Loadkit-0.1.0.AppImage'})
        os.symlink('/home/deck/Applications/Loadkit-0.1.58-x86_64.AppImage', os.path.join(root, '80', 'exe'))
        self.assertEqual(procs.find(LOADKIT_PROCESS, proc_root=root, exclude=set()), [80])

    def test_a_real_process_next_to_shells_is_still_found(self):
        self.assertEqual(self.find(LOADKIT_PROCESS, {20: BASH_C, 10: LOADKIT_REAPER, 28: SSH}), [10])

    def test_skips_the_excluded_pids(self):
        self.assertEqual(self.find(GAME_PROCESS, {13: HL, 15: PROBE}, exclude={13}), [15])

    def test_skips_kernel_threads_with_an_empty_cmdline(self):
        self.assertEqual(self.find('.*', {2: '', 3: PROBE}), [3])

    def test_the_pattern_is_python_re_with_lookahead(self):
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, {1: LOADKIT_REAPER.replace('AppImage" ', 'AppImage ')}), [])

    def test_excludes_its_own_ancestors_by_default(self):
        cmds = {100: PROBE, 101: PROBE, 102: PROBE}
        root = fake_proc(cmds, ancestors_of={102: 101, 101: 100, 100: 1})
        self.assertEqual(procs.find(GAME_PROCESS, proc_root=root, self_pid=102), [])
        self.assertEqual(procs.find(GAME_PROCESS, proc_root=root, self_pid=999), [100, 101, 102])

    def test_a_bad_pattern_is_an_error(self):
        with self.assertRaises(Exception):
            self.find('(', {1: PROBE})

    @unittest.skipUnless(os.path.isdir('/proc/self'), 'needs Linux /proc')
    def test_a_real_proc_finds_a_live_child_but_not_itself(self):
        # A live child with a distinctive command line is found; the finder's own process is not.
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)  # lkprobe-xyzzy'])
        try:
            time.sleep(0.2)
            self.assertEqual(procs.find('lkprobe-xyzzy'), [child.pid])
        finally:
            child.kill()
            child.wait()


class ProtonGameTest(unittest.TestCase):
    """A Steam game that runs under Steam's runtime launcher (Proton, pressure-vessel) has no `reaper` the helper recognises;
    its command line says `SteamLaunch AppId=<id>`, and that, with the runtime's own executable, makes its tree ours."""

    def find(self, pattern, cmds, ancestors_of=None):
        return procs.find(pattern, proc_root=fake_proc(cmds, ancestors_of), exclude=set())

    def test_the_running_game_pattern_sees_a_proton_game_and_its_supervisor(self):
        cmds = {200: PROTON_LAUNCH_CLIENT, 201: PROTON_SUPERVISOR}
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, cmds), [200, 201])
        self.assertEqual(self.find(GAME_PROCESS, cmds), [200, 201])

    def test_the_whole_tree_under_it_is_ours_to_find_by_a_pattern_of_its_own(self):
        cmds = {200: PROTON_LAUNCH_CLIENT, 202: PROTON_WINE}
        self.assertEqual(self.find('CastleCrashers', cmds, ancestors_of={202: 200, 200: 1}), [200, 202])

    def test_a_process_with_that_name_but_no_such_parent_is_not_ours(self):
        self.assertEqual(self.find('CastleCrashers', {203: PROTON_WINE}, ancestors_of={203: 1}), [])

    def test_loadkits_own_launch_through_the_runtime_launcher_is_not_a_running_game(self):
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, {204: LAUNCH_CLIENT_FOR_LOADKIT}), [])

    def test_loadkit_and_steam_are_not_a_game(self):
        main = '/tmp/.mount_LoadkiAbCd/Loadkit --no-sandbox'
        root = fake_proc({240: 'reaper SteamLaunch AppId=70 -- hl.sh', 241: 'hl2_linux -game hl', 250: LOADKIT_REAPER, 251: main, 260: 'steamwebhelper'},
                         ancestors_of={241: 240, 251: 250})
        self.assertEqual([pid for pid in (241, 251, 260) if procs.is_game(pid, root)], [241])

    def test_it_can_be_signalled(self):
        root = fake_proc({205: PROTON_LAUNCH_CLIENT})
        self.assertTrue(procs.is_ours(205, root))

    def test_a_game_whose_reaper_died_is_still_found_through_its_supervisor(self):
        # Seen on the Steam Machine (2027-01-01): the launch is one argument, the script of a `/bin/sh -c`.
        root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, root)
        script = '/home/deck/.local/share/Steam/ubuntu12_32/steam-launch-wrapper -- reaper SteamLaunch AppId={} -- proton hl.exe'
        for pid, parent, argv in (
            (300, 1, [f'{STEAM_RT}/steam-runtime-supervisor', '--terminate-when-signaled', '--', '/bin/sh', '-c', script.format(70)]),
            (301, 300, ['S:\\common\\Half-Life\\hl.exe', '-steam']),
            (310, 1, [f'{STEAM_RT}/steam-runtime-supervisor', '--', '/bin/sh', '-c', script.format(3219050300)]),
        ):
            os.mkdir(os.path.join(root, str(pid)))
            with open(os.path.join(root, str(pid), 'cmdline'), 'wb') as f:
                f.write(b''.join(a.encode() + b'\0' for a in argv))
            with open(os.path.join(root, str(pid), 'stat'), 'w') as f:
                f.write(f'{pid} (x) S {parent} 0 0')
        self.assertEqual(procs.find(RUNNING_GAME_PROCESS, proc_root=root, exclude=set()), [300])
        self.assertTrue(procs.is_ours(301, root))
        self.assertFalse(procs.is_ours(310, root))

    def test_a_shell_or_a_viewer_that_only_mentions_the_launch_is_never_ours(self):
        cmds = {
            210: '/bin/bash -c steam-runtime-launch-client SteamLaunch AppId=204360',
            211: 'tail -f /home/deck/steam.log SteamLaunch AppId=204360',
            212: 'grep SteamLaunch AppId=204360 /home/deck/.local/share/Steam/logs/gameprocess_log.txt',
            213: 'ssh steammachine-ts pgrep -f SteamLaunch AppId=204360',
            214: 'steam-runtime-launch-client --help',
            215: 'vim steam-runtime-launch-client SteamLaunch.txt',
        }
        self.assertEqual(self.find(RUNNING_GAME_PROCESS, cmds), [])
        self.assertEqual(self.find('.*', cmds), [])
        for pid in cmds:
            self.assertFalse(procs.is_ours(pid, fake_proc(cmds)), pid)

    def test_the_runtime_launcher_for_another_game_is_found_but_not_by_the_loadkit_pattern(self):
        cmds = {220: PROTON_LAUNCH_CLIENT}
        self.assertEqual(self.find(LOADKIT_PROCESS, cmds), [])

    def test_a_runtime_launcher_that_names_no_steam_launch_is_not_ours(self):
        self.assertEqual(self.find('.*', {230: f'{STEAM_RT}/steam-runtime-launch-client --alongside-steam -- /usr/bin/true'}), [])


class KillTest(unittest.TestCase):
    def test_kill_returns_the_time_before_the_signal(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            before = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000
            r = procs.kill(child.pid, 'SIGKILL', allow=lambda p: True)
            self.assertGreaterEqual(r['at'], before)
            self.assertNotIn('gone', r)
            child.wait(timeout=5)
        finally:
            child.kill()

    def test_killing_a_pid_that_is_gone_is_success(self):
        child = subprocess.Popen([sys.executable, '-c', 'pass'])
        child.wait()
        r = procs.kill(child.pid, 'SIGTERM', allow=lambda p: True)
        self.assertIs(r['gone'], True)
        self.assertIn('at', r)

    def test_accepts_signal_names_and_numbers_and_refuses_unknown_ones(self):
        self.assertEqual(procs.parse_signal('SIGTERM'), signal.SIGTERM)
        self.assertEqual(procs.parse_signal('KILL'), signal.SIGKILL)
        self.assertEqual(procs.parse_signal(9), signal.SIGKILL)
        with self.assertRaises(ValueError):
            procs.parse_signal('SIGNOPE')

    def test_refuses_a_process_that_is_not_ours_and_does_not_signal_it(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            with self.assertRaises(procs.NotOurs) as ctx:
                procs.kill(child.pid, 'SIGKILL')
            self.assertIn('not Loadkit', str(ctx.exception))
            time.sleep(0.1)
            self.assertIsNone(child.poll())  # still running
        finally:
            child.kill()
            child.wait()

    def test_checks_again_right_before_the_signal_so_a_reused_pid_is_safe(self):
        # find said the pid was ours; by the time the signal is due it belongs to someone else
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            verdicts = iter([False])
            with self.assertRaises(procs.NotOurs):
                procs.kill(child.pid, 'SIGTERM', allow=lambda p: next(verdicts))
            time.sleep(0.1)
            self.assertIsNone(child.poll())
        finally:
            child.kill()
            child.wait()

    def test_a_pidfd_is_used_when_there_is_one(self):
        if not hasattr(os, 'pidfd_open'):
            self.skipTest('no pidfd on this platform')
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            self.assertNotIn('gone', procs.kill(child.pid, 'SIGKILL', allow=lambda p: True))
            child.wait(timeout=5)
        finally:
            child.kill()

    def test_refuses_pid_1_and_its_own_pid(self):
        with self.assertRaises(ValueError):
            procs.kill(1, 'SIGTERM')
        with self.assertRaises(ValueError):
            procs.kill(os.getpid(), 'SIGTERM')


class ExitedTest(unittest.TestCase):
    def test_an_already_gone_pid_returns_at_once(self):
        child = subprocess.Popen([sys.executable, '-c', 'pass'])
        child.wait()
        t = time.monotonic()
        r = procs.exited(child.pid, 5000)
        self.assertLess(time.monotonic() - t, 0.5)
        self.assertIn('at', r)

    def test_waits_for_a_process_to_exit_and_stamps_it(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(0.3)'])
        before = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000
        r = procs.exited(child.pid, 5000, reaper=child)
        self.assertGreaterEqual(r['at'], before + 250)

    def test_times_out_with_an_error(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            with self.assertRaises(procs.ExitTimeout):
                procs.exited(child.pid, 100)
        finally:
            child.kill()
            child.wait()

    @unittest.skipUnless(os.path.isdir('/proc/self'), 'needs Linux /proc')
    def test_a_zombie_counts_as_exited(self):
        child = subprocess.Popen([sys.executable, '-c', 'pass'])
        time.sleep(0.3)  # exited, not yet reaped
        self.assertIn('at', procs.exited(child.pid, 1000))
        child.wait()


class StopAllTest(unittest.TestCase):
    def test_stops_what_matches_with_sigterm_then_sigkill(self):
        stubborn = subprocess.Popen([sys.executable, '-c', 'import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)  # lkstop-xyzzy'])
        polite = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)  # lkstop-xyzzy'])
        time.sleep(0.4)
        # the test owns the children, so something has to reap them (a real target's parent does that)
        for child in (stubborn, polite):
            threading.Thread(target=child.wait, daemon=True).start()
        try:
            procs.stop_all(['lkstop-xyzzy'], term_wait_s=0.5, find=lambda pattern: [stubborn.pid, polite.pid], allow=lambda p: True)
            self.assertIsNotNone(stubborn.wait(timeout=5))
            self.assertIsNotNone(polite.wait(timeout=5))
        finally:
            stubborn.kill()
            polite.kill()

    def test_does_not_stop_a_process_that_is_not_ours_even_if_found(self):
        bystander = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            with self.assertRaises(RuntimeError) as ctx:
                procs.stop_all(['x'], term_wait_s=0.2, find=lambda pattern: [bystander.pid])
            self.assertIn('refusing', str(ctx.exception))
            time.sleep(0.1)
            self.assertIsNone(bystander.poll())
        finally:
            bystander.kill()
            bystander.wait()

    def test_reports_every_failure_but_tries_every_pattern(self):
        seen = []

        def find(pattern):
            seen.append(pattern)
            if pattern == 'a':
                raise RuntimeError('find broke')
            return []

        with self.assertRaises(RuntimeError) as ctx:
            procs.stop_all(['a', 'b'], find=find)
        self.assertEqual(seen, ['a', 'b'])
        self.assertIn('find broke', str(ctx.exception))


if __name__ == '__main__':
    unittest.main()
