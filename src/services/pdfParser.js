import fs from 'node:fs/promises';
import { PDFParse } from 'pdf-parse';

const DEFAULT_CHUNK_WORDS = 450;
const DEFAULT_OVERLAP_WORDS = 50;

export class NoSelectableTextError extends Error {
  constructor(message = 'No selectable text found in this PDF.') {
    super(message);
    this.name = 'NoSelectableTextError';
    this.statusCode = 400;
  }
}

export class InvalidPdfError extends Error {
  constructor(message = 'Invalid or corrupted PDF file.') {
    super(message);
    this.name = 'InvalidPdfError';
    this.statusCode = 400;
  }
}

/**
 * Normalizes extracted PDF text while preserving paragraph breaks.
 */
function normalizeText(rawText) {
  if (!rawText) return '';
  return rawText
    .replace(/\u0000/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Splits a single page's text into overlapping word-based chunks.
 * Keeps every chunk strictly within one page so pageNumber citations remain exact.
 */
export function chunkPageText(text, chunkWords = DEFAULT_CHUNK_WORDS, overlapWords = DEFAULT_OVERLAP_WORDS) {
  const cleaned = normalizeText(text);
  if (!cleaned) return [];

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  if (words.length <= chunkWords) {
    return [words.join(' ')];
  }

  const safeOverlap = Math.min(overlapWords, Math.floor(chunkWords / 2));
  const step = chunkWords - safeOverlap;
  const chunks = [];

  for (let start = 0; start < words.length; start += step) {
    const end = Math.min(start + chunkWords, words.length);
    const slice = words.slice(start, end);

    // Avoid emitting a tiny duplicate tail that is fully covered by overlap
    if (slice.length > 0 && !(start > 0 && end === words.length && slice.length <= safeOverlap)) {
      chunks.push(slice.join(' '));
    }

    if (end >= words.length) break;
  }

  return chunks;
}

/**
 * Extracts text page by page from a PDF file and returns overlapping chunks
 * tagged with their exact 1-indexed pageNumber and docTitle.
 */
export async function extractAndChunkPdf(filePath, docTitle) {
  const buffer = await fs.readFile(filePath);

  // Basic magic-byte check to reject spoofed non-PDF files
  const header = buffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    throw new InvalidPdfError('Uploaded file is not a valid PDF document.');
  }

  const parser = new PDFParse({ data: buffer });
  let textResult;

  try {
    textResult = await parser.getText();
  } catch (err) {
    if (err?.name === 'PasswordException') {
      throw new InvalidPdfError('Password-protected PDFs are not supported.');
    }
    throw new InvalidPdfError(`Failed to parse PDF file: ${err.message}`);
  } finally {
    await parser.destroy().catch(() => {});
  }

  const pages = Array.isArray(textResult?.pages) ? textResult.pages : [];
  const totalPages = textResult?.total || pages.length;

  const chunks = [];
  for (const page of pages) {
    const pageNumber = Number(page.num);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) continue;

    const pageChunks = chunkPageText(page.text);
    for (const chunkText of pageChunks) {
      chunks.push({
        docTitle,
        pageNumber,
        text: chunkText,
      });
    }
  }

  if (chunks.length === 0) {
    throw new NoSelectableTextError('No selectable text found in this PDF.');
  }

  return {
    totalPages: totalPages || 1,
    chunks,
  };
}
