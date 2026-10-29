import os
import tempfile
import unittest

import models
import pads
from pads import PadError, PadManager


class FakeUInput:
    def __init__(self, model, phys):
        self.model = model
        self.phys = phys
        self.writes = []  # (type, code, value) in order; ('syn',) marks a sync
        self.closed = False

    def write(self, etype, code, value):
        self.writes.append((etype, code, value))

    def syn(self):
        self.writes.append(('syn',))

    def close(self):
        self.closed = True

    def events(self):
        return [w for w in self.writes if w != ('syn',)]


class FakeSysfs:
    """A /sys/class/input with eventN/device/{name,phys,id/vendor,id/product}."""

    def __init__(self):
        self.root = tempfile.mkdtemp()
        self.next = 3

    def add(self, name, phys='', vendor=0x1, product=0x1):
        n = self.next
        self.next += 1
        d = os.path.join(self.root, f'event{n}', 'device')
        os.makedirs(os.path.join(d, 'id'))
        for rel, val in (('name', name), ('phys', phys), ('id/vendor', f'{vendor:04x}'), ('id/product', f'{product:04x}')):
            with open(os.path.join(d, rel), 'w') as f:
                f.write(val + '\n')
        return f'/dev/input/event{n}'

    def remove(self, node):
        import shutil

        shutil.rmtree(os.path.join(self.root, os.path.basename(node)))


class Sched:
    """Deterministic stand-in for timers: run().due() fires what was scheduled."""

    def __init__(self):
        self.jobs = []

    def __call__(self, delay_s, fn):
        job = {'delay': delay_s, 'fn': fn, 'cancelled': False}
        self.jobs.append(job)

        class H:
            def cancel(_):
                job['cancelled'] = True

        return H()

    def fire_all(self):
        for j in list(self.jobs):
            if not j['cancelled']:
                j['fn']()
        self.jobs.clear()


