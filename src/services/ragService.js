import mongoose from 'mongoose';
import { Chunk } from '../models/Chunk.js';
import { Document } from '../models/Document.js';
import { embedQuery, getGeminiClient } from './embeddings.js';

const VECTOR_INDEX_NAME = 'vector_index';
const DEFAULT_TOP_K = 5;
const DEFAULT_NUM_CANDIDATES = 100;
const NOT_FOUND_MESSAGE = 'I could not find this information in your uploaded documents.';

export const STRICT_SYSTEM_INSTRUCTION =
  "Answer ONLY using the provided context. For every factual claim, cite the source inline as [docTitle, p. X]. If the context does not contain the answer, reply: 'I could not find this information in your uploaded documents.'";

/**
 * Truncates chunk text into a readable citation snippet.
 */
function buildSnippet(text, maxLength = 260) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength).trimEnd()}...`;
}

/**
 * Converts optional documentId / documentIds inputs into MongoDB ObjectIds.
 */
function parseDocumentFilterIds({ documentId, documentIds }) {
  const rawList = [];

  if (Array.isArray(documentIds)) {
    rawList.push(...documentIds);
  }
  if (typeof documentId === 'string' && documentId.trim()) {
    rawList.push(documentId.trim());
  }

  const uniqueStrings = [...new Set(rawList.map((id) => String(id).trim()).filter(Boolean))];
  const objectIds = [];

  for (const id of uniqueStrings) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      const err = new Error(`Invalid documentId filter: "${id}".`);
      err.statusCode = 400;
      throw err;
    }
    objectIds.push(new mongoose.Types.ObjectId(id));
  }

  return objectIds;
}

/**
 * Sanitizes optional chat history (keeps at most the last 6 valid turns).
 */
function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0
    )
    .slice(-6)
    .map((m) => ({
      role: m.role,
      text: m.text.trim().slice(0, 600),
    }));
}

/**
 * Rewrites follow-up questions (e.g. "explain that code easily") into a
 * standalone search query using recent conversation history so vector search
 * retrieves the right document and page.
 */
async function rewriteFollowUpQuery(question, history) {
  if (!history.length) return question;

  try {
    const ai = getGeminiClient();
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
    const transcript = history
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
      .join('\n');

    const response = await ai.models.generateContent({
      model,
      contents: [
        'Given the conversation history and a follow-up question, rewrite the follow-up into ONE concise standalone search query for document retrieval.',
        'Resolve pronouns like "it", "that", "that code", "this program", "the above" using the history.',
        'If the question is already standalone or is a greeting, return it unchanged.',
        'Output ONLY the rewritten query text, with no quotes or explanation.',
        '',
        'HISTORY:',
        transcript,
        '',
        `FOLLOW-UP: ${question}`,
      ].join('\n'),
      config: { temperature: 0 },
    });

    const rewritten = response?.text?.trim();
    return rewritten && rewritten.length > 0 ? rewritten : question;
  } catch (err) {
    console.warn('[RAG] Query rewrite failed, falling back to raw question:', err.message);
    return question;
  }
}

/**
 * Performs Atlas $vectorSearch over the chunks collection and generates
 * a strictly grounded, page-cited answer with Gemini.
 */
export async function askKnowledgeBase({
  userId,
  question,
  documentId,
  documentIds,
  history = [],
  limit = DEFAULT_TOP_K,
}) {
  if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) {
    const err = new Error('Authentication required.');
    err.statusCode = 401;
    throw err;
  }

  const cleanedQuestion = question?.trim();
  if (!cleanedQuestion) {
    const err = new Error('Question cannot be empty.');
    err.statusCode = 400;
    throw err;
  }

  const userObjectId = new mongoose.Types.ObjectId(String(userId));
  const filterObjectIds = parseDocumentFilterIds({ documentId, documentIds });
  const recentHistory = sanitizeHistory(history);

  // 1. Rewrite follow-up questions using recent chat history, then embed with the exact same model
  const searchQuery = await rewriteFollowUpQuery(cleanedQuestion, recentHistory);
  const queryVector = await embedQuery(searchQuery);

  // 2. Build MongoDB Atlas $vectorSearch pipeline strictly scoped to the authenticated user
  const vectorFilter =
    filterObjectIds.length === 1
      ? { $and: [{ userId: userObjectId }, { documentId: filterObjectIds[0] }] }
      : filterObjectIds.length > 1
        ? { $and: [{ userId: userObjectId }, { documentId: { $in: filterObjectIds } }] }
        : { userId: userObjectId };

  const vectorSearchStage = {
    $vectorSearch: {
      index: VECTOR_INDEX_NAME,
      path: 'embedding',
      queryVector,
      numCandidates: DEFAULT_NUM_CANDIDATES,
      limit,
      filter: vectorFilter,
    },
  };

  const pipeline = [
    vectorSearchStage,
    {
      $project: {
        _id: 1,
        userId: 1,
        documentId: 1,
        docTitle: 1,
        pageNumber: 1,
        text: 1,
        score: { $meta: 'vectorSearchScore' },
      },
    },
  ];

  let retrievedChunks = await Chunk.aggregate(pipeline);

  // Atlas Vector Search indexes newly uploaded chunks asynchronously (~3-6s).
  // If a document belonging to this user was just uploaded, retry once after a short wait.
  if (!retrievedChunks.length) {
    const recentCutoff = new Date(Date.now() - 30_000);
    const hasRecentDoc = await Document.exists({
      userId: userObjectId,
      uploadedAt: { $gte: recentCutoff },
      status: 'ready',
    });
    if (hasRecentDoc) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      retrievedChunks = await Chunk.aggregate(pipeline);
    }
  }

  if (!retrievedChunks.length) {
    // Distinguish a missing/building Atlas vector_index from genuinely empty results
    const countQuery = filterObjectIds.length
      ? { userId: userObjectId, documentId: { $in: filterObjectIds } }
      : { userId: userObjectId };
    const existingChunkCount = await Chunk.countDocuments(countQuery);
    if (existingChunkCount > 0) {
      try {
        const indexes = await Chunk.collection.listSearchIndexes(VECTOR_INDEX_NAME).toArray();
        const vectorIndex = indexes.find((idx) => idx.name === VECTOR_INDEX_NAME);
        if (!vectorIndex) {
          const err = new Error(
            `Atlas Vector Search index "${VECTOR_INDEX_NAME}" does not exist on the "chunks" collection yet.`
          );
          err.statusCode = 500;
          throw err;
        }
        if (vectorIndex.queryable === false) {
          const err = new Error(
            `Atlas Vector Search index "${VECTOR_INDEX_NAME}" is still building (status: ${vectorIndex.status}). Please retry in a few seconds.`
          );
          err.statusCode = 503;
          throw err;
        }
      } catch (indexErr) {
        if (indexErr.statusCode) throw indexErr;
      }
    }

    return {
      answer: NOT_FOUND_MESSAGE,
      sources: [],
    };
  }

  // 3. Map documentId -> protected file URL (strictly owned by this user)
  const uniqueDocIds = [...new Set(retrievedChunks.map((c) => String(c.documentId)))];
  const docs = await Document.find(
    { _id: { $in: uniqueDocIds }, userId: userObjectId },
    { _id: 1, filename: 1, title: 1 }
  ).lean();

  const docMap = new Map(docs.map((d) => [String(d._id), d]));

  const sources = retrievedChunks
    .filter((chunk) => docMap.has(String(chunk.documentId)))
    .map((chunk) => {
      const docRecord = docMap.get(String(chunk.documentId));
      return {
        documentId: String(chunk.documentId),
        docTitle: chunk.docTitle || docRecord?.title || 'Untitled.pdf',
        filename: docRecord?.filename || null,
        url: `/api/files/${encodeURIComponent(String(chunk.documentId))}`,
        pageNumber: chunk.pageNumber,
        score: Number((chunk.score ?? 0).toFixed(4)),
        snippet: buildSnippet(chunk.text),
      };
    });

  if (!sources.length) {
    return {
      answer: NOT_FOUND_MESSAGE,
      sources: [],
    };
  }

  // 4. Assemble strictly labeled context for Gemini
  const contextBlock = retrievedChunks
    .map(
      (chunk, idx) =>
        `Source ${idx + 1} [${chunk.docTitle}, p. ${chunk.pageNumber}] (relevance: ${((chunk.score ?? 0) * 100).toFixed(1)}%):\n${chunk.text}`
    )
    .join('\n\n---\n\n');

  const historyBlock = recentHistory.length
    ? [
        'RECENT CONVERSATION (for resolving pronouns only — DO NOT treat as a factual source):',
        recentHistory
          .map((m) => `${m.role === 'user' ? 'Student' : 'Assistant'}: ${m.text}`)
          .join('\n'),
        '',
      ].join('\n')
    : '';

  const prompt = [
    'Use ONLY the following academic document excerpts to answer the student question.',
    'Cite every factual claim inline using the exact single-page format [docTitle, p. X] (repeat separately for multiple pages, e.g. [file.pdf, p. 1] [file.pdf, p. 3]).',
    'Write variables and simple expressions in plain text (avoid LaTeX $...$ delimiters).',
    `If the excerpts do not contain the answer, respond strictly with: '${NOT_FOUND_MESSAGE}'`,
    '',
    historyBlock,
    'CONTEXT:',
    contextBlock,
    '',
    `QUESTION: ${cleanedQuestion}`,
  ].join('\n');

  // 5. Generate grounded response with Gemini
  const ai = getGeminiClient();
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      systemInstruction: STRICT_SYSTEM_INSTRUCTION,
      temperature: 0.1,
    },
  });

  const answer = response?.text?.trim() || NOT_FOUND_MESSAGE;
  const isNotFound = answer.replace(/['"`]/g, '').trim().toLowerCase() === NOT_FOUND_MESSAGE.toLowerCase();

  return {
    answer,
    sources: isNotFound ? [] : sources,
  };
}
