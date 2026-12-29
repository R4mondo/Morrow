// a pdf brought in as a page of its words, read with the same pdf.js that shows pdfs in pages. loaded only
// when a pdf is imported
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { pdfTextToMarkdown } from '../core/pdfText';
import type { PdfTextItem } from '../core/pdfText';

GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PAGES = 500;

// wave15: totalPages rides along so a pdf past the cap is reported as
// truncated instead of importing its first pages as if they were all
export async function pdfToMarkdown(
  data: Uint8Array,
): Promise<{ text: string; readPages: number; totalPages: number }> {
  const dataUrl = (folder: string) => new URL(`pdfjs/${folder}/`, document.baseURI).href;
  const loading = getDocument({
    data,
    enableXfa: false,
    cMapUrl: dataUrl('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: dataUrl('standard_fonts'),
    wasmUrl: dataUrl('wasm'),
  });
  const pdf = await loading.promise;
  try {
    const pages: PdfTextItem[][] = [];
    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      pages.push(
        content.items.flatMap((item) =>
          'str' in item
            ? [
                {
                  text: item.str,
                  x: item.transform[4] as number,
                  y: item.transform[5] as number,
                  width: item.width,
                  height: item.height || Math.hypot(item.transform[2] as number, item.transform[3] as number),
                },
              ]
            : [],
        ),
      );
      page.cleanup();
    }
    return { text: pdfTextToMarkdown(pages), readPages: pages.length, totalPages: pdf.numPages };
  } finally {
    void loading.destroy();
  }
}
