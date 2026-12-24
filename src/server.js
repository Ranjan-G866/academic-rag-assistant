import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { connectDB, isDBConnected } from './config/db.js';
import { getEmbeddingConfig } from './services/embeddings.js';
import chatRouter from './routes/chat.js';
import uploadRouter, { UPLOADS_DIR } from './routes/upload.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

// Ensure uploads directory exists
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Serve static frontend files
app.use(express.static(PUBLIC_DIR));

// Safely serve uploaded PDFs strictly for embedded PDF.js viewing
app.use(
  '/uploads',
  express.static(UPLOADS_DIR, {
    dotfiles: 'deny',
    index: false,
    fallthrough: false,
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (path.extname(filePath).toLowerCase() === '.pdf') {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      }
    },
  })
);

// Health check endpoint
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

// API routes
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
