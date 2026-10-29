"""The detached watchdog and the signal handlers, against real processes in a temp folder (restore steps are
marker files; nothing on this machine is touched)."""
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

import fake_guard_deps
import helper
import watchdog
from watchdog import Watchdog, guard_main

HERE = os.path.dirname(os.path.abspath(__file__))

# A stand-in for the helper: armed with a guard, installs the real signal handlers, then waits to be killed.
SCRIPT = '''
import os, sys, time
sys.path.insert(0, {here!r})
import fake_guard_deps, helper, watchdog
d = os.environ["FAKE_GUARD_DIR"]
guard = watchdog.GuardProcess(env={{"FAKE_GUARD_DIR": d}}, test_deps="fake_guard_deps:make") if {guarded!r} else None
wd = watchdog.Watchdog(**fake_guard_deps.make(), guard=guard)
class Svc:
    watchdog = wd
    def shutdown(self): open(os.path.join(d, "marker-shutdown"), "a").write("x")
helper.install_signal_handlers(Svc(), exit_fn=os._exit)
wd.arm({plan!r}, 60000)
print("ready", guard.pid() if guard else "", flush=True)
time.sleep(60)
'''


def read_json(path):
    with open(path) as f:
        return json.load(f)


class DeviceCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.plan = fake_guard_deps.prepare(self.dir)
        self.pins = fake_guard_deps.pins(self.dir)
        self.procs = []

    def tearDown(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
            p.wait()
            if p.stdout:
                p.stdout.close()

    def assert_restored(self):
        self.assertEqual(os.readlink(self.pins.app_link), self.plan['linkTarget'])
        self.assertFalse(os.path.exists(self.pins.flag_file))
        self.assertEqual(read_json(self.pins.manual_games_file), [{'id': 'mine'}])
        self.assertFalse(os.path.exists(self.pins.lock_file))

    def marker(self, name):
        return os.path.exists(os.path.join(self.dir, f'marker-{name}'))

    def start_stand_in(self, guarded):
        env = {**os.environ, 'FAKE_GUARD_DIR': self.dir}
        p = subprocess.Popen(
            [sys.executable, '-I', '-c', SCRIPT.format(here=HERE, plan=self.plan, guarded=guarded)],
            stdout=subprocess.PIPE, text=True, env=env,
        )
        self.procs.append(p)
        ready = p.stdout.readline().split()
        self.assertEqual(ready[:1], ['ready'])
        return p, (int(ready[1]) if len(ready) > 1 else None)

    def wait_for(self, path, secs=10):
        end = time.time() + secs
        while time.time() < end and not os.path.exists(path):
            time.sleep(0.05)
        self.assertTrue(os.path.exists(path), f'{path} never appeared')


class SignalTest(DeviceCase):
    def test_sigterm_restores_the_device_and_exits(self):
        p, _ = self.start_stand_in(guarded=False)
        p.send_signal(signal.SIGTERM)
        self.assertEqual(p.wait(timeout=10), 0)
        self.assert_restored()
        self.assertEqual(read_json(os.path.join(self.dir, 'cleanup.json'))['reason'], 'signal')
        self.assertTrue(self.marker('shutdown'))

    def test_sighup_restores_too(self):
        p, _ = self.start_stand_in(guarded=False)
        p.send_signal(signal.SIGHUP)
        self.assertEqual(p.wait(timeout=10), 0)
        self.assert_restored()

    def test_the_handler_starts_no_thread_it_wakes_one_that_was_started_earlier(self):
        # Thread.start takes a lock that is not reentrant: inside a signal handler it can deadlock
        exits, calls = [], []

        class Svc:
            class watchdog:
                @staticmethod
                def restore(reason):
                    calls.append(reason)

            @staticmethod
            def shutdown():
                calls.append('shutdown')

        handler = helper.make_signal_handler(Svc, exit_fn=exits.append)
        with mock.patch.object(threading.Thread, 'start', side_effect=AssertionError('started a thread in the handler')):
            handler(signal.SIGTERM, None)
            handler(signal.SIGHUP, None)  # a second signal while the first is being handled
        end = time.time() + 5
        while not exits and time.time() < end:
            time.sleep(0.01)
        time.sleep(0.1)
        self.assertEqual(calls, ['signal', 'shutdown'])  # restored once
        self.assertEqual(exits, [0])

    def test_the_handler_restores_only_while_armed(self):
        exits = []
        calls = []

        class Svc:
            class watchdog:
                @staticmethod
                def restore(reason):
                    calls.append(reason)

            @staticmethod
            def shutdown():
                calls.append('shutdown')

        handler = helper.make_signal_handler(Svc, exit_fn=exits.append)
        handler(signal.SIGTERM, None)
        end = time.time() + 5
        while not exits and time.time() < end:
            time.sleep(0.01)
        self.assertEqual(calls, ['signal', 'shutdown'])
        self.assertEqual(exits, [0])


class GuardProcessTest(DeviceCase):
    def test_the_detached_watchdog_restores_when_the_helper_is_sigkilled(self):
        p, guard_pid = self.start_stand_in(guarded=True)
        self.assertIsNotNone(guard_pid)
        self.assertNotEqual(os.getsid(guard_pid), os.getsid(p.pid))  # its own session: it outlives the helper's
        p.kill()
        p.wait(timeout=5)
        self.wait_for(os.path.join(self.dir, 'cleanup.json'))
        self.assert_restored()
        written = read_json(os.path.join(self.dir, 'cleanup.json'))
        self.assertEqual(written['reason'], 'helper-died')
        self.assertTrue(written['ok'])
        self.assertTrue(self.marker('stop') and self.marker('steam') and self.marker('unplug'))

    def test_a_helper_that_restored_itself_leaves_the_guard_with_nothing_to_do(self):
        p, guard_pid = self.start_stand_in(guarded=True)
        p.send_signal(signal.SIGTERM)
        self.assertEqual(p.wait(timeout=10), 0)
        self.assert_restored()
        self.assertEqual(read_json(os.path.join(self.dir, 'cleanup.json'))['reason'], 'signal')
        # the guard saw `done`, then EOF: it exits without restoring again (the marker files were written once)
        end = time.time() + 5
        while time.time() < end:
            try:
                os.kill(guard_pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        with open(os.path.join(self.dir, 'marker-stop')) as f:
            self.assertEqual(f.read(), 'x')

    def run_guard(self, messages, helper_pid=None):
        """guard_main in this process over a pipe: write the messages, close, and let it finish."""
        r, w = os.pipe()
        deps = fake_guard_deps.make()
        result = {}
        t = threading.Thread(target=lambda: result.setdefault('code', guard_main(helper_pid or os.getpid(), stdin_fd=r, deps=deps)))
        t.start()
        for m in messages:
            os.write(w, (json.dumps(m) + '\n').encode())
        os.close(w)
        t.join(10)
        os.close(r)
        self.assertFalse(t.is_alive())
        return result['code']

    def setUp(self):
        super().setUp()
        os.environ['FAKE_GUARD_DIR'] = self.dir

    def tearDown(self):
        os.environ.pop('FAKE_GUARD_DIR', None)
        super().tearDown()

    def test_pipe_eof_while_armed_restores(self):
        self.assertEqual(self.run_guard([{'t': 'arm', 'plan': self.plan, 'graceMs': 60000}]), 0)
        self.assert_restored()

    def test_done_or_disarm_before_eof_restores_nothing(self):
        for stand_down in ('done', 'disarm'):
            self.plan = fake_guard_deps.prepare(self.dir)
            self.run_guard([{'t': 'arm', 'plan': self.plan, 'graceMs': 60000}, {'t': stand_down}])
            self.assertTrue(os.path.exists(self.pins.flag_file), stand_down)

    def test_a_helper_pid_that_is_gone_restores_without_waiting_for_eof(self):
        gone = subprocess.Popen([sys.executable, '-c', 'pass'])
        gone.wait()
        watchdog.GUARD_POLL_S, old = 0.05, watchdog.GUARD_POLL_S
        try:
            r, w = os.pipe()  # stays open: only the pid check can end the loop
            os.write(w, (json.dumps({'t': 'arm', 'plan': self.plan, 'graceMs': 60000}) + '\n').encode())
            code = guard_main(gone.pid, stdin_fd=r, deps=fake_guard_deps.make())
            os.close(r)
            os.close(w)
        finally:
            watchdog.GUARD_POLL_S = old
        self.assertEqual(code, 0)
        self.assert_restored()

    def test_the_inherited_environment_alone_never_swaps_the_restore_steps(self):
        os.environ['LOADKIT_SUITE_GUARD_DEPS'] = 'fake_guard_deps:make'
        try:
            with mock.patch.object(watchdog, 'real_deps', return_value={'real': True}) as real:
                self.assertEqual(watchdog._load_deps(), {'real': True})
            real.assert_called_once_with()
        finally:
            del os.environ['LOADKIT_SUITE_GUARD_DEPS']

    def test_the_guard_is_started_with_test_deps_only_when_asked(self):
        calls = []

        class FakeProc:
            stdin = mock.Mock()

            def poll(self):
                return None

        for kwargs, want in (({}, False), ({'test_deps': 'fake_guard_deps:make'}, True)):
            calls.clear()
            g = watchdog.GuardProcess(helper_pid=1234, popen=lambda argv, **kw: (calls.append(argv), FakeProc())[1], **kwargs)
            g.send({'t': 'arm'})
            self.assertEqual('--test-deps' in calls[0], want)
            self.assertEqual(calls[0][1:3], ['-I', os.path.abspath(watchdog.__file__)])

    def test_two_restores_do_not_overlap_and_the_second_finds_nothing(self):
        wd = Watchdog(**fake_guard_deps.make())
        wd.arm(self.plan, 1000)
        self.assertTrue(wd.restore('a')['ok'])
        self.assertIsNone(wd.restore('b'))


if __name__ == '__main__':
    unittest.main()
