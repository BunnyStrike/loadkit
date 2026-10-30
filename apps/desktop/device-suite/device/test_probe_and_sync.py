import os
import re
import tempfile
import unittest

import helper
import procs
import watchdog

HERE = os.path.dirname(os.path.abspath(__file__))
CONTEXT_TS = os.path.join(HERE, '..', 'runner', 'context.ts')


def ts_string(source, name):
    """The value of `export const NAME = '...'` with JS escapes undone (only backslashes matter here)."""
    m = re.search(rf"export const {name} = '((?:[^'\\]|\\.)*)';", source)
    if not m:
        raise AssertionError(f'{name} not found in context.ts')
    return m.group(1).replace('\\\\', '\\')


class PatternSyncTest(unittest.TestCase):
    """The helper restores the device with its own copy of the runner's process patterns; they must not drift."""

    def setUp(self):
        if not os.path.exists(CONTEXT_TS):
            self.skipTest('context.ts is not next to the helper (running on the device)')
        with open(CONTEXT_TS) as f:
            self.src = f.read()

    def test_loadkit_process(self):
        self.assertEqual(procs.LOADKIT_PROCESS, ts_string(self.src, 'LOADKIT_PROCESS'))

    def test_game_process(self):
        self.assertEqual(procs.GAME_PROCESS, ts_string(self.src, 'GAME_PROCESS'))

    def test_the_pins_are_the_runners_locations(self):
        want = [
            ("const USER_DATA = '", watchdog.Pins().user_data),
            ("lockFile: '", watchdog.Pins().lock_file),
            ("appLink: '", watchdog.Pins().app_link),
            ("applicationsDir: '", watchdog.Pins().applications_dir),
        ]
        for prefix, value in want:
            self.assertIn(prefix + value + "'", self.src)
        self.assertIn('/loadkit/manual-games.json', self.src)
        self.assertIn(watchdog.Pins().applications_dir, self.src)
        with open(os.path.join(HERE, '..', 'runner', 'manual-games.ts')) as f:
            self.assertIn("'" + watchdog.Pins().probe_game_id + "'", f.read())
        with open(os.path.join(HERE, '..', '..', 'src', 'shared', 'test-channel.ts')) as f:
            self.assertIn("TEST_CHANNEL_FLAG = 'test-channel'", f.read())

    def test_loadkit_process_includes_the_mount_alternative(self):
        self.assertIn(r'/tmp/\.mount_[^ /]*/Loadkit( |$)', procs.LOADKIT_PROCESS)


class ProbeLogTest(unittest.TestCase):
    def test_reads_the_probe_games_lines(self):
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'probe.log')
        with open(path, 'w') as f:
            f.write('{"at": 10.5, "button": "down", "instance": 3}\n')
            f.write('garbage\n')
            f.write('{"at": 20, "button": "a", "instance": "x"}\n')
            f.write('\n')
        self.assertEqual(
            helper.read_probe_log(path),
            {'lines': [
                {'at': 10.5, 'button': 'down', 'instance': 3, 'name': None, 'vendor': None, 'product': None},
                {'at': 20, 'button': 'a', 'instance': 'x', 'name': None, 'vendor': None, 'product': None},
            ]},
        )

    def test_passes_the_pad_identity_through_when_the_probe_logs_it(self):
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'probe.log')
        with open(path, 'w') as f:
            f.write('{"at": 1, "button": "a", "instance": 2, "name": "Xbox 360 Controller", "vendor": 1118, "product": 654, "extra": 1}\n')
            f.write('{"at": 2, "button": "b", "instance": 2, "name": null, "vendor": null, "product": null}\n')
        self.assertEqual(
            helper.read_probe_log(path),
            {'lines': [
                {'at': 1, 'button': 'a', 'instance': 2, 'name': 'Xbox 360 Controller', 'vendor': 1118, 'product': 654},
                {'at': 2, 'button': 'b', 'instance': 2, 'name': None, 'vendor': None, 'product': None},
            ]},
        )

    def test_a_missing_file_is_no_lines(self):
        self.assertEqual(helper.read_probe_log('/nonexistent/probe.log'), {'lines': []})


if __name__ == '__main__':
    unittest.main()
