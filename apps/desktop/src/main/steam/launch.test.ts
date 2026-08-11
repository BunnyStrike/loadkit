import { describe, it, expect, vi } from 'vitest';
import { steamLaunchSpec, launchExternal, NotImplementedError } from './launch';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };
const HOME = '/home/deck';

describe('steamLaunchSpec', () => {
  it('linux → flatpak Chrome kiosk with the url', () => {
    const spec = steamLaunchSpec(entry, 'linux', HOME);
    expect(spec.exe).toBe('/usr/bin/flatpak');
    expect(spec.launchOptions).toContain('com.google.Chrome');
    expect(spec.launchOptions).toContain('--kiosk');
    expect(spec.launchOptions).toContain('https://netflix.com');
  });
  it('darwin/win32 throw NotImplementedError', () => {
    expect(() => steamLaunchSpec(entry, 'darwin', HOME)).toThrow(NotImplementedError);
    expect(() => steamLaunchSpec(entry, 'win32', HOME)).toThrow(NotImplementedError);
  });

  // A flatpak/appimage entry is an INSTALLED app, not a web page. Before this branch existed
  // every entry got the Chrome-kiosk spec, so adding an installed app to Steam wrote a
  // shortcut that opened Chrome at entry.url instead of launching the app.
  //
  // sources[] is the real post-Task-7 catalog feed shape (Task 7 removed the legacy top-level
  // runnerType/installSource/sha256 triple these fixtures used to carry directly).
  it('flatpak entry → runs the flatpak app, never Chrome', () => {
    const prism = { ...entry, id: 'prism', name: 'Prism Launcher',
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' }] };
    const spec = steamLaunchSpec(prism, 'linux', HOME);
    expect(spec.exe).toBe('/usr/bin/flatpak');
    expect(spec.launchOptions).toBe('run -- org.prismlauncher.PrismLauncher');
    expect(spec.launchOptions).not.toContain('com.google.Chrome');
    expect(spec.launchOptions).not.toContain('https://netflix.com');
  });

  it('appimage entry → runs the AppImage itself, with its own directory as StartDir', () => {
    const ai = { ...entry, id: 'thing', name: 'Some Thing',
      sources: [{ platform: 'linux' as const, runnerType: 'appimage', installSource: 'https://example.com/Some.AppImage', sha256: 'ab' }] };
    const spec = steamLaunchSpec(ai, 'linux', HOME);
    expect(spec.exe).toBe('/home/deck/Applications/Some Thing.AppImage');
    expect(spec.launchOptions).toBe('');
    expect(spec.startDir).toBe('/home/deck/Applications/');
  });

  it('web entry keeps /usr/bin/ as StartDir', () => {
    expect(steamLaunchSpec(entry, 'linux', HOME).startDir).toBe('/usr/bin/');
  });

  // Fail closed. Silently falling back to the Chrome spec is what produced the original bug,
  // and a shortcut that opens a browser at a game's url is worse than a visible error.
  it('flatpak entry with no installSource throws instead of falling back to Chrome', () => {
    const broken = { ...entry,
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: '' }] };
    expect(() => steamLaunchSpec(broken, 'linux', HOME)).toThrow(/installSource/);
  });

  it('rejects a flatpak id that could be smuggled in as a CLI flag', () => {
    const hostile = { ...entry,
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: '--nogpgverify' }] };
    expect(() => steamLaunchSpec(hostile, 'linux', HOME)).toThrow(/invalid flatpak id/);
  });

  // extraArgs: lets a Minecraft tile carry `--launch <instance>` on the Steam shortcut for
  // Prism Launcher, so one tile boots straight into one world.
  it('appends extra args to a flatpak launch, for a Minecraft tile', () => {
    const entry = {
      id: 'prism-launcher', name: 'Prism Launcher', url: '', category: 'Games', art: {},
      sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' }],
    } as never;
    const spec = steamLaunchSpec(entry, 'linux', '/home/deck', ['--launch', 'vanilla', '--world', 'MyBase']);
    expect(spec.launchOptions).toBe('run -- org.prismlauncher.PrismLauncher --launch vanilla --world MyBase');
  });

  it('is unchanged when no extra args are given', () => {
    const entry = {
      id: 'discord', name: 'Discord', url: '', category: 'Apps', art: {},
      sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }],
    } as never;
    expect(steamLaunchSpec(entry, 'linux', '/home/deck').launchOptions).toBe('run -- com.discordapp.Discord');
  });

  // Fail closed: an appimage or web entry has no argv slot for extraArgs, so silently ignoring
  // them would produce a shortcut that launches without the world/instance the operator picked
  // — failing at the player's machine instead of at authoring time. Reached through the real
  // steamLaunchSpec() call, not a helper in isolation, so the guard is actually exercised.
  it('appimage entry with extra args throws instead of silently dropping them', () => {
    const ai = { ...entry, id: 'thing', name: 'Some Thing',
      sources: [{ platform: 'linux' as const, runnerType: 'appimage', installSource: 'https://example.com/Some.AppImage', sha256: 'ab' }] };
    expect(() => steamLaunchSpec(ai, 'linux', HOME, ['--launch', 'vanilla'])).toThrow(/extraArgs are only supported for flatpak/);
  });

  it('web entry with extra args throws instead of silently dropping them', () => {
    expect(() => steamLaunchSpec(entry, 'linux', HOME, ['--launch', 'vanilla'])).toThrow(/extraArgs are only supported for flatpak/);
  });
});

describe('launchExternal', () => {
  it('spawns flatpak with the kiosk args, detached', () => {
    const spawn = vi.fn();
    launchExternal(entry, 'linux', spawn);
    expect(spawn).toHaveBeenCalledOnce();
    const [exe, args, opts] = spawn.mock.calls[0];
    expect(exe).toBe('/usr/bin/flatpak');
    expect(args).toContain('--kiosk');
    expect(args).toContain('https://netflix.com');
    expect(opts).toMatchObject({ detached: true });
  });
  it('throws on darwin/win32', () => {
    expect(() => launchExternal(entry, 'darwin', vi.fn())).toThrow(NotImplementedError);
  });
  it('registers an error listener and unrefs when spawn returns a ChildProcess-like object', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    launchExternal(entry, 'linux', spawn);
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(child.unref).toHaveBeenCalledOnce();
  });
});
