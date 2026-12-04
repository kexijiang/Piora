import { PREVIEW_SLIDE_LIMIT, type PptPresentationPreview, type PptSlide } from "./pptx-types";

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const MAX_STREAM_BYTES = 24 * 1024 * 1024;
const MAX_TEXT_CHARS_PER_SLIDE = 16_384;
const MAX_LINES_PER_SLIDE = 256;

// MS-PPT record types (ECMA / [MS-PPT] specification)
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0;
const RT_SLIDE_PERSIST_ATOM = 0x03f3;
const RT_TEXT_HEADER_ATOM = 0x0f9f;
const RT_TEXT_CHARS_ATOM = 0x0fa0;
const RT_TEXT_BYTES_ATOM = 0x0fa8;
const RT_SLIDE = 0x03ee;
const RT_NOTES = 0x03f0;
const RT_MAIN_MASTER = 0x03f8;
const RT_DOCUMENT = 0x03e8;
const RT_USER_EDIT = 0x0ff5;
const RT_CURRENT_USER = 0x0ff6;
const RT_PERSIST_DIRECTORY = 0x1772;
const RT_CLIENT_TEXT_BOX = 0xf00d;

export function isOle2Buffer(buf: Buffer): boolean {
  if (buf.length < 512) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (buf[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
}

interface OleDirectoryEntry {
  name: string;
  objectType: number;
  startSector: number;
  size: number;
}

function readChain(
  buf: Buffer,
  startSector: number,
  fat: number[],
  sectorSize: number,
  maxBytes: number,
): Buffer {
  const chunks: Buffer[] = [];
  const visited = new Set<number>();
  let sector = startSector;
  let total = 0;
  while (sector >= 0 && sector < fat.length && sector !== ENDOFCHAIN && sector !== FREESECT) {
    if (visited.has(sector)) break;
    visited.add(sector);
    const offset = (sector + 1) * sectorSize;
    if (offset + sectorSize > buf.length) break;
    chunks.push(buf.subarray(offset, offset + sectorSize));
    total += sectorSize;
    if (total >= maxBytes) break;
    sector = fat[sector];
  }
  return Buffer.concat(chunks, Math.min(total, maxBytes));
}

function readMiniChain(
  miniStream: Buffer,
  startSector: number,
  miniFat: number[],
  miniSectorSize: number,
  size: number,
): Buffer {
  const chunks: Buffer[] = [];
  const visited = new Set<number>();
  let sector = startSector;
  let total = 0;
  while (sector >= 0 && sector < miniFat.length && sector !== ENDOFCHAIN && sector !== FREESECT && total < size) {
    if (visited.has(sector)) break;
    visited.add(sector);
    const offset = sector * miniSectorSize;
    if (offset < 0 || offset + miniSectorSize > miniStream.length) break;
    chunks.push(miniStream.subarray(offset, offset + miniSectorSize));
    total += miniSectorSize;
    sector = miniFat[sector];
  }
  return Buffer.concat(chunks).subarray(0, size);
}

function openOle2(buf: Buffer): ((targetName: string) => Buffer | null) | null {
  if (!isOle2Buffer(buf)) return null;

  const major = buf.readUInt16LE(26);
  const byteOrder = buf.readUInt16LE(28);
  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  if (byteOrder !== 0xfffe || miniSectorShift !== 6 ||
      !((major === 3 && sectorShift === 9) || (major === 4 && sectorShift === 12))) return null;
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (buf.length % sectorSize !== 0) return null;
  const sectorCount = buf.length / sectorSize - 1;

  const numFatSectors = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const numMiniFatSectors = buf.readUInt32LE(64);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);
  const fatEntriesPerSector = sectorSize / 4;
  if (miniStreamCutoff !== 4096 || numFatSectors > sectorCount ||
      numMiniFatSectors > sectorCount || numDifatSectors > sectorCount) return null;

  // Collect FAT sector IDs from header DIFAT (109 entries starting at byte 76) + DIFAT chain.
  const fatSectors = new Set<number>();
  for (let i = 0; i < 109; i++) {
    const sid = buf.readUInt32LE(76 + i * 4);
    if (sid < sectorCount) fatSectors.add(sid);
  }
  let difatSector = firstDifatSector;
  const seenDifat = new Set<number>();
  for (let d = 0; d < numDifatSectors; d++) {
    if (difatSector >= sectorCount || seenDifat.has(difatSector)) return null;
    seenDifat.add(difatSector);
    const offset = (difatSector + 1) * sectorSize;
    for (let i = 0; i < fatEntriesPerSector - 1; i++) {
      const sid = buf.readUInt32LE(offset + i * 4);
      if (sid < sectorCount) fatSectors.add(sid);
    }
    difatSector = buf.readUInt32LE(offset + sectorSize - 4);
  }
  if (fatSectors.size !== numFatSectors || fatSectors.size === 0) return null;

  // Sector IDs outside the file can never form a readable chain.
  const fat: number[] = [];
  for (const sid of fatSectors) {
    const offset = (sid + 1) * sectorSize;
    for (let i = 0; i < fatEntriesPerSector && fat.length < sectorCount; i++) {
      fat.push(buf.readUInt32LE(offset + i * 4));
    }
  }
  if (fat.length === 0) return null;

  const dirStream = readChain(buf, firstDirSector, fat, sectorSize, 4 * 1024 * 1024);
  const entries: OleDirectoryEntry[] = [];
  for (let offset = 0; offset + 128 <= dirStream.length; offset += 128) {
    const nameLen = dirStream.readUInt16LE(offset + 64);
    const objectType = dirStream[offset + 66];
    if (objectType === 0 || nameLen < 2 || nameLen > 64 || nameLen % 2 !== 0) continue;
    const name = dirStream.subarray(offset, offset + nameLen - 2).toString("utf16le");
    const startSector = dirStream.readUInt32LE(offset + 116);
    const size = major === 4 && dirStream.readUInt32LE(offset + 124) !== 0
      ? Number.POSITIVE_INFINITY
      : dirStream.readUInt32LE(offset + 120);
    entries.push({ name, objectType, startSector, size });
  }

  const rootEntry = entries.find((e) => e.objectType === 5);
  return (targetName) => {
    const match = entries.find((e) => e.objectType === 2 && e.name.toLowerCase() === targetName.toLowerCase());
    if (!match || match.size === 0 || match.size > MAX_STREAM_BYTES || match.size > buf.length) return null;

    let stream: Buffer;
    if (match.size < miniStreamCutoff) {
      if (!rootEntry || rootEntry.size > buf.length || numMiniFatSectors === 0) return null;
      const miniStream = readChain(buf, rootEntry.startSector, fat, sectorSize, rootEntry.size);
      const miniFatBuf = readChain(buf, firstMiniFatSector, fat, sectorSize, numMiniFatSectors * sectorSize);
      const miniFat: number[] = [];
      for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) miniFat.push(miniFatBuf.readUInt32LE(i));
      stream = readMiniChain(miniStream, match.startSector, miniFat, miniSectorSize, match.size);
    } else {
      stream = readChain(buf, match.startSector, fat, sectorSize, match.size);
    }
    return stream.length === match.size ? stream : null;
  };
}

