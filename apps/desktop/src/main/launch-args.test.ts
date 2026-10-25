import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { attachSecondInstance, createPlayRequestRouter, parseLaunchArgs } from './launch-args';

describe('parseLaunchArgs', () => {
  it('accepts a catalog mod id and nothing else', () => {
    expect(parseLaunchArgs(['/app/Loadkit', '--no-sandbox', '--play-mod=they-hunger'])).toEqual({ playMod: 'they-hunger' });
    expect(parseLaunchArgs(['/app/Loadkit'])).toEqual({});
    for (const bad of ['--play-mod=../x', '--play-mod=', '--play-mod=They-Hunger', '--play-mod=a/b', '--play-mod= they-hunger', '--play-mod', '--play-mod=x', '--play-mod=a b', '--other=they-hunger', 'they-hunger', '--play-mod=they-hunger=2'])
      expect(parseLaunchArgs(['/app/Loadkit', bad]), bad).toEqual({});
  });

  it('uses the first valid request and skips an invalid one before it', () => {
    expect(parseLaunchArgs(['x', '--play-mod=../x', '--play-mod=poke646', '--play-mod=fake-mod'])).toEqual({ playMod: 'poke646' });
  });

  it('ignores a play request on the Steam-changes helper’s command line', () => {
    expect(parseLaunchArgs(['x', '--steam-changes=run', '/f.json', '42', '--play-mod=they-hunger'])).toEqual({});
  });
});

describe('the play-request router', () => {
  const make = () => {
    const send = vi.fn(), focus = vi.fn();
    return { send, focus, router: createPlayRequestRouter({ send, focus }) };
  };

  it('holds a startup request until the renderer is ready, then delivers it once', () => {
    const { send, router } = make();
    router.request('they-hunger');
    expect(send).not.toHaveBeenCalled();
    router.rendererReady();
    expect(send.mock.calls).toEqual([['they-hunger']]);
    router.rendererReady(); // a reload tells main again; the request is not replayed
    expect(send).toHaveBeenCalledOnce();
  });

  it('delivers at once when the renderer is already there, and focuses the window each time', () => {
    const { send, focus, router } = make();
    router.rendererReady();
    router.request('poke646');
    expect(send.mock.calls).toEqual([['poke646']]);
    expect(focus).toHaveBeenCalledOnce();
  });

  it('forgets readiness when the renderer goes (new window, reload, crash), so a request waits for it to be ready again', () => {
    const { send, router } = make();
    router.rendererReady();
    router.rendererGone();
    router.request('poke646');
    expect(send).not.toHaveBeenCalled();
    router.rendererReady();
    expect(send.mock.calls).toEqual([['poke646']]);
  });

  it('delivers a request made during a reload once, after the reloaded renderer signals ready, and not again on later reloads', () => {
    const { send, router } = make();
    router.rendererReady();
    router.rendererGone(); // did-start-loading
    router.request('they-hunger');
    router.rendererGone(); // render-process-gone while still waiting
    expect(send).not.toHaveBeenCalled();
    router.rendererReady();
    expect(send.mock.calls).toEqual([['they-hunger']]);
    router.rendererGone();
    router.rendererReady();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps several early requests in order, each delivered once', () => {
    const { send, router } = make();
    router.request('a1');
    router.request('b2');
    router.rendererReady();
    expect(send.mock.calls).toEqual([['a1'], ['b2']]);
  });
});

describe('a second Loadkit started with --play-mod', () => {
  it('sends exactly one play request to the existing window and makes no window', () => {
    const app = new EventEmitter();
    const send = vi.fn(), focus = vi.fn(), createWindow = vi.fn();
    const router = createPlayRequestRouter({ send, focus });
    router.rendererReady();
    attachSecondInstance(app, router);
    app.emit('second-instance', {}, ['/app/Loadkit', '--play-mod=fake-mod'], '/home/deck');
    expect(send.mock.calls).toEqual([['fake-mod']]);
    expect(focus).toHaveBeenCalledOnce();
    expect(createWindow).not.toHaveBeenCalled();
  });

  it('still brings the window forward for a plain second launch, and sends nothing', () => {
    const app = new EventEmitter();
    const send = vi.fn(), focus = vi.fn();
    attachSecondInstance(app, createPlayRequestRouter({ send, focus }));
    app.emit('second-instance', {}, ['/app/Loadkit'], '/');
    expect(send).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it('ignores a request with a path for an id', () => {
    const app = new EventEmitter();
    const send = vi.fn();
    const router = createPlayRequestRouter({ send, focus: vi.fn() });
    router.rendererReady();
    attachSecondInstance(app, router);
    app.emit('second-instance', {}, ['/app/Loadkit', '--play-mod=../etc'], '/');
    expect(send).not.toHaveBeenCalled();
  });
});
