// Tapping a pass in the DayPanel opens BoardingPassModal while the panel
// stays open (App.jsx only sets viewingPass). The viewer must therefore
// stack ABOVE the DayPanel overlay, or it opens invisibly behind it and
// only appears once the pilot closes the panel (owner's Android report,
// 2026-12-13 — same on every platform, it's plain CSS stacking).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';

vi.mock('@flightsync/core/idb', () => ({
  getBoardingPassesForDate: vi.fn(async () => []),
  saveBoardingPass: vi.fn(async () => 1),
  deleteBoardingPass: vi.fn(async () => {}),
  bpToObjectURL: vi.fn(() => 'blob:fake'),
}));

import * as idb from '@flightsync/core/idb';
import DayPanel from '../DayPanel';
import BoardingPassModal from '../BoardingPassModal';

beforeEach(() => {
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const imagePass = {
  id: 1,
  date: '2026-03-15',
  fileName: 'boarding-pass.png',
  fileType: 'image/png',
  data: new Uint8Array([0x89, 0x50]),
};

describe('BoardingPassModal stacking above DayPanel', () => {
  it('the pass viewer overlay has a higher z-index than the day panel overlay', async () => {
    const { container: panel } = render(
      <DayPanel
        date="2026-03-15"
        entry={null}
        onSaveDay={vi.fn()}
        onOpenPass={vi.fn()}
        onPassesChanged={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(idb.getBoardingPassesForDate).toHaveBeenCalled());
    const { container: viewer } = render(
      <BoardingPassModal pass={imagePass} onClose={vi.fn()} />,
    );

    const panelZ = Number(panel.firstChild.style.zIndex);
    const viewerZ = Number(viewer.firstChild.style.zIndex);
    expect(panelZ).toBeGreaterThan(0);
    expect(viewerZ).toBeGreaterThan(panelZ);
  });
});
