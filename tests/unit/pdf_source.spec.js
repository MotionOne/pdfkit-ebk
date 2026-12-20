import fs from 'fs';
import PDFKitDocument from '../../lib/document';
import PDFSource from '../../lib/pdf_source';
import { PDFDocument as PDFLibDocument, PDFName, degrees } from 'pdf-lib';

const KITCHEN_SINK = 'examples/kitchen-sink.pdf';

// jsdom and node do not share a Uint8Array, so hand pdf-lib one this
// environment recognises
const asBytes = (buffer) =>
  new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

const pdfkitBytes = (options) =>
  new Promise((resolve) => {
    const document = new PDFKitDocument(options);
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.text('hello', 40, 40);
    document.end();
  });

describe('PDFSource.open', () => {
  test('opens a PDF from a file path', async () => {
    const source = await PDFSource.open(KITCHEN_SINK);

    expect(source.pageCount).toBe(4);
  });

  test('opens a PDF from a Buffer', async () => {
    const source = await PDFSource.open(fs.readFileSync(KITCHEN_SINK));

    expect(source.pageCount).toBe(4);
  });

  test('opens a PDF from a Uint8Array', async () => {
    const source = await PDFSource.open(asBytes(fs.readFileSync(KITCHEN_SINK)));

    expect(source.pageCount).toBe(4);
  });

  test('refuses an encrypted PDF with a clear message', async () => {
    const encrypted = await pdfkitBytes({ userPassword: 'secret' });

    await expect(PDFSource.open(encrypted)).rejects.toThrow(/encrypted/i);
  });

  test('refuses something that is not a PDF', async () => {
    await expect(PDFSource.open(Buffer.from('not a pdf'))).rejects.toThrow();
  });
});

describe('PDFSource geometry', () => {
  test('reports the page size in points', async () => {
    const source = await PDFSource.open(KITCHEN_SINK);

    expect(source.size(0)).toEqual({ width: 612, height: 792 });
  });

  test('reports the requested box', async () => {
    const document = await PDFLibDocument.create();
    const page = document.addPage([600, 800]);
    page.setTrimBox(20, 30, 500, 700);

    const source = await PDFSource.open(await document.save());

    expect(source.size(0, 'media')).toEqual({ width: 600, height: 800 });
    expect(source.size(0, 'trim')).toEqual({ width: 500, height: 700 });
  });

  test('falls back to the media box when the requested box is absent', async () => {
    const source = await PDFSource.open(KITCHEN_SINK);

    expect(source.size(0, 'trim')).toEqual({ width: 612, height: 792 });
  });

  test('reports where the box sits, not only its size', async () => {
    const document = await PDFLibDocument.create();
    const page = document.addPage([600, 800]);
    page.setTrimBox(20, 30, 500, 700);

    const source = await PDFSource.open(await document.save());

    expect(source.box(0, 'trim')).toEqual({
      x: 20,
      y: 30,
      width: 500,
      height: 700,
    });
  });

  test('normalises a box given with its corners swapped', async () => {
    const document = await PDFLibDocument.create();
    const page = document.addPage([600, 800]);
    page.node.set(
      PDFName.of('TrimBox'),
      document.context.obj([520, 730, 20, 30]),
    );

    const source = await PDFSource.open(await document.save());

    expect(source.box(0, 'trim')).toEqual({
      x: 20,
      y: 30,
      width: 500,
      height: 700,
    });
  });

  test('reads a box stored as an indirect object', async () => {
    const document = await PDFLibDocument.create();
    const page = document.addPage([600, 800]);
    const rect = document.context.register(
      document.context.obj([20, 30, 520, 730]),
    );
    page.node.set(PDFName.of('TrimBox'), rect);

    const source = await PDFSource.open(await document.save());

    expect(source.box(0, 'trim')).toEqual({
      x: 20,
      y: 30,
      width: 500,
      height: 700,
    });
  });

  test('falls back to the crop box when the trim, bleed or art box is absent', async () => {
    const document = await PDFLibDocument.create();
    document.addPage([600, 800]).setCropBox(10, 10, 300, 400);

    const source = await PDFSource.open(await document.save());
    const crop = { x: 10, y: 10, width: 300, height: 400 };

    expect(source.box(0, 'trim')).toEqual(crop);
    expect(source.box(0, 'bleed')).toEqual(crop);
    expect(source.box(0, 'art')).toEqual(crop);
  });

  test('inherits the crop box from the page tree', async () => {
    const document = await PDFLibDocument.create();
    document.addPage([600, 800]);
    document.catalog
      .Pages()
      .set(PDFName.of('CropBox'), document.context.obj([10, 10, 310, 410]));

    const source = await PDFSource.open(await document.save());

    expect(source.box(0, 'crop')).toEqual({
      x: 10,
      y: 10,
      width: 300,
      height: 400,
    });
  });

  test('does not inherit the trim box from the page tree', async () => {
    const document = await PDFLibDocument.create();
    document.addPage([600, 800]);
    document.catalog
      .Pages()
      .set(PDFName.of('TrimBox'), document.context.obj([20, 30, 520, 730]));

    const source = await PDFSource.open(await document.save());

    expect(source.box(0, 'trim')).toEqual({
      x: 0,
      y: 0,
      width: 600,
      height: 800,
    });
  });

  test('ignores a malformed box and falls back', async () => {
    const document = await PDFLibDocument.create();
    const page = document.addPage([600, 800]);
    page.node.set(PDFName.of('TrimBox'), document.context.obj([20, 30, 520]));
    page.node.set(
      PDFName.of('BleedBox'),
      document.context.obj([0, 0, '/x', 1]),
    );

    const source = await PDFSource.open(await document.save());
    const media = { x: 0, y: 0, width: 600, height: 800 };

    expect(source.box(0, 'trim')).toEqual(media);
    expect(source.box(0, 'bleed')).toEqual(media);
  });

  test('rejects an unknown box', async () => {
    const source = await PDFSource.open(KITCHEN_SINK);

    expect(() => source.box(0, 'paper')).toThrow(/unknown box/);
  });

  test('reports the page rotation', async () => {
    const document = await PDFLibDocument.create();
    document.addPage([600, 800]).setRotation(degrees(90));

    const source = await PDFSource.open(await document.save());

    expect(source.rotation(0)).toBe(90);
  });

  test('swaps width and height for a page rotated by 90 degrees', async () => {
    const document = await PDFLibDocument.create();
    document.addPage([600, 800]).setRotation(degrees(90));

    const source = await PDFSource.open(await document.save());

    expect(source.size(0)).toEqual({ width: 800, height: 600 });
  });

  test('rejects an out of range page index', async () => {
    const source = await PDFSource.open(KITCHEN_SINK);

    expect(() => source.size(4)).toThrow(/page/i);
  });
});
