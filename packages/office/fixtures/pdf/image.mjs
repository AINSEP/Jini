import { crc32, deflateSync } from 'node:zlib';

function chunk({ type, data }) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(type, 4, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));
  return Buffer.concat([header, data, checksum]);
}

function scanPixel({ x, y }) {
  if (x < 12 || y < 10 || y > 140) return 246;
  if (x < 100 + 11 * (Math.floor(y / 11) % 5) && y % 11 < 3 && x % 7 < 5) return 40;
  return 246 + (x * y) % 8;
}

export function scanImage({ width = 210, height = 160 } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const pixels = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels[y * (width + 1) + x + 1] = scanPixel({ x, y });
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk({ type: 'IHDR', data: header }),
    chunk({ type: 'IDAT', data: deflateSync(pixels) }),
    chunk({ type: 'IEND', data: Buffer.alloc(0) }),
  ]);
}
