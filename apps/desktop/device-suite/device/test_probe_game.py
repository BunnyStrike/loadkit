import json
import os
import struct
import tempfile
import unittest
from unittest import mock

import probe_game
from probe_game import (
    CONTROLLER_AXIS,
    CONTROLLER_BUTTON_DOWN,
    CONTROLLER_BUTTON_UP,
    DEVICE_ADDED,
    DEVICE_REMOVED,
    Probe,
    open_log,
)

BUTTON_NAMES = {0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'back', 5: 'guide', 6: 'start', 7: 'leftstick', 8: 'rightstick',
                9: 'leftshoulder', 10: 'rightshoulder', 11: 'dpup', 12: 'dpdown', 13: 'dpleft', 14: 'dpright'}


def event(etype, which, button=0, state=0):
    """SDL_ControllerButtonEvent / SDL_ControllerDeviceEvent bytes as SDL writes them (type u32, timestamp u32, which i32, button u8, state u8)."""
    return struct.pack('<IIiBB', etype, 0, which, button, state).ljust(56, b'\0')


class FakeSdl:
    """The few SDL calls Probe makes, over a scripted event queue."""

    def __init__(self, pads=None):
        self.pads = pads or {}  # device index -> (instance id, name[, vendor, product])
        self.opened = []
        self.closed = []
        self.queue = []

    def poll_event(self):
        return self.queue.pop(0) if self.queue else None

    def open_controller(self, index):
        if index not in self.pads:
            return None
        self.opened.append(index)
        instance, name, *ids = self.pads[index]
        vendor, product = ids if ids else (None, None)
        return {'instance': instance, 'name': name, 'vendor': vendor, 'product': product}

    def close_controller(self, instance):
        self.closed.append(instance)

    def button_name(self, button):
        return BUTTON_NAMES.get(button)


class Clock:
    def __init__(self, *values):
        self.values = list(values)
        self.calls = 0

    def __call__(self):
        self.calls += 1
        return self.values.pop(0)


def make(pads=None, clock=None):
    sdl = FakeSdl(pads)
    lines = []
    return Probe(sdl, lines.append, clock or Clock(*[1000.0 + i for i in range(50)])), sdl, lines


class FormatTest(unittest.TestCase):
    def test_formats_a_controller_button_down_as_one_json_line_with_monotonic_at(self):
        probe, sdl, lines = make({0: (7, 'Xbox 360 Controller', 0x45E, 0x28E)}, Clock(123456.789))
        probe.handle(event(DEVICE_ADDED, 0), 1.0)
        probe.handle(event(CONTROLLER_BUTTON_DOWN, 7, 14, 1), 123456.789)
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0]), {'at': 123456.789, 'button': 'dpright', 'instance': 7, 'name': 'Xbox 360 Controller', 'vendor': 0x45E, 'product': 0x28E})
        self.assertNotIn('\n', lines[0])

    def test_uses_sdls_own_button_names(self):
        probe, _, lines = make({0: (1, 'Pad')})
        probe.handle(event(DEVICE_ADDED, 0), 0.0)
        for number in range(15):
            probe.handle(event(CONTROLLER_BUTTON_DOWN, 1, number, 1), float(number))
        self.assertEqual([json.loads(l)['button'] for l in lines], [BUTTON_NAMES[n] for n in range(15)])

    def test_button_up_axis_and_unknown_events_log_nothing(self):
        probe, _, lines = make({0: (1, 'Pad')})
        probe.handle(event(DEVICE_ADDED, 0), 0.0)
        probe.handle(event(CONTROLLER_BUTTON_UP, 1, 0, 0), 1.0)
        probe.handle(event(CONTROLLER_AXIS, 1, 0, 0), 2.0)
        probe.handle(event(0x400, 1, 0, 1), 3.0)  # a mouse-motion type
        self.assertEqual(lines, [])

    def test_a_button_name_sdl_does_not_know_falls_back_to_the_number(self):
        probe, _, lines = make({0: (1, 'Pad')})
        probe.handle(event(DEVICE_ADDED, 0), 0.0)
        probe.handle(event(CONTROLLER_BUTTON_DOWN, 1, 20, 1), 1.0)
        self.assertEqual(json.loads(lines[0])['button'], '20')

    def test_a_press_from_an_unopened_instance_still_logs_with_a_null_name(self):
        probe, _, lines = make()
        probe.handle(event(CONTROLLER_BUTTON_DOWN, 9, 0, 1), 5.0)
        self.assertEqual(json.loads(lines[0]), {'at': 5.0, 'button': 'a', 'instance': 9, 'name': None, 'vendor': None, 'product': None})

    def test_a_short_event_buffer_is_ignored(self):
        probe, _, lines = make()
        probe.handle(b'\x51\x06', 1.0)
        self.assertEqual(lines, [])


