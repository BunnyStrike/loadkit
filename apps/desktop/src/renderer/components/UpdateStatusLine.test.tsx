import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UpdateStatusLine } from './UpdateStatusLine';

describe('UpdateStatusLine', () => {
  it('renders nothing when idle', () => {
    const { container } = render(<UpdateStatusLine status={{ kind: 'idle' }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the version being downloaded', () => {
    render(<UpdateStatusLine status={{ kind: 'downloading', version: '0.2.0' }} />);
    expect(screen.getByText(/Downloading update 0\.2\.0/)).toBeInTheDocument();
  });

  // The wording has to promise what actually happens. The update applies on quit, not on
  // a restart the user is expected to trigger - telling them to restart would be wrong,
  // and in Game Mode a self-relaunch is not something Steam would present anyway.
  it('says the update applies on quit when it is ready', () => {
    render(<UpdateStatusLine status={{ kind: 'ready', version: '0.2.0' }} />);
    expect(screen.getByText(/applies when you quit/i)).toBeInTheDocument();
  });

  it('confirms a completed update', () => {
    render(<UpdateStatusLine status={{ kind: 'just-updated', version: '0.2.0' }} />);
    expect(screen.getByText(/Updated to 0\.2\.0/)).toBeInTheDocument();
  });

  it('points macOS at the download page', () => {
    render(<UpdateStatusLine status={{ kind: 'available-manual', version: '0.2.0' }} />);
    expect(screen.getByText(/getloadkit\.com/)).toBeInTheDocument();
  });
});
