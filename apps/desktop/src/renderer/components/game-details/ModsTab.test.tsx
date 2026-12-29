import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getCurrentFocusKey, init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { getDefaultStore } from 'jotai';
import { STEAM_CHANGE_COPY, type ModView } from '@shared/mods';
import { platformAtom } from '../../input/inputMode';
import { nodelessFocusableKeys } from '../../input/navTrace';
import { useMods } from '../../lib/useMods';
import { markHomeGamesStale } from '../../lib/useHomeGames';
import { installLoadkit } from '../../test-utils/loadkit';
import { focusKeysOnScreen, placeFocusables, press, settle, unreachableKeys } from '../../test-utils/dpad';
import { removeFromLibraryQuestion } from '../mods/LibraryButton';
import { ModsTab } from './ModsTab';

vi.mock('../../lib/useHomeGames', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/useHomeGames')>()), markHomeGamesStale: vi.fn() }));
init({ debug: false, visualDebug: false });

const INSTALL = 'a'.repeat(64);
const about = (summary: string, authors = ['Team RTSL'], year = 2006, sizeBytes = 47_437_198) => ({ authors, year, summary, sourceUrl: 'https://rtsl.example/', sizeBytes, artwork: { cover: 'loadkit-art:///cache/tiles/c.img' } });
const view = (modId: string, title: string, over: Partial<ModView> = {}): ModView => ({
  installationId: INSTALL, modId, title, status: 'absent', canImport: true, canDownload: true, canLaunch: false, canRemove: false, canRecover: false,
  inSteam: false, catalogState: 'listed', about: about(`${title} is a mod.`), ...over,
});
const INSTALLED = (over: Partial<ModView> = {}) => view('they-hunger', 'They Hunger', {
  status: 'installed', canLaunch: true, canRemove: true, tested: { tested: true }, about: about('A Half-Life horror trilogy.'), ...over,
});
const AVAILABLE = (over: Partial<ModView> = {}) => view('poke646', 'Poke646', { about: about('A short action mod.', ['Team Poke'], 2007, 62_000_000), ...over });

const HALF_LIFE_ART = { 'cover-2:3': { url: 'loadkit-art:///steam/librarycache/70/library_600x900.jpg' } };
let views: ModView[];
let library: string[];
let api: Record<string, Mock>;
const preview = (over = {}) => ({ token: 'tok', add: 3, replace: 0, remove: 0, requiredBytes: 1, paths: ['Hunger/a'], conflicts: [], ...over });

function Harness({ onOpenMod = () => {} }: { onOpenMod?: (id: string) => void }) {
  const m = useMods();
  return <ModsTab mods={m.views} libraryMods={m.libraryMods} baseArt={HALF_LIFE_ART} onOpenMod={onOpenMod} refresh={m.refresh} onLibraryChanged={m.refresh} />;
}
const row = (title: string) => screen.getByRole('article', { name: title });
const mount = async (onOpenMod?: (id: string) => void) => {
  render(<Harness onOpenMod={onOpenMod} />);
  await screen.findAllByRole('article');
  // A row can be on screen a moment before its controls register with spatial navigation (passive effects).
  await settle();
};
const LINUX = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } } as const;

beforeEach(() => {
  getDefaultStore().set(platformAtom, LINUX);
  views = [INSTALLED(), AVAILABLE()];
  library = ['they-hunger'];
  api = {
    list: vi.fn(async () => views), libraryMods: vi.fn(async () => library),
    addToLibrary: vi.fn(async (id: string) => { library = [id, ...library]; }),
    removeFromLibrary: vi.fn(async (id: string) => { library = library.filter((m) => m !== id); }),
    prepare: vi.fn(async () => preview()), commit: vi.fn(async () => ({ ok: true, state: 'installed' })), cancel: vi.fn(async () => undefined),
    launch: vi.fn(async () => ({ ok: true })), openSource: vi.fn(async () => undefined), cancelDownload: vi.fn(async () => undefined),
    addToSteam: vi.fn(async () => ({ ok: true, restarting: false })), removeFromSteam: vi.fn(async () => ({ ok: true, restarting: false })),
    configureSteam: vi.fn(async () => ({ ok: true })), recover: vi.fn(async () => ({ ok: true })), chooseSteamRoot: vi.fn(async () => false),
  };
  installLoadkit({ mods: api });
});
// Hand-offs of the controller finish a moment after the last thing a test waits for; let them land inside act, so nothing updates after the test ends.
afterEach(settle);

