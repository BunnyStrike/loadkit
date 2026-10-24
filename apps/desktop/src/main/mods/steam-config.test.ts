// @vitest-environment node
import { expect, it } from 'vitest';
import { strictSteamConfig, selectedProton } from './steam-config';
it('reads an explicit app selection with case-insensitive keys and comments', () => {
  expect(
    selectedProton(
      '"InstallConfigStore" { "Software" { "Valve" { "Steam" { // selection\n "CompatToolMapping" { "70" { "name" "proton_fixture" } } } } } }',
    ),
  ).toBe('proton_fixture');
});
it.each([
  '"a" {',
  '"a" "unterminated',
  '"A" "one" "a" "two"',
  '"a" { "b" }',
  '"a" "b" trailing',
  '"__proto__" {}',
  '"a" {} }',
])('rejects ambiguous or incomplete configuration %s', (text) => {
  expect(() => strictSteamConfig(text)).toThrow();
});
it('does not infer a Windows compatibility selection from the global default', () => {
  expect(() =>
    selectedProton(
      '"InstallConfigStore" { "Software" { "Valve" { "Steam" { "CompatToolMapping" { "0" { "name" "proton_fixture" } } } } } }',
    ),
  ).toThrow(/explicit/i);
});
it('bounds nesting', () => {
  expect(() => strictSteamConfig('"a" {'.repeat(40) + '}'.repeat(40))).toThrow(/limit/i);
});
