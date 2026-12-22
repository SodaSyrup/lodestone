import { inflateSync } from "node:zlib";

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

function decodeSheet(png: Buffer) {
  const width = png.readUInt32BE(16);
  if (png.toString("hex", 0, 8) !== "89504e470d0a1a0a" || png.toString("ascii", 12, 16) !== "IHDR" ||
      width !== png.readUInt32BE(20) || width < 16 || width > 2048 || width % 16 || png[26] || png[27] || png[28]) {
    throw new Error("Expected a square, non-interlaced font PNG with a 16 by 16 grid.");
  }
  const depth = png[24], type = png[25];
  const channels = [1, 0, 3, 1, 2, 0, 4][type];
  if (!channels || !(type === 3 ? [1, 2, 4, 8] : type === 0 ? [1, 2, 4, 8, 16] : [8, 16]).includes(depth)) {
    throw new Error("Unsupported font PNG format.");
  }
  const chunks: Buffer[] = [];
  let palette: Buffer | undefined;
  let transparency: Buffer | undefined;
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset);
    const tag = png.toString("ascii", offset + 4, offset + 8);
    if (offset + size + 12 > png.length) throw new Error("Truncated font PNG.");
    const data = png.subarray(offset + 8, offset + 8 + size);
    if (tag === "PLTE") palette = data;
    if (tag === "IDAT") chunks.push(data);
    if (tag === "tRNS") transparency = data;
    if (tag === "IEND") break;
    offset += size + 12;
  }

  const stride = width * channels * depth / 8;
  const step = Math.ceil(channels * depth / 8);
  const length = (stride + 1) * width;
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: length });
  if (raw.length !== length) throw new Error("Invalid font PNG size.");
  const alpha = Buffer.alloc(width * width);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < width; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    if (filter > 4) throw new Error("Invalid font PNG filter.");
    const row = raw.subarray(start + 1, start + 1 + stride);
    for (let i = 0; i < stride; i++) {
      const left = row[i - step] ?? 0, up = previous[i];
      if (filter === 1) row[i] += left;
      if (filter === 2) row[i] += up;
      if (filter === 3) row[i] += (left + up) >> 1;
      if (filter === 4) row[i] += paeth(left, up, previous[i - step] ?? 0);
    }
    previous = row;
    for (let x = 0; x < width; x++) {
      const sample = (channel: number) => {
        const bit = (x * channels + channel) * depth;
        if (depth === 16) return row.readUInt16BE(bit / 8);
        return (row[bit >> 3] >> (8 - depth - bit % 8)) & ((1 << depth) - 1);
      };
      let opacity = 255;
      if (type === 3) {
        const index = sample(0), i = index * 3;
        if (!palette || i + 2 >= palette.length) throw new Error("Invalid font PNG palette.");
        opacity = transparency ? (transparency[index] ?? 255)
          : Math.round(0.299 * palette[i] + 0.587 * palette[i + 1] + 0.114 * palette[i + 2]);
      } else if (type === 4 || type === 6) opacity = sample(channels - 1) >> (depth - 8);
      else if (transparency && sample(0) === transparency.readUInt16BE(0) &&
          (type === 0 || (sample(1) === transparency.readUInt16BE(2) && sample(2) === transparency.readUInt16BE(4)))) opacity = 0;
      alpha[y * width + x] = opacity;
    }
  }
  return { alpha, width, cellSize: width / 16 };
}

function words(...values: number[]) {
  const result = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => result.writeUInt16BE(value & 0xffff, i * 2));
  return result;
}

function aligned(size: number) {
  return (size + 3) & ~3;
}

