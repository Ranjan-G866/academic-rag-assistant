import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { Chunk } from '../models/Chunk.js';
import { Document } from '../models/Document.js';
import { embedDocuments } from '../services/embeddings.js';
import {
  extractAndChunkPdf,
  InvalidPdfError,
  NoSelectableTextError,
} from '../services/pdfParser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const UPLOADS_DIR = path.resolve(__dirname, '../../uploads');

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

function sanitizeFilenameBase(originalName) {
  const base = path.basename(originalName, path.extname(originalName));
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || 'document';
}

async function safeUnlinkInsideUploads(filePathOrName) {
  if (!filePathOrName) return;
  const filename = path.basename(filePathOrName);
  const resolved = path.resolve(UPLOADS_DIR, filename);

  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return;
  }

  try {
    await fs.unlink(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[Upload] Could not delete file ${filename}:`, err.message);
    }
  }
}

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    try {
      await fs.mkdir(UPLOADS_DIR, { recursive: true });
      cb(null, UPLOADS_DIR);
    } catch (err) {
      cb(err);
    }
  },
  filename: (_req, file, cb) => {
    const safeBase = sanitizeFilenameBase(file.originalname);
    const uniquePrefix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    cb(null, `${uniquePrefix}-${safeBase}.pdf`);
  },
});

const fileFilter = (_req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const isPdfMime = file.mimetype === 'application/pdf';

  if (ext !== '.pdf' || !isPdfMime) {
    const err = new Error('Only PDF (.pdf) files are allowed.');
    err.statusCode = 400;
    return cb(err, false);
  }

  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

function handleSinglePdfUpload(req, res, next) {
  upload.single('pdf')(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'PDF file exceeds the 15 MB size limit.' });
      }
      return res.status(400).json({ error: err.message });
    }

    return res.status(err.statusCode || 400).json({ error: err.message });
  });
}

const router = express.Router();

/**
 * POST /api/upload
 * Uploads a PDF, extracts text page by page, chunks with overlap,
 * generates Gemini embeddings, and bulk-inserts chunks into MongoDB Atlas.
 */
router.post('/upload', handleSinglePdfUpload, async (req, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: 'Please select a PDF file to upload (field name: "pdf").' });
  }

  const originalTitle = path.basename(file.originalname).trim() || file.filename;
  const relativeFilePath = path.posix.join('uploads', file.filename);

  let parsed;
  try {
    parsed = await extractAndChunkPdf(file.path, originalTitle);
  } catch (err) {
    await safeUnlinkInsideUploads(file.filename);
    if (err instanceof NoSelectableTextError || err instanceof InvalidPdfError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('[Upload] PDF parsing error:', err);
    return res.status(500).json({ error: 'Failed to read PDF file.' });
  }

  // Create Document record with status "processing" during embedding & indexing
  let document;
  try {
    document = await Document.create({
      title: originalTitle,
      filename: file.filename,
      filePath: relativeFilePath,
      totalPages: parsed.totalPages,
      status: 'processing',
    });

    const chunkTexts = parsed.chunks.map((c) => c.text);
    const embeddings = await embedDocuments(chunkTexts, { title: originalTitle });

    const chunkDocs = parsed.chunks.map((chunk, idx) => ({
      documentId: document._id,
      docTitle: chunk.docTitle,
      pageNumber: chunk.pageNumber,
      text: chunk.text,
      embedding: embeddings[idx],
    }));

    await Chunk.insertMany(chunkDocs, { ordered: true });

    document.status = 'ready';
    document.errorMessage = null;
    await document.save();

    return res.status(201).json({
      message: 'Document uploaded and indexed successfully.',
      document: {
        _id: document._id,
        title: document.title,
        filename: document.filename,
        filePath: document.filePath,
        url: `/uploads/${encodeURIComponent(document.filename)}`,
        totalPages: document.totalPages,
        status: document.status,
        chunkCount: chunkDocs.length,
        uploadedAt: document.uploadedAt,
      },
      chunksIndexed: chunkDocs.length,
    });
  } catch (err) {
    console.error('[Upload] Indexing error:', err);

    if (document?._id) {
      await Chunk.deleteMany({ documentId: document._id }).catch(() => {});
      await Document.findByIdAndUpdate(document._id, {
        status: 'failed',
        errorMessage: err.message || 'Embedding or database insertion failed.',
      }).catch(() => {});
    }

    return res.status(500).json({
      error: err.message || 'Failed to index document embeddings.',
    });
  }
});

/**
 * GET /api/documents
 * Lists all uploaded documents along with chunk counts.
 */
router.get('/documents', async (_req, res) => {
  try {
    const [documents, chunkCounts] = await Promise.all([
      Document.find().sort({ uploadedAt: -1 }).lean(),
      Chunk.aggregate([
        { $group: { _id: '$documentId', count: { $sum: 1 } } },
      ]),
    ]);

    const countMap = new Map(chunkCounts.map((item) => [String(item._id), item.count]));

    const enriched = documents.map((doc) => ({
      _id: doc._id,
      title: doc.title,
      filename: doc.filename,
      filePath: doc.filePath,
      url: `/uploads/${encodeURIComponent(doc.filename)}`,
      totalPages: doc.totalPages,
      status: doc.status,
      errorMessage: doc.errorMessage || null,
      chunkCount: countMap.get(String(doc._id)) || 0,
      uploadedAt: doc.uploadedAt,
    }));

    return res.json({ documents: enriched });
  } catch (err) {
    console.error('[Documents] List error:', err);
    return res.status(500).json({ error: 'Failed to fetch uploaded documents.' });
  }
});

/**
 * DELETE /api/documents/:id
 * Deletes a document record, all associated chunks, and the stored PDF file.
 */
router.delete('/documents/:id', async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid document ID.' });
  }

  try {
    const document = await Document.findById(id);
    if (!document) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    await Chunk.deleteMany({ documentId: document._id });
    await Document.findByIdAndDelete(document._id);
    await safeUnlinkInsideUploads(document.filename);

    return res.json({ message: 'Document deleted successfully.' });
  } catch (err) {
    console.error('[Documents] Delete error:', err);
    return res.status(500).json({ error: 'Failed to delete document.' });
  }
});

export default router;
