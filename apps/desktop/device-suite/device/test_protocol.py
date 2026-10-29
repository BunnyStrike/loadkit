import io
import json
import threading
import time
import unittest

from helper import Server


def run(lines, ops, drain_s=1.0):
    out = io.StringIO()
    eof = []
    server = Server(ops, io.StringIO(''.join(l + '\n' for l in lines)), out, on_eof=lambda: eof.append(True), drain_s=drain_s)
    server.serve()
    replies = [json.loads(l) for l in out.getvalue().splitlines()]
    return replies, eof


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


class OpsTableTest(unittest.TestCase):
    def test_every_op_the_runner_uses_is_registered(self):
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        wanted = [
            'pad.plug', 'pad.press', 'pad.unplug', 'pad.buttons', 'focus.read', 'focus.wait', 'channel.connect',
            'steamlog.mark', 'steamlog.since', 'steamlog.waitFor', 'capture.start', 'capture.firstChange', 'capture.stop',
            'proc.find', 'proc.kill', 'proc.exited', 'steam.url', 'realpads.list', 'realpads.lastButtonAt', 'screenshot',
            'watchdog.arm', 'watchdog.disarm', 'probe.log', 'models.info',
        ]
        self.assertEqual([op for op in wanted if op not in ops], [])

    def test_models_info_lists_the_models_steam_wraps(self):
        from helper import build_ops

        ops = build_ops(emit=lambda e: None, start_services=False)
        self.assertEqual(ops['models.info']({}), {'steamModels': ['xbox360', 'xboxone', 'ds4', 'switchpro', '8bitdo']})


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
        self.assertEqual(by_id[1]['result'], {'steamModels': ['xbox360', 'xboxone', 'ds4', 'switchpro', '8bitdo']})
        self.assertFalse(by_id[2]['ok'])
        self.assertFalse(by_id[None]['ok'])


if __name__ == '__main__':
    unittest.main()