function glyph({ alpha, width, cellSize }: ReturnType<typeof decodeSheet>, cell: number) {
  const xs: number[] = [], ys: number[] = [];
  const start = (cell >> 4) * cellSize * width + (cell % 16) * cellSize;
  const pixelUnit = 1024 / cellSize, scale = cellSize / 8;
  const lit = (x: number, y: number) => x >= 0 && x < cellSize && y >= 0 && y < cellSize &&
    alpha[start + y * width + x] > 127;
  // Each vertex stores outgoing edges in clockwise order: east, south, west, north.
  const stride = cellSize + 1;
  const edges = new Uint8Array(stride * stride);
  const steps = [1, stride, -1, -stride];
  let rightEdge = 0;
  for (let y = 0; y < cellSize; y++) {
    for (let x = 0; x < cellSize; x++) {
      if (!lit(x, y)) continue;
      rightEdge = Math.max(rightEdge, x + 1);
      const v = y * stride + x;
      if (!lit(x, y - 1)) edges[v] |= 1;
      if (!lit(x + 1, y)) edges[v + 1] |= 2;
      if (!lit(x, y + 1)) edges[v + stride + 1] |= 4;
      if (!lit(x - 1, y)) edges[v + stride] |= 8;
    }
  }

  const ends: number[] = [];
  const appendContour = (loop: number[]) => {
    for (let i = 0; i < loop.length; i++) {
      const vertex = loop[i];
      const previous = loop[(i + loop.length - 1) % loop.length];
      const next = loop[(i + 1) % loop.length];
      if (vertex - previous === next - vertex) continue;
      xs.push(Math.round((vertex % stride) * pixelUnit));
      ys.push(896 - Math.round(Math.floor(vertex / stride) * pixelUnit));
    }
    ends.push(xs.length - 1);
  };
  for (let startVertex = 0; startVertex < edges.length; startVertex++) {
    while (edges[startVertex]) {
      let v = startVertex;
      let direction = Math.log2(edges[v] & -edges[v]);
      const path: number[] = [];
      const positions = new Map<number, number>();
      do {
        positions.set(v, path.length);
        path.push(v);
        edges[v] &= ~(1 << direction);
        v += steps[direction];
        // Split a loop if a hole touches its outer boundary at one corner.
        const index = positions.get(v);
        if (index !== undefined) {
          const loop = path.splice(index);
          for (const vertex of loop) positions.delete(vertex);
          appendContour(loop);
        }
        // At diagonal contacts, turn right to stay on the same lit pixel.
        const right = (direction + 1) % 4;
        if (edges[v] & (1 << right)) direction = right;
        else if (!(edges[v] & (1 << direction))) direction = (direction + 3) % 4;
      } while (v !== startVertex);
    }
  }
  if (!xs.length) return;
  const contours = ends.length;
  const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const deltas = (points: number[]) => words(...points.map((p, i) => p - (points[i - 1] ?? 0)));
  const data = Buffer.concat([
    words(contours, ...bounds, ...ends, 0),
    Buffer.alloc(xs.length, 1), deltas(xs), deltas(ys),
  ]);
  return { data, bounds, contours, points: xs.length, advance: Math.ceil(rightEdge / scale) * 128 + 128 };
}

function characterMap(codes: number[]) {
  // One delta segment per character, followed by the required sentinel.
  const ends = [...codes, 0xffff];
  const count = ends.length, power = Math.floor(Math.log2(count));
  return words(0, 1, 3, 1, 0, 12,
    4, 16 + 8 * count, 0, 2 * count, 2 << power, power, 2 * count - (2 << power),
    ...ends, 0, ...ends, ...codes.map((code, i) => i + 1 - code), 1, ...ends.map(() => 0));
}

function names(family: string) {
  const values = [family, "Regular", family + " Regular 1.0", family, "Version 1.0", family + "-Regular"];
  const strings = values.map(value => Buffer.from(value, "utf16le").swap16());
  let offset = 0;
  const records = strings.map((str, i) => {
    const record = words(3, 1, 0x409, i + 1, str.length, offset);
    offset += str.length;
    return record;
  });
  return Buffer.concat([words(0, records.length, 6 + 12 * records.length), ...records, ...strings]);
}

function checksum(bytes: Buffer) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) sum = (sum + bytes.readUInt32BE(i)) >>> 0;
  return sum;
}

