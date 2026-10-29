import os
import tempfile
import unittest

import realpads
from realpads import Node, RealPads

EV_KEY, EV_ABS, EV_MSC = 1, 3, 4
BTN_SOUTH, BTN_TOUCH, BTN_LEFT, KEY_A = 0x130, 0x14A, 0x110, 30
GAMEPAD_KEYS = {0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x13A, 0x13B, 0x13C}

DUALSENSE = Node('/dev/input/event14', 'DualSense Wireless Controller', 'aa:bb:cc:dd:ee:ff', frozenset(GAMEPAD_KEYS))
TOUCHPAD = Node('/dev/input/event16', 'DualSense Wireless Controller Touchpad', 'aa:bb:cc:dd:ee:ff', frozenset({BTN_TOUCH, BTN_LEFT}))
MOTION = Node('/dev/input/event17', 'DualSense Wireless Controller Motion Sensors', 'aa:bb:cc:dd:ee:ff', frozenset())
HEADSET = Node('/dev/input/event18', 'DualSense Wireless Controller Headset Jack', 'aa:bb:cc:dd:ee:ff', frozenset())
PUCK_KEYBOARD = Node('/dev/input/event9', 'Valve Software Steam Controller', '1234ABCD', frozenset({KEY_A, BTN_LEFT}))
STEAM_VIRTUAL = Node('/dev/input/event15', 'Microsoft X-Box 360 pad 0', '', frozenset(GAMEPAD_KEYS))
FAKE = Node('/dev/input/event30', 'Microsoft X-Box 360 pad', '', frozenset(GAMEPAD_KEYS))


def at(rp):
    return rp.last_button_at()['at']


class FakeBackend:
    def __init__(self, nodes, open_error=None):
        self.nodes = nodes
        self.open_error = open_error
        self.opened = []

    def list_nodes(self):
        return list(self.nodes)

    def open(self, node):
        if self.open_error:
            raise self.open_error
        self.opened.append(node.path)
        return iter([])


