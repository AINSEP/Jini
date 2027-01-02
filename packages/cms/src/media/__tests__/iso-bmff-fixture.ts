/** A tiny `.mov`/`.m4v` byte fixture: a self-consistent ftyp box naming `brand`, then a stub `mdat`. */
export function isoBmffVideoBytes(brand: string): Buffer {
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from(`ftyp${brand}`), Buffer.alloc(4), Buffer.from(brand)]);
  return Buffer.concat([ftyp, Buffer.from([0, 0, 0, 8]), Buffer.from("mdat")]);
}

/** One box: its size, its four-letter type, then its contents. */
export function isoBox(type: string, ...contents: Uint8Array[]): Buffer {
  const body = Buffer.concat(contents);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

/** An MP4 with one track for each handler (`soun`, `vide`), its movie box after the media data. */
export function mp4Bytes({ major, compatible, handlers }: { major: string; compatible: readonly string[]; handlers: readonly string[] }): Buffer {
  const tracks = handlers.map(handler => isoBox("trak", isoBox("tkhd", Buffer.alloc(84)),
    isoBox("mdia", isoBox("mdhd", Buffer.alloc(24)), isoBox("hdlr", Buffer.alloc(8), Buffer.from(handler), Buffer.alloc(13)))));
  return Buffer.concat([
    isoBox("ftyp", Buffer.from(major), Buffer.alloc(4), Buffer.from(compatible.join(""))),
    isoBox("free"), isoBox("mdat", Buffer.alloc(64, 7)), isoBox("moov", isoBox("mvhd", Buffer.alloc(100)), ...tracks),
  ]);
}