describe('the Mods tab rows', () => {
  it('shows cover, title, authors and year, summary, chips and size for each mod', async () => {
    await mount();
    const installed = within(row('They Hunger'));
    expect(installed.getByRole('button', { name: 'They Hunger' })).toBeInTheDocument();
    expect(installed.getByText('Team RTSL · 2006')).toBeInTheDocument();
    expect(installed.getByText('A Half-Life horror trilogy.')).toBeInTheDocument();
    expect(installed.getByText('Installed')).toBeInTheDocument();
    expect(installed.getByText('In your library')).toBeInTheDocument();
    expect(installed.getByText('45 MB')).toBeInTheDocument();
    expect(installed.getByText('Tested on your setup.')).toBeInTheDocument();
    expect(row('They Hunger').querySelector('img')).toHaveAttribute('src', 'loadkit-art:///cache/tiles/c.img');
    const available = within(row('Poke646'));
    expect(available.getByText('Available')).toBeInTheDocument();
    expect(available.queryByText('In your library')).toBeNull();
    expect(available.queryByText('Installed')).toBeNull();
    expect(available.getByText('Team Poke · 2007')).toBeInTheDocument();
    expect(available.getByText('59 MB')).toBeInTheDocument();
  });

  it('draws a mod with no verified artwork of its own with Half-Life’s art, and its own art when it has it, the same as its tile and page', async () => {
    views = [INSTALLED(), AVAILABLE({ about: { ...about('A short action mod.'), artwork: {} } })];
    await mount();
    expect(row('Poke646').querySelector('img')).toHaveAttribute('src', HALF_LIFE_ART['cover-2:3'].url);
    expect(row('They Hunger').querySelector('img')).toHaveAttribute('src', 'loadkit-art:///cache/tiles/c.img');
    expect(document.body.innerHTML).not.toMatch(/src="https?:/); // nothing in the tab is loaded from a publisher
  });

  it('says the details are not available, not that the mod left the catalog, when the catalog could not be read', async () => {
    views = [INSTALLED({ catalogState: 'unavailable', canDownload: false, canImport: false, about: undefined, reason: "Mod details aren't available right now. You can still play or remove it." })];
    await mount();
    expect(within(row('They Hunger')).getAllByText(/Mod details aren't available right now\./).length).toBeGreaterThan(0);
    expect(within(row('They Hunger')).queryByText(/No longer in the catalog/)).toBeNull();
  });

  it('says plainly when a mod was not tested on this setup', async () => {
    views = [INSTALLED({ tested: { tested: false, differs: ['Half-Life version', 'Proton version'] } })];
    await mount();
    expect(within(row('They Hunger')).getByText('Not tested on your setup yet: Half-Life version, Proton version differ from what we tested. It may still work.')).toBeInTheDocument();
  });

  it('an installed row offers Play, In library ✓ and •••; an available row offers Install and Add to library', async () => {
    await mount();
    const installed = within(row('They Hunger'));
    for (const name of ['Play', 'In library ✓', 'More actions']) expect(installed.getByRole('button', { name })).toBeInTheDocument();
    expect(installed.queryByRole('button', { name: 'Install' })).toBeNull();
    const available = within(row('Poke646'));
    for (const name of ['Install', 'Add to library']) expect(available.getByRole('button', { name })).toBeInTheDocument();
    expect(available.queryByRole('button', { name: 'Play' })).toBeNull();
    expect(available.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('Play starts the mod through the Play button’s handler', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(api.launch).toHaveBeenCalledWith(INSTALL, 'they-hunger'));
  });

  it('the title opens the mod’s page', async () => {
    const onOpenMod = vi.fn();
    await mount(onOpenMod);
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Poke646' }));
    expect(onOpenMod).toHaveBeenCalledWith('poke646');
  });

  it('shows the reason a mod cannot be installed, with no Install', async () => {
    views = [AVAILABLE({ status: 'unsupported', canDownload: false, canImport: false, reason: 'This release uses Windows game libraries.' })];
    await mount();
    expect(within(row('Poke646')).getByText('This release uses Windows game libraries.')).toBeInTheDocument();
    expect(within(row('Poke646')).queryByRole('button', { name: 'Install' })).toBeNull();
  });

  it('keeps a mod that left the catalog listed, says so, and offers no Install', async () => {
    views = [INSTALLED({ catalogState: 'withdrawn', canDownload: false, canImport: false, about: undefined, reason: 'No longer in the catalog. You can still play or remove it.' })];
    await mount();
    expect(within(row('They Hunger')).getAllByText(/No longer in the catalog/).length).toBeGreaterThan(0);
    expect(within(row('They Hunger')).getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });
});

describe('the segment', () => {
  const segment = (name: string) => within(screen.getByRole('group', { name: 'Show mods' })).getByRole('button', { name });
  const titles = () => screen.queryAllByRole('article').map((a) => a.getAttribute('aria-label'));

  it('filters All, Installed, In my library and Available', async () => {
    views = [INSTALLED(), AVAILABLE(), view('poke-lib', 'Library Only', { about: about('In the library only.') })];
    library = ['they-hunger', 'poke-lib'];
    await mount();
    expect(titles()).toEqual(['They Hunger', 'Poke646', 'Library Only']);
    fireEvent.click(segment('Installed'));
    expect(titles()).toEqual(['They Hunger']);
    fireEvent.click(segment('In my library'));
    expect(titles()).toEqual(['They Hunger', 'Library Only']);
    fireEvent.click(segment('Available'));
    expect(titles()).toEqual(['Poke646', 'Library Only']);
    fireEvent.click(segment('All'));
    expect(titles()).toHaveLength(3);
    expect(nodelessFocusableKeys()).toEqual([]);
    await settle();
  });

  it('says so in one plain line when a choice has no mods, and keeps the controller on the segment', async () => {
    views = [INSTALLED()];
    await mount();
    fireEvent.click(segment('Available'));
    expect(screen.getByText('No mods here yet.')).toBeInTheDocument();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::show::available'));
  });
});

describe('the library button', () => {
  it('adds a mod to the library in one press and shows In library ✓ with the controller still on it', async () => {
    await mount();
    const button = within(row('Poke646')).getByRole('button', { name: 'Add to library' });
    await act(async () => { setFocus('mods-tab::poke646::library'); });
    fireEvent.click(button);
    await waitFor(() => expect(api.addToLibrary).toHaveBeenCalledWith('poke646'));
    await waitFor(() => expect(within(row('Poke646')).getByRole('button', { name: 'In library ✓' })).toBeInTheDocument());
    expect(within(row('Poke646')).getByText('In your library')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::poke646::library'));
  });

  it('asks before removing an installed mod from the library: keep it installed, uninstall it here too, or Cancel (focused first)', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' }));
    expect(screen.getByText('Remove They Hunger from your library? You can keep it installed on this device, or uninstall it here too.')).toBeInTheDocument();
    expect(removeFromLibraryQuestion('They Hunger', true, true)).toBe('Remove They Hunger from your library? You can keep it installed on this device, or uninstall it here too.');
    expect(removeFromLibraryQuestion('They Hunger', true)).toBe('Remove They Hunger from your library? It stays installed on this device.');
    const question = within(screen.getByRole('group', { name: 'Remove from your library' }));
    expect(question.getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove from library', 'Remove and uninstall here', 'Cancel']);
    for (const button of question.getAllByRole('button')) expect(button.getAttribute('data-focusable'), button.textContent ?? '').toBe('true');
    await waitFor(() => expect(unreachableKeys()).toEqual([]));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::library::cancel'));
    expect(api.removeFromLibrary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/from your library\?/)).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::library'));
    expect(api.removeFromLibrary).not.toHaveBeenCalled();
  });

  it('removes it after the question; the mod stays installed and goes back to Add to library', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from library' }));
    await waitFor(() => expect(api.removeFromLibrary).toHaveBeenCalledWith('they-hunger'));
    await waitFor(() => expect(within(row('They Hunger')).getByRole('button', { name: 'Add to library' })).toBeInTheDocument());
    expect(within(row('They Hunger')).getByText('Installed')).toBeInTheDocument();
    expect(within(row('They Hunger')).queryByText('In your library')).toBeNull();
    expect(within(row('They Hunger')).getByRole('button', { name: 'Play' })).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::library'));
  });

  it('Remove and uninstall here: out of the library, then the usual removal question (saves kept), and nothing is removed before Confirm', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove and uninstall here' }));
    await waitFor(() => expect(api.removeFromLibrary).toHaveBeenCalledWith('they-hunger'));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'remove', undefined));
    expect(api.removeFromLibrary.mock.invocationCallOrder[0]).toBeLessThan(api.prepare.mock.invocationCallOrder[0]);
    const card = within(row('They Hunger'));
    expect(await card.findByRole('button', { name: 'Confirm removal' })).toBeInTheDocument();
    expect(card.getByText('Your saves and files outside this mod stay in place. Changed mod files will stop this operation.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Remove from your library' })).toBeNull();
    // The question went away under the controller: it lands on the removal question's Confirm, not on nothing.
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::confirm'));
    expect(api.commit).not.toHaveBeenCalled();
    fireEvent.click(card.getByRole('button', { name: 'Confirm removal' }));
    await waitFor(() => expect(api.commit).toHaveBeenCalledWith('tok', false));
  });

  it('Remove and uninstall here says Steam restarts, and starts on Cancel, when the removal needs that', async () => {
    api.prepare.mockResolvedValueOnce(preview({ restartsSteam: true, removesSteamTile: true }));
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove and uninstall here' }));
    const card = within(row('They Hunger'));
    expect(await card.findByText(STEAM_CHANGE_COPY.confirm)).toBeInTheDocument();
    expect(card.getByText('Its Steam tile will be removed too.')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::cancel'));
    expect(api.commit).not.toHaveBeenCalled();
  });

  it('when the removal cannot be prepared, says why and hands the controller back to the library button', async () => {
    api.prepare.mockRejectedValueOnce(new Error('Owned file changed: Hunger/a'));
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove and uninstall here' }));
    expect(await within(row('They Hunger')).findByText('Owned file changed: Hunger/a')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::library'));
  });

  it('words the question without the install sentence for a mod that is not installed, with just Remove and Cancel', async () => {
    views = [AVAILABLE()];
    library = ['poke646'];
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'In library ✓' }));
    expect(screen.getByText('Remove Poke646 from your library?')).toBeInTheDocument();
    const question = within(screen.getByRole('group', { name: 'Remove from your library' }));
    expect(question.getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove from library', 'Cancel']);
  });

  it('says so in plain words, and logs the real reason, when the change could not be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.addToLibrary.mockRejectedValueOnce(new Error('offline'));
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Add to library' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't change your library. Try again.");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not change the mod library for poke646: offline'));
    warn.mockRestore();
    expect(within(row('Poke646')).getByRole('button', { name: 'Add to library' })).toBeInTheDocument();
  });
});

