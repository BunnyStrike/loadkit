import json
import os
import tempfile
import threading
import time
import unittest

import fake_guard_deps
from watchdog import Pins, Watchdog, validate_plan


class FakeGuard:
    def __init__(self):
        self.sent = []

    def send(self, message, spawn=True):
        self.sent.append(message['t'])

PROBE_ID = 'loadkit-device-suite-probe'


def jload(path):
    with open(path) as f:
        return json.load(f)


class WatchdogTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.pins = fake_guard_deps.pins(self.dir)
        self.plan = fake_guard_deps.prepare(self.dir)
        self.p = lambda name: os.path.join(self.dir, name)
        self.link = self.pins.app_link
        self.original = self.plan['linkTarget']
        self.flag = self.plan['flagFile']
        self.no_launch = self.plan['noLaunchFile']
        self.games = self.plan['manualGamesFile']
        self.lock = self.plan['lockFile']
        self.mine = {'id': 'mine'}
        self.cleanup_file = self.p('cleanup.json')
        self.calls = []
        self.now = 1000.0
        self.exited = []
        self.fail = set()
        self.guard = FakeGuard()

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
            pins=self.pins,
            cleanup_file=self.cleanup_file,
            clock=lambda: self.now,
            on_expire=lambda: self.exited.append(True),
            restore_lock_file=self.p('restore.lock'),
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
            ['stop-processes', 'release-steam-input', 'unplug-fake-pads', 'remove-no-launch-file', 'remove-flag-file', 'remove-probe-game', 'restore-app-link', 'remove-lock'],
        )
        self.device_restored()
        self.assertTrue(jload(self.cleanup_file)['ok'])

    def test_it_sends_the_release_url(self):
        urls = []
        wd = Watchdog(stop_processes=lambda: None, steam_url=urls.append, unplug_pads=lambda: None, pins=self.pins, cleanup_file=self.cleanup_file, restore_lock_file=self.p('restore.lock'))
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

    def test_a_games_file_the_suite_created_is_removed_again_when_it_holds_nothing_but_the_probe(self):
        # No backup: the file did not exist before the run (a backup is made whenever there was one).
        with open(self.games, 'w') as f:
            json.dump([{'id': PROBE_ID}], f)
        self.assertFalse(os.path.exists(self.games + '.device-suite-backup'))
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])
        self.assertFalse(os.path.exists(self.games))

    def test_an_emptied_games_file_that_had_a_backup_stays_as_an_empty_list(self):
        with open(self.games + '.device-suite-backup', 'w') as f:
            f.write('[]')
        with open(self.games, 'w') as f:
            json.dump([{'id': PROBE_ID}], f)
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])
        self.assertEqual(jload(self.games), [])
        # ...and the backup, which now matches it, is gone.
        self.assertFalse(os.path.exists(self.games + '.device-suite-backup'))

    def test_the_backup_is_removed_when_the_restored_file_matches_it_and_kept_when_it_does_not(self):
        backup = self.games + '.device-suite-backup'
        with open(backup, 'w') as f:
            f.write('[ {"id": "mine"} ]')  # same list, other formatting: it matches
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.assertFalse(os.path.exists(backup))
        # James changed his list during the run: the file no longer matches what was backed up, so the backup stays.
        self.setUp()
        with open(backup, 'w') as f:
            f.write('[{"id":"older"}]')
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.assertTrue(os.path.exists(backup))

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

    def test_the_no_launch_file_is_removed_so_loadkit_can_launch_again(self):
        self.assertTrue(os.path.exists(self.no_launch))
        self.wd.arm(self.plan, 60_000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])
        self.assertFalse(os.path.exists(self.no_launch))

    def test_a_no_launch_file_that_is_already_gone_is_fine(self):
        os.remove(self.no_launch)
        self.wd.arm(self.plan, 60_000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])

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

    def test_the_suite_build_this_run_installed_is_deleted_after_the_link_is_back_and_the_link_record_with_it(self):
        self.assertTrue(os.path.exists(self.plan['installedPath']))
        self.assertTrue(os.path.exists(self.pins.link_record))
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])
        self.assertFalse(os.path.lexists(self.plan['installedPath']))
        self.assertFalse(os.path.exists(self.pins.link_record))
        self.assertTrue(os.path.exists(self.original))  # the real install is never touched

    def test_the_suite_build_stays_when_the_link_could_not_be_restored(self):
        os.remove(self.link)
        open(self.link, 'w').close()  # not a symlink: not replaced
        self.wd.arm(self.plan, 1000)
        self.assertFalse(self.wd.on_stdin_closed()['ok'])
        self.assertTrue(os.path.exists(self.plan['installedPath']))
        self.assertTrue(os.path.exists(self.pins.link_record))

    def test_a_plan_without_installedPath_deletes_nothing(self):
        plan = {k: v for k, v in self.plan.items() if k != 'installedPath'}
        self.wd.arm(plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])
        self.assertTrue(os.path.exists(self.plan['installedPath']))

    def test_restoring_twice_is_harmless(self):
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.wd.arm(self.plan, 1000)
        self.assertTrue(self.wd.on_stdin_closed()['ok'])

    def test_the_step_names_and_order_are_the_ones_the_runners_cleanup_pins(self):
        self.wd.arm(self.plan, 1000)
        names = [s['name'] for s in self.wd.on_stdin_closed()['steps']]
        fixture = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'restore-steps.json')
        if not os.path.exists(fixture):
            self.skipTest('restore-steps.json is not next to the helper (running on the device)')
        with open(fixture) as f:
            self.assertEqual(names, json.load(f)['steps'])

    def test_arm_validates_the_plan(self):
        with self.assertRaises(ValueError):
            self.wd.arm({'linkTarget': 'x'}, 1000)
        with self.assertRaises(ValueError):
            self.wd.arm({k: v for k, v in self.plan.items() if k != 'noLaunchFile'}, 1000)
        with self.assertRaises(ValueError):
            self.wd.arm(self.plan, 0)
        with self.assertRaises(ValueError):
            self.wd.arm(self.plan, 'soon')


