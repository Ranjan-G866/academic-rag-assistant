# Project Rules & Guardrails — Academic Knowledge Base & Citation Assistant (RAG)

This document summarizes the architecture, conventions, chunking rules, and grounding guardrails to maintain consistency across future development sessions.

## 1. Tech Stack & Conventions
- **Runtime:** Node.js (ES Modules, `"type": "module"` in `package.json`). Use `import`/`export` syntax everywhere.
- **Backend:** Express.js, Mongoose, `dotenv`, `cors`, `multer`, `pdf-parse`, `@google/genai`.
- **Database:** MongoDB Atlas with **Atlas Vector Search** (`vector_index` on the `chunks` collection).
- **Frontend:** Vanilla HTML5, CSS3, ES6+ JavaScript, and Mozilla **PDF.js** (via CDN, `3.11.174`). No build step required.
- **Security:**
  - Never hardcode API keys, credentials, or MongoDB URIs.
  - All secrets are loaded strictly from `.env` (see `.env.example`).
  - Uploaded files are restricted to `.pdf` extension, `application/pdf` MIME type, valid `%PDF-` header signature, and max `15 MB`.
  - File paths must be sanitized using `path.basename` and resolved inside `uploads/` to prevent path traversal.
  - Escape all untrusted text before rendering in HTML.

## 2. Smart Chunking & PDF Ingestion Rules
- Extract PDF text **page by page** so every chunk retains its exact 1-indexed `pageNumber` and `docTitle` (`filename` / display title).
- Normalize excessive whitespace and control characters without breaking paragraph separation.
- Split each page into **overlapping chunks of ~450 words** (within the 400–500 word target) with a **50-word overlap** between consecutive chunks on the same page.
- Never merge chunks across different pages, because doing so breaks exact `[docTitle, p. X]` page citations.
- If a PDF yields zero selectable text (e.g., scanned/image-only PDF), delete the uploaded file and return HTTP `400` with:
  `"No selectable text found in this PDF."`
- Document lifecycle statuses:
  - `processing` — created immediately before embedding and bulk-inserting chunks.
  - `ready` — set once all chunks and embeddings are stored in MongoDB.
  - `failed` — set if embedding or database insertion fails after text extraction.

## 3. Embedding & Vector Search Rules
- **Embedding Model:** `gemini-embedding-001` via `@google/genai` (configurable via `EMBEDDING_MODEL`).
- **Vector Dimensions:** `768` (configurable via `EMBEDDING_DIMENSIONS`). **Ingestion and querying MUST always use the exact same model and dimension size**, and `numDimensions` in the MongoDB Atlas `vector_index` MUST match this value.
- **Task Types:**
  - Ingestion: `RETRIEVAL_DOCUMENT`
  - User Query: `RETRIEVAL_QUERY`
- **Normalization:** L2-normalize truncated vectors before storage/querying to preserve accurate cosine similarity.
- **Vector Search Index Name:** `vector_index` on collection `chunks`.
- **Search Parameters:** `limit: 5`, `numCandidates: 100` (adjustable), similarity metric `cosine`, returning `vectorSearchScore`.
- **Document & User Filtering:** ALWAYS filter by `userId` (cast to `mongoose.Types.ObjectId`) inside `$vectorSearch.filter` so users can never retrieve another user's chunks. Optionally combine with `documentId` using `$and`.
- **Protected File Serving:** Never expose `uploads/` publicly. Stream PDFs exclusively via `GET /api/files/:id` after verifying `document.userId === req.user.id`.

## 4. Citation & Grounding Guardrails
- **Generation Model:** `gemini-3.5-flash-lite` via `@google/genai` (configurable via `GEMINI_MODEL`) with low temperature (`0.1`) for factual precision.
- **Strict System Instruction (DO NOT WEAKEN):**
  > Answer ONLY using the provided context. For every factual claim, cite the source inline as [docTitle, p. X]. If the context does not contain the answer, reply: 'I could not find this information in your uploaded documents.'
- Never return placeholder, fabricated, or mocked AI responses.
- Every response from `POST /api/chat` must return:
  ```json
  {
    "answer": "...",
    "sources": [
      { "documentId": "...", "docTitle": "...", "pageNumber": 4, "score": 0.89, "snippet": "..." }
    ]
  }
  ```
- Frontend citation chips and inline `[docTitle, p. X]` references must stay clickable and jump the embedded PDF.js viewer straight to the corresponding document and exact page number.
