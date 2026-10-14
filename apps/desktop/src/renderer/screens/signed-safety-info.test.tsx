import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { CatalogV2 } from '@rig/catalog/catalog-format-v2';
import { adaptCatalog, artifactRefFor } from '../../main/catalog-adapter';
import { StepBody } from './RecipeView';
import type { StepEntry } from '../../shared/types';

init({ debug: false, visualDebug: false });

// A signed catalog whose descriptors carry the artifact safety metadata (names, changed files, undo)
// must reproduce the warnings the legacy feed showed; one without them (release 2) must not invent any.
const id = (n: number) => `abcdefab-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const pin = (n: number) => ({ id: id(n), revision: 1 });
const origin = (n: number, extra: Record<string, unknown>) => ({
  kind: 'origin', artifact: pin(n), originUrl: `https://github.com/example/tool${n}/releases/download/1.0/tool${n}.zip`, sha256: 'a'.repeat(64), ...extra,
});
function catalogWith(downloads: Record<string, unknown>[]): CatalogV2 {
  return { schemaVersion: 2, games: [{ id: id(900), name: 'Dead Space 2', slug: 'dead-space-2', summary: '', recipes: [{
    id: id(800), title: 'Fixes', slug: 'fixes', category: 'fix', riskClass: 'standard', problem: 'p', intro: '', prerequisites: '', caveats: '',
    appliesTo: ['steamdeck-lcd'], provenance: [], verifiedOn: [], qualification: null, automaticApply: false,
    steps: downloads.map(d => ({ kind: 'artifact', artifact: d.artifact, artifactDest: '<downloads>/x.zip' })), downloads,
  }] }] } as unknown as CatalogV2;
}
const stepsOf = (catalog: CatalogV2): StepEntry[] => adaptCatalog(catalog, 'https://dl.getloadkit.com')[0].recipes[0].steps;

describe('signed catalog safety metadata reaches the recipe view', () => {
  it('XTEAther: the rewritten executable and the restore instruction are shown', () => {
    const [step] = stepsOf(catalogWith([origin(1, { name: 'XTEAther', mutates: [{ path: 'deadspace2.exe', condition: null }], undo: 'Restore deadspace2.exe.bak' })]));
    expect(step.artifact).toMatchObject({ name: 'XTEAther', mutates: [{ path: 'deadspace2.exe' }], undo: 'Restore deadspace2.exe.bak' });
    render(<StepBody step={step} />);
    expect(screen.getByText('This changes files the game already has:')).toBeTruthy();
    expect(screen.getByText('deadspace2.exe')).toBeTruthy();
    expect(screen.getByText(/Undo: Restore deadspace2\.exe\.bak/)).toBeTruthy();
  });

  it('MarkerPatch: a conditional change shows its condition', () => {
    const [step] = stepsOf(catalogWith([origin(2, { name: 'MarkerPatch', mutates: [{ path: 'bin/Dead Space.exe', condition: 'CheckLAAPatch note applies' }], undo: null })]));
    expect(step.artifact).not.toHaveProperty('undo');
    render(<StepBody step={step} />);
    expect(screen.getByText('bin/Dead Space.exe')).toBeTruthy();
    expect(screen.getByText(/CheckLAAPatch note applies/)).toBeTruthy();
    expect(screen.queryByText(/Undo:/)).toBeNull();
  });

  it('an adds-only artifact shows no warning, and a pre-metadata catalog keeps the file name and shows none either', () => {
    const [addsOnly, legacy] = stepsOf(catalogWith([origin(3, { name: 'Pure add', mutates: [], undo: null }), origin(4, {})]));
    expect(addsOnly.artifact!.name).toBe('Pure add');
    expect(legacy.artifact).toMatchObject({ name: 'tool4.zip' });
    expect(legacy.artifact).not.toHaveProperty('mutates');
    expect(legacy.artifact).not.toHaveProperty('undo');
    render(<><StepBody step={addsOnly} /><StepBody step={legacy} /></>);
    expect(screen.queryByText('This changes files the game already has:')).toBeNull();
  });

  it('hosted descriptors map the same fields', () => {
    const deliveryId = id(300);
    const ref = artifactRefFor({ artifact: pin(5), deliveryId, sha256: 'c'.repeat(64), byteLength: 9, downloadPath: `/downloads/${deliveryId}/content`,
      name: 'Hosted fix', mutates: [{ path: 'a.dll', condition: 'when present' }], undo: 'Delete a.dll' } as never, 'https://dl.getloadkit.com');
    expect(ref).toMatchObject({ name: 'Hosted fix', mutates: [{ path: 'a.dll', condition: 'when present' }], undo: 'Delete a.dll' });
  });
});
