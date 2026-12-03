import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Auth + idb mocked so the module under test has a token and byte sources.
vi.mock('../cloudAuth', () => ({ ensureAccessToken: vi.fn(async () => 'tok') }));
vi.mock('@flightsync/core/idb', () => ({
  getOFPBytes: vi.fn(async () => null),
  getBoardingPassesForDate: vi.fn(async () => []),
  saveArchiveYear: vi.fn(async () => {}),
  saveOFP: vi.fn(async () => {}),
  saveBoardingPass: vi.fn(async () => {}),
  getArchiveYear: vi.fn(async () => null),
  getAllArchiveYears: vi.fn(async () => []),
  getAllOFPFlightIds: vi.fn(async () => new Set()),
  getAllBoardingPassInfo: vi.fn(async () => []),
}));

import { ensureFolder, uploadFile, setFileAppProperties, contentHash } from '../driveArchive';

// Query-aware Drive fetch router. Tests set folder/file existence independently:
//   globalThis.__folders = [{ id, mimeType }]   → returned for folder searches
//   globalThis.__files   = [{ id, appProperties }] → returned for file searches
let calls;
function jsonRes(body, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}
beforeEach(() => {
  calls = [];
  const fetchMock = vi.fn(async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', opts });
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
      const q = decodeURIComponent(url);
      const isFolderSearch = q.includes("mimeType='application/vnd.google-apps.folder'");
      return jsonRes({ files: (isFolderSearch ? globalThis.__folders : globalThis.__files) ?? [] });
    }
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?fields=id') && opts.method === 'POST') {
      return jsonRes({ id: 'new-folder-id' });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart')) {
      return jsonRes({ id: 'new-file-id' });
    }
    if (url.includes('/upload/drive/v3/files/') && opts.method === 'PATCH') {
      return jsonRes({ id: 'updated-id' });
    }
    if (url.startsWith('https://www.googleapis.com/drive/v3/files/') && !url.includes('?') && opts.method === 'PATCH') {
      return jsonRes({ id: 'meta-id' });
    }
    return jsonRes({}, false, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  globalThis.__folders = [];
  globalThis.__files = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete globalThis.__folders;
  delete globalThis.__files;
});

