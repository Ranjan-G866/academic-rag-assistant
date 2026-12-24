import { GoogleGenAI } from '@google/genai';

const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-001';
const DEFAULT_EMBEDDING_DIMENSIONS = 768;
const DEFAULT_BATCH_SIZE = 20;

let cachedClient = null;
let cachedApiKey = null;

/**
 * Returns a shared GoogleGenAI client initialized from GEMINI_API_KEY.
 */
export function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not set. Please add your Google AI Studio API key to .env.'
    );
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }

  return cachedClient;
}

export function getEmbeddingConfig() {
  const model = process.env.EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
  const parsedDim = Number.parseInt(process.env.EMBEDDING_DIMENSIONS || '', 10);
  const outputDimensionality =
    Number.isFinite(parsedDim) && parsedDim > 0 ? parsedDim : DEFAULT_EMBEDDING_DIMENSIONS;

  return { model, outputDimensionality };
}

/**
 * L2-normalizes an embedding vector so cosine similarity stays accurate
 * after Matryoshka dimension truncation (e.g. 3072 -> 768).
 */
function normalizeVector(values) {
  let normSq = 0;
  for (let i = 0; i < values.length; i++) {
    normSq += values[i] * values[i];
  }
  const norm = Math.sqrt(normSq);
  if (!norm || !Number.isFinite(norm)) {
    return Array.from(values);
  }
  return values.map((v) => v / norm);
}

/**
 * Embeds a single user query using RETRIEVAL_QUERY task type.
 */
export async function embedQuery(queryText) {
  const cleaned = queryText?.trim();
  if (!cleaned) {
    throw new Error('Cannot embed an empty query.');
  }

  const ai = getGeminiClient();
  const { model, outputDimensionality } = getEmbeddingConfig();

  const response = await ai.models.embedContent({
    model,
    contents: cleaned,
    config: {
      taskType: 'RETRIEVAL_QUERY',
      outputDimensionality,
    },
  });

  const vector = response?.embeddings?.[0]?.values;
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Gemini embedding API returned an empty query vector.');
  }

  return normalizeVector(vector);
}

/**
 * Embeds document chunks in batches using RETRIEVAL_DOCUMENT task type.
 * Guarantees the exact same model and dimensionality as embedQuery().
 */
export async function embedDocuments(texts, { title, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return [];
  }

  const ai = getGeminiClient();
  const { model, outputDimensionality } = getEmbeddingConfig();
  const allEmbeddings = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const config = {
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality,
    };
    if (title) {
      config.title = title;
    }

    const response = await ai.models.embedContent({
      model,
      contents: batch,
      config,
    });

    const batchEmbeddings = response?.embeddings;
    if (!Array.isArray(batchEmbeddings) || batchEmbeddings.length !== batch.length) {
      throw new Error(
        `Gemini embedding API returned ${batchEmbeddings?.length ?? 0} vectors for a batch of ${batch.length} chunks.`
      );
    }

    for (const item of batchEmbeddings) {
      if (!Array.isArray(item?.values) || item.values.length === 0) {
        throw new Error('Gemini embedding API returned an invalid chunk embedding vector.');
      }
      allEmbeddings.push(normalizeVector(item.values));
    }
  }

  return allEmbeddings;
}
