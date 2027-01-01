import unittest

import focus
from focus import Focus, parse_focus

# Read on the Steam Machine (2026-10-27) with `xprop -root` on gamescope's :0: Loadkit (pid 41080) owns
# window 6291460 under its shortcut's app id; 31457333 is Steam's own UI (769). Copied from
# src/main/gamepad/game-gate.test.ts.
FOCUSABLE = 'GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 6291460, 3219050300, 41080, 31457333, 769, 25849'


def focused(window, app=None):
    app_line = f'GAMESCOPE_FOCUSED_APP(CARDINAL) = {app}\n' if app is not None else ''
    return f'GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = {window}\n{app_line}{FOCUSABLE}\n'


ABSENT = 'GAMESCOPE_FOCUSED_WINDOW:  not found.\nGAMESCOPE_FOCUSABLE_WINDOWS:  not found.\n'


class ParseTest(unittest.TestCase):
    def test_parses_the_real_xprop_output_from_the_device(self):
        self.assertEqual(parse_focus(focused(6291460)), {'window': 6291460, 'app': 3219050300, 'pid': 41080})
        self.assertEqual(parse_focus(focused(31457333)), {'window': 31457333, 'app': 769, 'pid': 25849})

    def test_the_focused_app_property_wins_when_present(self):
        self.assertEqual(parse_focus(focused(31457333, app=769))['app'], 769)
        self.assertEqual(parse_focus(focused(6291460, app=3219050300))['app'], 3219050300)

    def test_a_focused_window_it_does_not_list_has_no_pid(self):
        self.assertEqual(parse_focus(focused(77)), {'window': 77, 'app': None, 'pid': None})

    def test_without_gamescope_or_a_focused_window_everything_is_null(self):
        null = {'window': None, 'app': None, 'pid': None}
        self.assertEqual(parse_focus(ABSENT), null)
        self.assertEqual(parse_focus(''), null)
        self.assertEqual(parse_focus(focused(0)), null)


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def now(self):
        return self.t

    def sleep(self, s):
        self.t += s * 1000


class WaitTest(unittest.TestCase):
    def make(self, outputs):
        clock = FakeClock()
        calls = []

        def xprop():
            calls.append(clock.t)
            return outputs[min(len(calls) - 1, len(outputs) - 1)]

        return Focus(xprop=xprop, clock=clock.now, sleep=clock.sleep), clock, calls

    def test_read_returns_the_current_focus(self):
        f, _, _ = self.make([focused(31457333)])
        self.assertEqual(f.read(), {'window': 31457333, 'app': 769, 'pid': 25849})

    def test_wait_returns_when_the_pid_takes_focus_and_stamps_when_it_saw_it(self):
        f, clock, calls = self.make([focused(31457333), focused(31457333), focused(6291460)])
        r = f.wait(pid=41080, timeoutMs=1000)
        self.assertEqual((r['pid'], r['window'], r['app']), (41080, 6291460, 3219050300))
        self.assertEqual(r['at'], calls[2])
        self.assertEqual(len(calls), 3)

    def test_wait_by_app(self):
        f, _, _ = self.make([focused(6291460), focused(31457333)])
        self.assertEqual(f.wait(app=769, timeoutMs=500)['pid'], 25849)

    def test_wait_for_a_game_passes_over_a_window_that_is_not_the_games(self):
        f, _, _ = self.make([focused(31457333), focused(6291460)])
        mine = lambda pid: pid == 41080  # noqa: E731
        with self.assertRaises(focus.FocusTimeout):
            f.wait(app=769, timeoutMs=100, accept=mine)
        f, _, _ = self.make([focused(31457333), focused(6291460)])
        self.assertEqual(f.wait(app=3219050300, timeoutMs=500, since=0, accept=mine)['pid'], 41080)

    def test_wait_times_out_with_an_error(self):
        f, _, _ = self.make([focused(31457333)])
        with self.assertRaises(focus.FocusTimeout) as ctx:
            f.wait(pid=41080, timeoutMs=100)
        self.assertIn('timed out', str(ctx.exception))

    def test_wait_needs_something_to_wait_for(self):
        f, _, _ = self.make([focused(31457333)])
        with self.assertRaises(ValueError):
            f.wait(timeoutMs=100)