class HotplugTest(unittest.TestCase):
    def test_opens_each_added_controller_once_and_closes_a_removed_one(self):
        probe, sdl, lines = make({0: (1, 'Pad A'), 1: (2, 'Pad B')})
        probe.handle(event(DEVICE_ADDED, 0), 0.0)
        probe.handle(event(DEVICE_ADDED, 1), 0.0)
        self.assertEqual(sdl.opened, [0, 1])
        self.assertEqual(sorted(probe.pads), [1, 2])
        probe.handle(event(DEVICE_REMOVED, 1), 0.0)  # removed events carry the instance id
        self.assertEqual(sdl.closed, [1])
        self.assertEqual(sorted(probe.pads), [2])

    def test_a_pad_seen_twice_is_tracked_once(self):
        probe, sdl, _ = make({0: (1, 'Pad A')})
        probe.open_all(1)  # the startup scan
        probe.handle(event(DEVICE_ADDED, 0), 0.0)  # and SDL's own added event for the same pad
        self.assertEqual(sorted(probe.pads), [1])

    def test_each_pad_logs_under_its_own_instance_and_name(self):
        probe, _, lines = make({0: (1, 'Pad A'), 1: (2, 'Pad B')})
        probe.handle(event(DEVICE_ADDED, 0), 0.0)
        probe.handle(event(DEVICE_ADDED, 1), 0.0)
        probe.handle(event(CONTROLLER_BUTTON_DOWN, 2, 0, 1), 1.0)
        probe.handle(event(CONTROLLER_BUTTON_DOWN, 1, 1, 1), 2.0)
        got = [json.loads(l) for l in lines]
        self.assertEqual([(g['instance'], g['name'], g['button']) for g in got], [(2, 'Pad B', 'a'), (1, 'Pad A', 'b')])

    def test_a_controller_that_will_not_open_is_skipped(self):
        probe, _, lines = make({})
        probe.handle(event(DEVICE_ADDED, 3), 0.0)
        self.assertEqual(probe.pads, {})


class SdlWrapperTest(unittest.TestCase):
    """The ctypes wrapper over a mock library: reference counting and the optional USB id calls."""

    def make(self, instance=3, vendor=0x54C, product=0xCE6):
        lib = mock.MagicMock()
        lib.SDL_IsGameController.return_value = 1
        lib.SDL_GameControllerOpen.return_value = 0xBEEF
        lib.SDL_JoystickInstanceID.return_value = instance
        lib.SDL_GameControllerName.return_value = b'DualSense Wireless Controller'
        lib.SDL_GameControllerGetVendor.return_value = vendor
        lib.SDL_GameControllerGetProduct.return_value = product
        return probe_game.Sdl(lib), lib

    def test_reports_name_vendor_and_product(self):
        sdl, _ = self.make()
        self.assertEqual(sdl.open_controller(0), {'instance': 3, 'name': 'DualSense Wireless Controller', 'vendor': 0x54C, 'product': 0xCE6})

    def test_an_unknown_usb_id_is_null(self):
        sdl, _ = self.make(vendor=0, product=0)
        got = sdl.open_controller(0)
        self.assertEqual((got['vendor'], got['product']), (None, None))

    def test_an_sdl_without_the_usb_id_calls_gives_null(self):
        lib = mock.Mock(spec=['SDL_Init', 'SDL_GetError', 'SDL_SetHint', 'SDL_PollEvent', 'SDL_NumJoysticks', 'SDL_IsGameController', 'SDL_GameControllerOpen',
                              'SDL_GameControllerClose', 'SDL_GameControllerName', 'SDL_GameControllerGetJoystick', 'SDL_JoystickInstanceID',
                              'SDL_GameControllerGetStringForButton', 'SDL_CreateWindow', 'SDL_ShowWindow', 'SDL_CreateRenderer', 'SDL_GetRendererOutputSize',
                              'SDL_SetRenderDrawColor', 'SDL_RenderClear', 'SDL_RenderFillRect', 'SDL_RenderPresent', 'SDL_ShowCursor',
                              'SDL_DestroyRenderer', 'SDL_DestroyWindow', 'SDL_Quit'])
        lib.SDL_IsGameController.return_value = 1
        lib.SDL_GameControllerOpen.return_value = 0xBEEF
        lib.SDL_JoystickInstanceID.return_value = 3
        lib.SDL_GameControllerName.return_value = b'Pad'
        got = probe_game.Sdl(lib).open_controller(0)
        self.assertEqual((got['vendor'], got['product']), (None, None))

    def test_a_second_open_of_one_pad_gives_the_extra_reference_back(self):
        sdl, lib = self.make()
        sdl.open_controller(0)
        sdl.open_controller(0)
        self.assertEqual(lib.SDL_GameControllerClose.call_count, 1)
        sdl.close_controller(3)
        self.assertEqual(lib.SDL_GameControllerClose.call_count, 2)
        self.assertEqual(sdl._controllers, {})  # popped: a second close, or the shutdown sweep, must not close it again
        sdl.close_controller(3)
        sdl.shutdown()
        self.assertEqual(lib.SDL_GameControllerClose.call_count, 2)