describe('Home hears about changes', () => {
  it('is told when the library changes and when a mod is installed, so its Mods shelf is rescanned', async () => {
    vi.mocked(markHomeGamesStale).mockClear();
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Add to library' }));
    await waitFor(() => expect(markHomeGamesStale).toHaveBeenCalledTimes(1));
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Install' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm installation' }));
    await waitFor(() => expect(api.commit).toHaveBeenCalled());
    await waitFor(() => expect(markHomeGamesStale).toHaveBeenCalledTimes(2));
  });
});

describe('the ••• menu', () => {
  const open = (title: string) => fireEvent.click(within(row(title)).getByRole('button', { name: 'More actions' }));
  const items = (title: string) => within(within(row(title)).getByRole('group', { name: 'More actions' })).getAllByRole('button').map((b) => b.textContent);

  it('offers Add to Steam, Remove (keeps saves) and Source page for an installed mod, and Update or Repair only when they apply', async () => {
    await mount();
    open('They Hunger');
    expect(items('They Hunger')).toEqual(['Add to Steam', 'Repair', 'Remove (keeps saves)', 'Source page']);
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::menu::item::tile'));
  });

  it('offers Update, not Repair, when a newer release is out', async () => {
    views = [INSTALLED({ canLaunch: false, tested: undefined, reason: 'A newer version of They Hunger is available. Update it before playing.' })];
    await mount();
    open('They Hunger');
    expect(items('They Hunger')).toEqual(['Add to Steam', 'Update', 'Remove (keeps saves)', 'Source page']);
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'update', 'download'));
  });

  it('says Remove from Steam when the mod already has its tile, and not Add to Steam off SteamOS', async () => {
    views = [INSTALLED({ inSteam: true })];
    await mount();
    open('They Hunger');
    expect(items('They Hunger')[0]).toBe('Remove from Steam');
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Remove from Steam' }));
    await waitFor(() => expect(api.removeFromSteam).toHaveBeenCalledWith('they-hunger', { allowRestart: false }));
  });

  it('adds the Steam tile, asking first (Cancel focused) when Steam has to restart', async () => {
    api.addToSteam.mockResolvedValueOnce({ needsRestart: true });
    await mount();
    open('They Hunger');
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Add to Steam' }));
    expect(await screen.findByText(STEAM_CHANGE_COPY.confirm)).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::tile-cancel'));
    expect(api.addToSteam).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(api.addToSteam).toHaveBeenLastCalledWith('they-hunger', { allowRestart: true }));
  });

  it('Source page opens the author’s page', async () => {
    await mount();
    open('They Hunger');
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Source page' }));
    await waitFor(() => expect(api.openSource).toHaveBeenCalledWith('they-hunger'));
  });

  it('closes after a choice and hands the controller back to •••', async () => {
    await mount();
    open('They Hunger');
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Source page' }));
    expect(within(row('They Hunger')).queryByRole('group', { name: 'More actions' })).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::menu'));
  });
});

