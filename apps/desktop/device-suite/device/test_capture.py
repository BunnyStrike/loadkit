import os
import tempfile
import unittest

import capture
from capture import Capture, count_changed

W, H = 160, 90
N = W * H


def flat(v):
    return bytes([v]) * N


def with_pixels(base, count, value):
    b = bytearray(base)
    for i in range(count):
        b[i] = value
    return bytes(b)


class FakeSource:
    def __init__(self, offset_ms=0.0):
        self.offset_ms = offset_ms
        self.on_frame = None
        self.started = False

    def start(self, on_frame):
        self.on_frame = on_frame
        self.started = True

    def stop(self):
        self.started = False


class CountTest(unittest.TestCase):
    def test_a_pixel_counts_when_it_differs_by_more_than_12(self):
        a = flat(100)
        self.assertEqual(count_changed(a, with_pixels(a, 3, 112)), 0)  # 12: not more than 12
        self.assertEqual(count_changed(a, with_pixels(a, 3, 113)), 3)
        self.assertEqual(count_changed(a, with_pixels(a, 4, 80)), 4)

    def test_region_limits_the_compare(self):
        a = flat(0)
        b = with_pixels(a, 10, 255)  # the first row, x 0..9
        self.assertEqual(count_changed(a, b, region=(0.0, 0.5, 1.0, 0.5)), 0)  # the bottom half
        self.assertEqual(count_changed(a, b, region=(0.0, 0.0, 1.0, 0.5)), 10)