class WindowTest(unittest.TestCase):
    def test_the_window_appears_once_after_sdl_has_settled_on_it(self):
        lib = mock.MagicMock()
        lib.SDL_Init.return_value = 0
        probe_game.Sdl(lib).init()
        flags = lib.SDL_CreateWindow.call_args.args[-1]
        self.assertTrue(flags & probe_game.SDL_WINDOW_HIDDEN)
        calls = [c[0] for c in lib.method_calls]
        self.assertLess(calls.index('SDL_CreateRenderer'), calls.index('SDL_ShowWindow'))


class PumpTest(unittest.TestCase):
    def test_each_event_is_stamped_when_it_is_polled(self):
        clock = Clock(10.0, 11.5, 11.6)
        probe, sdl, lines = make({0: (1, 'Pad')}, clock)
        sdl.queue = [event(DEVICE_ADDED, 0), event(CONTROLLER_BUTTON_DOWN, 1, 0, 1), event(CONTROLLER_BUTTON_DOWN, 1, 1, 1)]
        probe.pump()
        self.assertEqual([json.loads(l)['at'] for l in lines], [11.5, 11.6])
        self.assertEqual(clock.calls, 3)  # one reading per event, none for the empty poll that ends the drain
        self.assertEqual(sdl.queue, [])

    def test_open_all_opens_every_controller_sdl_reports(self):
        probe, sdl, _ = make({0: (4, 'A'), 1: (5, 'B')})
        probe.open_all(2)
        self.assertEqual(sorted(probe.pads), [4, 5])


class LogTest(unittest.TestCase):
    def test_log_is_appended_and_visible_after_every_line(self):
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'sub', 'probe.log')
        with open_log(path) as first:
            first.write('{"n": 1}\n')
            with open(path) as reader:
                self.assertEqual(reader.read(), '{"n": 1}\n')  # line-buffered: no close or flush needed
        with open_log(path) as second:
            second.write('{"n": 2}\n')
        with open(path) as reader:
            self.assertEqual(reader.read(), '{"n": 1}\n{"n": 2}\n')  # appended, not truncated


class LoadTest(unittest.TestCase):
    def test_fixed_library_names_are_tried_before_the_loaders_search(self):
        order = []

        def cdll(name):
            order.append(name)
            raise OSError('nope')

        with mock.patch.object(probe_game.ctypes, 'CDLL', cdll), \
                mock.patch.object(probe_game.ctypes.util, 'find_library', lambda n: order.append('find_library') or 'libfound.so'):
            with self.assertRaises(probe_game.SdlUnavailable):
                probe_game.Sdl.load()
        self.assertEqual(order, list(probe_game.LIBRARY_NAMES) + ['find_library', 'libfound.so'])


class ArgsTest(unittest.TestCase):
    def test_background_events_is_opt_in(self):
        self.assertFalse(probe_game.parse_args(['--log', '/x']).background_events)
        self.assertTrue(probe_game.parse_args(['--log', '/x', '--background-events']).background_events)

    def test_missing_library_exits_2_with_a_message(self):
        errors = []
        code = probe_game.main(['--log', '/x'], load_sdl=lambda: (_ for _ in ()).throw(probe_game.SdlUnavailable('no libSDL2')), stderr=errors.append)
        self.assertEqual(code, 2)
        self.assertIn('no libSDL2', errors[0])


class FakeLifecycleSdl:
    def __init__(self):
        self.calls = []

    def init(self, background_events=False):
        self.calls.append('init')

    def shutdown(self):
        self.calls.append('shutdown')


class LogFailureTest(unittest.TestCase):
    def test_an_unopenable_log_prints_why_and_exits_1_with_sdl_shut_down(self):
        d = tempfile.mkdtemp()
        blocker = os.path.join(d, 'file')
        open(blocker, 'w').close()
        sdl, errors = FakeLifecycleSdl(), []
        with mock.patch.object(probe_game.signal, 'signal'):
            code = probe_game.main(['--log', os.path.join(blocker, 'probe.log')], load_sdl=lambda: sdl, stderr=errors.append)
        self.assertEqual(code, 1)
        self.assertEqual(sdl.calls, ['init', 'shutdown'])
        self.assertIn('cannot open the log', errors[0])


if __name__ == '__main__':
    unittest.main()
