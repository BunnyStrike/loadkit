import os
import stat
import tempfile
import unittest

import fake_guard_deps
import nolaunch


class NoLaunchTest(unittest.TestCase):
    """The file that makes Loadkit refuse every launch, at the one path the suite pins (Pins.no_launch_file)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.pins = fake_guard_deps.pins(self.dir)
        os.makedirs(os.path.dirname(self.pins.no_launch_file), exist_ok=True)
        self.lock = nolaunch.NoLaunch(self.pins)

    def test_set_creates_the_pinned_file_and_clear_removes_it(self):
        self.lock.set()
        self.assertTrue(os.path.isfile(self.pins.no_launch_file))
        self.assertEqual(os.path.basename(self.pins.no_launch_file), 'test-channel-no-launch')
        self.lock.clear()
        self.assertFalse(os.path.exists(self.pins.no_launch_file))

    def test_set_twice_and_clear_twice_are_fine(self):
        self.lock.set()
        self.lock.set()
        self.lock.clear()
        self.lock.clear()
        self.assertFalse(os.path.exists(self.pins.no_launch_file))

    def test_the_file_is_private_and_empty(self):
        self.lock.set()
        st = os.stat(self.pins.no_launch_file)
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o600)
        self.assertEqual(st.st_size, 0)

    def test_it_never_touches_the_channel_flag_next_to_it(self):
        open(self.pins.flag_file, 'w').close()
        self.lock.set()
        self.lock.clear()
        self.assertTrue(os.path.exists(self.pins.flag_file))

    def test_set_does_not_make_the_folder_loadkit_owns(self):
        self.pins = fake_guard_deps.pins(tempfile.mkdtemp())  # its userdata folder does not exist
        with self.assertRaises(OSError):
            nolaunch.NoLaunch(self.pins).set()

    def test_clear_on_a_missing_folder_is_fine(self):
        nolaunch.NoLaunch(fake_guard_deps.pins(tempfile.mkdtemp())).clear()

    def test_the_default_is_the_suites_real_path(self):
        self.assertEqual(nolaunch.NoLaunch().path, '/home/deck/.config/@novalite/loadkit-desktop/test-channel-no-launch')

    def test_the_ops_take_no_path_so_a_request_cannot_aim_them_elsewhere(self):
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        target = os.path.join(self.dir, 'elsewhere')
        ops['nolaunch.clear']({'path': target})
        self.assertFalse(os.path.exists(target))
        open(target, 'w').close()
        ops['nolaunch.clear']({'path': target})
        self.assertTrue(os.path.exists(target))


if __name__ == '__main__':
    unittest.main()
