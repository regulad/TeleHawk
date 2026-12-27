// Draws a skin's art, PDF or bitmap, at the size it is shown.
import type { PDFDocumentProxy } from 'pdfjs-dist';

// Delta's own skins are PDFs, which only Safari draws by itself. pdf.js is loaded when one is first
// shown. Its legacy build carries polyfills for browsers older than the newest.
async function pdfjs() {
  const library = await import('pdfjs-dist/legacy/build/pdf.mjs');
  library.GlobalWorkerOptions.workerSrc = new URL('pdf-worker.js', document.baseURI).href;
  return library;
}

const documents = new WeakMap<Uint8Array, Promise<PDFDocumentProxy>>();

function open(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  let found = documents.get(bytes);
  if (!found) {
    // A copy, since pdf.js hands the buffer to its worker. WebAssembly is off: the page's content
    // security policy forbids compiling it, and only rare image formats would use it.
    found = pdfjs().then((library) => library.getDocument({ data: bytes.slice(), useWasm: false }).promise);
    documents.set(bytes, found);
  }

  return found;
}

/** A canvas holding the art at this many pixels, or for a bitmap, at its own size if smaller. */
export async function drawArt(bytes: Uint8Array, width: number, height: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') {
    const page = await (await open(bytes)).getPage(1);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    // Transparent where the page paints nothing, which is where the screens show through. Handed a
    // canvas, pdf.js would make an opaque context of it, so it gets a context instead.
    const context = canvas.getContext('2d')!;
    await page.render({ canvas: null, canvasContext: context, viewport, background: 'rgba(0,0,0,0)' }).promise;
  } else {
    const image = await createImageBitmap(new Blob([bytes.slice()]));
    canvas.width = Math.round(Math.min(width, image.width));
    canvas.height = Math.round(Math.min(height, image.height));
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
  }

  return canvas;
}
