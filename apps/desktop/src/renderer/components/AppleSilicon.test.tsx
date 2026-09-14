import { render, screen } from '@testing-library/react';
import { it, expect } from 'vitest';
import { AppleSilicon } from './AppleSilicon';
it('shows historical evidence and the exact tested configuration without upgrading reports', () => {
  render(<AppleSilicon store="gog" records={[{ store: 'gog', result: 'rosetta', evidence: 'reported', chip: 'M2 Pro', macosVersion: '14.1', gameVersion: 'fixture', checkedOn: '2020-01-01', sourceUrl: 'https://example.test/report', notes: 'Audio did not work.' }]} />);
  expect(screen.getByText('Works with Rosetta')).toBeInTheDocument();
  expect(screen.getByText(/Reported.*Needs rechecking/)).toBeInTheDocument();
  expect(screen.getByText(/M2 Pro.*14.1.*fixture/)).toBeInTheDocument();
  expect(screen.getByText('Audio did not work.')).toBeInTheDocument();
  expect(screen.queryByText('Verified by Loadkit')).not.toBeInTheDocument();
});
it('does not carry another store edition’s claim across', () => {
  render(<AppleSilicon store="epic" records={[]} />);
  expect(screen.getByText(/Not tested by Loadkit yet/)).toBeInTheDocument();
});
