import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { RecipeView } from './RecipeView';

// Step tick-off and Back are real focusable controls (useFocusable), same as every other
// screen test in this suite — init() must run before any of them mount.
init({ debug: false, visualDebug: false });

const recipe = {
  id: 'ds-stutter',
  title: 'Fix traversal stutter',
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
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText('-someflag')).toBeTruthy();
    expect(screen.getByText(/Dead Space \(2023\)\/settings\/steam/)).toBeTruthy();
    expect(screen.getByText('Restart Steam')).toBeTruthy();
  });

  it('shows the caveats ABOVE the steps, so limits are read before the fix is applied', () => {
    const { container } = render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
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
    render(<RecipeView recipe={withFuture} onBack={vi.fn()} />);
    expect(screen.getByText(/needs a newer version of Loadkit/i)).toBeTruthy();
    expect(screen.getByText(/registry-edit/)).toBeTruthy();
  });

  it('renders intro paragraphs split on blank lines', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText(/Two different stutters get conflated/)).toBeTruthy();
    expect(screen.getByText(/addresses only one of them/)).toBeTruthy();
  });

  it('omits the caveats block entirely when there are none', () => {
    render(<RecipeView recipe={{ ...recipe, caveatsText: undefined }} onBack={vi.fn()} />);
    expect(screen.queryByText(/Before you start/i)).toBeNull();
  });

  it('shows the config path root, since a bare filename is ambiguous', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText(/prefix-userprofile/)).toBeTruthy();
  });

  it('renders an in-game menu setting as option and value', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText('Variable Rate Shading')).toBeTruthy();
    expect(screen.getByText(/Off/)).toBeTruthy();
    expect(screen.getByText('Options > Graphics')).toBeTruthy();
  });

  it('renders a Deck performance setting and says where it lives', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText('Frame Limit')).toBeTruthy();
    expect(screen.getByText(/30 FPS/)).toBeTruthy();
    expect(screen.getByText(/performance overlay/i)).toBeTruthy();
  });

  it('renders the step note as context', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText('why this helps')).toBeTruthy();
  });

  it('shows provenance with what each source supports', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText('the launch option')).toBeTruthy();
    expect(screen.getByText(/example\.com/)).toBeTruthy();
  });

  it('shows what was observed on which device', () => {
    render(<RecipeView recipe={recipe} onBack={vi.fn()} />);
    expect(screen.getByText(/stutter gone/)).toBeTruthy();
    expect(screen.getByText(/steamdeck-lcd/)).toBeTruthy();
  });

  it('warns when a recipe has never been verified', () => {
    render(<RecipeView recipe={{ ...recipe, verifiedOn: [] }} onBack={vi.fn()} />);
    expect(screen.getByText(/not been verified/i)).toBeTruthy();
  });

  it('shows an artifact hash so the user can check what they downloaded', () => {
    const withArtifact = { ...recipe, steps: [{
      kind: 'artifact' as const,
      artifact: { name: 'patch', originUrl: 'https://ea.example/p.exe', sha256: 'abc123' },
      artifactDest: 'game.exe',
    }] };
    render(<RecipeView recipe={withArtifact} onBack={vi.fn()} />);
    expect(screen.getByText(/abc123/)).toBeTruthy();
  });

  it('renders a prefix-exec step with its sha256 and the Proton prefix warning', () => {
    const withPrefixExec = { ...recipe, steps: [{
      kind: 'prefix-exec' as const,
      prefixExecArtifact: { name: 'XTEAther', originUrl: 'https://github.example/xteather.zip', sha256: 'gpl789' },
      prefixExecArgs: 'deadspace2.exe',
      prefixExecWorkingDir: '.',
    }] };
    render(<RecipeView recipe={withPrefixExec} onBack={vi.fn()} />);
    expect(screen.getByText('XTEAther')).toBeTruthy();
    expect(screen.getByText(/gpl789/)).toBeTruthy();
    expect(screen.getByText(/Proton prefix/i)).toBeTruthy();
  });

  it('renders a prefix-dependency step with its provider, component list, and note', () => {
    const withDep = { ...recipe, steps: [{
      kind: 'prefix-dependency' as const,
      depProvider: 'winetricks',
      depComponents: ['vcrun2022', 'd3dcompiler_43', 'd3dcompiler_47'],
      depNote: 'In Heroic, per-game Settings → Winetricks',
    }] };
    render(<RecipeView recipe={withDep} onBack={vi.fn()} />);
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
    render(<RecipeView recipe={withFirmware} onBack={vi.fn()} />);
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
    render(<RecipeView recipe={withTarget} onBack={vi.fn()} />);
    expect(screen.getByText(/Heroic.*Advanced/)).toBeTruthy();
    expect(screen.getByText('RADV_ZERO_VRAM=false')).toBeTruthy();
  });

  it('maps a known proton-setting target to a human label', () => {
    const withTarget = { ...recipe, steps: [{
      kind: 'proton-setting' as const,
      protonSetting: 'GE-Proton',
      target: 'heroic-wine-version',
    }] };
    render(<RecipeView recipe={withTarget} onBack={vi.fn()} />);
    expect(screen.getByText(/Heroic.*Wine\/Proton version/)).toBeTruthy();
  });

  it('still shows something for a target value this build does not recognise', () => {
    const withUnknownTarget = { ...recipe, steps: [{
      kind: 'launch-option' as const,
      launchOption: '-someflag',
      target: 'some-future-target',
    }] };
    render(<RecipeView recipe={withUnknownTarget} onBack={vi.fn()} />);
    expect(screen.getByText('some-future-target')).toBeTruthy();
  });

  it('renders prerequisitesText above everything else, separate from the tickable steps', () => {
    const withPrereqs = { ...recipe, prerequisitesText: 'Install Heroic.\n\nSign in to Epic and install the game.' };
    const { container } = render(<RecipeView recipe={withPrereqs} onBack={vi.fn()} />);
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
    render(<RecipeView recipe={{ ...recipe, prerequisitesText: undefined }} onBack={vi.fn()} />);
    expect(screen.queryByText(/What you need first/i)).toBeNull();
  });
});
