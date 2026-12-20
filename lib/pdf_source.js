/*
PDFSource - reads an external PDF so its pages can be placed in a document
*/

import fs from '#fs';
import {
  PDFDocument as PDFLibDocument,
  PDFArray,
  PDFName,
  PDFNumber,
} from 'pdf-lib';
import { fromBase64 } from './binary';

const BOXES = {
  media: 'MediaBox',
  crop: 'CropBox',
  trim: 'TrimBox',
  bleed: 'BleedBox',
  art: 'ArtBox',
};

// Where a box the page does not set falls back to (ISO 32000-1, table 30).
// Only the media and crop boxes are inherited from the page tree; a trim,
// bleed or art box on a parent Pages node does not apply to its pages.
const FALLBACK = {
  crop: 'media',
  trim: 'crop',
  bleed: 'crop',
  art: 'crop',
};
const INHERITED = { media: true, crop: true };

// Everything pdfkit accepts for an image, so addPdf takes the same inputs
const toBytes = (src) => {
  if (typeof src === 'string') {
    const match = /^data:.+?;base64,(.*)$/.exec(src);
    if (match) {
      return fromBase64(match[1]);
    }
    // #fs reads registered files in the browser and paths in node
    src = fs.readFileSync(src);
  }

  // Duck typed on purpose: instanceof is unreliable across realms - jsdom
  // against node under jest, preload against page in Electron.
  if (src && typeof src.byteLength === 'number') {
    if (src.buffer && typeof src.byteOffset === 'number') {
      // Buffer, or any other typed array view, without copying
      return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    }
    return new Uint8Array(src);
  }

  throw new Error(
    'PDFSource needs a path, a Uint8Array, an ArrayBuffer or a data URL',
  );
};

class PDFSource {
  static async open(src) {
    let document;
    try {
      document = await PDFLibDocument.load(toBytes(src), {
        updateMetadata: false,
      });
    } catch (error) {
      if (/encrypt/i.test(error.message)) {
        throw new Error(
          'Cannot place an encrypted PDF. Remove the encryption first.',
          { cause: error },
        );
      }
      throw error;
    }

    return new PDFSource(document);
  }

  constructor(document) {
    this.document = document;
    this.context = document.context;
  }

  get pageCount() {
    return this.document.getPageCount();
  }

  node(pageIndex = 0) {
    if (
      !Number.isInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= this.pageCount
    ) {
      throw new Error(
        `page ${pageIndex} is out of range, the PDF has ${this.pageCount} page(s)`,
      );
    }

    return this.document.getPage(pageIndex).node;
  }

  rotation(pageIndex = 0) {
    const node = this.node(pageIndex);
    const rotate = node.Rotate && node.Rotate();
    const degrees = rotate ? rotate.asNumber() : 0;
    return ((degrees % 360) + 360) % 360;
  }

  // A page box in PDF points and in the source's own user space, before the
  // page's /Rotate: the rectangle a placed page occupies. A box the page does
  // not set falls back as a viewer does, the crop box to the media box and the
  // others to the crop box.
  box(pageIndex = 0, box = 'crop') {
    const entry = BOXES[box];
    if (!entry) {
      throw new Error(`unknown box ${box}`);
    }

    const node = this.node(pageIndex);
    const name = PDFName.of(entry);
    const value = INHERITED[box]
      ? node.getInheritableAttribute(name)
      : node.get(name);
    const array = this.context.lookup(value);
    const numbers =
      array instanceof PDFArray
        ? array.asArray().map((item) => {
            const number = this.context.lookup(item);
            return number instanceof PDFNumber ? number.asNumber() : NaN;
          })
        : null;

    // Missing or malformed: a box needs four numbers
    if (
      !numbers ||
      numbers.length !== 4 ||
      !numbers.every((n) => Number.isFinite(n))
    ) {
      if (box === 'media') {
        throw new Error(`page ${pageIndex} has no usable MediaBox`);
      }
      return this.box(pageIndex, FALLBACK[box]);
    }

    const [x0, y0, x1, y1] = numbers;
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      width: Math.abs(x1 - x0),
      height: Math.abs(y1 - y0),
    };
  }

  // What the page looks like once its own /Rotate is applied
  size(pageIndex = 0, box = 'crop') {
    const { width, height } = this.box(pageIndex, box);
    const quarterTurn = this.rotation(pageIndex) % 180 !== 0;

    return quarterTurn ? { width: height, height: width } : { width, height };
  }
}

export default PDFSource;
export { BOXES };
