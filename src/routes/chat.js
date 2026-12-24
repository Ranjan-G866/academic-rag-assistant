import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { askKnowledgeBase } from '../services/ragService.js';

const router = express.Router();

/**
 * POST /api/chat
 * Body: { question: string, documentId?: string, documentIds?: string[], history?: array }
 * Returns strictly grounded answer + citation sources scoped to the authenticated user.
 */
router.post('/chat', requireAuth, async (req, res) => {
  const { question, documentId, documentIds, history } = req.body || {};

  if (typeof question !== 'string' || !question.trim()) {
    return res.status(400).json({ error: 'Please enter a valid question.' });
  }

  try {
    const result = await askKnowledgeBase({
      userId: req.user.id,
      question,
      documentId,
      documentIds,
      history,
    });

    return res.json(result);
  } catch (err) {
    console.error('[Chat] RAG error:', err);

    if (err.statusCode === 400 || err.statusCode === 401 || err.statusCode === 503) {
      return res.status(err.statusCode).json({ error: err.message });
    }

    // Helpful hint if Atlas vector_index has not been created yet
    if (err.message && /vector_index|index not found|\$vectorSearch/i.test(err.message)) {
      return res.status(500).json({
        error:
          'Atlas Vector Search index "vector_index" is missing or not active on the "chunks" collection. Check README.md for the exact index JSON.',
      });
    }

    return res.status(500).json({
      error: err.message || 'Failed to generate a grounded answer.',
    });
  }
});

export default router;
