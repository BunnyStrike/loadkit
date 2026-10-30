"""Test support (no tests here): a device in a temp folder, and restore steps that only leave marker files.
The detached guard loads `make` through LOADKIT_SUITE_GUARD_DEPS=fake_guard_deps:make."""
import json
import os

from watchdog import Pins

PROBE_ID = 'loadkit-device-suite-probe'


def pins(d: str) -> Pins:
    return Pins(
        user_data=os.path.join(d, 'userdata'), lock_file=os.path.join(d, 'lock'), app_link=os.path.join(d, 'Loadkit-0.1.0.AppImage'),
        applications_dir=os.path.join(d, 'Applications'),
    )


def prepare(d: str) -> dict:
    """The files a run leaves behind, and the restore plan that undoes them."""
    p = pins(d)
    os.makedirs(os.path.dirname(p.manual_games_file), exist_ok=True)
    os.makedirs(p.applications_dir, exist_ok=True)
    original = os.path.join(p.applications_dir, 'Loadkit-0.1.57-x86_64.AppImage')
    candidate = os.path.join(p.applications_dir, 'Loadkit-0.1.58-suite-0123456789ab.AppImage')
    for f in (original, candidate, p.flag_file, p.no_launch_file, p.lock_file):
        open(f, 'w').close()
    if os.path.lexists(p.app_link):
        os.remove(p.app_link)
    os.symlink(candidate, p.app_link)
    with open(p.manual_games_file, 'w') as f:
        json.dump([{'id': 'mine'}, {'id': PROBE_ID}], f, separators=(',', ':'))
    # The record installCandidate leaves next to the link: what it pointed at before the run.
    with open(p.link_record, 'w') as f:
        f.write(original)
    return {'installedPath': candidate, 'linkTarget': original, 'flagFile': p.flag_file, 'noLaunchFile': p.no_launch_file, 'manualGamesFile': p.manual_games_file, 'probeGameId': PROBE_ID, 'lockFile': p.lock_file}


def make() -> dict:
    d = os.environ['FAKE_GUARD_DIR']

    def mark(name):
        def fn(*args):
            with open(os.path.join(d, f'marker-{name}'), 'a') as f:
                f.write('x')

        return fn

    return {
        'stop_processes': mark('stop'), 'steam_url': mark('steam'), 'unplug_pads': mark('unplug'),
        'pins': pins(d), 'cleanup_file': os.path.join(d, 'cleanup.json'), 'restore_lock_file': os.path.join(d, 'restore.lock'),
    }
