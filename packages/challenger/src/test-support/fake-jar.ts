/** A zip whose central directory lists `names` (the jar reader looks at nothing else). */
export function fakeJar(names: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const name of names) {
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(Buffer.byteLength(name), 28);
    parts.push(head, Buffer.from(name, "latin1"));
  }
  const directory = Buffer.concat(parts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(0, 16);
  return Buffer.concat([directory, end]);
}
