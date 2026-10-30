import json
import os
import socket
import tempfile
import threading
import time
import unittest

from channel import Channel, ChannelNotReachable


def hello(pid):
    return {'t': 'hello', 'at': 1.0, 'pid': pid, 'version': '0.1.0'}


class Server:
    def __init__(self, path, pid, extra=()):
        self.path = path
        self.pid = pid
        self.extra = list(extra)
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.bind(path)
        self.sock.listen(4)
        self.conns = []
        self.thread = threading.Thread(target=self._accept, daemon=True)
        self.thread.start()

    def _accept(self):
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            self.conns.append(c)
            c.sendall((json.dumps(hello(self.pid)) + '\n').encode())
            for e in self.extra:
                c.sendall((json.dumps(e) + '\n').encode())

    def send(self, event):
        for c in self.conns:
            c.sendall((json.dumps(event) + '\n').encode())

    def close(self, unlink=True):
        self.sock.close()
        for c in self.conns:
            try:
                c.close()
            except OSError:
                pass
        if unlink and os.path.exists(self.path):
            os.unlink(self.path)


class ChannelTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(dir='/tmp')
        self.path = os.path.join(self.dir, 'c.sock')
        self.events = []
        self.ch = Channel(self.path, emit=self.events.append)
        self.servers = []

    def tearDown(self):
        self.ch.close()
        for s in self.servers:
            s.close()

    def serve(self, pid, extra=()):
        s = Server(self.path, pid, extra)
        self.servers.append(s)
        return s

    def wait_events(self, n, secs=2):
        end = time.time() + secs
        while time.time() < end and len(self.events) < n:
            time.sleep(0.01)

    def test_connects_and_returns_the_hello_and_streams_the_events(self):
        s = self.serve(111, extra=[{'t': 'nav', 'at': 2.0, 'route': 'library', 'focus': None, 'ring': False}])
        r = self.ch.connect(2000)
        self.assertEqual(r['hello']['pid'], 111)
        self.wait_events(2)
        self.assertEqual([e['t'] for e in self.events], ['hello', 'nav'])
        s.send({'t': 'frame', 'at': 3.0, 'rendererAt': 1.0})
        self.wait_events(3)
        self.assertEqual(self.events[-1]['t'], 'frame')

    def test_polls_for_a_socket_that_appears_later(self):
        threading.Timer(0.3, lambda: self.serve(222)).start()
        t = time.time()
        r = self.ch.connect(3000)
        self.assertEqual(r['hello']['pid'], 222)
        self.assertGreaterEqual(time.time() - t, 0.25)

    def test_retries_past_a_stale_socket_file_and_returns_the_fresh_hello(self):
        old = self.serve(333)
        old.close(unlink=False)  # a SIGKILLed Loadkit leaves its socket file behind
        self.assertTrue(os.path.exists(self.path))

        def restart():
            os.unlink(self.path)
            self.serve(444)

        threading.Timer(0.3, restart).start()
        r = self.ch.connect(3000)
        self.assertEqual(r['hello']['pid'], 444)

    def test_times_out_with_exactly_test_channel_not_reachable(self):
        with self.assertRaises(ChannelNotReachable) as ctx:
            self.ch.connect(200)
        self.assertEqual(str(ctx.exception), 'test channel not reachable')

    def test_a_stale_file_alone_times_out_the_same_way(self):
        s = self.serve(1)
        s.close(unlink=False)
        with self.assertRaises(ChannelNotReachable):
            self.ch.connect(200)

    def test_a_server_that_never_says_hello_times_out_too(self):
        s = socket.socket(socket.AF_UNIX)
        s.bind(self.path)
        s.listen(1)
        try:
            with self.assertRaises(ChannelNotReachable):
                self.ch.connect(300)
        finally:
            s.close()

    def test_connecting_again_replaces_the_old_connection(self):
        s1 = self.serve(555)
        self.ch.connect(2000)
        s1.close()
        self.servers.remove(s1)
        self.events.clear()
        self.serve(666)
        r = self.ch.connect(2000)
        self.assertEqual(r['hello']['pid'], 666)
        self.wait_events(1)
        self.assertEqual([e['pid'] for e in self.events if e['t'] == 'hello'], [666])

    def test_events_from_a_replaced_connection_are_dropped(self):
        s = self.serve(1)
        self.ch.connect(2000)
        first_conn = s.conns[0]
        self.ch.connect(2000)  # replaces; the helper closes the first connection
        self.events.clear()
        try:
            first_conn.sendall(b'{"t":"frame","at":9,"rendererAt":1}\n')
        except OSError:
            pass
        time.sleep(0.1)
        self.assertEqual([e for e in self.events if e.get('at') == 9], [])

    def test_a_garbage_line_is_skipped(self):
        s = self.serve(1)
        self.ch.connect(2000)
        for c in s.conns:
            c.sendall(b'not json\n')
        s.send({'t': 'frame', 'at': 5.0, 'rendererAt': 1.0})
        self.wait_events(2)
        self.assertEqual([e['t'] for e in self.events], ['hello', 'frame'])


class PathTest(unittest.TestCase):
    def test_the_socket_path_is_in_the_runtime_dir(self):
        from channel import socket_path

        self.assertEqual(socket_path({'XDG_RUNTIME_DIR': '/run/user/1000'}), '/run/user/1000/loadkit-test-channel.sock')

    def test_without_a_runtime_dir_it_is_run_user_uid_like_loadkits_own_fallback(self):
        import os
        from channel import socket_path

        # src/shared/test-channel.ts testChannelRuntimeDir makes the same choice (and has the same test).
        self.assertEqual(socket_path({}), f'/run/user/{os.getuid()}/loadkit-test-channel.sock')
        self.assertEqual(socket_path({'XDG_RUNTIME_DIR': ''}), f'/run/user/{os.getuid()}/loadkit-test-channel.sock')


if __name__ == '__main__':
    unittest.main()