class PadTest(unittest.TestCase):
    def setUp(self):
        self.sys = FakeSysfs()
        self.sys.add('Real DualSense', phys='bt0')
        self.created = []
        self.sched = Sched()
        self.now = 5000.0
        self.slept = []
        self.steam_node = None

        def factory(model, phys):
            u = FakeUInput(model, phys)
            u.node = self.sys.add(model.name, phys=phys, vendor=model.vendor, product=model.product)
            self.created.append(u)
            return u

        def sleep(s):
            self.slept.append(s)
            self.now += s * 1000
            if self.steam_node is not None and not self.steam_added:
                self.steam_added = True
                self.sys.add('Microsoft X-Box 360 pad 2', vendor=0x28DE, product=0x11FF)

        self.steam_added = False
        self.m = PadManager(uinput_factory=factory, sysfs=self.sys.root, clock=lambda: self.now, sleep=sleep, schedule=self.sched)

    def test_plug_creates_the_pad_with_a_recognisable_phys_and_finds_both_nodes(self):
        self.steam_node = True  # Steam makes its virtual pad on the first wait
        r = self.m.plug('xbox360', 'suite')
        self.assertEqual(r['tag'], 'suite')
        self.assertEqual(r['rawNode'], self.created[0].node)
        self.assertRegex(r['steamNode'], r'^/dev/input/event\d+$')
        self.assertNotEqual(r['steamNode'], r['rawNode'])
        self.assertTrue(self.created[0].phys.startswith(pads.PHYS_PREFIX))
        self.assertEqual(self.created[0].model, models.MODELS['xbox360'])

    def test_a_steam_model_without_a_virtual_pad_gives_null_after_about_two_seconds(self):
        r = self.m.plug('xbox360', 'suite')
        self.assertIsNone(r['steamNode'])
        self.assertGreaterEqual(sum(self.slept), 1.9)
        self.assertLessEqual(sum(self.slept), 2.2)

    def test_models_steam_ignores_do_not_wait_for_a_virtual_pad(self):
        for model in ('dualsense', 'generic'):
            self.slept.clear()
            r = self.m.plug(model, model)
            self.assertIsNone(r['steamNode'])
            self.assertEqual(self.slept, [])

    def test_steam_nodes_that_existed_before_the_plug_are_not_taken(self):
        self.sys.add('Microsoft X-Box 360 pad 0', vendor=0x28DE, product=0x11FF)
        r = self.m.plug('xbox360', 'suite')
        self.assertIsNone(r['steamNode'])

    def test_unknown_model_is_an_error(self):
        with self.assertRaises(PadError):
            self.m.plug('atari', 'suite')

    def test_replugging_a_tag_replaces_the_old_pad(self):
        self.m.plug('dualsense', 'suite')
        self.m.plug('generic', 'suite')
        self.assertTrue(self.created[0].closed)
        self.assertFalse(self.created[1].closed)

    def test_press_writes_key_down_and_schedules_the_key_up(self):
        self.m.plug('dualsense', 'suite')
        pad = self.created[0]
        r = self.m.press('suite', 'a', holdMs=60)
        self.assertEqual(r, {'at': self.now})
        self.assertEqual(pad.events(), [(1, models.BTN_SOUTH, 1)])
        self.assertEqual(self.sched.jobs[0]['delay'], 0.06)
        self.sched.fire_all()
        self.assertEqual(pad.events(), [(1, models.BTN_SOUTH, 1), (1, models.BTN_SOUTH, 0)])

    def test_press_without_waitUp_has_no_upAt(self):
        self.m.plug('dualsense', 'suite')
        self.assertNotIn('upAt', self.m.press('suite', 'a', holdMs=60))

    def test_press_with_waitUp_waits_for_the_key_up_and_returns_when_it_really_happened(self):
        import threading

        self.m.plug('dualsense', 'suite')

        def late(delay_s, fn):
            # The timer fires 10 ms after the hold was meant to end (a busy device).
            def run():
                self.now += delay_s * 1000 + 10
                fn()
            t = threading.Timer(0.005, run)
            t.daemon = True
            t.start()
            return t

        self.m._schedule = late
        r = self.m.press('suite', 'a', holdMs=60, waitUp=True)
        self.assertEqual(r['at'], 5000.0)
        self.assertEqual(r['upAt'], 5070.0)
        self.assertEqual(self.created[0].events(), [(1, models.BTN_SOUTH, 1), (1, models.BTN_SOUTH, 0)])

    def test_waitUp_gives_up_with_an_error_when_the_release_never_comes(self):
        self.m.plug('dualsense', 'suite')
        self.m._schedule = lambda delay_s, fn: type('H', (), {'cancel': lambda self: None})()
        self.m._up_wait_s = 0.05
        with self.assertRaises(PadError):
            self.m.press('suite', 'a', holdMs=10, waitUp=True)

    def test_press_returns_before_the_hold_ends(self):
        self.m.plug('dualsense', 'suite')
        self.m.press('suite', 'b', holdMs=5000)
        self.assertEqual(sum(self.slept), 0)  # the hold is scheduled, never slept

    def test_directions_use_the_hat(self):
        self.m.plug('xbox360', 'suite')
        pad = self.created[0]
        self.m.press('suite', 'up')
        self.m.press('suite', 'right')
        self.sched.fire_all()
        self.assertEqual(
            pad.events(),
            [(3, models.ABS_HAT0Y, -1), (3, models.ABS_HAT0X, 1), (3, models.ABS_HAT0Y, 0), (3, models.ABS_HAT0X, 0)],
        )

    def test_directions_use_dpad_buttons_on_a_model_that_has_no_hat(self):
        dpad_only = models.Model(
            vendor=1, product=2, name='dpad only', buttons={'a': models.BTN_SOUTH}, axes=(), hat=False,
            dpad={'up': 0x220, 'down': 0x221, 'left': 0x222, 'right': 0x223},
        )
        def factory(model, phys):
            u = FakeUInput(model, phys)
            self.sys.add(model.name, phys=phys)
            self.created.append(u)
            return u

        m = PadManager(uinput_factory=factory, sysfs=self.sys.root, clock=lambda: 1.0, sleep=lambda s: None, schedule=self.sched,
                       models={'dpad': dpad_only})
        m.plug('dpad', 't')
        m.press('t', 'down')
        self.sched.fire_all()
        self.assertEqual(self.created[-1].events(), [(1, 0x221, 1), (1, 0x221, 0)])

    def test_a_second_press_on_the_same_direction_does_not_leave_it_released_by_the_first(self):
        self.m.plug('xbox360', 'suite')
        pad = self.created[0]
        self.m.press('suite', 'up', holdMs=100)
        self.m.press('suite', 'down', holdMs=100)  # same axis, other direction
        first_release, second_release = self.sched.jobs[0]['fn'], self.sched.jobs[1]['fn']
        first_release()  # the first press's key-up arrives while the second is held
        self.assertEqual(pad.events()[-1], (3, models.ABS_HAT0Y, 1))  # still held down, not zeroed
        second_release()
        self.assertEqual(pad.events()[-1], (3, models.ABS_HAT0Y, 0))

    def test_press_with_at_waits_until_then(self):
        self.m.plug('dualsense', 'suite')
        target = self.now + 250
        r = self.m.press('suite', 'x', at=target)
        self.assertGreaterEqual(r['at'], target)
        self.assertLess(r['at'], target + 5)
        self.assertGreaterEqual(sum(self.slept), 0.24)

    def test_press_with_at_in_the_past_presses_at_once(self):
        self.m.plug('dualsense', 'suite')
        r = self.m.press('suite', 'x', at=self.now - 100)
        self.assertEqual(r['at'], self.now)

    def test_guide_hold_is_short_by_default_and_capped_at_200ms(self):
        self.m.plug('xbox360', 'suite')
        self.m.press('suite', 'guide')
        self.assertLessEqual(self.sched.jobs[0]['delay'], 0.2)
        self.m.press('suite', 'guide', holdMs=200)
        with self.assertRaises(PadError) as ctx:
            self.m.press('suite', 'guide', holdMs=900)
        self.assertIn('guide', str(ctx.exception))
        # nothing was written for the refused press
        self.assertEqual(len([e for e in self.created[0].events() if e[1] == models.BTN_MODE and e[2] == 1]), 2)

    def test_holdMs_must_be_finite_and_at_most_5000(self):
        self.m.plug('dualsense', 'suite')
        for bad in (5001, -1, float('inf'), float('nan'), '40', True):
            with self.assertRaises(PadError, msg=repr(bad)):
                self.m.press('suite', 'a', holdMs=bad)
        self.m.press('suite', 'a', holdMs=5000)
        self.assertEqual(self.sched.jobs[-1]['delay'], 5.0)

    def test_at_is_capped_at_ten_seconds_ahead_and_must_be_finite(self):
        self.m.plug('dualsense', 'suite')
        for bad in (self.now + 10_001, float('inf'), float('nan'), 'soon'):
            with self.assertRaises(PadError, msg=repr(bad)):
                self.m.press('suite', 'a', at=bad)
        self.assertEqual(self.created[0].events(), [])  # nothing was pressed, and nothing slept for it
        self.assertEqual(sum(self.slept), 0)
        self.m.press('suite', 'a', at=self.now + 10_000)

    def test_a_pad_that_never_shows_up_is_not_leaked(self):
        # the uinput exists but its node never appears in sysfs
        ui = FakeUInput(models.MODELS['dualsense'], 'x')
        m = PadManager(uinput_factory=lambda model, phys: ui, sysfs=self.sys.root, clock=lambda: self.now,
                       sleep=lambda s: setattr(self, 'now', self.now + s * 1000), schedule=self.sched)
        with self.assertRaises(PadError):
            m.plug('dualsense', 'ghost')
        self.assertTrue(ui.closed)
        with self.assertRaises(PadError):
            m.unplug('ghost')

    def test_a_pad_is_registered_before_its_node_is_looked_up_so_unplug_all_reaches_it(self):
        ui = FakeUInput(models.MODELS['dualsense'], 'x')
        holder = {}

        def sleep(s):
            self.now += s * 1000
            holder['m'].unplug_all()  # the watchdog's restore arrives while plug is still waiting

        m = PadManager(uinput_factory=lambda model, phys: ui, sysfs=self.sys.root, clock=lambda: self.now, sleep=sleep, schedule=self.sched)
        holder['m'] = m
        with self.assertRaises(PadError):
            m.plug('dualsense', 'racy')
        self.assertTrue(ui.closed)

    def test_press_errors(self):
        with self.assertRaises(PadError):
            self.m.press('nobody', 'a')
        self.m.plug('generic', 'suite')
        with self.assertRaises(PadError):
            self.m.press('suite', 'guide')  # the generic pad has no guide
        with self.assertRaises(PadError):
            self.m.press('suite', 'turbo')

    def test_buttons_lists_what_the_model_supports_in_the_runners_names(self):
        self.m.plug('generic', 'g')
        self.m.plug('xbox360', 'x')
        self.assertEqual(self.m.buttons('x'), {'buttons': list(models.BUTTON_NAMES)})
        self.assertNotIn('guide', self.m.buttons('g')['buttons'])
        self.assertIn('left', self.m.buttons('g')['buttons'])

    def test_unplug_closes_the_pad_returns_at_and_cancels_pending_releases(self):
        self.m.plug('dualsense', 'suite')
        self.m.press('suite', 'a', holdMs=1000)
        r = self.m.unplug('suite')
        self.assertEqual(r, {'at': self.now})
        self.assertTrue(self.created[0].closed)
        self.assertTrue(self.sched.jobs[0]['cancelled'])
        with self.assertRaises(PadError):
            self.m.press('suite', 'a')

    def test_a_late_release_after_unplug_does_nothing(self):
        self.m.plug('dualsense', 'suite')
        self.m.press('suite', 'a', holdMs=1000)
        release = self.sched.jobs[0]['fn']
        self.m.unplug('suite')
        n = len(self.created[0].writes)
        release()
        self.assertEqual(len(self.created[0].writes), n)

    def test_unplugging_an_unknown_tag_is_an_error(self):
        with self.assertRaises(PadError):
            self.m.unplug('nobody')

    def test_unplug_all_closes_every_pad_and_never_stops_at_a_failure(self):
        self.m.plug('dualsense', 'a')
        self.m.plug('generic', 'b')
        self.created[0].close = lambda: (_ for _ in ()).throw(OSError('busy'))
        with self.assertRaises(OSError):
            self.m.unplug_all()
        self.assertTrue(self.created[1].closed)

    def test_leftovers_finds_fake_pads_by_phys_and_never_the_real_ones(self):
        self.assertEqual(self.m.leftovers(), [])
        self.sys.add('stray', phys=pads.PHYS_PREFIX + '/old')
        self.assertEqual(len(self.m.leftovers()), 1)

    def test_the_real_pads_are_never_written_to(self):
        self.m.plug('dualsense', 'suite')
        self.m.press('suite', 'a')
        self.assertEqual(len(self.created), 1)


if __name__ == '__main__':
    unittest.main()