class RealPadsTest(unittest.TestCase):
    def make(self, nodes):
        # readers are registered, not run: these tests feed events to consume() themselves
        self.rp = RealPads(FakeBackend(nodes), clock=lambda: 777.0, spawn=lambda node, events: self.rp._readers.add(node.path))
        return self.rp

    def test_axis_events_dont_count_as_a_button_press(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_ABS, 0, 1200, 100.0), (EV_ABS, 1, -40, 101.0), (EV_MSC, 4, 7, 102.0)]))
        self.assertEqual(at(rp), None)

    def test_a_button_press_counts_with_its_event_timestamp(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_ABS, 0, 5, 100.0), (EV_KEY, BTN_SOUTH, 1, 250.5), (EV_ABS, 0, 6, 300.0)]))
        self.assertEqual(at(rp), 250.5)

    def test_a_release_is_not_a_press(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 0, 99.0)]))
        self.assertEqual(at(rp), None)

    def test_the_latest_press_wins_across_nodes(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 1, 500.0)]))
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 1, 400.0)]))
        self.assertEqual(at(rp), 500.0)

    def test_only_real_gamepads_are_watched(self):
        rp = self.make([DUALSENSE, TOUCHPAD, MOTION, HEADSET, PUCK_KEYBOARD, STEAM_VIRTUAL, FAKE])
        self.assertEqual([n.path for n in rp.watched_nodes()], [DUALSENSE.path])

    def test_list_is_every_device_with_a_uniq(self):
        rp = self.make([DUALSENSE, TOUCHPAD, STEAM_VIRTUAL, FAKE])
        self.assertEqual(
            rp.list(),
            [
                {'node': DUALSENSE.path, 'name': DUALSENSE.name, 'uniq': DUALSENSE.uniq},
                {'node': TOUCHPAD.path, 'name': TOUCHPAD.name, 'uniq': TOUCHPAD.uniq},
            ],
        )

    def test_a_node_that_vanishes_ends_its_reader_quietly(self):
        rp = self.make([DUALSENSE])

        def events():
            yield (EV_KEY, BTN_SOUTH, 1, 10.0)
            raise OSError(19, 'No such device')

        rp.consume(DUALSENSE, events())
        self.assertEqual(at(rp), 10.0)

    def test_scan_starts_one_reader_per_new_watched_node_only_once(self):
        started = []
        rp = RealPads(FakeBackend([DUALSENSE, TOUCHPAD]), clock=lambda: 0.0, spawn=lambda node, events: started.append(node.path))
        rp.scan()
        rp.scan()
        self.assertEqual(started, [DUALSENSE.path])

    def test_an_unavailable_backend_makes_last_button_at_an_error_not_null(self):
        rp = RealPads(None, clock=lambda: 0.0, unavailable='python-evdev is not installed')
        with self.assertRaises(realpads.WatchUnavailable):
            rp.last_button_at()
        with self.assertRaises(realpads.WatchUnavailable):
            rp.list()

    def test_the_watch_reports_how_many_nodes_it_has(self):
        rp = RealPads(FakeBackend([DUALSENSE]), clock=lambda: 0.0, spawn=lambda node, events: rp._readers.add(node.path))
        self.assertEqual(rp.last_button_at(), {'at': None, 'watching': 1})

    def test_a_node_that_cannot_be_opened_makes_last_button_at_an_error_not_no_presses(self):
        rp = RealPads(FakeBackend([DUALSENSE], open_error=PermissionError(13, 'Permission denied')), clock=lambda: 0.0)
        with self.assertRaises(realpads.WatchUnavailable) as ctx:
            rp.last_button_at()
        self.assertIn(DUALSENSE.path, str(ctx.exception))
        self.assertIn('PermissionError', str(ctx.exception))
        self.assertIn(DUALSENSE.path, rp.status()['errors'])

    def test_a_node_that_failed_once_is_still_a_gap_after_it_opens_later(self):
        backend = FakeBackend([DUALSENSE], open_error=PermissionError(13, 'denied'))
        rp = RealPads(backend, clock=lambda: 0.0, spawn=lambda node, events: rp._readers.add(node.path))
        with self.assertRaises(realpads.WatchUnavailable):
            rp.last_button_at()
        backend.open_error = None
        with self.assertRaises(realpads.WatchUnavailable):
            rp.last_button_at()  # it opens now, but presses in between were not seen

    def test_a_failure_is_forgotten_when_the_node_goes_away(self):
        backend = FakeBackend([DUALSENSE], open_error=PermissionError(13, 'denied'))
        rp = RealPads(backend, clock=lambda: 0.0, spawn=lambda node, events: rp._readers.add(node.path))
        with self.assertRaises(realpads.WatchUnavailable):
            rp.last_button_at()
        backend.nodes = []
        self.assertEqual(rp.last_button_at(), {'at': None, 'watching': 0})

    def test_no_real_pads_at_all_is_a_watch_of_nothing_not_an_error(self):
        rp = self.make([STEAM_VIRTUAL, FAKE])
        self.assertEqual(rp.last_button_at(), {'at': None, 'watching': 0})

    def test_a_reader_that_breaks_with_a_real_error_is_a_gap(self):
        rp = RealPads(FakeBackend([DUALSENSE]), clock=lambda: 0.0, spawn=lambda node, events: None)

        def events():
            yield (EV_KEY, BTN_SOUTH, 1, 10.0)
            raise OSError(5, 'Input/output error')

        rp.scan()
        rp.consume(DUALSENSE, events())
        with self.assertRaises(realpads.WatchUnavailable):
            rp.last_button_at()

    def test_dpad_buttons_count(self):
        pad = Node('/dev/input/event40', 'Nintendo Co., Ltd. Pro Controller', 'aa:bb', frozenset({0x220, 0x221}))
        rp = self.make([pad])
        self.assertEqual([n.path for n in rp.watched_nodes()], [pad.path])
        rp.consume(pad, iter([(EV_KEY, 0x221, 1, 55.0)]))
        self.assertEqual(rp._last, 55.0)


class FakeSysfs:
    """/sys/class/input with eventN/device/{name,uniq,capabilities/key}, as the kernel writes them."""

    def __init__(self):
        self.root = tempfile.mkdtemp()

    def add(self, n, name, uniq, key_words):
        d = os.path.join(self.root, f'event{n}', 'device')
        os.makedirs(os.path.join(d, 'capabilities'))
        for rel, val in (('name', name), ('uniq', uniq), ('capabilities/key', key_words)):
            with open(os.path.join(d, rel), 'w') as f:
                f.write(val + '\n')
        return f'/dev/input/event{n}'


# BTN_SOUTH (0x130 = 304) is bit 48 of 64-bit word 4; the file lists words most significant first.
GAMEPAD_CAPS = '0 1000000000000 0 0 0 0'
KEYBOARD_CAPS = 'ffffffff'  # KEY_ESC.. in word 0 only


class FakeEvdevModule:
    """python-evdev as it behaves for a user who may not read the nodes: every InputDevice() is refused."""

    def __init__(self, error=PermissionError(13, 'Permission denied')):
        self.error = error
        self.opened = []

    def list_devices(self):
        raise AssertionError('the real backend lists devices from sysfs, not through evdev')

    def InputDevice(self, path):  # noqa: N802
        self.opened.append(path)
        raise self.error


