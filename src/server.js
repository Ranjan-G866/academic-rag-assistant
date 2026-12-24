import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import mongoose from 'mongoose';
import { connectDB, isDBConnected } from './config/db.js';
import { requireAuth } from './middleware/auth.js';
import { Document } from './models/Document.js';
import authRouter from './routes/auth.js';
import chatRouter from './routes/chat.js';
import uploadRouter, { UPLOADS_DIR } from './routes/upload.js';
import { getEmbeddingConfig } from './services/embeddings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

// Ensure uploads directory exists
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);

// Trust proxy headers on Render/cloud hosts so Secure cookies work properly behind HTTPS termination
app.set('trust proxy', 1);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Serve static frontend files
app.use(express.static(PUBLIC_DIR));

// Health check endpoint (public, non-sensitive)
app.get('/api/health', (_req, res) => {
  const { model: embeddingModel, outputDimensionality } = getEmbeddingConfig();
  res.json({
    status: 'ok',
    database: isDBConnected() ? 'connected' : 'disconnected',
    models: {
      llm: process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
      embedding: embeddingModel,
      dimensions: outputDimensionality,
    },
  });
});

// Authentication routes (register / login / private guest / logout / me)
app.use('/api/auth', authRouter);

// Protected PDF streaming route — replaces public /uploads static exposure so
// users can ONLY view PDFs they own.
app.get('/api/files/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid document ID.' });
  }

  try {
    const userObjectId = new mongoose.Types.ObjectId(req.user.id);
    const doc = await Document.findOne({ _id: id, userId: userObjectId }, { filename: 1, title: 1 }).lean();
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    const safeFilename = path.basename(doc.filename);
    const resolved = path.resolve(UPLOADS_DIR, safeFilename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ error: 'PDF file is not available on this server instance.' });
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    return res.sendFile(resolved);
  } catch (err) {
    console.error('[Files] Protected PDF stream error:', err);
    return res.status(500).json({ error: 'Failed to load PDF file.' });
  }
});

// Protected document & chat API routes
app.use('/api', uploadRouter);
app.use('/api', chatRouter);

// Fallback for unknown API routes
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('[Server] Unhandled error:', err.message);
  const status = err.statusCode || err.status || 500;
  res.status(status).json({
    error: status === 404 ? 'Resource not found.' : err.message || 'Internal server error.',
  });
});

async function startServer() {
  try {
    await connectDB();

    app.listen(PORT, () => {
      const { model, outputDimensionality } = getEmbeddingConfig();
      console.log(`[Server] Academic RAG Assistant running at http://localhost:${PORT}`);
      console.log(`[Models] Embedding: ${model} (${outputDimensionality}d) | LLM: ${process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'}`);
    });
  } catch (err) {
    console.error(`[Startup Error] ${err.message}`);
    process.exit(1);
  }
}

startServer();