class HistoryTest(unittest.TestCase):
    def make(self, outputs):
        clock = FakeClock()
        calls = []

        def xprop():
            calls.append(clock.t)
            return outputs[min(len(calls) - 1, len(outputs) - 1)]

        return Focus(xprop=xprop, clock=clock.now, sleep=clock.sleep), clock, calls

    def test_poll_once_records_only_changes(self):
        f, clock, _ = self.make([focused(31457333), focused(31457333), focused(6291460)])
        for _ in range(3):
            f.poll_once()
            clock.t += 10
        self.assertEqual([e['pid'] for e in f.history()], [25849, 41080])
        self.assertEqual([e['at'] for e in f.history()], [1000.0, 1020.0])

    def test_wait_since_returns_when_the_change_was_first_seen_not_when_wait_looked(self):
        # The monitor saw Loadkit take focus at 1020; wait is only called at 1400.
        f, clock, _ = self.make([focused(31457333), focused(31457333), focused(6291460)])
        for _ in range(3):
            f.poll_once()
            clock.t += 10
        clock.t = 1400.0
        r = f.wait(pid=41080, timeoutMs=500, since=1005.0)
        self.assertEqual(r['at'], 1020.0)
        self.assertEqual(r['pid'], 41080)

    def test_wait_since_ignores_a_change_before_since_but_counts_the_state_in_force(self):
        f, clock, _ = self.make([focused(6291460)])
        f.poll_once()
        clock.t = 1500.0
        # Loadkit has had focus since before `since`: nothing changed after it, so the answer is `since` itself.
        r = f.wait(pid=41080, timeoutMs=500, since=1400.0)
        self.assertEqual(r['at'], 1400.0)

    def test_wait_since_polls_until_the_change_after_since_shows_up(self):
        f, clock, calls = self.make([focused(31457333), focused(31457333), focused(31457333), focused(6291460)])
        f.poll_once()
        r = f.wait(pid=41080, timeoutMs=1000, since=1000.0)
        self.assertEqual(r['at'], calls[3])
        self.assertLessEqual(focus.WATCH_POLL_S, 0.01)

    def test_wait_since_times_out(self):
        f, _, _ = self.make([focused(31457333)])
        with self.assertRaises(focus.FocusTimeout):
            f.wait(pid=41080, timeoutMs=100, since=900.0)

    def test_at_answers_from_history_and_falls_back_to_a_live_read(self):
        f, clock, _ = self.make([focused(31457333), focused(6291460), focused(6291460)])
        f.poll_once()
        clock.t += 100
        f.poll_once()
        clock.t += 100
        self.assertEqual(f.at(1050.0)['pid'], 25849)
        self.assertEqual(f.at(1100.0)['pid'], 41080)
        self.assertEqual(f.at(1500.0)['pid'], 41080)
        self.assertFalse(f.at(1050.0)['live'])
        # Before the history began nothing is known: a live read, marked as such.
        early = f.at(500.0)
        self.assertTrue(early['live'])
        self.assertEqual(early['pid'], 41080)

    def test_the_watch_thread_records_changes_and_stops(self):
        import threading
        import time as real_time

        state = {'n': 0}

        def xprop():
            state['n'] += 1
            return focused(31457333) if state['n'] < 4 else focused(6291460)

        f = Focus(xprop=xprop, clock=lambda: real_time.monotonic() * 1000, sleep=real_time.sleep, poll_s=0.001)
        self.assertEqual(f.watch(), {'watching': True})
        self.assertEqual(f.watch(), {'watching': True})  # idempotent: one thread
        deadline = real_time.monotonic() + 2
        while len(f.history()) < 2 and real_time.monotonic() < deadline:
            real_time.sleep(0.005)
        self.assertEqual([e['pid'] for e in f.history()][:2], [25849, 41080])
        self.assertEqual(f.unwatch(), {'watching': False})
        n = state['n']
        real_time.sleep(0.02)
        self.assertEqual(state['n'], n)
        self.assertEqual([t.name for t in threading.enumerate() if t.name == 'focus-watch'], [])


if __name__ == '__main__':
    unittest.main()