function readRecord(stream: Buffer, offset: number, limit = stream.length) {
  if (offset < 0 || offset + 8 > limit) return null;
  const start = offset + 8;
  const end = start + stream.readUInt32LE(offset + 4);
  if (end > limit) return null;
  const versionAndInstance = stream.readUInt16LE(offset);
  return {
    type: stream.readUInt16LE(offset + 2), instance: versionAndInstance >> 4,
    container: (versionAndInstance & 0x0f) === 0x0f, start, end,
  };
}

function readCurrentEdit(stream: Buffer, currentUser: Buffer) {
  const user = readRecord(currentUser, 0);
  const invalid = () => new Error("Invalid legacy PowerPoint edit history");
  if (user?.type !== RT_CURRENT_USER || user.end - user.start < 12) throw invalid();
  if (currentUser.readUInt32LE(user.start + 4) !== 0xe391c05f) {
    throw new Error("Invalid or encrypted legacy PowerPoint presentation");
  }
  let offset = currentUser.readUInt32LE(user.start + 8);
  let documentId: number | undefined;
  const offsets = new Map<number, number>();
  const seenDirectories = new Set<number>();
  let recordCount = 0;

  do {
    const edit = readRecord(stream, offset);
    if (edit?.type !== RT_USER_EDIT || edit.end - edit.start < 28) throw invalid();
    documentId ??= stream.readUInt32LE(edit.start + 16);
    const previousEdit = stream.readUInt32LE(edit.start + 8);
    const directoryOffset = stream.readUInt32LE(edit.start + 12);
    if (previousEdit >= offset || directoryOffset >= offset || seenDirectories.has(directoryOffset) ||
        seenDirectories.size >= 4096) throw invalid();
    seenDirectories.add(directoryOffset);
    const directory = readRecord(stream, directoryOffset, offset);
    if (directory?.type !== RT_PERSIST_DIRECTORY) throw invalid();
    for (let pos = directory.start; pos < directory.end;) {
      if (pos + 4 > directory.end) throw invalid();
      const entry = stream.readUInt32LE(pos);
      const id = entry & 0x000fffff;
      const count = entry >>> 20;
      pos += 4;
      recordCount += count;
      if (count === 0 || pos + count * 4 > directory.end || recordCount > 100_000) throw invalid();
      for (let index = 0; index < count; index++, pos += 4) {
        const partOffset = stream.readUInt32LE(pos);
        if (partOffset < previousEdit || partOffset >= directoryOffset) throw invalid();
        // Edits are visited newest first, so older saves cannot replace a live object.
        if (!offsets.has(id + index)) offsets.set(id + index, partOffset);
      }
    }
    offset = previousEdit;
  } while (offset !== 0);

  const documentOffset = offsets.get(documentId);
  const document = documentOffset === undefined ? null : readRecord(stream, documentOffset);
  if (document?.type !== RT_DOCUMENT || !document.container) throw invalid();
  return { document, offsets };
}