describe('ensureFolder', () => {
  it('returns an existing folder id without creating', async () => {
    globalThis.__folders = [{ id: 'existing', mimeType: 'application/vnd.google-apps.folder' }];
    const id = await ensureFolder('FlightSync Light Archives', null);
    expect(id).toBe('existing');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('creates the folder when missing (with parent)', async () => {
    globalThis.__folders = [];
    const id = await ensureFolder('2025', 'root-id');
    expect(id).toBe('new-folder-id');
    const post = calls.find((c) => c.method === 'POST');
    expect(post.url).toContain('/drive/v3/files?fields=id');
    const body = JSON.parse(post.opts.body);
    expect(body.mimeType).toBe('application/vnd.google-apps.folder');
    expect(body.parents).toEqual(['root-id']);
  });
});

describe('uploadFile', () => {
  it('multipart-creates a new file (content only, no appProperties in metadata)', async () => {
    globalThis.__files = [];
    const id = await uploadFile('year-id', 'year.json', new Blob(['{}'], { type: 'application/json' }), 'application/json');
    expect(id).toBe('new-file-id');
    const create = calls.find((c) => c.url.includes('uploadType=multipart'));
    expect(create).toBeTruthy();
  });
  it('media-PATCHes content when the file already exists', async () => {
    globalThis.__files = [{ id: 'exists' }];
    const id = await uploadFile('year-id', 'year.json', new Blob(['{}']), 'application/json');
    expect(id).toBe('exists');
    expect(calls.some((c) => c.url.includes('/upload/drive/v3/files/exists?uploadType=media') && c.method === 'PATCH')).toBe(true);
    expect(calls.some((c) => c.url === 'https://www.googleapis.com/drive/v3/files/exists' && c.method === 'PATCH')).toBe(false);
  });
});

describe('setFileAppProperties', () => {
  it('PATCHes the file metadata endpoint with appProperties', async () => {
    await setFileAppProperties('file-id', { contentHash: 'abc' });
    const patch = calls.find((c) => c.url === 'https://www.googleapis.com/drive/v3/files/file-id' && c.method === 'PATCH');
    expect(patch).toBeTruthy();
    expect(JSON.parse(patch.opts.body)).toEqual({ appProperties: { contentHash: 'abc' } });
  });
});

import { collectYearAssets, backupYearToDrive, backupAllYears } from '../driveArchive';
import * as idb from '@flightsync/core/idb';

describe('collectYearAssets', () => {
  it('reads OFP bytes + boarding-pass bytes from idb for the manifest entries', async () => {
    idb.getOFPBytes.mockImplementation(async (id) => (id === 'f1' ? new Uint8Array([1, 2]) : null));
    idb.getBoardingPassesForDate.mockImplementation(async (d) =>
      d === '2025-03-11' ? [{ data: new ArrayBuffer(3), fileType: 'application/pdf' }] : []);
    const record = { year: '2025', manifest: { ofpFlightIds: ['f1'], bpDates: ['2025-03-11'] } };
    const assets = await collectYearAssets(record);
    expect(assets.map((a) => a.name)).toEqual(['ofp-f1.pdf', 'bp-2025-03-11-0.pdf']);
    expect(assets.every((a) => a.blob instanceof Blob)).toBe(true);
  });
  it('skips OFPs/BPs with no bytes', async () => {
    idb.getOFPBytes.mockImplementation(async () => null);
    idb.getBoardingPassesForDate.mockImplementation(async () => [{ source: 'gdrive' /* no data */ }]);
    const assets = await collectYearAssets({ year: '2025', manifest: { ofpFlightIds: ['x'], bpDates: ['2025-01-01'] } });
    expect(assets).toEqual([]);
  });
});

describe('backupYearToDrive', () => {
  const record = { year: '2025', flights: [{ id: 'f1' }], residence: [], manifest: { ofpFlightIds: [], bpDates: [] }, archivedAt: '2026-01-01' };

  it('creates folders, uploads year.json (no assets), stamps the hash, returns backed-up', async () => {
    idb.getOFPBytes.mockImplementation(async () => null);
    idb.getBoardingPassesForDate.mockImplementation(async () => []);
    globalThis.__folders = []; // root + year folders missing → created
    globalThis.__files = [];   // year.json missing → uploaded; remoteYearHash null
    const out = await backupYearToDrive(record);
    expect(out.status).toBe('backed-up');
    expect(out.files).toBe(1); // year.json only (no assets)
    expect(calls.some((c) => c.url.includes('uploadType=multipart'))).toBe(true);
    expect(calls.some((c) => c.url.startsWith('https://www.googleapis.com/drive/v3/files/') && !c.url.includes('?') && c.method === 'PATCH')).toBe(true);
  });

  it('skips when the remote contentHash already matches (hash was read, nothing uploaded)', async () => {
    idb.getOFPBytes.mockImplementation(async () => null);
    idb.getBoardingPassesForDate.mockImplementation(async () => []);
    const { contentHash } = await import('../driveArchive');
    const hash = contentHash(record);
    globalThis.__folders = [{ id: 'folder', mimeType: 'application/vnd.google-apps.folder' }];
    globalThis.__files = [{ id: 'yj', appProperties: { contentHash: hash } }];
    const out = await backupYearToDrive(record);
    expect(out.status).toBe('skipped');
    expect(calls.some((c) => c.method === 'GET' && decodeURIComponent(c.url).includes("name='year.json'"))).toBe(true);
    expect(calls.some((c) => c.url.includes('uploadType=multipart') || c.url.includes('uploadType=media'))).toBe(false);
  });
});

describe('backupAllYears error isolation', () => {
  it('continues past a failing year and reports per-year status', async () => {
    idb.getOFPBytes.mockImplementation(async () => null);
    idb.getBoardingPassesForDate.mockImplementation(async () => []);
    // Custom router: the folder search for year 'BAD' returns 500 (→ that year
    // throws); every other call succeeds with empty stores.
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const dec = decodeURIComponent(url);
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
        if (dec.includes("name='BAD'")) return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ files: [] }) };
      }
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?fields=id') && opts.method === 'POST') return { ok: true, json: async () => ({ id: 'fid' }) };
      if (url.includes('/upload/drive/v3/files?uploadType=multipart')) return { ok: true, json: async () => ({ id: 'file' }) };
      if (url.startsWith('https://www.googleapis.com/drive/v3/files/') && !url.includes('?') && opts.method === 'PATCH') return { ok: true, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({}) };
    }));
    const records = [
      { year: 'GOOD', flights: [], residence: [], manifest: { ofpFlightIds: [], bpDates: [] } },
      { year: 'BAD', flights: [], residence: [], manifest: { ofpFlightIds: [], bpDates: [] } },
    ];
    const results = await backupAllYears(records);
    expect(results.find((r) => r.year === 'GOOD').status).toBe('backed-up');
    const bad = results.find((r) => r.year === 'BAD');
    expect(bad.status).toBe('error');
    expect(bad.error).toMatch(/Drive search failed/);
  });
});