class SysfsBackendTest(unittest.TestCase):
    """The real backend's shape: nodes are classified from sysfs without opening them, so a node that cannot be
    opened is a gap, not a node that quietly is not there."""

    def setUp(self):
        self.sys = FakeSysfs()
        self.evdev = FakeEvdevModule()
        self.backend = realpads.EvdevBackend(evdev_module=self.evdev, sysfs=self.sys.root)

    def test_a_dualsense_that_cannot_be_opened_is_still_listed_and_makes_the_watch_an_error(self):
        node = self.sys.add(14, 'DualSense Wireless Controller', 'aa:bb:cc:dd:ee:ff', GAMEPAD_CAPS)
        nodes = self.backend.list_nodes()
        self.assertEqual([(n.path, n.uniq, n.error) for n in nodes], [(node, 'aa:bb:cc:dd:ee:ff', None)])
        self.assertTrue(realpads.is_real_gamepad(nodes[0]))
        self.assertEqual(self.evdev.opened, [])  # classifying did not open anything
        rp = RealPads(self.backend, clock=lambda: 0.0)
        with self.assertRaises(realpads.WatchUnavailable) as ctx:
            rp.last_button_at()
        self.assertIn(node, str(ctx.exception))
        self.assertIn('PermissionError', str(ctx.exception))
        self.assertEqual(rp.list(), [{'node': node, 'name': 'DualSense Wireless Controller', 'uniq': 'aa:bb:cc:dd:ee:ff'}])

    def test_only_real_gamepads_are_watched_from_sysfs(self):
        pad = self.sys.add(14, 'DualSense Wireless Controller', 'aa:bb', GAMEPAD_CAPS)
        self.sys.add(15, 'Microsoft X-Box 360 pad 0', '', GAMEPAD_CAPS)  # Steam's virtual pad: no uniq
        self.sys.add(16, 'DualSense Wireless Controller Touchpad', 'aa:bb', '400 0')  # BTN_TOUCH-ish, no gamepad key
        self.sys.add(17, 'Keyboard', 'cc:dd', KEYBOARD_CAPS)
        rp = RealPads(self.backend, clock=lambda: 0.0)
        self.assertEqual([n.path for n in rp.watched_nodes()], [pad])

    def test_a_node_whose_attributes_cannot_be_read_is_a_gap_not_a_missing_node(self):
        self.sys.add(14, 'DualSense Wireless Controller', 'aa:bb', GAMEPAD_CAPS)
        broken = self.sys.add(20, 'Mystery', 'x', GAMEPAD_CAPS)
        uniq = os.path.join(self.sys.root, 'event20', 'device', 'uniq')
        os.remove(uniq)
        os.mkdir(uniq)  # reading it fails with something other than "not found"
        rp = RealPads(self.backend, clock=lambda: 0.0)
        with self.assertRaises(realpads.WatchUnavailable) as ctx:
            rp.last_button_at()
        self.assertIn(broken, str(ctx.exception))
        with self.assertRaises(realpads.WatchUnavailable):
            rp.list()

    def test_an_event_node_with_no_device_directory_is_a_gap(self):
        os.makedirs(os.path.join(self.sys.root, 'event30'))
        nodes = self.backend.list_nodes()
        self.assertEqual([(n.path, bool(n.error)) for n in nodes], [('/dev/input/event30', True)])

    def test_a_node_that_vanished_between_listing_and_reading_is_skipped(self):
        class Racy(realpads.EvdevBackend):
            def _event_names(self):
                return ['event99']  # listed, but gone by the time it is read

        self.assertEqual(Racy(evdev_module=self.evdev, sysfs=self.sys.root).list_nodes(), [])

    def test_key_capabilities_are_decoded_as_64_bit_words_most_significant_first(self):
        self.assertEqual(realpads.parse_key_caps(GAMEPAD_CAPS), frozenset({0x130}))
        self.assertEqual(realpads.parse_key_caps('0'), frozenset())
        self.assertEqual(realpads.parse_key_caps('3 0 0 0 0 0 0 5'), frozenset({0, 2, 448, 449}))
        with self.assertRaises(ValueError):
            realpads.parse_key_caps('zz')

    def test_open_opens_the_device_and_a_failure_reaches_the_caller(self):
        node = realpads.Node('/dev/input/event14', 'x', 'u', frozenset({0x130}))
        with self.assertRaises(PermissionError):
            self.backend.open(node)


class EvdevClockTest(unittest.TestCase):
    def test_eviocsclockid_is_the_ioctl_the_facts_file_names(self):
        self.assertEqual(realpads.EVIOCSCLOCKID, 0x400445A0)


if __name__ == '__main__':
    unittest.main()