function sfnt(tables: Record<string, Buffer>) {
  const tags = Object.keys(tables).sort();
  const power = Math.floor(Math.log2(tags.length));
  let offset = 12 + tags.length * 16;
  const font = Buffer.alloc(tags.reduce((size, tag) => size + aligned(tables[tag].length), offset));
  words(1, 0, tags.length, 16 << power, power, tags.length * 16 - (16 << power)).copy(font);
  let head = 0;
  tags.forEach((tag, i) => {
    const table = tables[tag], record = 12 + i * 16;
    if (tag === "head") head = offset;
    table.copy(font, offset);
    font.write(tag, record, 4, "ascii");
    font.writeUInt32BE(checksum(font.subarray(offset, offset + aligned(table.length))), record + 4);
    font.writeUInt32BE(offset, record + 8);
    font.writeUInt32BE(table.length, record + 12);
    offset += aligned(table.length);
  });
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, head + 8);
  return font;
}

// The upper half of the vanilla sheet uses legacy cell positions, not Latin-1 order.
const latinCells = new Map([
  [0xa3, 0x9c], [0xaa, 0xa6], [0xab, 0xae], [0xac, 0xaa], [0xb0, 0xf8],
  [0xb1, 0xf1], [0xb2, 0xfd], [0xba, 0xa7], [0xbb, 0xaf], [0xf7, 0xf6],
]);

export function buildMinecraftFont(png: Buffer, asciiFallback?: Buffer) {
  const sheet = decodeSheet(png);
  const fallback = asciiFallback && decodeSheet(asciiFallback);
  const codes = [32];
  const metrics = [512, 0, 512, 0]; // Empty .notdef and space.
  const offsets = [0, 0, 0];
  const outlines: Buffer[] = [];
  let size = 0, maxPoints = 0, maxContours = 0, maxAdvance = 512, total = 512;
  let left = 1024, bottom = 896, right = 0, top = -128;
  for (let code = 33; code <= 255; code++) {
    const cell = code < 127 ? code : latinCells.get(code);
    if (cell === undefined) continue;
    const g = glyph(sheet, cell) ?? (fallback && glyph(fallback, cell));
    if (!g) continue;
    codes.push(code);
    metrics.push(g.advance, g.bounds[0]);
    total += g.advance;
    maxAdvance = Math.max(maxAdvance, g.advance);
    maxPoints = Math.max(maxPoints, g.points);
    maxContours = Math.max(maxContours, g.contours);
    left = Math.min(left, g.bounds[0]);
    bottom = Math.min(bottom, g.bounds[1]);
    right = Math.max(right, g.bounds[2]);
    top = Math.max(top, g.bounds[3]);
    outlines.push(g.data, Buffer.alloc(aligned(g.data.length) - g.data.length));
    size += aligned(g.data.length);
    offsets.push(size);
  }
  if (!size) throw new Error("The font sheet has no glyphs.");
  const count = codes.length + 1;
  const loca = Buffer.alloc(offsets.length * 4);
  offsets.forEach((value, i) => loca.writeUInt32BE(value, i * 4));
  const head = Buffer.alloc(54);
  words(1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 3, 1024).copy(head);
  const date = BigInt(Math.floor(Date.now() / 1000) + 2082844800);
  head.writeBigUInt64BE(date, 20);
  head.writeBigUInt64BE(date, 28);
  words(left, bottom, right, top, 0, 8, 2, 1, 0).copy(head, 36);
  const os2 = Buffer.alloc(96);
  words(4, Math.round(total / codes.length), 400, 5, 0, 666, 614, 0, 77, 666, 614, 0, 358, 128, 320).copy(os2);
  os2.writeUInt32BE(codes.at(-1)! > 127 ? 3 : 1, 42);
  os2.write("NONE", 58);
  words(0x40, 32, codes.at(-1)!, 896, -128, 0, 896, 128, 0, 1, 0, 0, 640, 896, 0, 32, 1).copy(os2, 62);
  return sfnt({
    "OS/2": os2, cmap: characterMap(codes), glyf: Buffer.concat(outlines), head,
    hhea: words(1, 0, 896, -128, 0, maxAdvance, left, 128, right, 1, 0, 0, 0, 0, 0, 0, 0, count),
    hmtx: words(...metrics), loca,
    maxp: words(1, 0, count, maxPoints, maxContours, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
    name: names(fallback ? "LodestoneMinecraftAlt" : "LodestoneMinecraft"),
    post: Buffer.concat([words(3, 0, 0, 0, -128, 128), Buffer.alloc(20)]),
  });
}
