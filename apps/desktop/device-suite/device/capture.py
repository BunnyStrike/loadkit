"""Frames from gamescope, to time how long a press takes to change the screen.

Pipeline and clock follow the Task 1 facts, section 4: `pipewiresrc` cannot find the gamescope node by name, so
it is created with autoconnect=false and linked with `pw-link`. With provide-clock=false the pipeline clock is
CLOCK_MONOTONIC, so `pts + base_time` is already a monotonic time. The frame is scaled to 160x90 GRAY8 and
compared in pure Python. The stream is damage-driven: a static screen sends no frames, so a frame that arrives
after a press is itself evidence of change, and the baseline is the last frame seen before the press."""
import os
import subprocess
import threading
import time
from collections import deque

from clock import mono_ms

WIDTH, HEIGHT = 160, 90
FRAME_BYTES = WIDTH * HEIGHT
# A pixel counts as changed when its gray value differs by more than this (the facts' definition, fixed in advance).
PIXEL_DELTA = 12
# Facts, section 4: the first frame of Steam's highlight animation changes about 8 px of 14,400, the next about
# 49. Five pixels catches the first frame; on a static screen nothing else changes, so there is no noise floor
# to clear. (Both numbers describe that one curve; they are not independent detection limits.)
MIN_PIXELS = 5
# A frame is delivered to the callback about 1-2 ms (max 2.2) after its timestamp: allow for it at the end of a window.
DELIVERY_GRACE_MS = 30.0
HISTORY_FRAMES = 1200  # 20 s at 60 fps, 14.4 KB each
KEEP_FILES = 100

PIPELINE = (
    'pipewiresrc autoconnect=false client-name=lkdevicesuite do-timestamp=true provide-clock=false ! '
    'video/x-raw,format=BGRx ! videoconvertscale ! video/x-raw,format=GRAY8,width=160,height=90 ! '
    'appsink name=sink emit-signals=true max-buffers=8 drop=false sync=false'
)
LINK = ('gamescope:capture_1', 'lkdevicesuite:input_1')


class CaptureError(Exception):
    pass


def _region_bounds(region):
    """(x0, y0, x1, y1) in pixels from fractions (x, y, w, h) of the frame; None for the whole frame."""
    if region is None:
        return 0, 0, WIDTH, HEIGHT
    if isinstance(region, dict):
        x, y, w, h = (float(region[k]) for k in ('x', 'y', 'w', 'h'))
    else:
        x, y, w, h = (float(v) for v in region)
    x0, y0 = max(0, int(x * WIDTH)), max(0, int(y * HEIGHT))
    x1, y1 = min(WIDTH, max(x0 + 1, int(round((x + w) * WIDTH)))), min(HEIGHT, max(y0 + 1, int(round((y + h) * HEIGHT))))
    return x0, y0, x1, y1


def count_changed(a: bytes, b: bytes, region=None, delta: int = PIXEL_DELTA, stop_at=None) -> int:
    """How many pixels differ by more than `delta` (within `region`). Stops early at `stop_at`."""
    if a == b:
        return 0
    x0, y0, x1, y1 = _region_bounds(region)
    n = 0
    for y in range(y0, y1):
        row = y * WIDTH
        for p, q in zip(a[row + x0:row + x1], b[row + x0:row + x1]):
            if p - q > delta or q - p > delta:
                n += 1
        if stop_at is not None and n >= stop_at:
            return n
    return n


def write_pgm(path: str, frame: bytes) -> None:
    with open(path, 'wb') as f:
        f.write(f'P5\n{WIDTH} {HEIGHT}\n255\n'.encode())
        f.write(frame)


