"""The device side of Loadkit's controller suite. One JSON object per line on stdin; one per line on stdout.

  request   {"id": n, "op": "<name>", ...args}
  reply     {"id": n, "ok": true, "result": ...}  or  {"id": n, "ok": false, "error": "<message>"}
  event     {"ev": "<kind>", ...}  (Loadkit's test channel passes through as {"ev": "channel", "event": ...})

Run as `python3 -I helper.py` (the runner copies this folder to /tmp/loadkit-device-suite). stdout is the
protocol and nothing else: anything a library prints goes to stderr.

Requests run concurrently (a `focus.wait` must not hold up the watchdog keepalive), each on its own thread.
If stdin closes, or no request arrives for `graceMs` while armed, the watchdog restores the device itself."""
import io
import json
import os
import signal
import sys
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from clock import mono_ms  # noqa: E402
import capture as capture_mod  # noqa: E402
import channel as channel_mod  # noqa: E402
import focus as focus_mod  # noqa: E402
import models  # noqa: E402
import nolaunch as nolaunch_mod  # noqa: E402
import pads as pads_mod  # noqa: E402
import procs  # noqa: E402
import realpads as realpads_mod  # noqa: E402
import steam as steam_mod  # noqa: E402
import steamlog as steamlog_mod  # noqa: E402
import watchdog as watchdog_mod  # noqa: E402

HELPER_DIR = '/tmp/loadkit-device-suite'
PROBE_LOG = f'{HELPER_DIR}/probe.log'


#: Ops that change the watchdog's state. They run one after another, in the order they were sent: on the shared pool a
#: slow `watchdog.arm` (the runner's keepalive) could be overtaken by the `watchdog.disarm` sent after it, leaving the
#: helper armed, so that stdin closing restored a device the runner had already handed back.
ORDERED_OPS = frozenset({'watchdog.arm', 'watchdog.disarm'})


class Server:
    """The JSON-lines loop. `ops` maps an op name to a function of the request's fields. Requests run concurrently
    (a blocked `focus.wait` must not hold up the next one), except `ordered` ones, which keep their order."""

    def __init__(self, ops, stdin, stdout, on_eof, on_request=None, drain_s: float = 0.2, ordered=ORDERED_OPS):
        self._ops = ops
        self._in = stdin
        self._out = stdout
        self._on_eof = on_eof
        self._on_request = on_request
        self._drain_s = drain_s
        self._write_lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=32, thread_name_prefix='op')
        self._ordered = ordered
        self._lane = ThreadPoolExecutor(max_workers=1, thread_name_prefix='ordered-op')
        self._pending = set()
        self._pending_lock = threading.Lock()

    def emit(self, obj: dict) -> None:
        line = json.dumps(obj, separators=(',', ':'))
        with self._write_lock:
            try:
                self._out.write(line + '\n')
                self._out.flush()
            except (OSError, ValueError):
                pass  # the runner is gone; stdin closing ends the loop

    def _reply(self, rid, ok: bool, payload) -> None:
        self.emit({'id': rid, 'ok': True, 'result': payload} if ok else {'id': rid, 'ok': False, 'error': payload})

    def _run(self, rid, op, args) -> None:
        try:
            fn = self._ops.get(op)
            if fn is None:
                self._reply(rid, False, f'unknown op: {op}')
                return
            result = fn(args)
            self._reply(rid, True, result if result is not None else {})
        except Exception as e:  # noqa: BLE001
            self._reply(rid, False, str(e) or type(e).__name__)

    def _handle(self, line: str) -> None:
        try:
            msg = json.loads(line)
        except ValueError as e:
            self._reply(None, False, f'malformed request: {e}')
            return
        if not isinstance(msg, dict):
            self._reply(None, False, 'malformed request: not an object')
            return
        if self._on_request:
            self._on_request()
        rid, op = msg.get('id'), msg.get('op')
        if not isinstance(op, str):
            self._reply(rid, False, 'malformed request: no op')
            return
        args = {k: v for k, v in msg.items() if k not in ('id', 'op')}
        future = (self._lane if op in self._ordered else self._pool).submit(self._run, rid, op, args)
        with self._pending_lock:
            self._pending.add(future)
        future.add_done_callback(lambda f: self._discard(f))

    def _discard(self, future) -> None:
        with self._pending_lock:
            self._pending.discard(future)

    def serve(self) -> None:
        """Reads requests until stdin closes. However the loop ends (EOF, a decode error, anything), `on_eof`
        runs, so an armed watchdog still restores the device."""
        try:
            for line in self._in:
                if line.strip():
                    self._handle(line)
        finally:
            try:
                # Give requests already running a moment to answer; a blocked one (a focus.wait) must not hold up the restore.
                with self._pending_lock:
                    pending = list(self._pending)
                for f in pending:
                    try:
                        f.result(timeout=self._drain_s)
                    except Exception:  # noqa: BLE001
                        pass
            finally:
                self._on_eof()


