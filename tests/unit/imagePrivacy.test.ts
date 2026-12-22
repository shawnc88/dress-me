import { describe, expect, it } from 'vitest';
import { stripPhotoMetadata } from '../../server/src/utils/imagePrivacy';

const seg = (m: number, body: Buffer) => {
  const h = Buffer.from([0xff, m, 0, 0]);
  h.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([h, body]);
};
const exif = Buffer.concat([
  Buffer.from('Exif\0\0', 'latin1'),
  Buffer.from('49492a0008000000010012010300010000000600000000000000', 'hex'),
  Buffer.from('GPS-SECRET'),
]);
const scan = Buffer.concat([seg(0xda, Buffer.from([1, 2])), Buffer.from([9, 8, 0xff, 0, 7, 0xff, 0xd9])]);
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]), seg(0xe1, exif), seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0GPS-SECRET')),
  seg(0xe2, Buffer.from('ICC_PROFILE\0keep')), seg(0xdb, Buffer.from('table')), scan, Buffer.from('second photo GPS-SECRET'),
]);

describe('stripPhotoMetadata', () => {
  it('removes location from a JPEG and keeps pixels, colour and orientation', () => {
    const out = stripPhotoMetadata(jpeg);
    expect(out.includes('GPS-SECRET')).toBe(false);
    expect(out.includes('ICC_PROFILE')).toBe(true);
    expect(out.subarray(-scan.length).equals(scan)).toBe(true);
    expect(out.includes(Buffer.from('011200030000000100060000', 'hex'))).toBe(true);
    expect(stripPhotoMetadata(out).equals(out)).toBe(true);
  });
  it('leaves files it cannot read alone', () => {
    const junk = Buffer.from('not a picture at all');
    expect(stripPhotoMetadata(junk)).toBe(junk);
    const cut = jpeg.subarray(0, 40);
    expect(stripPhotoMetadata(cut)).toBe(cut);
  });
});
