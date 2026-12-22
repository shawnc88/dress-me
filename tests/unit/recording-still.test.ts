import { describe, expect, it } from 'vitest';
import { previewStart, recordingStill as app } from '../../client/src/lib/recordingStill';
import { recordingStill as server } from '../../server/src/utils/recordingStill';

describe.each([['app', app], ['server', server]])('still of a recorded show (%s)', (_n, still) => {
  it('never names a second, so it is not the grey start and never past the end', () => {
    const want = 'https://image.mux.com/abc123/thumbnail.jpg?width=240&height=426';
    expect(still('abc123', 'width=240&height=426')).toBe(want);
    expect(still('https://stream.mux.com/abc123.m3u8', 'width=240&height=426')).toBe(want);
    expect(still('https://stream.mux.com/abc123.m3u8')).toBe('https://image.mux.com/abc123/thumbnail.jpg?width=720');
  });
  it('is nothing without a Mux recording', () => {
    for (const x of [null, undefined, '', 'https://example.com/a.m3u8']) expect(still(x)).toBeNull();
  });
});

it('a preview skips the start only when the show is long enough', () => {
  expect([0, 20, 59, 60, 3600].map(previewStart)).toEqual([0, 0, 0, 15, 15]);
});