def read_probe_log(path: str = PROBE_LOG) -> dict:
    """The probe game's lines: `{at, button, instance}` each, plus `name`, `vendor` and `product` (null when the probe
    did not log them). Missing file: no lines. A line that is not JSON is skipped."""
    try:
        with open(path, encoding='utf-8', errors='replace') as f:
            text = f.read()
    except OSError:
        return {'lines': []}
    lines = []
    for raw in text.splitlines():
        try:
            entry = json.loads(raw)
        except ValueError:
            continue
        if isinstance(entry, dict) and 'at' in entry and 'button' in entry:
            lines.append({
                'at': entry['at'], 'button': entry['button'], 'instance': entry.get('instance'),
                'name': entry.get('name'), 'vendor': entry.get('vendor'), 'product': entry.get('product'),
            })
    return {'lines': lines}


class Services:
    """Everything that touches the device, built once."""

    def __init__(self, emit, pins=None, cleanup_file=None, guard=None, restore_lock_file=None, exit_fn=os._exit):
        self.pads = pads_mod.PadManager()
        self.focus = focus_mod.Focus()
        self.steamlog = steamlog_mod.SteamLog()
        self.channel = channel_mod.Channel(channel_mod.socket_path(), emit=lambda event: emit({'ev': 'channel', 'event': event}))
        self.capture = capture_mod.Capture()
        self.nolaunch = nolaunch_mod.NoLaunch()
        self.realpads = realpads_mod.create()
        extra = {k: v for k, v in (('pins', pins), ('cleanup_file', cleanup_file), ('restore_lock_file', restore_lock_file)) if v is not None}
        self.watchdog = watchdog_mod.Watchdog(
            stop_processes=lambda: procs.stop_all([procs.LOADKIT_PROCESS, procs.GAME_PROCESS]),
            steam_url=lambda url: steam_mod.steam_url(url),
            unplug_pads=lambda: self.pads.release_all(),
            on_expire=lambda: exit_fn(0),
            guard=guard,
            **extra,
        )

    def shutdown(self) -> None:
        for fn in (self.capture.stop, self.channel.close, self.realpads.stop, self.focus.unwatch):
            try:
                fn()
            except Exception:  # noqa: BLE001
                pass
        try:
            self.pads.unplug_all()
        except Exception:  # noqa: BLE001
            pass


def build_ops(emit, start_services: bool = True) -> dict:
    return build(emit, start_services)[0]


def build(emit, start_services: bool = True):
    """(ops, services). Nothing touches the device until an op runs, except the background watchers when
    `start_services` is true (the real pads' readers, the watchdog's monitor and its detached guard)."""
    svc = Services(emit, guard=watchdog_mod.GuardProcess() if start_services else None)
    if start_services:
        svc.realpads.start()
        svc.watchdog.start_monitor()
    a = lambda args, k, default=None: args.get(k, default)  # noqa: E731

    def need(args, *keys):
        missing = [k for k in keys if k not in args]
        if missing:
            raise ValueError(f'missing argument: {", ".join(missing)}')

    def pad_plug(args):
        need(args, 'model', 'tag')
        return svc.pads.plug(args['model'], args['tag'])

    def pad_press(args):
        need(args, 'tag', 'button')
        return svc.pads.press(args['tag'], args['button'], holdMs=a(args, 'holdMs'), at=a(args, 'at'), waitUp=bool(a(args, 'waitUp', False)))

    def pad_unplug(args):
        need(args, 'tag')
        return svc.pads.unplug(args['tag'])

    def pad_buttons(args):
        need(args, 'tag')
        return svc.pads.buttons(args['tag'])

    def focus_wait(args):
        need(args, 'timeoutMs')
        return svc.focus.wait(pid=a(args, 'pid'), app=a(args, 'app'), timeoutMs=args['timeoutMs'], since=a(args, 'since'),
                              accept=procs.is_ours if a(args, 'game') else None)

    def focus_at(args):
        need(args, 'at')
        return svc.focus.at(args['at'])

    def channel_connect(args):
        need(args, 'timeoutMs')
        return svc.channel.connect(args['timeoutMs'])

    def steamlog_since(args):
        need(args, 'mark')
        return svc.steamlog.since(args['mark'])

    def steamlog_wait_for(args):
        need(args, 'mark', 'pattern', 'timeoutMs')
        return svc.steamlog.wait_for(args['mark'], args['pattern'], args['timeoutMs'])

    def capture_first_change(args):
        need(args, 'afterAt', 'timeoutMs')
        return svc.capture.first_change(args['afterAt'], args['timeoutMs'], a(args, 'region'))

    def capture_start(_):
        svc.capture.start()
        return {}

    def capture_stop(_):
        svc.capture.stop()
        return {}

    def proc_find(args):
        need(args, 'pattern')
        return {'pids': procs.find(args['pattern'])}

    def proc_kill(args):
        need(args, 'pid', 'signal')
        return procs.kill(args['pid'], args['signal'])

    def proc_exited(args):
        need(args, 'pid', 'timeoutMs')
        return procs.exited(args['pid'], args['timeoutMs'])

    def steam_url(args):
        need(args, 'url')
        return steam_mod.steam_url(args['url'], find_loadkit=lambda: procs.find(procs.LOADKIT_PROCESS))

    def screenshot(args):
        need(args, 'path')
        return steam_mod.screenshot(args['path'])

    def watchdog_arm(args):
        need(args, 'restore', 'graceMs')
        return svc.watchdog.arm(args['restore'], args['graceMs'])

    ops = {
        'pad.plug': pad_plug,
        'pad.press': pad_press,
        'pad.unplug': pad_unplug,
        'pad.unplugAll': lambda _: svc.pads.release_all() or {},
        'pad.buttons': pad_buttons,
        'focus.read': lambda _: svc.focus.read(),
        'focus.wait': focus_wait,
        'focus.watch': lambda _: svc.focus.watch(),
        'focus.unwatch': lambda _: svc.focus.unwatch(),
        'focus.at': focus_at,
        'channel.connect': channel_connect,
        'steamlog.mark': lambda _: svc.steamlog.mark(),
        'steamlog.since': steamlog_since,
        'steamlog.waitFor': steamlog_wait_for,
        'capture.start': capture_start,
        'capture.firstChange': capture_first_change,
        'capture.stop': capture_stop,
        'proc.find': proc_find,
        'proc.kill': proc_kill,
        'proc.exited': proc_exited,
        'steam.url': steam_url,
        'realpads.list': lambda _: svc.realpads.list(),
        'realpads.lastButtonAt': lambda _: svc.realpads.last_button_at(),
        'screenshot': screenshot,
        'probe.log': lambda _: read_probe_log(),
        'clock.now': lambda _: {'at': mono_ms()},
        'models.info': lambda _: {'steamModels': list(models.STEAM_MODELS)},
        # No path argument: they act on the one pinned file, whatever the request says.
        'nolaunch.set': lambda _: svc.nolaunch.set() or {},
        'nolaunch.clear': lambda _: svc.nolaunch.clear() or {},
        'watchdog.arm': watchdog_arm,
        'watchdog.disarm': lambda _: svc.watchdog.disarm(),
    }
    return ops, svc