describe('installing and removing from a row', () => {
  it('Install shows what will change, Cancel first of the choices is Confirm, and after it the row’s Play has the controller', async () => {
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'poke646', 'install', 'download'));
    expect(await screen.findByText('3 files added, 0 replaced, 0 removed.')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::poke646::confirm'));
    expect(api.commit).not.toHaveBeenCalled();
    views = [INSTALLED(), AVAILABLE({ status: 'installed', canLaunch: true, canRemove: true, tested: { tested: true } })];
    fireEvent.click(screen.getByRole('button', { name: 'Confirm installation' }));
    await waitFor(() => expect(api.commit).toHaveBeenCalledWith('tok', false));
    await waitFor(() => expect(within(row('Poke646')).getByRole('button', { name: 'Play' })).toBeInTheDocument());
    expect(within(row('Poke646')).queryByRole('button', { name: 'Install' })).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::poke646::play'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('cancelling the preview installs nothing and puts the controller on Install again', async () => {
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Install' }));
    await screen.findByRole('button', { name: 'Cancel' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith('tok'));
    expect(api.commit).not.toHaveBeenCalled();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::poke646::download'));
  });

  it('Remove (keeps saves) previews the removal, and afterwards the row offers Install and the controller is on it', async () => {
    api.prepare.mockResolvedValue(preview({ remove: 1, add: 0 }));
    api.commit.mockResolvedValue({ ok: true, state: 'removed' });
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'More actions' }));
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Remove (keeps saves)' }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'remove', undefined));
    expect(await screen.findByRole('button', { name: 'Confirm removal' })).toBeInTheDocument();
    views = [AVAILABLE(), view('they-hunger', 'They Hunger', { about: about('A Half-Life horror trilogy.') })];
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
    await waitFor(() => expect(within(row('They Hunger')).getByRole('button', { name: 'Install' })).toBeInTheDocument());
    expect(within(row('They Hunger')).getByRole('button', { name: 'In library ✓' })).toBeInTheDocument(); // removing from the device keeps it in the library
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::download'));
    expect(api.removeFromLibrary).not.toHaveBeenCalled();
  });

  it('a repair asks to Confirm repair, not Confirm installation', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'More actions' }));
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Repair' }));
    expect(await screen.findByRole('button', { name: 'Confirm repair' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm installation' })).toBeNull();
  });

  it('hands the controller to the segment when the removed row leaves the shown list', async () => {
    api.prepare.mockResolvedValue(preview({ remove: 1 }));
    api.commit.mockResolvedValue({ ok: true, state: 'removed' });
    await mount();
    fireEvent.click(within(screen.getByRole('group', { name: 'Show mods' })).getByRole('button', { name: 'Installed' }));
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'More actions' }));
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Remove (keeps saves)' }));
    await screen.findByRole('button', { name: 'Confirm removal' });
    views = [view('they-hunger', 'They Hunger'), AVAILABLE()];
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
    await waitFor(() => expect(screen.getByText('No mods here yet.')).toBeInTheDocument());
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::show::installed'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('shows the refusal in the row when the download was not the pinned file, and the controller returns to Install', async () => {
    api.prepare.mockResolvedValue({ ok: false, state: 'conflict', reason: "The download changed or isn't available. Loadkit didn't install anything." });
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Install' }));
    expect(await within(row('Poke646')).findByRole('alert')).toHaveTextContent("The download changed or isn't available.");
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::poke646::download'));
  });

  it('one row installing never disables another row’s buttons', async () => {
    let finish: (v: unknown) => void = () => {};
    api.prepare.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await mount();
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Install' }));
    expect(await within(row('Poke646')).findByText(/Downloading Poke646 \(59 MB\) and checking it…/)).toBeInTheDocument();
    expect(within(row('Poke646')).getByRole('button', { name: 'Install' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(row('They Hunger')).getByRole('button', { name: 'Play' })).not.toHaveAttribute('aria-disabled', 'true');
    await act(async () => finish(null));
  });
});