class PinTest(unittest.TestCase):
    """The plan comes from the Mac but this process deletes files and moves a link: only the suite's own paths."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.pins = fake_guard_deps.pins(self.dir)
        self.plan = fake_guard_deps.prepare(self.dir)

    def refuses(self, **change):
        with self.assertRaises(ValueError, msg=str(change)):
            validate_plan({**self.plan, **change}, self.pins)

    def test_the_real_plan_is_accepted(self):
        validate_plan(self.plan, self.pins)

    def test_every_pinned_path_must_be_exactly_the_expected_one(self):
        self.refuses(flagFile=os.path.join(self.dir, 'userdata', 'something-else'))
        self.refuses(flagFile='/home/deck/.bashrc')
        self.refuses(noLaunchFile=os.path.join(self.dir, 'userdata', 'something-else'))
        self.refuses(noLaunchFile='/home/deck/.bashrc')
        self.refuses(noLaunchFile=self.plan['flagFile'])
        self.refuses(lockFile='/etc/passwd')
        self.refuses(manualGamesFile='/home/deck/.local/share/Steam/config/config.vdf')
        self.refuses(probeGameId='mine')

    def test_the_link_target_must_be_an_existing_file_under_applications_and_not_a_suite_build(self):
        apps = self.pins.applications_dir
        self.refuses(linkTarget=os.path.join(apps, 'Loadkit-0.1.58-suite-abc.AppImage'))  # a suite build
        self.refuses(linkTarget=os.path.join(apps, 'missing.AppImage'))  # not a file
        self.refuses(linkTarget='/etc/passwd')  # outside
        self.refuses(linkTarget=os.path.join(apps, '..', 'userdata', 'test-channel'))  # a way out
        self.refuses(linkTarget=apps)  # a directory
        self.refuses(linkTarget='')

    def test_installedPath_must_be_a_suite_build_directly_under_applications(self):
        apps = self.pins.applications_dir
        validate_plan({**self.plan, 'installedPath': os.path.join(apps, 'Loadkit-0.1.58-suite-0123456789ab.AppImage')}, self.pins)
        self.refuses(installedPath=os.path.join(apps, 'Loadkit-x86_64.AppImage'))  # the real install
        self.refuses(installedPath=self.plan['linkTarget'])
        self.refuses(installedPath=os.path.join(apps, 'Loadkit-0.1.58-suite-abc.AppImage'))  # not a 12-hex sha
        self.refuses(installedPath=os.path.join(apps, 'Loadkit-0.1.58-suite-0123456789AB.AppImage'))
        self.refuses(installedPath=os.path.join(apps, 'sub', 'Loadkit-0.1.58-suite-0123456789ab.AppImage'))
        self.refuses(installedPath='/home/deck/Applications/../.bashrc')
        self.refuses(installedPath='/etc/passwd')
        self.refuses(installedPath=5)

    def test_the_default_pins_are_the_suites_real_locations(self):
        p = Pins()
        self.assertEqual(p.flag_file, '/home/deck/.config/@novalite/loadkit-desktop/test-channel')
        self.assertEqual(p.no_launch_file, '/home/deck/.config/@novalite/loadkit-desktop/test-channel-no-launch')
        self.assertEqual(p.manual_games_file, '/home/deck/.config/@novalite/loadkit-desktop/loadkit/manual-games.json')
        self.assertEqual((p.lock_file, p.app_link), ('/tmp/loadkit-device-suite.lock', '/home/deck/Loadkit-0.1.0.AppImage'))
        self.assertEqual(p.link_record, '/home/deck/Loadkit-0.1.0.AppImage.device-suite-original')

    def test_a_refused_plan_leaves_the_watchdog_disarmed_and_touches_nothing(self):
        wd = Watchdog(stop_processes=lambda: self.fail('ran'), steam_url=lambda u: self.fail('ran'), unplug_pads=lambda: self.fail('ran'),
                      pins=self.pins, cleanup_file=os.path.join(self.dir, 'c.json'), restore_lock_file=os.path.join(self.dir, 'r.lock'))
        with self.assertRaises(ValueError):
            wd.arm({**self.plan, 'flagFile': '/home/deck/.bashrc'}, 1000)
        self.assertIsNone(wd.on_stdin_closed())
        self.assertTrue(os.path.exists(self.plan['flagFile']))


class GuardWiringTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.pins = fake_guard_deps.pins(self.dir)
        self.plan = fake_guard_deps.prepare(self.dir)
        self.guard = FakeGuard()
        self.fail = False

        def release():
            if self.fail:
                raise RuntimeError('broke')

        self.wd = Watchdog(stop_processes=lambda: None, steam_url=lambda u: None, unplug_pads=release, pins=self.pins,
                           cleanup_file=os.path.join(self.dir, 'c.json'), restore_lock_file=os.path.join(self.dir, 'r.lock'), guard=self.guard)

    def test_arming_tells_the_guard_and_a_clean_restore_stands_it_down(self):
        self.wd.arm(self.plan, 1000)
        self.wd.on_stdin_closed()
        self.assertEqual(self.guard.sent, ['arm', 'done'])

    def test_disarming_tells_the_guard(self):
        self.wd.arm(self.plan, 1000)
        self.wd.disarm()
        self.wd.disarm()  # not armed: nothing more to say
        self.assertEqual(self.guard.sent, ['arm', 'disarm'])

    def test_a_failed_restore_leaves_the_guard_armed_to_try_again_when_the_helper_goes(self):
        self.fail = True
        self.wd.arm(self.plan, 1000)
        self.assertFalse(self.wd.on_stdin_closed()['ok'])
        self.assertEqual(self.guard.sent, ['arm'])

    def test_a_concurrent_arm_and_disarm_never_leave_the_guard_armed_while_the_helper_is_not(self):
        class SlowGuard(FakeGuard):
            def send(self, message, spawn=True):
                time.sleep(0.0005)  # long enough for the other thread to slip in between deciding and telling
                super().send(message, spawn)

        guard = SlowGuard()
        wd = Watchdog(stop_processes=lambda: None, steam_url=lambda u: None, unplug_pads=lambda: None, pins=self.pins,
                      cleanup_file=os.path.join(self.dir, 'c.json'), restore_lock_file=os.path.join(self.dir, 'r.lock'), guard=guard)
        for _ in range(60):
            wd.arm(self.plan, 1000)  # armed, as when the runner's keepalive and its cleanup's disarm cross
            guard.sent.clear()
            threads = [threading.Thread(target=lambda: wd.arm(self.plan, 1000)), threading.Thread(target=wd.disarm)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            helper_armed = wd._plan is not None
            # the guard's last word must match the helper's state
            guard_armed = bool(guard.sent) and guard.sent[-1] == 'arm'
            self.assertEqual(guard_armed, helper_armed, guard.sent)

    def test_a_done_after_a_restore_never_overrides_an_arm_that_came_in_meanwhile(self):
        events = []

        class Guard(FakeGuard):
            def send(self, message, spawn=True):
                events.append(message['t'])

        wd = Watchdog(stop_processes=lambda: wd.arm(self.plan, 1000), steam_url=lambda u: None, unplug_pads=lambda: None, pins=self.pins,
                      cleanup_file=os.path.join(self.dir, 'c.json'), restore_lock_file=os.path.join(self.dir, 'r.lock'), guard=Guard())
        wd.arm(self.plan, 1000)  # a re-arm arrives during the restore (the runner's keepalive)
        wd.restore('x')
        self.assertEqual(events[-1], 'arm')  # no `done` after it: the new plan is still guarded

    def test_a_guard_that_cannot_start_stops_the_run_before_it_begins(self):
        class Broken:
            def send(self, message, spawn=True):
                raise RuntimeError('could not start the detached watchdog')

        wd = Watchdog(stop_processes=lambda: None, steam_url=lambda u: None, unplug_pads=lambda: None, pins=self.pins,
                      cleanup_file=os.path.join(self.dir, 'c.json'), restore_lock_file=os.path.join(self.dir, 'r.lock'), guard=Broken())
        with self.assertRaises(RuntimeError):
            wd.arm(self.plan, 1000)
        self.assertIsNone(wd.on_stdin_closed())  # never armed


if __name__ == '__main__':
    unittest.main()
