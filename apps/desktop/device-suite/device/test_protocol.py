import io
import json
import os
import tempfile
import threading
import time
import unittest
from unittest import mock

import fake_guard_deps
import procs
import steam
import watchdog

from helper import Server


def run(lines, ops, drain_s=1.0):
    out = io.StringIO()
    eof = []
    server = Server(ops, io.StringIO(''.join(l + '\n' for l in lines)), out, on_eof=lambda: eof.append(True), drain_s=drain_s)
    server.serve()
    replies = [json.loads(l) for l in out.getvalue().splitlines()]
    return replies, eof


class OrderingTest(unittest.TestCase):
    """Requests run on a pool, so a slow one must not be overtaken by the next one that changes the same state."""

    def test_arm_then_disarm_run_in_the_order_they_were_sent_even_when_arm_is_slow(self):
        for _ in range(20):
            order = []

            def arm(args):
                order.append('arm-start')
                time.sleep(0.002)
                order.append('arm-end')
                return {}

            def disarm(args):
                order.append('disarm')
                return {}

            lines = [json.dumps({'id': 1, 'op': 'watchdog.arm'}), json.dumps({'id': 2, 'op': 'watchdog.disarm'})]
            run(lines, {'watchdog.arm': arm, 'watchdog.disarm': disarm})
            self.assertEqual(order, ['arm-start', 'arm-end', 'disarm'])

    def test_other_ops_still_run_side_by_side(self):
        # A blocked focus.wait must not hold up the next request.
        release = threading.Event()
        order = []

        def slow(args):
            release.wait(2)
            order.append('slow')
            return {}

        def fast(args):
            order.append('fast')
            release.set()
            return {}

        run([json.dumps({'id': 1, 'op': 'slow'}), json.dumps({'id': 2, 'op': 'fast'})], {'slow': slow, 'fast': fast})
        self.assertEqual(order, ['fast', 'slow'])


class ProtocolTest(unittest.TestCase):
    def test_unknown_op_replies_ok_false(self):
        replies, _ = run([json.dumps({'id': 1, 'op': 'nope'})], {})
        self.assertEqual(len(replies), 1)
        self.assertEqual(replies[0]['id'], 1)
        self.assertIs(replies[0]['ok'], False)
        self.assertIn('unknown op', replies[0]['error'])

    def test_a_malformed_line_replies_with_an_error_and_the_loop_keeps_going(self):
        replies, eof = run(['{not json', json.dumps({'id': 2, 'op': 'echo', 'x': 5})], {'echo': lambda a: {'x': a['x']}})
        bad = [r for r in replies if r['ok'] is False]
        good = [r for r in replies if r.get('id') == 2]
        self.assertEqual(len(bad), 1)
        self.assertIn('malformed', bad[0]['error'])
        self.assertEqual(good, [{'id': 2, 'ok': True, 'result': {'x': 5}}])
        self.assertEqual(eof, [True])

    def test_a_request_that_is_not_an_object_or_has_no_op_is_an_error(self):
        replies, _ = run(['[1]', json.dumps({'id': 3}), json.dumps({'id': 4, 'op': 7})], {})
        self.assertEqual([r['ok'] for r in replies], [False, False, False])
        self.assertEqual([r.get('id') for r in replies], [None, 3, 4])

    def test_an_op_that_raises_replies_with_its_message(self):
        def boom(_):
            raise RuntimeError('test channel not reachable')

        replies, _ = run([json.dumps({'id': 1, 'op': 'boom'})], {'boom': boom})
        self.assertEqual(replies, [{'id': 1, 'ok': False, 'error': 'test channel not reachable'}])

    def test_a_slow_op_does_not_block_the_next_request(self):
        gate = threading.Event()

        def slow(_):
            gate.wait(2)
            return {'slow': True}

        def fast(_):
            gate.set()
            return {'fast': True}

        replies, _ = run([json.dumps({'id': 1, 'op': 'slow'}), json.dumps({'id': 2, 'op': 'fast'})], {'slow': slow, 'fast': fast})
        self.assertEqual({r['id'] for r in replies}, {1, 2})
        self.assertTrue(all(r['ok'] for r in replies))

    def test_every_request_is_reported_to_the_activity_hook(self):
        seen = []
        out = io.StringIO()
        server = Server({'a': lambda _: {}}, io.StringIO(json.dumps({'id': 1, 'op': 'a'}) + '\n'), out, on_eof=lambda: None, on_request=lambda: seen.append(1))
        server.serve()
        self.assertEqual(seen, [1])

    def test_emit_writes_an_unsolicited_event_line(self):
        out = io.StringIO()
        server = Server({}, io.StringIO(''), out, on_eof=lambda: None)
        server.emit({'ev': 'channel', 'event': {'t': 'hello'}})
        self.assertEqual(json.loads(out.getvalue()), {'ev': 'channel', 'event': {'t': 'hello'}})

    def test_an_exception_that_escapes_the_loop_still_runs_the_eof_handler(self):
        class Broken:
            def __iter__(self):
                yield json.dumps({'id': 1, 'op': 'a'}) + '\n'
                raise OSError('stdin broke')

        eof = []
        server = Server({'a': lambda _: {}}, Broken(), io.StringIO(), on_eof=lambda: eof.append(True))
        with self.assertRaises(OSError):
            server.serve()
        self.assertEqual(eof, [True])

    def test_stdin_that_is_not_utf8_does_not_end_the_loop(self):
        # main() wraps stdin with errors="replace": the bad byte becomes U+FFFD and the line is just a bad request
        raw = io.BytesIO(b'{"id": 1, "op": "echo", "x": "\xff"}\n{"id": 2, "op": "echo", "x": 2}\n')
        out = io.StringIO()
        eof = []
        wrapped = io.TextIOWrapper(raw, encoding='utf-8', errors='replace')
        Server({'echo': lambda a: {'x': a['x']}}, wrapped, out, on_eof=lambda: eof.append(True)).serve()
        replies = {json.loads(l)['id']: json.loads(l) for l in out.getvalue().splitlines()}
        self.assertEqual(replies[1]['result'], {'x': '\ufffd'})
        self.assertEqual(replies[2]['result'], {'x': 2})
        self.assertEqual(eof, [True])