describe('Steam setup in a row', () => {
  it('shows the steps Half-Life still needs, and sets Steam up when asked', async () => {
    views = [INSTALLED({ canLaunch: false, tested: undefined, setup: { steps: [{ id: 'proton', done: false, label: 'Choose Proton 11.0' }], canConfigure: true, steamRunning: false } })];
    await mount();
    expect(within(row('They Hunger')).getByText('Choose Proton 11.0')).toBeInTheDocument();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'Set up Steam for me' }));
    await waitFor(() => expect(api.configureSteam).toHaveBeenCalledWith(INSTALL, 'they-hunger', false));
  });
});

describe('off SteamOS', () => {
  it('lists the mods with “Not available on this device yet.” and no Install, Play or menu; Add to library still works', async () => {
    getDefaultStore().set(platformAtom, { ...LINUX, os: 'macos', nodePlatform: 'darwin' });
    views = [AVAILABLE({ status: 'unsupported', canDownload: false, canImport: false }), INSTALLED()];
    await mount();
    for (const title of ['Poke646', 'They Hunger']) {
      expect(within(row(title)).getByText('Not available on this device yet.')).toBeInTheDocument();
      for (const name of ['Install', 'Play', 'More actions']) expect(within(row(title)).queryByRole('button', { name })).toBeNull();
    }
    fireEvent.click(within(row('Poke646')).getByRole('button', { name: 'Add to library' }));
    await waitFor(() => expect(api.addToLibrary).toHaveBeenCalledWith('poke646'));
    await settle();
  });
});

