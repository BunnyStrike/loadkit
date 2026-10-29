import os
import tempfile
import unittest
from unittest import mock

import procs
import steam
from steam import SteamUrlRefused, steam_url

LOADKIT_URL = 'steam://rungameid/13825715762712543232'


class SteamUrlTest(unittest.TestCase):
    def test_refuses_Loadkits_rungameid_while_Loadkit_runs(self):
        ran = []
        with self.assertRaises(SteamUrlRefused) as ctx:
            steam_url(LOADKIT_URL, find_loadkit=lambda: [4242], run=lambda url: ran.append(url))
        self.assertIn('Loadkit is already running', str(ctx.exception))
        self.assertIn('4242', str(ctx.exception))
        self.assertEqual(ran, [])

    def test_sends_Loadkits_rungameid_when_Loadkit_is_not_running(self):
        ran = []
        self.assertEqual(steam_url(LOADKIT_URL, find_loadkit=lambda: [], run=ran.append), {})
        self.assertEqual(ran, [LOADKIT_URL])

    def test_other_urls_go_through_even_while_Loadkit_runs(self):
        ran = []
        for url in ('steam://rungameid/70', 'steam://forceinputappid/0', 'steam://launch/70', 'steam://open/main', 'steam://rungameid/3219050301'):
            steam_url(url, find_loadkit=lambda: [4242], run=ran.append)
        self.assertEqual(len(ran), 5)

    def test_a_url_that_is_not_a_steam_url_is_refused(self):
        with self.assertRaises(ValueError):
            steam_url('https://example.com', find_loadkit=lambda: [], run=lambda u: None)

    def test_refuses_every_form_of_starting_Loadkit_while_it_runs(self):
        forms = [
            LOADKIT_URL + '/',
            LOADKIT_URL + '/extra?x=1',
            'STEAM://RUNGAMEID/13825715762712543232',
            'steam://rungameid/0xBFB000000000000000'.replace('0xBFB000000000000000', hex(13825715762712543232)),
            'steam://rungameid/%31%33825715762712543232',
            'steam://launch/3219050300',
            'steam://launch/3219050300/Dialog',
            'steam://run/3219050300',
            'steam://run/3219050300//-novid',
            'steam://rungame/3219050300/13825715762712543232',
            'steam://runsafe/3219050300',
            'Steam://Launch/3219050300',
            'steam://rungameid/' + hex(3219050300),
            # decimal with leading zeros (int(x, 0) refuses these), and extra slashes
            'steam://rungameid/013825715762712543232',
            'steam://rungameid/00013825715762712543232/',
            'steam://launch/003219050300',
            'steam:///rungameid/13825715762712543232',
            'steam:////launch//3219050300',
            'steam://rungameid//13825715762712543232',
            'STEAM:///RunGameID/013825715762712543232',
        ]
        for url in forms:
            with self.assertRaises(SteamUrlRefused, msg=url):
                steam_url(url, find_loadkit=lambda: [1], run=lambda u: self.fail(u))

    def test_the_same_forms_go_through_when_Loadkit_is_not_running(self):
        ran = []
        steam_url('STEAM://LAUNCH/3219050300', find_loadkit=lambda: [], run=ran.append)
        self.assertEqual(ran, ['STEAM://LAUNCH/3219050300'])

    def test_numbers_with_leading_zeros_are_decimal_not_octal_and_other_ids_still_go_through(self):
        ran = []
        for url in ('steam://rungameid/070', 'steam://rungameid/0070/', 'steam:///rungameid/70', 'steam://launch/0003219050301'):
            steam_url(url, find_loadkit=lambda: [4242], run=ran.append)
        self.assertEqual(len(ran), 4)

    def test_launches_loadkit_knows_its_verbs(self):
        self.assertTrue(steam.launches_loadkit('steam://launch/3219050300'))
        self.assertFalse(steam.launches_loadkit('steam://nav/games/details/3219050300'))  # not a launch
        self.assertFalse(steam.launches_loadkit('steam://rungameid/abc'))


class WiringTest(unittest.TestCase):
    """steam.url uses the real finder (procs.find over LOADKIT_PROCESS), not something handed in."""

    def fake_proc(self, cmds):
        root = tempfile.mkdtemp()
        for pid, (cmd, ppid) in cmds.items():
            d = os.path.join(root, str(pid))
            os.makedirs(d)
            with open(os.path.join(d, 'cmdline'), 'wb') as f:
                f.write(cmd.replace(' ', '\0').encode() + b'\0')
            with open(os.path.join(d, 'stat'), 'w') as f:
                f.write(f'{pid} (x) S {ppid} 0 0\n')
        return root

    def test_the_default_finder_is_procs_find_over_the_loadkit_pattern(self):
        with mock.patch('procs.find', return_value=[777]) as find:
            with self.assertRaises(SteamUrlRefused):
                steam_url(LOADKIT_URL, run=lambda u: self.fail('sent'))
        find.assert_called_once_with(procs.LOADKIT_PROCESS)

    def test_a_running_Loadkit_in_a_fake_proc_refuses_and_someones_readlink_does_not(self):
        reaper = self.fake_proc({10: ('/x/steamrt64/reaper SteamLaunch AppId=3219050300 -- "/home/deck/Loadkit-0.1.0.AppImage" --no-sandbox', 1)})
        readlink = self.fake_proc({20: ('/usr/bin/readlink /home/deck/Loadkit-0.1.0.AppImage', 1)})
        ran = []
        with mock.patch('procs.PROC_ROOT', reaper):
            with self.assertRaises(SteamUrlRefused):
                steam_url(LOADKIT_URL, run=ran.append)
        with mock.patch('procs.PROC_ROOT', readlink):
            steam_url(LOADKIT_URL, run=ran.append)
        self.assertEqual(ran, [LOADKIT_URL])

    def test_the_default_sender_is_steam_ifrunning(self):
        with mock.patch('subprocess.run') as run:
            run.return_value = mock.Mock(returncode=0, stderr='')
            steam_url('steam://forceinputappid/0')
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0], ['steam', '-ifrunning', 'steam://forceinputappid/0'])


class ScreenshotPathTest(unittest.TestCase):
    def test_only_under_the_helper_folder(self):
        for bad in ('/home/deck/.bashrc', '/tmp/other/x.png', '/tmp/loadkit-device-suite/../x.png', '/tmp/loadkit-device-suite', 'shot.png', 7):
            with self.assertRaises(ValueError, msg=repr(bad)):
                steam.screenshot(bad, run=lambda: self.fail('ran'))

    def test_a_path_under_it_is_taken_and_waits_for_the_file(self):
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'shot-a.png')

        def run():
            with open(path, 'wb') as f:
                f.write(b'png')

        self.assertEqual(steam.screenshot(path, run=run, poll_s=0.01, directory=d), {'path': path})


if __name__ == '__main__':
    unittest.main()