interface LegacyTextBlock {
  textType: number; // 0=title, 1=body, 2=notes, 4=other, 5=centerBody, 6=centerTitle, 7=halfBody, 8=quarterBody
  text: string;
}

interface LegacySlideText {
  blocks: LegacyTextBlock[];
  chars: number;
  persistId?: number;
}

function cleanLegacyText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/\x0b/g, "\n")
    .replace(/[\x00-\x08\x0e-\x1f]/g, "")
    .trim();
}

function extractSlidesFromPptStream(stream: Buffer, currentUser: Buffer | null): LegacySlideText[] {
  const slideGroups: LegacySlideText[] = [];
  const standaloneSlides: LegacySlideText[] = [];

  const addText = (slide: LegacySlideText, type: number, start: number, end: number, unicode: boolean) => {
    const budget = MAX_TEXT_CHARS_PER_SLIDE - slide.chars;
    if (budget <= 0 || slide.blocks.length >= MAX_LINES_PER_SLIDE) return;
    const text = cleanLegacyText(stream.toString(unicode ? "utf16le" : "latin1", start, Math.min(end, start + budget * (unicode ? 2 : 1))));
    if (text) {
      slide.blocks.push({ textType: type, text });
      slide.chars += text.length;
    }
  };

  const walk = (start: number, end: number, depth: number, currentGroup: LegacySlideText | null) => {
    if (depth > 16) return;
    let offset = start;
    let currentTextType = 4;

    while (offset + 8 <= end) {
      const record = readRecord(stream, offset, end);
      if (!record) break;
      const { type: recType, instance, container: isContainer, start: bodyStart, end: bodyEnd } = record;
      if (recType === RT_MAIN_MASTER || recType === RT_NOTES) {
        offset = bodyEnd;
        continue;
      }

      if (recType === RT_SLIDE_LIST_WITH_TEXT && isContainer) {
        // Instance 0 = slides, instance 1 = masters, instance 2 = notes.
        if (instance === 0) {
          let innerOffset = bodyStart;
          let group: LegacySlideText | null = null;
          let textType = 4;
          while (innerOffset + 8 <= bodyEnd) {
            const iv = stream.readUInt16LE(innerOffset);
            const it = stream.readUInt16LE(innerOffset + 2);
            const il = stream.readUInt32LE(innerOffset + 4);
            const ibs = innerOffset + 8;
            const ibe = ibs + il;
            if (ibe > bodyEnd) break;
            if (it === RT_SLIDE_PERSIST_ATOM && ibe - ibs >= 4) {
              if (slideGroups.length > PREVIEW_SLIDE_LIMIT) break;
              group = { blocks: [], chars: 0, persistId: stream.readUInt32LE(ibs) };
              slideGroups.push(group);
              textType = 4;
            } else if (it === RT_TEXT_HEADER_ATOM && ibe - ibs >= 4) {
              textType = stream.readUInt32LE(ibs);
            } else if (group && (it === RT_TEXT_CHARS_ATOM || it === RT_TEXT_BYTES_ATOM)) {
              addText(group, textType, ibs, ibe, it === RT_TEXT_CHARS_ATOM);
            }
            if ((iv & 0x0f) === 0x0f && it !== RT_SLIDE_PERSIST_ATOM && it !== RT_TEXT_CHARS_ATOM && it !== RT_TEXT_BYTES_ATOM) {
              walk(ibs, ibe, depth + 1, group);
            }
            innerOffset = ibe;
          }
        }
        offset = bodyEnd;
        continue;
      }

      if (recType === RT_SLIDE && isContainer && currentGroup === null) {
        if (standaloneSlides.length <= PREVIEW_SLIDE_LIMIT) {
          const slideGroup: LegacySlideText = { blocks: [], chars: 0 };
          standaloneSlides.push(slideGroup);
          walk(bodyStart, bodyEnd, depth + 1, slideGroup);
        }
        offset = bodyEnd;
        continue;
      }

      if (recType === RT_TEXT_HEADER_ATOM && bodyEnd - bodyStart >= 4) {
        currentTextType = stream.readUInt32LE(bodyStart);
      } else if (currentGroup && (recType === RT_TEXT_CHARS_ATOM || recType === RT_TEXT_BYTES_ATOM)) {
        addText(currentGroup, currentTextType, bodyStart, bodyEnd, recType === RT_TEXT_CHARS_ATOM);
      } else if (recType === RT_CLIENT_TEXT_BOX || isContainer) {
        walk(bodyStart, bodyEnd, depth + 1, currentGroup);
      }

      offset = bodyEnd;
    }
  };

  if (!currentUser) {
    walk(0, stream.length, 0, null);
    return slideGroups.length > 0 ? slideGroups : standaloneSlides;
  }

  const { document, offsets } = readCurrentEdit(stream, currentUser);
  walk(document.start, document.end, 0, null);
  for (const slide of slideGroups) {
    const address = slide.persistId === undefined ? undefined : offsets.get(slide.persistId);
    const record = address === undefined ? null : readRecord(stream, address);
    if (record?.type !== RT_SLIDE || !record.container) continue;
    const previousCount = slide.blocks.length;
    walk(record.start, record.end, 0, slide);
    const knownText = new Set(slide.blocks.slice(0, previousCount).map((block) => block.text));
    slide.blocks = slide.blocks.filter((block, index) => index < previousCount || !knownText.has(block.text));
  }
  return slideGroups;
}

