import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '../../../__tests__/fetch-query-support.js';
import { createMemoryMediaApi } from '../../adapters/memory.js';
import { MediaCard } from '../components/MediaCard.js';
import { formatUploadDate } from '../../rules.js';
afterEach(cleanup);
it('shows the size and upload date together on a media card', async () => {
  const api = createMemoryMediaApi({});
  const asset = await api.upload({ filename: 'photo.png', contentType: 'image/png', dataBase64: 'aGVsbG8=' });
  render(<MediaCard api={api} item={{ ...asset, byteSize: 1258291, createdAt: '2026-10-04T23:30:00Z' }} />);
  expect(screen.getByText('1.2 MB')).toBeVisible();
  expect(screen.getByText('Oct 4, 2026')).toBeVisible();
  expect(screen.getByText('Oct 4, 2026').closest('p')).toHaveTextContent('1.2 MB · Oct 4, 2026');
  expect(screen.getByText('Oct 4, 2026')).toHaveAttribute('datetime', '2026-10-04T23:30:00Z');
  const details = screen.getByText('Oct 4, 2026').closest('p')!;
  expect(details).not.toHaveAttribute('title');
  Object.defineProperties(details, { clientWidth: { value: 80 }, scrollWidth: { value: 120 } });
  fireEvent(window, new Event('resize'));
  expect(details).toHaveAttribute('title', '1.2 MB · Oct 4, 2026');
});
it('shows only the date in the overflow tooltip when the asset size is unknown', async () => {
  const api = createMemoryMediaApi({});
  const asset = await api.upload({ filename: 'photo.png', contentType: 'image/png', dataBase64: 'aGVsbG8=' });
  const { byteSize: _byteSize, ...legacyAsset } = asset;
  render(<MediaCard api={api} item={{ ...legacyAsset, createdAt: '2026-10-04T23:30:00Z' }} />);
  const details = screen.getByText('Oct 4, 2026').closest('p')!;
  Object.defineProperties(details, { clientWidth: { value: 80 }, scrollWidth: { value: 120 } });
  fireEvent(window, new Event('resize'));
  expect(details).toHaveAttribute('title', 'Oct 4, 2026');
});
it('offers a title tooltip only while the name overflows', async () => {
  const api = createMemoryMediaApi({});
  const asset = await api.upload({ filename: 'photo.png', contentType: 'image/png', dataBase64: 'aGVsbG8=' });
  render(<MediaCard api={api} item={asset} />);
  const heading = screen.getByRole('heading', { name: asset.title });
  expect(heading).not.toHaveAttribute('title');
  let width = 80;
  Object.defineProperties(heading, { clientWidth: { get: () => width }, scrollWidth: { value: 120 } });
  fireEvent(window, new Event('resize'));
  expect(heading).toHaveAttribute('title', asset.title);
  width = 120;
  fireEvent(window, new Event('resize'));
  expect(heading).not.toHaveAttribute('title');
});
it('formats dates by locale and omits invalid legacy dates', () => {
  expect(formatUploadDate({ createdAt: '2026-10-04T00:00:00Z' }, { locale: 'de-DE' })).toBe('4. Okt. 2026');
  expect(formatUploadDate({ createdAt: '' })).toBeNull();
  expect(formatUploadDate({ createdAt: 'invalid' })).toBeNull();
});
it('formats the upload day in the owner time zone: a 23:30 local upload on the previous UTC day shows the local day', () => {
  // 2026-10-04T06:30Z is 23:30 on Oct 3 in Los Angeles (PDT, UTC-7): the owner uploaded it on Oct 3.
  expect(formatUploadDate({ createdAt: '2026-10-04T06:30:00Z' }, { viewerTimeZone: 'America/Los_Angeles' })).toBe('Oct 3, 2026');
  expect(formatUploadDate({ createdAt: '2026-10-04T06:30:00Z' }, { viewerTimeZone: 'UTC' })).toBe('Oct 4, 2026');
});