class MainTest(unittest.TestCase):
    """main() restores the device when stdin closes while armed (fake services in a temp folder)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        os.environ['FAKE_GUARD_DIR'] = self.dir
        self.plan = fake_guard_deps.prepare(self.dir)
        self.pins = fake_guard_deps.pins(self.dir)

    def tearDown(self):
        os.environ.pop('FAKE_GUARD_DIR', None)

    def run_main(self, lines):
        out = io.StringIO()
        exits = []
        shutdowns = []
        deps = fake_guard_deps.make()

        class Svc:
            watchdog = watchdog.Watchdog(**deps)

            @staticmethod
            def shutdown():
                shutdowns.append(True)

        ops = {
            'watchdog.arm': lambda a: Svc.watchdog.arm(a['restore'], a['graceMs']),
            'watchdog.disarm': lambda a: Svc.watchdog.disarm(),
        }
        import helper as h

        code = h.main(stdin=io.StringIO(''.join(json.dumps(l) + '\n' for l in lines)), stdout=out, build_fn=lambda emit: (ops, Svc), exit_fn=exits.append, handle_signals=False)
        return code, exits, shutdowns, [json.loads(l) for l in out.getvalue().splitlines()]

    def test_stdin_closing_while_armed_restores_the_device_then_exits(self):
        code, exits, shutdowns, replies = self.run_main([{'id': 1, 'op': 'watchdog.arm', 'restore': self.plan, 'graceMs': 60000}])
        self.assertTrue(replies[0]['ok'], replies)
        self.assertEqual((code, exits, shutdowns), (0, [0], [True]))
        self.assertFalse(os.path.exists(self.pins.flag_file))
        self.assertFalse(os.path.exists(self.pins.no_launch_file))
        self.assertFalse(os.path.exists(self.pins.lock_file))
        with open(os.path.join(self.dir, 'cleanup.json')) as f:
            self.assertEqual(json.load(f)['reason'], 'stdin-closed')

    def test_stdin_closing_after_a_disarm_leaves_the_device_to_the_runner(self):
        _, exits, _, _ = self.run_main([
            {'id': 1, 'op': 'watchdog.arm', 'restore': self.plan, 'graceMs': 60000},
            {'id': 2, 'op': 'watchdog.disarm'},
        ])
        self.assertEqual(exits, [0])
        self.assertTrue(os.path.exists(self.pins.flag_file))

    def test_a_plan_naming_another_path_is_refused_and_nothing_is_armed(self):
        _, _, _, replies = self.run_main([{'id': 1, 'op': 'watchdog.arm', 'restore': {**self.plan, 'flagFile': '/home/deck/.bashrc'}, 'graceMs': 1000}])
        self.assertFalse(replies[0]['ok'])
        self.assertIn('flagFile', replies[0]['error'])
        self.assertTrue(os.path.exists(self.pins.flag_file))


class ServicesWiringTest(unittest.TestCase):
    """The helper's own watchdog is wired to the real steps (patched here so nothing runs)."""

    def setUp(self):
        import helper as h

        self.svc = h.Services(emit=lambda e: None)

    def test_stop_processes_stops_loadkit_and_the_games(self):
        with mock.patch('procs.stop_all') as stop:
            self.svc.watchdog._stop_processes()
        stop.assert_called_once_with([procs.LOADKIT_PROCESS, procs.GAME_PROCESS])

    def test_release_goes_through_steam_url(self):
        with mock.patch('steam._send') as send, mock.patch('procs.find', return_value=[]):
            self.svc.watchdog._steam_url('steam://forceinputappid/0')
        send.assert_called_once_with('steam://forceinputappid/0')

    def test_unplug_closes_the_fake_pads_and_checks_none_are_left(self):
        with mock.patch.object(self.svc.pads, 'release_all') as release:
            self.svc.watchdog._unplug_pads()
        release.assert_called_once_with()

    def test_the_default_pins_are_the_suites_and_the_guard_is_wired_when_given(self):
        import helper as h

        guard = mock.Mock()
        svc = h.Services(emit=lambda e: None, guard=guard)
        self.assertEqual(svc.watchdog._pins, watchdog.Pins())
        self.assertIs(svc.watchdog._guard, guard)


