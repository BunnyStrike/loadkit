import json
import os
import tempfile
import unittest

from watchdog import Watchdog

PROBE_ID = 'loadkit-device-suite-probe'


def jload(path):
    with open(path) as f:
        return json.load(f)


class WatchdogTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.p = lambda name: os.path.join(self.dir, name)
        self.link = self.p('Loadkit-0.1.0.AppImage')
        self.original = self.p('Loadkit-0.1.57-x86_64.AppImage')
        self.candidate = self.p('Loadkit-0.1.58-suite-abc.AppImage')
        for f in (self.original, self.candidate):
            open(f, 'w').close()
        os.symlink(self.candidate, self.link)
        self.flag = self.p('test-channel')
        open(self.flag, 'w').close()
        self.games = self.p('manual-games.json')
        self.mine = {'id': 'mine', 'name': 'Mine', 'exec': '/bin/true', 'args': ['x']}
        self.probe = {'id': PROBE_ID, 'name': 'Loadkit probe game', 'exec': 'python3', 'args': ['-I', 'p.py']}
        with open(self.games, 'w') as f:
            json.dump([self.mine, self.probe], f, separators=(',', ':'))
        self.lock = self.p('lock')
        open(self.lock, 'w').close()
        self.cleanup_file = self.p('cleanup.json')
        self.calls = []
        self.now = 1000.0
        self.exited = []
        self.fail = set()
        self.plan = {
            'linkTarget': self.original,
            'flagFile': self.flag,
            'manualGamesFile': self.games,
            'probeGameId': PROBE_ID,
            'lockFile': self.lock,
        }

        def step(name):
            def fn(*args):
                self.calls.append(name)
                if name in self.fail:
                    raise RuntimeError(f'{name} broke')

            return fn

        self.wd = Watchdog(
            stop_processes=step('stop-processes'),
            steam_url=step('release-steam-input'),
            unplug_pads=step('unplug-fake-pads'),
            app_link=self.link,
            cleanup_file=self.cleanup_file,
            clock=lambda: self.now,
            on_expire=lambda: self.exited.append(True),
        )

    def device_restored(self):
        self.assertEqual(os.readlink(self.link), self.original)
        self.assertFalse(os.path.exists(self.flag))
        self.assertEqual(jload(self.games), [self.mine])
        self.assertFalse(os.path.exists(self.lock))

    def test_stdin_closing_runs_every_restore_step_and_a_failing_step_doesnt_stop_the_rest(self):
        self.fail = {'release-steam-input'}
        self.wd.arm(self.plan, 60_000)
        result = self.wd.on_stdin_closed()
        self.assertEqual(self.calls, ['stop-processes', 'release-steam-input', 'unplug-fake-pads'])
        # the failed step did not stop the file steps
        self.assertEqual(os.readlink(self.link), self.original)
        self.assertFalse(os.path.exists(self.flag))
        self.assertEqual(jload(self.games), [self.mine])
        self.assertFalse(result['ok'])
        steps = {s['name']: s for s in result['steps']}
        self.assertFalse(steps['release-steam-input']['ok'])
        self.assertIn('broke', steps['release-steam-input']['error'])
        self.assertTrue(steps['stop-processes']['ok'])
        # like cleanup.ts: a failed restore keeps the lock, so the next run is refused
        self.assertTrue(os.path.exists(self.lock))
        self.assertFalse(steps['remove-lock']['ok'])
        written = jload(self.cleanup_file)
        self.assertFalse(written['ok'])
        self.assertEqual(written['reason'], 'stdin-closed')
        self.assertEqual([s['name'] for s in written['steps']], [s['name'] for s in result['steps']])

    def test_a_clean_restore_does_every_step_in_the_documented_order_and_removes_the_lock(self):
        self.wd.arm(self.plan, 60_000)
        result = self.wd.on_stdin_closed()
        self.assertTrue(result['ok'])
        self.assertEqual(
            [s['name'] for s in result['steps']],
            ['stop-processes', 'release-steam-input', 'unplug-fake-pads', 'remove-flag-file', 'remove-probe-game', 'restore-app-link', 'remove-lock'],
        )
        self.device_restored()
        self.assertTrue(jload(self.cleanup_file)['ok'])

    def test_it_sends_the_release_url(self):
        urls = []
        wd = Watchdog(stop_processes=lambda: None, steam_url=urls.append, unplug_pads=lambda: None, app_link=self.link, cleanup_file=self.cleanup_file)
        wd.arm(self.plan, 1000)
        wd.on_stdin_closed()
        self.assertEqual(urls, ['steam://forceinputappid/0'])

    def test_stdin_closing_while_not_armed_restores_nothing(self):
        self.assertIsNone(self.wd.on_stdin_closed())
        self.assertEqual(self.calls, [])
        self.assertTrue(os.path.exists(self.flag))
        self.assertFalse(os.path.exists(self.cleanup_file))

    def test_disarm_stops_the_restore_and_disarming_when_not_armed_is_success(self):
        self.assertEqual(self.wd.disarm(), {})
        self.wd.arm(self.plan, 1000)
        self.assertEqual(self.wd.disarm(), {})
        self.assertIsNone(self.wd.on_stdin_closed())
        self.assertEqual(self.calls, [])
        self.assertEqual(self.wd.disarm(), {})

    def test_the_grace_timer_expires_without_requests_and_restores_then_exits(self):
        self.wd.arm(self.plan, 60_000)
        self.now += 59_000
        self.assertFalse(self.wd.check_expiry())
        self.assertEqual(self.calls, [])
        self.now += 2_000
        self.assertTrue(self.wd.check_expiry())
        self.assertEqual(self.calls, ['stop-processes', 'release-steam-input', 'unplug-fake-pads'])
        self.device_restored()
        self.assertEqual(jload(self.cleanup_file)['reason'], 'grace-expired')
        self.assertEqual(self.exited, [True])

    def test_arming_again_is_a_keepalive_and_any_request_resets_the_timer(self):
        self.wd.arm(self.plan, 60_000)
        self.now += 50_000
        self.wd.arm(self.plan, 60_000)
        self.now += 50_000
        self.assertFalse(self.wd.check_expiry())
        self.wd.touch()
        self.now += 50_000
        self.assertFalse(self.wd.check_expiry())
        self.now += 11_000
        self.assertTrue(self.wd.check_expiry())

    def test_a_disarmed_watchdog_never_expires(self):
        self.wd.arm(self.plan, 1000)
        self.wd.disarm()
        self.now += 10 ** 6
        self.assertFalse(self.wd.check_expiry())

    def test_the_probe_game_is_removed_by_id_only_and_atomically(self):
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.assertEqual(jload(self.games), [self.mine])
        with open(self.games) as f:
            self.assertEqual(f.read(), json.dumps([self.mine], separators=(',', ':')))  # compact, like Loadkit writes it
        self.assertEqual([f for f in os.listdir(self.dir) if '.tmp' in f], [])

    def test_a_games_file_without_the_probe_entry_is_not_touched(self):
        with open(self.games, 'w') as f:
            f.write('[ {"id":"mine"} ]')
        before = os.stat(self.games).st_mtime_ns
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.assertEqual(os.stat(self.games).st_mtime_ns, before)
        with open(self.games) as f:
            self.assertEqual(f.read(), '[ {"id":"mine"} ]')

    def test_a_missing_games_file_is_fine_and_stays_absent(self):
        os.remove(self.games)
        self.wd.arm(self.plan, 1000)
        result = self.wd.on_stdin_closed()
        self.assertTrue(result['ok'])
        self.assertFalse(os.path.exists(self.games))

    def test_a_games_file_that_is_not_a_list_is_left_alone_and_reported(self):
        with open(self.games, 'w') as f:
            f.write('{"oops": true}')
        self.wd.arm(self.plan, 1000)
        result = self.wd.on_stdin_closed()
        self.assertFalse(result['ok'])
        with open(self.games) as f:
            self.assertEqual(f.read(), '{"oops": true}')
        steps = {s['name']: s for s in result['steps']}
        self.assertFalse(steps['remove-probe-game']['ok'])
        self.assertEqual(os.readlink(self.link), self.original)  # the rest still ran

    def test_a_flag_file_that_is_already_gone_is_fine(self):
        os.remove(self.flag)
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])

    def test_a_link_that_is_not_a_symlink_is_not_replaced(self):
        os.remove(self.link)
        open(self.link, 'w').close()
        self.wd.arm(self.plan, 1000)
        result = self.wd.on_stdin_closed()
        steps = {s['name']: s for s in result['steps']}
        self.assertFalse(steps['restore-app-link']['ok'])
        self.assertTrue(os.path.isfile(self.link) and not os.path.islink(self.link))

    def test_restoring_twice_is_harmless(self):
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])

    def test_arm_validates_the_plan(self):
        with self.assertRaises(ValueError):
            self.wd.arm({'linkTarget': 'x'}, 1000)
        with self.assertRaises(ValueError):
            self.wd.arm(self.plan, 'soon')


if __name__ == '__main__':
    unittest.main()