class Capture:
    """`source` has start(on_frame), stop() and an `offset_ms` attribute (its clock minus CLOCK_MONOTONIC,
    measured by the source); on_frame(source_ms, gray_bytes) is called per frame."""

    def __init__(self, source=None, clock=mono_ms, frames_dir='/tmp/loadkit-device-suite/frames', wait_slice_s=0.005, history=HISTORY_FRAMES):
        self._source = source
        self._clock = clock
        self._dir = frames_dir
        self._slice = wait_slice_s
        self.history = history
        self._cond = threading.Condition()
        self._frames: deque = deque()  # (mono_ms, bytes), oldest first
        self._anchor = None  # the newest frame dropped from the history: a baseline for a press older than it
        self._running = False

    def start(self) -> None:
        with self._cond:
            if self._running:
                return
            if self._source is None:
                self._source = GstSource()
            self._frames.clear()
            self._anchor = None
            self._running = True
        try:
            self._source.start(self._on_frame)
        except BaseException:
            with self._cond:
                self._running = False
            raise

    def stop(self) -> None:
        with self._cond:
            was = self._running
            self._running = False
            self._cond.notify_all()
        if was and self._source is not None:
            self._source.stop()

    def _on_frame(self, source_ms: float, data: bytes) -> None:
        if len(data) != FRAME_BYTES:
            return
        # mono = the source's clock minus its measured offset to CLOCK_MONOTONIC (about 0.001 ms with provide-clock=false).
        mono = source_ms - getattr(self._source, 'offset_ms', 0.0)
        with self._cond:
            self._frames.append((mono, bytes(data)))
            while len(self._frames) > self.history:
                self._anchor = self._frames.popleft()
            self._cond.notify_all()

    def _look(self, after_at, end, region):
        """('found', ts, frame) / ('none',) / ('wait',) from what is buffered. Caller holds the lock."""
        baseline = None
        window = []
        for ts, frame in self._frames:
            if ts <= after_at:
                baseline = frame
            elif ts <= end:
                window.append((ts, frame))
        if baseline is None and self._anchor is not None and self._anchor[0] <= after_at:
            baseline = self._anchor[1]
        for ts, frame in window:
            if baseline is None:
                # No frame before the press: the stream only sends a frame when something changed.
                return 'found', ts, frame
            if count_changed(baseline, frame, region, stop_at=MIN_PIXELS) >= MIN_PIXELS:
                return 'found', ts, frame
        return 'wait',

    def first_change(self, afterAt: float, timeoutMs: float, region=None) -> dict:
        """The first frame in (afterAt, afterAt + timeoutMs] that differs from the last frame at or before
        `afterAt`. A change after the window belongs to a later press and is never returned."""
        if not self._running:
            raise CaptureError('capture is not started')
        end = afterAt + timeoutMs
        with self._cond:
            while True:
                seen = self._look(afterAt, end, region)
                if seen[0] == 'found':
                    path = self._save(seen[1], seen[2])
                    return {'at': seen[1], 'framePath': path}
                if self._clock() > end + DELIVERY_GRACE_MS or not self._running:
                    return {'at': None}
                self._cond.wait(self._slice)

    def _save(self, ts: float, frame: bytes) -> str:
        os.makedirs(self._dir, exist_ok=True)
        path = os.path.join(self._dir, f'frame-{int(ts)}.pgm')
        write_pgm(path, frame)
        try:
            old = sorted(os.listdir(self._dir))
            for name in old[:-KEEP_FILES]:
                os.remove(os.path.join(self._dir, name))
        except OSError:
            pass
        return path


class GstSource:
    """The real source: PipeWire through GStreamer (gi), linked to gamescope with pw-link. Needs the device."""

    def __init__(self):
        self.offset_ms = 0.0
        self._pipe = None
        self._on_frame = None
        self._measured = False

    def start(self, on_frame) -> None:
        import gi

        gi.require_version('Gst', '1.0')
        from gi.repository import Gst

        Gst.init(None)
        self._Gst = Gst
        self._on_frame = on_frame
        self._measured = False
        self._pipe = Gst.parse_launch(PIPELINE)
        sink = self._pipe.get_by_name('sink')
        sink.connect('new-sample', self._on_sample)
        # set_state(PLAYING) blocks until the stream is linked, so it runs in a thread while we link.
        threading.Thread(target=lambda: self._pipe.set_state(Gst.State.PLAYING), daemon=True).start()
        time.sleep(0.8)
        last = None
        for _ in range(15):
            r = subprocess.run(['pw-link', *LINK], capture_output=True, text=True)
            if r.returncode == 0:
                return
            last = r.stderr.strip()
            time.sleep(0.2)
        self.stop()
        raise CaptureError(f'pw-link {LINK[0]} {LINK[1]} failed: {last}')

    def _on_sample(self, sink):
        Gst = self._Gst
        sample = sink.emit('pull-sample')
        if sample is None:
            return Gst.FlowReturn.OK
        buf = sample.get_buffer()
        now_ns = time.clock_gettime_ns(time.CLOCK_MONOTONIC)
        if not self._measured:
            # Clock offset, measured once: the pipeline clock minus CLOCK_MONOTONIC (0.001 ms with provide-clock=false).
            clock = self._pipe.get_clock()
            if clock is not None:
                self.offset_ms = (clock.get_time() - now_ns) / 1e6
                self._measured = True
        ok, info = buf.map(Gst.MapFlags.READ)
        if not ok:
            return Gst.FlowReturn.OK
        try:
            data = bytes(info.data)
        finally:
            buf.unmap(info)
        if buf.pts == Gst.CLOCK_TIME_NONE:
            ms = now_ns / 1e6 + self.offset_ms
        else:
            ms = (buf.pts + self._pipe.get_base_time()) / 1e6
        self._on_frame(ms, data)
        return Gst.FlowReturn.OK

    def stop(self) -> None:
        pipe, self._pipe = self._pipe, None
        if pipe is not None:
            pipe.set_state(self._Gst.State.NULL)