class OpsTableTest(unittest.TestCase):
    def test_every_op_the_runner_uses_is_registered(self):
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        wanted = [
            'pad.plug', 'pad.press', 'pad.unplug', 'pad.unplugAll', 'pad.buttons', 'focus.read', 'focus.wait', 'focus.watch', 'focus.unwatch', 'focus.at', 'channel.connect',
            'steamlog.mark', 'steamlog.since', 'steamlog.waitFor', 'capture.start', 'capture.firstChange', 'capture.stop',
            'proc.find', 'proc.kill', 'proc.exited', 'steam.url', 'realpads.list', 'realpads.lastButtonAt', 'screenshot',
            'watchdog.arm', 'watchdog.disarm', 'probe.log', 'models.info', 'clock.now', 'nolaunch.set', 'nolaunch.clear',
        ]
        self.assertEqual([op for op in wanted if op not in ops], [])

    def test_focus_ops_pass_since_and_the_watch_through(self):
        from helper import build

        ops, svc = build(emit=lambda e: None, start_services=False)
        calls = []
        svc.focus.wait = lambda **kw: calls.append(('wait', kw)) or {'pid': 1, 'at': 5.0}
        svc.focus.watch = lambda: calls.append(('watch',)) or {'watching': True}
        svc.focus.unwatch = lambda: calls.append(('unwatch',)) or {'watching': False}
        svc.focus.at = lambda t: calls.append(('at', t)) or {'pid': 2, 'live': False}
        self.assertEqual(ops['focus.wait']({'pid': 7, 'timeoutMs': 100, 'since': 42.5}), {'pid': 1, 'at': 5.0})
        self.assertEqual(calls[0], ('wait', {'pid': 7, 'app': None, 'timeoutMs': 100, 'since': 42.5, 'accept': None}))
        self.assertEqual(ops['focus.watch']({}), {'watching': True})
        self.assertEqual(ops['focus.unwatch']({}), {'watching': False})
        self.assertEqual(ops['focus.at']({'at': 99}), {'pid': 2, 'live': False})
        self.assertIn(('at', 99), calls)
        with self.assertRaises(ValueError):
            ops['focus.at']({})

    def test_pad_press_passes_waitUp_through(self):
        from helper import build

        ops, svc = build(emit=lambda e: None, start_services=False)
        seen = []
        svc.pads.press = lambda tag, button, **kw: seen.append(kw) or {'at': 1.0, 'upAt': 2.0}
        self.assertEqual(ops['pad.press']({'tag': 't', 'button': 'a', 'holdMs': 5, 'waitUp': True}), {'at': 1.0, 'upAt': 2.0})
        ops['pad.press']({'tag': 't', 'button': 'a'})
        self.assertEqual([kw['waitUp'] for kw in seen], [True, False])

    def test_shutdown_stops_the_focus_watch(self):
        from helper import build

        _, svc = build(emit=lambda e: None, start_services=False)
        stopped = []
        svc.focus.unwatch = lambda: stopped.append(True)
        svc.shutdown()
        self.assertEqual(stopped, [True])

    def test_clock_now_is_the_helpers_monotonic_ms(self):
        import time
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        before = time.clock_gettime(time.CLOCK_MONOTONIC) * 1000.0
        at = ops['clock.now']({})['at']
        self.assertTrue(before <= at <= time.clock_gettime(time.CLOCK_MONOTONIC) * 1000.0)

    def test_models_info_lists_the_models_steam_wraps(self):
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        self.assertEqual(ops['models.info']({}), {'steamModels': ['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo']})


class EntryPointTest(unittest.TestCase):
    def test_runs_as_a_script_under_isolated_mode_and_exits_when_stdin_closes(self):
        import os
        import subprocess
        import sys

        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'helper.py')
        # nothing is armed, so closing stdin restores nothing; this only checks the wiring
        r = subprocess.run(
            [sys.executable, '-I', script],
            input=json.dumps({'id': 1, 'op': 'models.info'}) + '\n' + json.dumps({'id': 2, 'op': 'nope'}) + '\n{bad\n',
            capture_output=True, text=True, timeout=20,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        replies = [json.loads(l) for l in r.stdout.splitlines()]
        self.assertEqual(len(replies), 3)
        by_id = {x.get('id'): x for x in replies}
        self.assertEqual(by_id[1]['result'], {'steamModels': ['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo']})
        self.assertFalse(by_id[2]['ok'])
        self.assertFalse(by_id[None]['ok'])


if __name__ == '__main__':
    unittest.main()