class CaptureTest(unittest.TestCase):
    def make(self, offset=0.0, now=10_000.0):
        self.src = FakeSource(offset)
        self.dir = tempfile.mkdtemp()
        self.now = now
        self.cap = Capture(source=self.src, clock=lambda: self.now, frames_dir=self.dir, wait_slice_s=0.001)
        self.cap.start()
        return self.cap

    def feed(self, at, frame):
        self.src.on_frame(at, frame)

    def test_first_changed_frame_identical_frames_give_null_a_change_above_threshold_gives_its_timestamp(self):
        cap = self.make()
        base = flat(50)
        self.feed(900.0, base)
        self.feed(1010.0, base)
        self.feed(1020.0, base)
        self.now = 99_999.0  # the window has long passed
        self.assertEqual(cap.first_change(1000.0, 100), {'at': None})

        cap = self.make()
        self.feed(900.0, base)
        self.feed(1010.0, with_pixels(base, 4, 200))  # 4 px: below the threshold of 5
        self.feed(1033.5, with_pixels(base, 8, 200))
        self.now = 99_999.0
        r = cap.first_change(1000.0, 100)
        self.assertEqual(r['at'], 1033.5)
        self.assertTrue(os.path.isfile(r['framePath']))
        with open(r['framePath'], 'rb') as f:
            self.assertEqual(f.read(11), b'P5\n160 90\n2')

    def test_applies_the_measured_clock_offset(self):
        # mono = frame clock - offset: a source whose clock runs 250 ms ahead of CLOCK_MONOTONIC.
        cap = self.make(offset=250.0)
        base = flat(50)
        self.feed(1150.0, base)  # = 900 on the monotonic clock
        self.feed(1283.0, with_pixels(base, 20, 255))  # = 1033
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100)['at'], 1033.0)

    def test_the_offset_is_read_from_the_source_when_the_frame_arrives(self):
        cap = self.make(offset=0.0)
        base = flat(50)
        self.feed(900.0, base)
        self.src.offset_ms = 40.0  # measured at the first frame in the real source; applied to later ones
        self.feed(1100.0, with_pixels(base, 20, 255))
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100)['at'], 1060.0)

    def test_a_change_from_a_later_press_is_never_returned(self):
        cap = self.make()
        base = flat(50)
        self.feed(900.0, base)
        self.feed(5000.0, with_pixels(base, 30, 255))  # the second press's change, 4 s later
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 500), {'at': None})
        # and a call for the second press finds it, against the screen as it was just before
        self.assertEqual(cap.first_change(4990.0, 500)['at'], 5000.0)

    def test_a_frame_at_or_before_the_press_is_the_baseline_not_the_change(self):
        cap = self.make()
        base = flat(50)
        self.feed(900.0, base)
        self.feed(1000.0, with_pixels(base, 30, 255))  # at the press time exactly: still before it
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100), {'at': None})

    def test_the_baseline_is_the_last_frame_before_the_press(self):
        cap = self.make()
        a, b = flat(50), flat(200)
        self.feed(100.0, a)
        self.feed(990.0, b)  # the screen changed before the press; that is the baseline
        self.feed(1010.0, b)
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100), {'at': None})

    def test_waits_for_a_frame_that_has_not_arrived_yet_and_honours_the_timeout(self):
        import threading
        import time

        cap = self.make(now=1000.0)
        base = flat(50)
        self.feed(900.0, base)
        result = {}

        def ask(after):
            result['r'] = cap.first_change(after, 300)

        t = threading.Thread(target=ask, args=(1000.0,))
        t.start()
        time.sleep(0.05)
        self.feed(1040.0, with_pixels(base, 20, 255))
        t.join(2)
        self.assertEqual(result['r']['at'], 1040.0)

        # nothing arrives within the window: null, once the clock is past it (plus delivery grace)
        t = threading.Thread(target=ask, args=(2000.0,))
        t.start()
        time.sleep(0.05)
        self.assertTrue(t.is_alive())
        self.now = 2000.0 + 300 + capture.DELIVERY_GRACE_MS + 1
        t.join(2)
        self.assertEqual(result['r'], {'at': None})

    def test_no_frame_before_the_press_means_the_first_frame_after_it_is_the_change(self):
        # the stream is damage-driven: a frame is only sent when something changed
        cap = self.make()
        self.feed(1030.0, flat(10))
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100)['at'], 1030.0)

    def test_region_is_passed_to_the_compare(self):
        cap = self.make()
        base = flat(0)
        self.feed(900.0, base)
        self.feed(1030.0, with_pixels(base, 20, 255))  # only the top rows
        self.now = 99_999.0
        self.assertEqual(cap.first_change(1000.0, 100, region={'x': 0, 'y': 0.5, 'w': 1, 'h': 0.5}), {'at': None})
        self.assertEqual(cap.first_change(1000.0, 100, region={'x': 0, 'y': 0, 'w': 1, 'h': 0.5})['at'], 1030.0)

    def test_first_change_before_start_is_an_error(self):
        cap = Capture(source=FakeSource(), clock=lambda: 0.0, frames_dir=tempfile.mkdtemp())
        with self.assertRaises(capture.CaptureError):
            cap.first_change(0.0, 10)

    def test_stop_stops_the_source_and_start_twice_is_harmless(self):
        cap = self.make()
        cap.start()
        cap.stop()
        self.assertFalse(self.src.started)
        cap.stop()

    def test_a_source_that_fails_to_start_leaves_capture_stopped(self):
        class Broken(FakeSource):
            def start(self, on_frame):
                raise capture.CaptureError('pw-link failed')

        cap = Capture(source=Broken(), clock=lambda: 0.0, frames_dir=tempfile.mkdtemp())
        with self.assertRaises(capture.CaptureError):
            cap.start()
        with self.assertRaises(capture.CaptureError):
            cap.first_change(0.0, 10)

    def test_the_history_is_bounded(self):
        cap = self.make()
        for i in range(cap.history + 50):
            self.feed(float(i), flat(i % 200))
        self.assertLessEqual(len(cap._frames), cap.history)

    def test_wrong_sized_frames_are_ignored(self):
        cap = self.make()
        self.feed(900.0, b'short')
        self.assertEqual(len(cap._frames), 0)


if __name__ == '__main__':
    unittest.main()