describe('the D-pad', () => {
  let unplace: () => void;
  beforeEach(() => {
    // The segment in a row on top; each row below it: title, then Play / library / ••• (or Install / library) side by side.
    unplace = placeFocusables({
      'mods-tab::show::all': [0, 0], 'mods-tab::show::installed': [200, 0], 'mods-tab::show::library': [400, 0], 'mods-tab::show::available': [600, 0],
      'mods-tab::they-hunger::open': [0, 100], 'mods-tab::they-hunger::play': [0, 200], 'mods-tab::they-hunger::library': [200, 200], 'mods-tab::they-hunger::menu': [400, 200],
      'mods-tab::poke646::open': [0, 400], 'mods-tab::poke646::download': [0, 500], 'mods-tab::poke646::library': [200, 500],
    });
  });
  afterEach(() => unplace());

  it('walks from the segment down through every row and across every control in it', async () => {
    await mount();
    await act(async () => { setFocus('mods-tab::show::all'); });
    await press('right', 'mods-tab::show::installed');
    await press('left', 'mods-tab::show::all');
    await press('down', 'mods-tab::they-hunger::open');
    await press('down', 'mods-tab::they-hunger::play');
    await press('right', 'mods-tab::they-hunger::library');
    await press('right', 'mods-tab::they-hunger::menu');
    await press('left', 'mods-tab::they-hunger::library');
    await press('left', 'mods-tab::they-hunger::play');
    await press('down', 'mods-tab::poke646::open');
    await press('down', 'mods-tab::poke646::download');
    await press('right', 'mods-tab::poke646::library');
    await press('left', 'mods-tab::poke646::download');
    await press('up', 'mods-tab::poke646::open');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('the controller reaches the choices of an open menu, and they are all registered', async () => {
    await mount();
    fireEvent.click(within(row('They Hunger')).getByRole('button', { name: 'More actions' }));
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mods-tab::they-hunger::menu::item::tile'));
    await waitFor(() => expect(unreachableKeys()).toEqual([]));
    expect(focusKeysOnScreen()).toEqual(expect.arrayContaining(['tile', 'repair', 'remove', 'source'].map((id) => `mods-tab::they-hunger::menu::item::${id}`)));
  });

  it('every control on the tab is a registered focusable (no plain buttons the D-pad cannot reach)', async () => {
    await mount();
    const buttons = within(screen.getByRole('region', { name: 'Mods' })).getAllByRole('button');
    for (const button of buttons) expect(button.getAttribute('data-focusable'), button.textContent ?? '').toBe('true');
    await waitFor(() => expect(unreachableKeys()).toEqual([]));
  });
});