import { listDriveArchiveYears, downloadFileBytes } from '../driveArchive';

describe('listDriveArchiveYears', () => {
  it('returns [] when the root archive folder is absent', async () => {
    globalThis.__folders = []; // no folders at all
    expect(await listDriveArchiveYears()).toEqual([]);
  });
  it('lists year subfolders of the root, newest-first', async () => {
    const fetchMock = vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("name='FlightSync Light Archives'")) return { ok: true, json: async () => ({ files: [{ id: 'root', name: 'FlightSync Light Archives' }] }) };
      if (dec.includes("'root' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'y24', name: '2024' }, { id: 'y25', name: '2025' }] }) };
      return { ok: true, json: async () => ({ files: [] }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const years = await listDriveArchiveYears();
    expect(years).toEqual([{ year: '2025', folderId: 'y25' }, { year: '2024', folderId: 'y24' }]);
  });
});

describe('downloadFileBytes', () => {
  it('GETs alt=media and returns a Uint8Array', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      expect(url).toContain('/drive/v3/files/abc?alt=media');
      return { ok: true, arrayBuffer: async () => new Uint8Array([5, 6, 7]).buffer };
    }));
    const bytes = await downloadFileBytes('abc');
    expect(Array.from(bytes)).toEqual([5, 6, 7]);
  });
});

import { downloadYear } from '../driveArchive';
import { MAX_BACKUP_BYTES, MAX_BLOB_BYTES } from '../driveBackup';

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]); // %PDF-1
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

