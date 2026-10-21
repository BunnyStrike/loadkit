import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { RecipeView } from './RecipeView';

// Step tick-off, Back, and the apply/revert controls (Task 6) are all real focusable controls
// (useFocusable), same as every other screen test in this suite — init() must run before any of
// them mount.
init({ debug: false, visualDebug: false });

// Every RecipeView mount now fires recipeApplyStatus + planRecipeApply (Task 6, Step 1/2) — a
// test that renders without stubbing window.loadkit would crash on the very first effect, even
// tests that only care about the read-only step rendering below. These defaults describe "never
// applied, nothing automatable" — the pre-Task-6 world — so every existing content test below is
// unaffected; only the new "apply/revert" describe block overrides them per-case.
const installDir = '/games/Dead Space';
const gameKey = 'steam:1420440';
beforeEach(() => {
  window.localStorage.clear();
  (window as any).loadkit = {
    recipeApplyStatus: vi.fn(async () => ({ applied: false, updatedUpstream: false })),
    planRecipeApply: vi.fn(async () => ({ planned: [], manual: [], refused: [] })),
    applyRecipe: vi.fn(async () => ({ ok: true, appliedCount: 0, manualCount: 0 })),
    revertRecipe: vi.fn(async () => ({ ok: true })),
  };
});

const recipe = {
  id: 'ds-stutter',
  title: 'Fix traversal stutter',
  category: 'fix',
  riskClass: 'standard',
  problem: 'Stutters when moving between rooms',
  steps: [
    { kind: 'launch-option' as const, launchOption: '-someflag', note: 'why this helps' },
    { kind: 'config-edit' as const, configPathRoot: 'prefix-userprofile' as const,
      configFile: 'Documents/Dead Space (2023)/settings/steam', configKey: 'VSync', configValue: '0' },
    { kind: 'game-setting' as const, settingMenuPath: 'Options > Graphics',
      settingOption: 'Variable Rate Shading', settingValue: 'Off' },
    { kind: 'deck-performance-setting' as const, deckSetting: 'Frame Limit', deckValue: '30 FPS' },
    { kind: 'manual' as const, manualText: 'Restart Steam' },
  ],
  introText: 'Two different stutters get conflated here.\n\nThis addresses only one of them.',
  caveatsText: 'This does NOT fix the traversal stutter. That is a shipped defect with no player-side fix.',
  appliesTo: ['steamdeck-lcd' as const],
  provenance: [{ url: 'https://example.com/thread', supports: 'the launch option' }],
  verifiedOn: [{ deviceClass: 'steamdeck-lcd' as const, date: '2026-07-28', observed: 'stutter gone' }],
};

