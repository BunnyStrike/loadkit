import os
import signal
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


def fake_proc(cmdlines, ancestors_of=None):
    """A /proc with the given {pid: cmdline}."""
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


class KillTest(unittest.TestCase):
    def test_kill_returns_the_time_before_the_signal(self):
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            before = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000
            r = procs.kill(child.pid, 'SIGKILL')
            self.assertGreaterEqual(r['at'], before)
            self.assertNotIn('gone', r)
            child.wait(timeout=5)
        finally:
            child.kill()

    def test_killing_a_pid_that_is_gone_is_success(self):
        child = subprocess.Popen([sys.executable, '-c', 'pass'])
        child.wait()
        r = procs.kill(child.pid, 'SIGTERM')
        self.assertIs(r['gone'], True)
        self.assertIn('at', r)

    def test_accepts_signal_names_and_numbers_and_refuses_unknown_ones(self):
        self.assertEqual(procs.parse_signal('SIGTERM'), signal.SIGTERM)
        self.assertEqual(procs.parse_signal('KILL'), signal.SIGKILL)
        self.assertEqual(procs.parse_signal(9), signal.SIGKILL)
        with self.assertRaises(ValueError):
            procs.parse_signal('SIGNOPE')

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
            procs.stop_all(['lkstop-xyzzy'], term_wait_s=0.5, find=lambda pattern: [stubborn.pid, polite.pid])
            self.assertIsNotNone(stubborn.wait(timeout=5))
            self.assertIsNotNone(polite.wait(timeout=5))
        finally:
            stubborn.kill()
            polite.kill()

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