def make_signal_handler(svc, exit_fn=os._exit):
    """TERM, HUP and INT restore the device (if armed) and exit. The restore runs on a thread started here, in
    advance, that waits on a pipe; the handler only writes a byte to it. (Starting a thread inside a signal
    handler can deadlock: Thread.start takes a lock that is not reentrant, and the signal may arrive while the
    main thread holds it.) A second restore waits for one already in progress."""
    wake_r, wake_w = os.pipe()
    os.set_blocking(wake_w, False)  # the handler must never wait

    def work():
        os.read(wake_r, 1)
        try:
            svc.watchdog.restore('signal')
        except Exception as e:  # noqa: BLE001
            print(f'watchdog restore failed: {e}', file=sys.stderr)
        finally:
            svc.shutdown()
            exit_fn(0)

    threading.Thread(target=work, name='signal-restore', daemon=True).start()

    def handler(signum, frame):
        try:
            os.write(wake_w, b'x')
        except OSError:
            pass

    return handler


def install_signal_handlers(svc, exit_fn=os._exit, signums=(signal.SIGTERM, signal.SIGHUP, signal.SIGINT)) -> None:
    handler = make_signal_handler(svc, exit_fn)
    for signum in signums:
        signal.signal(signum, handler)


def main(stdin=None, stdout=None, build_fn=None, exit_fn=os._exit, handle_signals: bool = True) -> int:
    out = stdout or sys.stdout
    # stdout is the protocol: a stray print from any library must not corrupt it.
    sys.stdout = sys.stderr
    # A byte that is not UTF-8 must not end the loop (and with it the helper): it is read as U+FFFD.
    stdin = stdin or io.TextIOWrapper(sys.stdin.buffer, encoding='utf-8', errors='replace')
    holder = {}

    def emit(obj):
        holder['server'].emit(obj)

    ops, svc = (build_fn or build)(emit)
    if handle_signals:
        install_signal_handlers(svc, exit_fn)

    def on_eof():
        try:
            svc.watchdog.on_stdin_closed()
        except Exception as e:  # noqa: BLE001
            print(f'watchdog restore failed: {e}', file=sys.stderr)
        finally:
            svc.shutdown()

    server = Server(ops, stdin, out, on_eof=on_eof, on_request=svc.watchdog.touch)
    holder['server'] = server
    code = 0
    try:
        server.serve()
    except BaseException:  # noqa: BLE001  (serve has already restored the device)
        traceback.print_exc()
        code = 1
    sys.stdout.flush()
    exit_fn(code)  # worker threads may still be blocked in a wait; the restore is done
    return code


if __name__ == '__main__':
    sys.exit(main())