describe('downloadYear', () => {
  it('restores the year record, OFPs, and boarding passes into idb', async () => {
    const content = {
      flights: [{ id: 'f1', date: '2025-03-02', flightNumber: 'AC1' }],
      residence: [{ date: '2025-03-02', location: 'canada' }],
      manifest: { ofpFlightIds: ['f1'], bpDates: ['2025-03-02'] },
    };
    // Positive control for the integrity check: the hash matches the content,
    // exactly as backupYearToDrive would have written it.
    const yearJson = { year: '2025', ...content, archivedAt: '2026-01-01', contentHash: contentHash(content) };
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("name='FlightSync Light Archives'")) return { ok: true, json: async () => ({ files: [{ id: 'root', name: 'FlightSync Light Archives' }] }) };
      if (dec.includes("name='2025'")) return { ok: true, json: async () => ({ files: [{ id: 'yfolder', name: '2025' }] }) };
      if (dec.includes("'yfolder' in parents")) return { ok: true, json: async () => ({ files: [
        { id: 'jid', name: 'year.json' },
        { id: 'oid', name: 'ofp-f1.pdf' },
        { id: 'bid', name: 'bp-2025-03-02-0.pdf' },
      ] }) };
      if (url.includes('/files/jid?alt=media')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(yearJson)).buffer };
      if (url.includes('/files/oid?alt=media')) return { ok: true, arrayBuffer: async () => PDF.slice().buffer };
      if (url.includes('/files/bid?alt=media')) return { ok: true, arrayBuffer: async () => PDF.slice().buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
    idb.saveArchiveYear.mockClear(); idb.saveOFP.mockClear(); idb.saveBoardingPass.mockClear();
    idb.getBoardingPassesForDate.mockImplementation(async () => []); // none exist yet

    const out = await downloadYear({ year: '2025', folderId: 'yfolder' });

    expect(idb.saveArchiveYear).toHaveBeenCalledWith(expect.objectContaining({ year: '2025', flights: [expect.objectContaining({ id: 'f1' })] }));
    expect(idb.saveOFP).toHaveBeenCalledWith('f1', expect.objectContaining({ date: '2025-03-02', flightNumber: 'AC1', fileName: 'ofp-f1.pdf', pageCount: null }));
    expect(idb.saveBoardingPass).toHaveBeenCalledTimes(1);
    const [bpDate, bpFile] = idb.saveBoardingPass.mock.calls[0];
    expect(bpDate).toBe('2025-03-02');
    expect(bpFile.name).toBe('bp-2025-03-02-0.pdf');
    expect(out).toEqual({ year: '2025', flights: 1, ofps: 1, boardingPasses: 1, skipped: 0 });
  });

  it('skips a boarding pass already present for the date (idempotent)', async () => {
    const bpContent = { flights: [], residence: [], manifest: { ofpFlightIds: [], bpDates: ['2025-03-02'] } };
    const yearJson = { year: '2025', ...bpContent, archivedAt: null, contentHash: contentHash(bpContent) };
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("name='FlightSync Light Archives'")) return { ok: true, json: async () => ({ files: [{ id: 'root' }] }) };
      if (dec.includes("name='2025'")) return { ok: true, json: async () => ({ files: [{ id: 'yf' }] }) };
      if (dec.includes("'yf' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'jid', name: 'year.json' }, { id: 'bid', name: 'bp-2025-03-02-0.pdf' }] }) };
      if (url.includes('/files/jid?alt=media')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(yearJson)).buffer };
      if (url.includes('/files/bid?alt=media')) return { ok: true, arrayBuffer: async () => new Uint8Array([9]).buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
    idb.saveArchiveYear.mockClear(); idb.saveBoardingPass.mockClear();
    idb.getBoardingPassesForDate.mockImplementation(async () => [{ fileName: 'bp-2025-03-02-0.pdf', data: new ArrayBuffer(1) }]); // already there

    const out = await downloadYear({ year: '2025', folderId: 'yf' });
    expect(idb.saveBoardingPass).not.toHaveBeenCalled();
    expect(out.boardingPasses).toBe(0);
  });

  // Helper for the integrity tests: a folder containing only year.json whose
  // bytes decode to `yearJson`.
  function stubYearJsonFetch(yearJson) {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("'yf' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'jid', name: 'year.json' }] }) };
      if (url.includes('/files/jid?alt=media')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(yearJson)).buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
  }

  it('rejects a tampered year.json (hash mismatch) before touching idb', async () => {
    // Valid shape, but the hash does not match the content → corrupted/edited on Drive.
    stubYearJsonFetch({ year: '2025', flights: [{ id: 'f1' }], residence: [], manifest: null, archivedAt: null, contentHash: '00000000' });
    idb.saveArchiveYear.mockClear(); idb.saveOFP.mockClear(); idb.saveBoardingPass.mockClear();

    await expect(downloadYear({ year: '2025', folderId: 'yf' })).rejects.toThrow(/contentHash/);
    expect(idb.saveArchiveYear).not.toHaveBeenCalled();
    expect(idb.saveOFP).not.toHaveBeenCalled();
    expect(idb.saveBoardingPass).not.toHaveBeenCalled();
  });

  it('rejects a malformed year.json (bad shape) before touching idb', async () => {
    stubYearJsonFetch({ year: '2025', flights: { evil: true }, residence: [], manifest: null, archivedAt: null, contentHash: 'deadbeef' });
    idb.saveArchiveYear.mockClear(); idb.saveOFP.mockClear(); idb.saveBoardingPass.mockClear();

    await expect(downloadYear({ year: '2025', folderId: 'yf' })).rejects.toThrow(/invalid/);
    expect(idb.saveArchiveYear).not.toHaveBeenCalled();
    expect(idb.saveOFP).not.toHaveBeenCalled();
    expect(idb.saveBoardingPass).not.toHaveBeenCalled();
  });
});

// Review of 2026-11-26: the archive restore saved whatever bytes sat under an
// expected name, of any size, and stored rows without the content checks the
// main restore applies. It now runs the same checks.
describe('downloadYear checks what it restores', () => {
  function stubYear(content, blobs, jsonBytes) {
    const yearJson = { year: '2025', ...content, archivedAt: null, contentHash: contentHash(content) };
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("'yf' in parents")) return { ok: true, json: async () => ({ files: [
        { id: 'jid', name: 'year.json' },
        ...Object.keys(blobs).map((name) => ({ id: name, name })),
      ] }) };
      if (url.includes('/files/jid?alt=media')) return { ok: true, arrayBuffer: async () => (jsonBytes || new TextEncoder().encode(JSON.stringify(yearJson))).buffer };
      const m = /\/files\/([^?]+)\?alt=media/.exec(url);
      if (m && blobs[decodeURIComponent(m[1])]) return { ok: true, arrayBuffer: async () => blobs[decodeURIComponent(m[1])].slice().buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
    idb.saveArchiveYear.mockClear(); idb.saveOFP.mockClear(); idb.saveBoardingPass.mockClear();
    idb.getBoardingPassesForDate.mockImplementation(async () => []);
  }
  const f1 = { id: 'f1', date: '2025-03-02', flightNumber: 'AC1' };

  it('skips a flight plan or boarding pass whose bytes are not a PDF / image, and counts it', async () => {
    stubYear({ flights: [f1], residence: [], manifest: { ofpFlightIds: ['f1'], bpDates: ['2025-03-02'] } },
      { 'ofp-f1.pdf': new TextEncoder().encode('<html>'), 'bp-2025-03-02-0.pdf': new TextEncoder().encode('MZ\x90') });
    const out = await downloadYear({ year: '2025', folderId: 'yf' });
    expect(idb.saveOFP).not.toHaveBeenCalled();
    expect(idb.saveBoardingPass).not.toHaveBeenCalled();
    expect(out).toMatchObject({ ofps: 0, boardingPasses: 0, skipped: 2 });
  });

  it('skips a file over the size limit', async () => {
    const big = new Uint8Array(MAX_BLOB_BYTES + 1); big.set(PDF);
    stubYear({ flights: [f1], residence: [], manifest: { ofpFlightIds: ['f1'], bpDates: [] } }, { 'ofp-f1.pdf': big });
    const out = await downloadYear({ year: '2025', folderId: 'yf' });
    expect(idb.saveOFP).not.toHaveBeenCalled();
    expect(out.skipped).toBe(1);
  });

  it("stores a boarding pass with the type its bytes show, not the one its name claims", async () => {
    stubYear({ flights: [], residence: [], manifest: { ofpFlightIds: [], bpDates: ['2025-03-02'] } }, { 'bp-2025-03-02-0.pdf': PNG });
    await downloadYear({ year: '2025', folderId: 'yf' });
    expect(idb.saveBoardingPass.mock.calls[0][1].type).toBe('image/png');
  });

  it('rejects a year.json over the backup size limit before reading it', async () => {
    stubYear({ flights: [], residence: [], manifest: null }, {}, new Uint8Array(MAX_BACKUP_BYTES + 1));
    await expect(downloadYear({ year: '2025', folderId: 'yf' })).rejects.toThrow(/too large/);
    expect(idb.saveArchiveYear).not.toHaveBeenCalled();
  });

  it('leaves out rows that fail the content checks, with their flight plans', async () => {
    const evil = { id: 'f2', date: '2025-03-03\r\nX-EVIL:injected', flightNumber: 'AC2' };
    stubYear({ flights: [f1, evil], residence: [{ date: 'not-a-date' }], manifest: { ofpFlightIds: ['f1', 'f2'], bpDates: [] } },
      { 'ofp-f1.pdf': PDF, 'ofp-f2.pdf': PDF });
    const out = await downloadYear({ year: '2025', folderId: 'yf' });
    const saved = idb.saveArchiveYear.mock.calls[0][0];
    expect(saved.flights.map((f) => f.id)).toEqual(['f1']);
    expect(saved.residence).toEqual([]);
    expect(idb.saveOFP).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ flights: 1, ofps: 1, skipped: 2 });
  });
});