export function parseLegacyPptBuffer(buf: Buffer, fileName: string): PptPresentationPreview {
  const readStream = openOle2(buf);
  const pptStream = readStream?.("PowerPoint Document");
  if (!readStream || !pptStream) {
    throw new Error("Unable to read legacy PowerPoint (.ppt) binary document stream");
  }

  const rawSlides = extractSlidesFromPptStream(pptStream, readStream("Current User"));
  const truncated = rawSlides.length > PREVIEW_SLIDE_LIMIT;
  const limited = rawSlides.slice(0, PREVIEW_SLIDE_LIMIT);

  const slideWidth = 1280;
  const slideHeight = 720;

  const slides: PptSlide[] = limited.map((entry, idx) => {
    const titleBlock = entry.blocks.find((b) => b.textType === 0 || b.textType === 6) ?? entry.blocks[0];
    const bodyBlocks = entry.blocks.filter((b) => b !== titleBlock);
    const elements: PptSlide["elements"] = [];

    if (titleBlock) {
      const isCover = bodyBlocks.length === 0 || titleBlock.textType === 6;
      elements.push({
        kind: "shape",
        geometry: "rect",
        x: 84,
        y: isCover ? 220 : 64,
        width: slideWidth - 168,
        height: isCover ? 220 : 108,
        fill: null,
        stroke: null,
        textBody: {
          verticalAlign: isCover ? "middle" : "top",
          paragraphs: titleBlock.text.split("\n", MAX_LINES_PER_SLIDE).map((line) => ({
            align: isCover ? "center" : "left",
            runs: [{ text: line, fontSize: isCover ? 42 : 34, bold: true, color: "#111827" }],
          })),
        },
      });
    }

    if (bodyBlocks.length > 0) {
      const paragraphs = bodyBlocks.flatMap((block) =>
        block.text
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => ({
            align: "left" as const,
            bullet: bodyBlocks.length > 1 || block.text.includes("\n") ? "•" : undefined,
            spaceAfter: 10,
            lineHeight: 1.45,
            runs: [{ text: line, fontSize: 22, color: "#334155" }],
          })),
      ).slice(0, MAX_LINES_PER_SLIDE);
      elements.push({
        kind: "shape",
        geometry: "rect",
        x: 84,
        y: 196,
        width: slideWidth - 168,
        height: slideHeight - 252,
        fill: null,
        stroke: null,
        textBody: {
          verticalAlign: "top",
          paragraphs,
        },
      });
    }

    return {
      index: idx + 1,
      background: { kind: "solid", color: "#ffffff" },
      elements,
      notes: "",
    };
  });

  const warnings = [
    "legacyPptTextMode",
    ...(slides.length === 0 ? ["emptyPresentation"] : []),
    ...(truncated ? [`truncatedSlides:${PREVIEW_SLIDE_LIMIT}`] : []),
  ];

  return {
    format: "ppt",
    fileName,
    slideWidth,
    slideHeight,
    slides,
    media: {},
    warnings,
    truncated,
  };
}
