import os
import tempfile
import threading
import time
import unittest

from steamlog import SteamLog, SteamLogTimeout


class SteamLogTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, 'console_log.txt')
        self.write('[2026-10-28 10:00:00] old line\n')
        self.log = SteamLog(self.path)

    def write(self, text):
        with open(self.path, 'a') as f:
            f.write(text)

    def test_extracts_ExecuteSteamURL_and_AppError_lines_after_a_mark(self):
        mark = self.log.mark()['mark']
        self.write('[10:00:01] ExecuteSteamURL: "steam://forceinputappid/0"\n')
        self.write('[10:00:02] Game process added : AppID 70 "Half-Life"\n')
        self.write('[10:00:03] AppError_16 : AppID 3219050300 already running\n')
        self.write('[10:00:04] ExecuteSteamURL steam://rungameid/70\n')
        got = self.log.since(mark)
        self.assertEqual(len(got['lines']), 4)
        self.assertEqual(got['urls'], ['steam://forceinputappid/0', 'steam://rungameid/70'])
        self.assertEqual(len(got['appErrors']), 1)
        self.assertIn('AppError_16', got['appErrors'][0])

    def test_nothing_before_the_mark_is_returned(self):
        self.write('[10:00:00] ExecuteSteamURL steam://old/1\n')
        mark = self.log.mark()['mark']
        got = self.log.since(mark)
        self.assertEqual(got, {'lines': [], 'urls': [], 'appErrors': []})

    def test_a_log_that_was_rotated_is_read_from_its_start(self):
        mark = self.log.mark()['mark']
        with open(self.path, 'w') as f:
            f.write('ExecuteSteamURL steam://n/1\n')
        self.assertEqual(self.log.since(mark)['urls'], ['steam://n/1'])

    def test_a_missing_log_is_an_empty_one(self):
        os.remove(self.path)
        self.assertEqual(self.log.mark(), {'mark': 0})
        self.assertEqual(self.log.since(0), {'lines': [], 'urls': [], 'appErrors': []})

    def test_a_mark_can_arrive_as_a_string(self):
        mark = self.log.mark()['mark']
        self.write('ExecuteSteamURL steam://a/1\n')
        self.assertEqual(self.log.since(str(mark))['urls'], ['steam://a/1'])

    def test_wait_for_returns_the_line_and_when_it_was_seen(self):
        mark = self.log.mark()['mark']

        def later():
            time.sleep(0.1)
            self.write('[10:00:09] ExecuteSteamURL steam://forceinputappid/0\n')

        threading.Thread(target=later).start()
        before = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000
        got = self.log.wait_for(mark, r'forceinputappid/0', 3000)
        after = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000
        self.assertIn('forceinputappid/0', got['line'])
        self.assertTrue(before + 90 <= got['at'] <= after)
        # polled at 20 ms or faster, so the stamp is within a poll of the write
        self.assertLess(after - got['at'], 60)

    def test_wait_for_matches_case_insensitively_and_only_after_the_mark(self):
        self.write('FORCEINPUTAPPID/0 before the mark\n')
        mark = self.log.mark()['mark']
        self.write('ExecuteSteamURL steam://ForceInputAppID/0\n')
        got = self.log.wait_for(mark, 'forceinputappid/0', 500)
        self.assertIn('ExecuteSteamURL', got['line'])

    def test_wait_for_times_out_with_an_error(self):
        mark = self.log.mark()['mark']
        with self.assertRaises(SteamLogTimeout):
            self.log.wait_for(mark, 'never', 100)

    def test_a_half_written_line_is_not_matched_until_it_ends(self):
        mark = self.log.mark()['mark']
        self.write('ExecuteSteamURL steam://forceinput')
        with self.assertRaises(SteamLogTimeout):
            self.log.wait_for(mark, 'forceinputappid/0', 100)


if __name__ == '__main__':
    unittest.main()