import { restoreAllFromDrive } from '../driveArchive';

describe('restoreAllFromDrive error isolation', () => {
  it('restores good years and reports a failing year without aborting', async () => {
    const c2025 = { flights: [], residence: [], manifest: { ofpFlightIds: [], bpDates: [] } };
    const yj2025 = { year: '2025', ...c2025, archivedAt: null, contentHash: contentHash(c2025) };
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("name='FlightSync Light Archives'")) return { ok: true, json: async () => ({ files: [{ id: 'root', name: 'FlightSync Light Archives' }] }) };
      if (dec.includes("'root' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'g', name: '2025' }, { id: 'b', name: '2099' }] }) };
      if (dec.includes("'g' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'jid', name: 'year.json' }] }) };
      if (dec.includes("'b' in parents")) return { ok: true, json: async () => ({ files: [] }) }; // 2099 has NO year.json → throws
      if (url.includes('/files/jid?alt=media')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(yj2025)).buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
    idb.saveArchiveYear.mockClear();
    const results = await restoreAllFromDrive();
    // newest-first: 2099 (error) then 2025 (restored)
    const good = results.find((r) => r.year === '2025');
    const bad = results.find((r) => r.year === '2099');
    expect(good.status).toBe('restored');
    expect(bad.status).toBe('error');
    expect(bad.error).toMatch(/year\.json missing/);
    // the good year was still restored despite the bad one
    expect(idb.saveArchiveYear).toHaveBeenCalledWith(expect.objectContaining({ year: '2025' }));
  });
});

describe('merging with what is already on Drive / local', () => {
  const mkRec = (year, flights) => ({ year, flights, residence: [], manifest: { ofpFlightIds: [], bpDates: [] }, archivedAt: '2027-03-01' });
  const fX = { id: 'x', date: '2026-05-01', flightNumber: 'AC0001', totalTime: 5, _lastModified: '2026-05-02T00:00:00Z' };
  const fY = { id: 'y', date: '2026-06-01', flightNumber: 'AC0002', totalTime: 6, _lastModified: '2026-06-02T00:00:00Z' };

  // Router with a year.json that downloads as `remote` (or fails).
  function stubDrive(remoteBody, { appHash } = {}) {
    const uploads = [];
    const bytes = remoteBody == null ? null : new TextEncoder().encode(JSON.stringify(remoteBody));
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const dec = decodeURIComponent(url);
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
        if (dec.includes('mimeType=\'application/vnd.google-apps.folder\'')) return { ok: true, status: 200, json: async () => ({ files: [{ id: 'folder' }] }) };
        if (dec.includes("name='year.json'")) return { ok: true, status: 200, json: async () => ({ files: bytes ? [{ id: 'yj', appProperties: { contentHash: appHash ?? 'none' } }] : [] }) };
        return { ok: true, status: 200, json: async () => ({ files: bytes ? [{ id: 'yj', name: 'year.json' }] : [] }) };
      }
      if (url.endsWith('/yj?alt=media')) return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      if (url.includes('/upload/drive/v3/files/yj?uploadType=media')) { uploads.push(opts.body); return { ok: true, status: 200, json: async () => ({ id: 'yj' }) }; }
      if (url.includes('uploadType=multipart')) { uploads.push(opts.body.get('file')); return { ok: true, status: 200, json: async () => ({ id: 'yj' }) }; }
      if (opts.method === 'PATCH') return { ok: true, status: 200, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({}) };
    }));
    return uploads;
  }

  it('backing up a year merges what another device already put on Drive', async () => {
    const { contentHash } = await import('../driveArchive');
    const remote = mkRec('2026', [fX]);
    const body = { ...remote, contentHash: contentHash(remote) };
    const uploads = stubDrive(body);
    let stored = null;
    idb.getArchiveYear.mockImplementation(async () => stored);
    idb.saveArchiveYear.mockImplementation(async (r) => { stored = r; });
    const out = await backupYearToDrive(mkRec('2026', [fY]));
    expect(out.status).toBe('backed-up');
    const up = JSON.parse(await uploads.at(-1).text());
    expect(up.flights.map((f) => f.id).sort()).toEqual(['x', 'y']);
    expect(stored.flights.map((f) => f.id).sort()).toEqual(['x', 'y']);
    expect(up.contentHash).toBe(contentHash(up));
  });

  it('never merges a remote year.json that fails its hash check', async () => {
    const remote = mkRec('2026', [fX]);
    const uploads = stubDrive({ ...remote, contentHash: 'deadbeef' });
    idb.saveArchiveYear.mockClear();
    await backupYearToDrive(mkRec('2026', [fY]));
    const up = JSON.parse(await uploads.at(-1).text());
    expect(up.flights.map((f) => f.id)).toEqual(['y']);
    expect(idb.saveArchiveYear).not.toHaveBeenCalled();
  });

  it('archive restore from Drive keeps the newer local paid block', async () => {
    const { contentHash, downloadYear } = await import('../driveArchive');
    const local = { id: 'a', date: '2026-05-01', flightNumber: 'AC0870', totalTime: 6.87, canadianTime: 2, blockSource: 'summary', _lastModified: '2027-03-05T00:00:00Z' };
    const drive = { id: 'a', date: '2026-05-01', flightNumber: 'AC0870', totalTime: 7.5, canadianTime: 2, _lastModified: '2027-01-05T00:00:00Z' };
    const remote = mkRec('2026', [drive]);
    stubDrive({ ...remote, contentHash: contentHash(remote) });
    let stored = mkRec('2026', [local]);
    idb.getArchiveYear.mockImplementation(async () => stored);
    idb.saveArchiveYear.mockImplementation(async (r) => { stored = r; });
    await downloadYear({ year: '2026', folderId: 'folder' });
    expect(stored.flights).toHaveLength(1);
    expect(stored.flights[0].blockSource).toBe('summary');
    expect(stored.flights[0].totalTime).toBe(6.87);
  });

  it('B backs up identical content after A: nothing is uploaded (hash converges)', async () => {
    const { contentHash } = await import('../driveArchive');
    // Device A: remote [X], local [Y]
    const upsA = stubDrive({ ...mkRec('2026', [fX]), contentHash: contentHash(mkRec('2026', [fX])) });
    let stored = mkRec('2026', [fY]);
    idb.getArchiveYear.mockImplementation(async () => stored);
    idb.saveArchiveYear.mockImplementation(async (r) => { stored = r; });
    await backupYearToDrive(mkRec('2026', [fY]));
    const upA = JSON.parse(await upsA.at(-1).text());
    // Device B: holds the same two rows in the other order; Drive has A's upload.
    const upsB = stubDrive(upA, { appHash: upA.contentHash });
    stored = mkRec('2026', [fX]);
    const out = await backupYearToDrive(mkRec('2026', [fX]));
    expect(out.status).toBe('skipped');
    expect(upsB).toEqual([]);
  });

  it('a failed year.json download throws and uploads nothing', async () => {
    const uploads = [];
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const dec = decodeURIComponent(url);
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
        if (dec.includes("mimeType='application/vnd.google-apps.folder'")) return { ok: true, status: 200, json: async () => ({ files: [{ id: 'folder' }] }) };
        return { ok: true, status: 200, json: async () => ({ files: [{ id: 'yj', appProperties: { contentHash: 'other' } }] }) };
      }
      if (url.endsWith('/yj?alt=media')) return { ok: false, status: 503 };
      if (opts.method) uploads.push(url);
      return { ok: true, status: 200, json: async () => ({}) };
    }));
    idb.saveArchiveYear.mockClear();
    await expect(backupYearToDrive(mkRec('2026', [fY]))).rejects.toThrow(/download/i);
    expect(uploads).toEqual([]);
    expect(idb.saveArchiveYear).not.toHaveBeenCalled();
  });

  it('archive restore files a Drive flight plan under the merged row id (same flight, different ids)', async () => {
    const { contentHash, downloadYear } = await import('../driveArchive');
    const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 10]);
    const local = { id: 'local-id', date: '2026-05-01', flightNumber: 'AC0870', totalTime: 6, _lastModified: '2027-03-05T00:00:00Z' };
    const drive = { id: 'drive-id', date: '2026-05-01', flightNumber: 'AC0870', totalTime: 6, _lastModified: '2027-01-05T00:00:00Z' };
    const remote = { ...mkRec('2026', [drive]), manifest: { ofpFlightIds: ['drive-id'], bpDates: [] } };
    const body = { ...remote, contentHash: contentHash(remote) };
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const dec = decodeURIComponent(url);
      if (dec.includes("'folder' in parents")) return { ok: true, json: async () => ({ files: [{ id: 'yj', name: 'year.json' }, { id: 'oj', name: 'ofp-drive-id.pdf' }] }) };
      if (url.includes('/files/yj?alt=media')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer };
      if (url.includes('/files/oj?alt=media')) return { ok: true, arrayBuffer: async () => PDF.slice().buffer };
      return { ok: true, json: async () => ({ files: [] }) };
    }));
    let stored = mkRec('2026', [local]);
    idb.getArchiveYear.mockImplementation(async () => stored);
    idb.saveArchiveYear.mockImplementation(async (r) => { stored = r; });
    idb.saveOFP.mockClear();
    idb.getAllOFPFlightIds.mockImplementation(async () => new Set());
    await downloadYear({ year: '2026', folderId: 'folder' });
    expect(idb.saveOFP).toHaveBeenCalledWith('local-id', expect.objectContaining({ fileName: 'ofp-local-id.pdf' }));
    expect(stored.manifest.ofpFlightIds).toContain('local-id');
    // an OFP the device already has stays
    idb.saveOFP.mockClear();
    idb.getAllOFPFlightIds.mockImplementation(async () => new Set(['local-id']));
    await downloadYear({ year: '2026', folderId: 'folder' });
    expect(idb.saveOFP).not.toHaveBeenCalled();
  });
});
