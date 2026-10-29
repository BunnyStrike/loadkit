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


class FakeBackend:
    def __init__(self, nodes):
        self.nodes = nodes

    def list_nodes(self):
        return list(self.nodes)

    def open(self, node):
        raise AssertionError('tests call consume() directly')


class RealPadsTest(unittest.TestCase):
    def make(self, nodes):
        self.rp = RealPads(FakeBackend(nodes), clock=lambda: 777.0)
        return self.rp

    def test_axis_events_dont_count_as_a_button_press(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_ABS, 0, 1200, 100.0), (EV_ABS, 1, -40, 101.0), (EV_MSC, 4, 7, 102.0)]))
        self.assertEqual(rp.last_button_at(), {'at': None})

    def test_a_button_press_counts_with_its_event_timestamp(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_ABS, 0, 5, 100.0), (EV_KEY, BTN_SOUTH, 1, 250.5), (EV_ABS, 0, 6, 300.0)]))
        self.assertEqual(rp.last_button_at(), {'at': 250.5})

    def test_a_release_is_not_a_press(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 0, 99.0)]))
        self.assertEqual(rp.last_button_at(), {'at': None})

    def test_the_latest_press_wins_across_nodes(self):
        rp = self.make([DUALSENSE])
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 1, 500.0)]))
        rp.consume(DUALSENSE, iter([(EV_KEY, BTN_SOUTH, 1, 400.0)]))
        self.assertEqual(rp.last_button_at(), {'at': 500.0})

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
        self.assertEqual(rp.last_button_at(), {'at': 10.0})

    def test_scan_starts_one_reader_per_new_watched_node_only_once(self):
        started = []
        rp = RealPads(FakeBackend([DUALSENSE, TOUCHPAD]), clock=lambda: 0.0, spawn=lambda node: started.append(node.path))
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
        rp = self.make([DUALSENSE])
        self.assertEqual(rp.last_button_at(), {'at': None})
        self.assertEqual(rp.status()['watching'], 0)  # nothing started yet


class EvdevClockTest(unittest.TestCase):
    def test_eviocsclockid_is_the_ioctl_the_facts_file_names(self):
        self.assertEqual(realpads.EVIOCSCLOCKID, 0x400445A0)


if __name__ == '__main__':
    unittest.main()
