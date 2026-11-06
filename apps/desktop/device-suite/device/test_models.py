import unittest

import models
from models import MODELS, STEAM_MODELS


class ModelsTest(unittest.TestCase):
    def test_has_the_seven_models(self):
        self.assertEqual(sorted(MODELS), sorted(['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo', 'generic']))

    def test_ids_and_names_come_from_the_facts_file(self):
        want = {
            'xbox360': (0x045E, 0x028E, 'Microsoft X-Box 360 pad'),
            'xboxone': (0x045E, 0x0B12, 'Microsoft Xbox Controller'),
            'ds4': (0x054C, 0x09CC, 'Sony Interactive Entertainment Wireless Controller'),
            'dualsense': (0x054C, 0x0CE6, 'Sony Interactive Entertainment DualSense Wireless Controller'),
            'switchpro': (0x057E, 0x2009, 'Nintendo Co., Ltd. Pro Controller'),
            '8bitdo': (0x2DC8, 0x310A, '8BitDo Ultimate 2C Wireless Controller'),
            'generic': (0x1234, 0x5678, 'Generic USB Gamepad'),
        }
        self.assertEqual({k: (m.vendor, m.product, m.name) for k, m in MODELS.items()}, want)

    def test_steam_models_are_the_five_steam_wraps(self):
        self.assertEqual(STEAM_MODELS, ['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo'])
        self.assertTrue(all(m in MODELS for m in STEAM_MODELS))

    def test_switch_pro_has_a_hat_because_steam_only_reacts_with_one(self):
        self.assertTrue(MODELS['switchpro'].hat)
        self.assertIn(models.ABS_HAT0X, [code for code, _ in MODELS['switchpro'].axes])
        # and keeps its real d-pad buttons too
        self.assertIn(models.BTN_DPAD_UP, MODELS['switchpro'].extra_keys)

    def test_every_model_can_press_the_directions(self):
        for key, m in MODELS.items():
            for d in ('up', 'down', 'left', 'right'):
                self.assertIn(d, models.supported_buttons(m), f'{key} {d}')

    def test_button_names_are_the_runners(self):
        for key in ('xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo'):
            self.assertEqual(models.supported_buttons(MODELS[key]), list(models.BUTTON_NAMES), key)

    def test_the_generic_pad_has_ten_buttons_and_no_guide(self):
        g = MODELS['generic']
        self.assertEqual(len(g.buttons), 8)
        self.assertEqual(len(g.buttons) + len(g.extra_keys), 10)
        self.assertNotIn('guide', models.supported_buttons(g))

    def test_xbox_one_triggers_go_to_1023_and_xbox360_to_255(self):
        def trig(m):
            return dict(MODELS[m].axes)[models.ABS_Z][2]

        self.assertEqual(trig('xbox360'), 255)
        self.assertEqual(trig('xboxone'), 1023)
        self.assertEqual(trig('8bitdo'), 255)

    def test_the_standard_face_buttons_use_linux_codes(self):
        b = MODELS['xbox360'].buttons
        self.assertEqual((b['a'], b['b'], b['x'], b['y']), (0x130, 0x131, 0x133, 0x134))
        self.assertEqual((b['lb'], b['rb'], b['back'], b['start'], b['guide']), (0x136, 0x137, 0x13A, 0x13B, 0x13C))

    def test_the_fake_pads_phys_marks_them(self):
        import pads

        self.assertTrue(pads.phys_for('suite').startswith(pads.PHYS_PREFIX))

    def test_the_ds4_face_buttons_follow_steams_sdl_ordering(self):
        b = MODELS['ds4'].buttons
        # cross, circle, square, triangle as Steam reads a uinput ds4 (measured on the device: the Xbox codes came out rotated)
        self.assertEqual((b['a'], b['b'], b['x'], b['y']), (0x131, 0x133, 0x130, 0x134))
        self.assertEqual(sorted(MODELS['ds4'].buttons.values()), sorted(MODELS['xbox360'].buttons.values()))
        # the other Sony model keeps the Linux names
        self.assertEqual(MODELS['dualsense'].buttons['a'], MODELS['ds4'].buttons['a'])


if __name__ == '__main__':
    unittest.main()
