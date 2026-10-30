"""The helper's one clock: CLOCK_MONOTONIC in milliseconds, which is also the clock Loadkit's test channel,
gamescope frames (provide-clock=false) and evdev events (EVIOCSCLOCKID) are put on, so every `at` can be compared."""
import time


def mono_ms() -> float:
    return time.clock_gettime(time.CLOCK_MONOTONIC) * 1000.0


def sleep_until(target_ms: float, now=mono_ms, sleep=time.sleep) -> None:
    """Sleeps until `now() >= target_ms`. time.sleep on Linux overshoots by well under a millisecond."""
    while True:
        remaining = target_ms - now()
        if remaining <= 0:
            return
        sleep(remaining / 1000.0)
