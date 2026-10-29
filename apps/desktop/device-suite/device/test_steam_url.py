import unittest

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
        steam_url('steam://rungameid/70', find_loadkit=lambda: [4242], run=ran.append)
        steam_url('steam://forceinputappid/0', find_loadkit=lambda: [4242], run=ran.append)
        self.assertEqual(ran, ['steam://rungameid/70', 'steam://forceinputappid/0'])

    def test_a_url_that_is_not_a_steam_url_is_refused(self):
        with self.assertRaises(ValueError):
            steam_url('https://example.com', find_loadkit=lambda: [], run=lambda u: None)

    def test_the_refusal_also_covers_a_trailing_slash_or_path(self):
        with self.assertRaises(SteamUrlRefused):
            steam_url(LOADKIT_URL + '/', find_loadkit=lambda: [1], run=lambda u: None)


if __name__ == '__main__':
    unittest.main()