describe('RecipeView', () => {
  it('renders every step with its payload', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('-someflag')).toBeTruthy();
    expect(screen.getByText(/Dead Space \(2023\)\/settings\/steam/)).toBeTruthy();
    expect(screen.getByText('Restart Steam')).toBeTruthy();
  });

  it('shows the caveats ABOVE the steps, so limits are read before the fix is applied', () => {
    const { container } = render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    const caveat = screen.getByText(/does NOT fix the traversal stutter/);
    expect(caveat).toBeTruthy();
    const steps = container.querySelector('ol');
    // Node.DOCUMENT_POSITION_FOLLOWING === 4: the steps list comes AFTER the caveats.
    expect(caveat.compareDocumentPosition(steps!) & 4).toBeTruthy();
  });

  it('says so when a step kind is newer than this build, instead of rendering nothing', () => {
    const withFuture = {
      ...recipe,
      steps: [...recipe.steps, { kind: 'registry-edit', note: 'from a newer backend' }],
    };
    render(<RecipeView recipe={withFuture} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/needs a newer version of Loadkit/i)).toBeTruthy();
    expect(screen.getByText(/registry-edit/)).toBeTruthy();
  });

  it('renders intro paragraphs split on blank lines', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/Two different stutters get conflated/)).toBeTruthy();
    expect(screen.getByText(/addresses only one of them/)).toBeTruthy();
  });

  it('omits the caveats block entirely when there are none', () => {
    render(<RecipeView recipe={{ ...recipe, caveatsText: undefined }} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.queryByText(/Before you start/i)).toBeNull();
  });

  it('shows the config path root, since a bare filename is ambiguous', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/prefix-userprofile/)).toBeTruthy();
  });

  it('renders an in-game menu setting as option and value', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('Variable Rate Shading')).toBeTruthy();
    expect(screen.getByText(/Off/)).toBeTruthy();
    expect(screen.getByText('Options > Graphics')).toBeTruthy();
  });

  it('renders a Deck performance setting and says where it lives', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('Frame Limit')).toBeTruthy();
    expect(screen.getByText(/30 FPS/)).toBeTruthy();
    expect(screen.getByText(/performance overlay/i)).toBeTruthy();
  });

  it('renders the step note as context', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('why this helps')).toBeTruthy();
  });

  it('shows provenance with what each source supports', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('the launch option')).toBeTruthy();
    expect(screen.getByText(/example\.com/)).toBeTruthy();
  });

  it('shows what was observed on which device', () => {
    render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/stutter gone/)).toBeTruthy();
    expect(screen.getByText(/steamdeck-lcd/)).toBeTruthy();
  });

  it('warns when a recipe has never been verified', () => {
    render(<RecipeView recipe={{ ...recipe, verifiedOn: [] }} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/not been verified/i)).toBeTruthy();
  });

  it('shows an artifact hash so the user can check what they downloaded', () => {
    const withArtifact = { ...recipe, steps: [{
      kind: 'artifact' as const,
      artifact: { name: 'patch', originUrl: 'https://ea.example/p.exe', sha256: 'abc123' },
      artifactDest: 'game.exe',
    }] };
    render(<RecipeView recipe={withArtifact} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/abc123/)).toBeTruthy();
  });

  it('renders a prefix-exec step with its sha256 and the Proton prefix warning', () => {
    const withPrefixExec = { ...recipe, steps: [{
      kind: 'prefix-exec' as const,
      prefixExecArtifact: { name: 'XTEAther', originUrl: 'https://github.example/xteather.zip', sha256: 'gpl789' },
      prefixExecArgs: 'deadspace2.exe',
      prefixExecWorkingDir: '.',
    }] };
    render(<RecipeView recipe={withPrefixExec} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('XTEAther')).toBeTruthy();
    expect(screen.getByText(/gpl789/)).toBeTruthy();
    expect(screen.getByText(/Proton prefix/i)).toBeTruthy();
  });

  it('renders an unresolved-instruction working directory as text, not [object Object]', () => {
    const withUnresolved = { ...recipe, steps: [{
      kind: 'prefix-exec' as const,
      prefixExecArtifact: { name: 'XTEAther', originUrl: 'https://github.example/xteather.zip', sha256: 'gpl789' },
      prefixExecArgs: null,
      prefixExecWorkingDir: { kind: 'unresolved-instruction' as const, text: '<game folder>' },
    }] };
    const { container } = render(<RecipeView recipe={withUnresolved} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(container.textContent).toContain('in: Unresolved instruction: <game folder>');
    expect(container.textContent).not.toContain('[object Object]');
  });

  it('renders nothing for a null prefix-exec working directory', () => {
    const withNull = { ...recipe, steps: [{
      kind: 'prefix-exec' as const,
      prefixExecArtifact: { name: 'XTEAther', originUrl: 'https://github.example/xteather.zip', sha256: 'gpl789' },
      prefixExecArgs: null,
      prefixExecWorkingDir: null,
    }] };
    const { container } = render(<RecipeView recipe={withNull} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(container.textContent).not.toContain('in: ');
  });

  it('renders a prefix-dependency step with its provider, component list, and note', () => {
    const withDep = { ...recipe, steps: [{
      kind: 'prefix-dependency' as const,
      depProvider: 'winetricks',
      depComponents: ['vcrun2022', 'd3dcompiler_43', 'd3dcompiler_47'],
      depNote: 'In Heroic, per-game Settings → Winetricks',
    }] };
    render(<RecipeView recipe={withDep} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('Install via winetricks')).toBeTruthy();
    expect(screen.getByText('vcrun2022')).toBeTruthy();
    expect(screen.getByText('d3dcompiler_43')).toBeTruthy();
    expect(screen.getByText('d3dcompiler_47')).toBeTruthy();
    expect(screen.getByText(/per-game Settings → Winetricks/)).toBeTruthy();
  });

  it('renders a firmware-setting step with a visible warning', () => {
    const withFirmware = { ...recipe, steps: [{
      kind: 'firmware-setting' as const,
      firmwareSetting: 'UMA Buffer',
      firmwareValue: '256M',
      firmwareWarning: 'This changes device firmware and is far less reversible than any other step.',
    }] };
    render(<RecipeView recipe={withFirmware} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('UMA Buffer')).toBeTruthy();
    expect(screen.getByText(/256M/)).toBeTruthy();
    expect(screen.getByText(/far less reversible/)).toBeTruthy();
  });

  it('maps a known launch-option target to a human label, next to the value', () => {
    const withTarget = { ...recipe, steps: [{
      kind: 'launch-option' as const,
      launchOption: 'RADV_ZERO_VRAM=false',
      target: 'heroic-env',
    }] };
    render(<RecipeView recipe={withTarget} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/Heroic.*Advanced/)).toBeTruthy();
    expect(screen.getByText('RADV_ZERO_VRAM=false')).toBeTruthy();
  });

  it('maps a known proton-setting target to a human label', () => {
    const withTarget = { ...recipe, steps: [{
      kind: 'proton-setting' as const,
      protonSetting: 'GE-Proton',
      target: 'heroic-wine-version',
    }] };
    render(<RecipeView recipe={withTarget} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/Heroic.*Wine\/Proton version/)).toBeTruthy();
  });

  it('still shows something for a target value this build does not recognise', () => {
    const withUnknownTarget = { ...recipe, steps: [{
      kind: 'launch-option' as const,
      launchOption: '-someflag',
      target: 'some-future-target',
    }] };
    render(<RecipeView recipe={withUnknownTarget} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText('some-future-target')).toBeTruthy();
  });

  it('renders prerequisitesText above everything else, separate from the tickable steps', () => {
    const withPrereqs = { ...recipe, prerequisitesText: 'Install Heroic.\n\nSign in to Epic and install the game.' };
    const { container } = render(<RecipeView recipe={withPrereqs} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.getByText(/What you need first/i)).toBeTruthy();
    expect(screen.getByText(/Install Heroic/)).toBeTruthy();

    const prereqHeading = screen.getByText(/What you need first/i);
    const caveat = screen.getByText(/does NOT fix the traversal stutter/);
    const steps = container.querySelector('ol');
    // Node.DOCUMENT_POSITION_FOLLOWING === 4: prerequisites come BEFORE caveats and BEFORE steps.
    expect(prereqHeading.compareDocumentPosition(caveat) & 4).toBeTruthy();
    expect(prereqHeading.compareDocumentPosition(steps!) & 4).toBeTruthy();

    // Not part of the step list: no step-toggle checkbox rendered for the prerequisites text.
    expect(screen.queryAllByRole('button', { name: /^Step \d+$/ })).toHaveLength(recipe.steps.length);
  });

  it('omits the prerequisites block entirely when there are none', () => {
    render(<RecipeView recipe={{ ...recipe, prerequisitesText: undefined }} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
    expect(screen.queryByText(/What you need first/i)).toBeNull();
  });

  describe('apply / revert (Task 6)', () => {
    it('fetches status on mount and shows the not-applied header', async () => {
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      expect(window.loadkit.recipeApplyStatus).toHaveBeenCalledWith({ recipe, gameKey, installDir });
      await waitFor(() => expect(screen.getByTestId('recipe-apply-status').textContent).toMatch(/not installed/i));
    });

    it('shows "Installed" in the header when the recipe is already applied', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: true, updatedUpstream: false }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      await waitFor(() => expect(screen.getByTestId('recipe-apply-status').textContent).toMatch(/^Installed$/));
    });

    it('shows a short chip label for waiting-first-launch with the sentence in a separate element', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: false, updatedUpstream: false, installState: 'waiting-first-launch' }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      const note = await screen.findByTestId('recipe-apply-note');
      expect(note.textContent).toMatch(/Launch the game once/);
      const chip = screen.getByText('Waiting for first launch');
      expect(chip).not.toBe(note);
      expect(chip.contains(note)).toBe(false);
      expect(chip.textContent).not.toMatch(/Launch the game once/);
    });

    it('shows the re-apply header when the recipe has drifted from what was applied', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: true, updatedUpstream: true }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      await waitFor(() =>
        expect(screen.getByTestId('recipe-apply-status').textContent).toMatch(/updated.*re-apply/i));
    });

    it('Apply plans, previews, and on confirm applies with the recipe/installDir/gameKey — then renders the count', async () => {
      (window as any).loadkit.planRecipeApply = vi.fn(async () => ({
        planned: [
          { kind: 'config-edit', stepIndex: 1, targetPath: `${installDir}/settings/steam`, before: '1', after: '0', summary: 'Will set VSync to 0 in settings/steam' },
        ],
        // Different wording from the fixture's own manual step ("Restart Steam", rendered
        // unconditionally in the read-only checklist below) — otherwise this text would match
        // TWO elements on the page and getByText would throw.
        manual: [{ stepIndex: 0, reason: "This launch option can't be set automatically on this store" }],
        refused: [],
      }));
      (window as any).loadkit.applyRecipe = vi.fn(async () => ({ ok: true, appliedCount: 1, manualCount: 1 }));

      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      await waitFor(() => expect(window.loadkit.planRecipeApply).toHaveBeenCalledWith({ recipe, installDir, gameKey }));
      vi.mocked(window.loadkit.planRecipeApply).mockClear();

      fireEvent.click(screen.getByTestId('recipe-apply-button'));
      await waitFor(() => expect(window.loadkit.planRecipeApply).toHaveBeenCalledWith({ recipe, installDir, gameKey }));
      expect(await screen.findByText(/Will set VSync to 0/)).toBeTruthy();
      expect(screen.getByText(/can't be set automatically on this store/)).toBeTruthy();
      expect(window.loadkit.applyRecipe).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('recipe-apply-confirm'));
      await waitFor(() =>
        expect(window.loadkit.applyRecipe).toHaveBeenCalledWith({ recipe, installDir, gameKey }));
      expect(await screen.findByTestId('recipe-apply-result')).toHaveProperty('textContent', '1 applied, 1 for you');
    });

    it('a refused plan does not offer Apply, and shows the reason instead', async () => {
      (window as any).loadkit.planRecipeApply = vi.fn(async () => ({
        planned: [], manual: [],
        refused: [{ stepIndex: 1, reason: "Can't resolve the Proton prefix for this install" }],
      }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      expect(await screen.findByText(/Can't resolve the Proton prefix/)).toBeTruthy();
      expect(screen.queryByTestId('recipe-apply-button')).toBeNull();
    });

    it('degrades quietly (no throw) when applyRecipe resolves ok:false', async () => {
      (window as any).loadkit.applyRecipe = vi.fn(async () => ({ ok: false, reason: 'Disk write failed' }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByTestId('recipe-apply-button'));
      fireEvent.click(await screen.findByTestId('recipe-apply-confirm'));
      expect(await screen.findByText('Disk write failed')).toBeTruthy();
    });

    it('Revert is offered once applied, calls revertRecipe(recipe.id), and refetches status', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: true, updatedUpstream: false }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      const revertButton = await screen.findByTestId('recipe-revert-button');

      vi.mocked(window.loadkit.recipeApplyStatus).mockClear();
      fireEvent.click(revertButton);
      expect(window.loadkit.revertRecipe).toHaveBeenCalledWith(recipe.id, gameKey);
      await waitFor(() => expect(JSON.parse(window.localStorage.getItem(`loadkit:auto-apply-suppressed:${gameKey}`)!)).toContain(recipe.id));
      await waitFor(() => expect(window.loadkit.recipeApplyStatus).toHaveBeenCalledWith({ recipe, gameKey, installDir }));
    });

    // After a game update the executable no longer matches a tested build, so the plan is refused
    // and the install state is unknown. The undo point is still in the journal and must stay usable.
    it('still offers Revert when the plan is refused but a revert record exists', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({
        applied: false, canRevert: true, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false,
      }));
      (window as any).loadkit.planRecipeApply = vi.fn(async () => ({
        planned: [], manual: [], refused: [{ stepIndex: -1, reason: 'The installed executable does not match a tested build.' }],
      }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      expect(await screen.findByTestId('recipe-revert-button')).toBeTruthy();
    });

    it('does not offer Revert before the recipe has ever been applied', async () => {
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      await waitFor(() => expect(screen.getByTestId('recipe-apply-status')).toBeTruthy());
      expect(screen.queryByTestId('recipe-revert-button')).toBeNull();
    });

    it('Apply, Confirm, and Revert are real Norigin focusables', async () => {
      (window as any).loadkit.recipeApplyStatus = vi.fn(async () => ({ applied: true, updatedUpstream: false }));
      render(<RecipeView recipe={recipe} installDir={installDir} gameKey={gameKey} onBack={vi.fn()} />);
      const applyButton = await screen.findByTestId('recipe-apply-button');
      const revertButton = await screen.findByTestId('recipe-revert-button');
      expect(applyButton.getAttribute('data-focusable')).toBe('true');
      expect(revertButton.getAttribute('data-focusable')).toBe('true');

      fireEvent.click(applyButton);
      const confirmButton = await screen.findByTestId('recipe-apply-confirm');
      expect(confirmButton.getAttribute('data-focusable')).toBe('true');
    });
  });
});
