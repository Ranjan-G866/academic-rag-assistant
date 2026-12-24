# Academic Knowledge Base & Citation Assistant (RAG)

An MCA Major Project built with **Node.js (ESM)**, **Express.js**, **MongoDB Atlas Vector Search**, **Google Gemini (`@google/genai`)**, and **Mozilla PDF.js**. Upload academic PDFs, ask grounded questions, and verify every claim with clickable page-level citations that jump directly to the source page in a 3-panel split-screen interface.

---

## Key Features
- **Page-Aware PDF Ingestion:** Extracts selectable text page by page (`pdf-parse`), detects scanned/image-only PDFs gracefully (`400` error), and chunks each page into overlapping windows (~450 words, 50-word overlap) preserving exact `pageNumber` and `docTitle`.
- **Semantic Embeddings & Atlas Vector Search:** Embeds chunks and queries with `gemini-embedding-001` (`768` dimensions, L2-normalized) and runs MongoDB `$vectorSearch` (`index: "vector_index"`, `limit: 5`) with optional single/multi-document filtering by `documentId`.
- **Strict Citation-Grounded Generation:** Uses `gemini-3.5-flash-lite` with strict grounding instructions forcing inline `[docTitle, p. X]` citations and refusing to hallucinate outside uploaded context.
- **3-Panel Split-Screen Academic UI:**
  - **Left Panel:** Drag-and-drop PDF upload, document library with `processing` / `ready` / `failed` badges, delete button, and document filter checkboxes.
  - **Center Panel:** Academic chat interface with follow-up conversation context (query rewriting), loading state, empty-query protection, inline clickable citations, and source chips showing confidence scores (e.g., `[Lecture3.pdf, p. 4 · 89%]`).
  - **Right Panel:** Embedded Mozilla PDF.js viewer with instant page jump, Previous/Next buttons, page input, and zoom controls.
  - **Visual Polish:** Light/dark theme toggle and interactive toggleable constellation JS particles background (`public/particles.js`).

---

## Architecture Diagram

```mermaid
flowchart TD
    subgraph Ingestion["PDF Ingestion Pipeline (POST /api/upload)"]
        A["Student Uploads PDF\n(max 15 MB, .pdf only)"] --> B["Multer Disk Storage\nuploads/<unique>.pdf"]
        B --> C["pdfParser.js\nPage-by-Page Text Extraction"]
        C -->|No selectable text| D["Delete File & Return 400:\nNo selectable text found in this PDF."]
        C -->|Pages extracted| E["Create Document Record\nstatus: 'processing'"]
        E --> F["Smart Overlapping Chunking\n~450 words, 50-word overlap\n(exact pageNumber preserved)"]
        F --> G["embeddings.js (@google/genai)\ngemini-embedding-001 (768d)\ntaskType: RETRIEVAL_DOCUMENT"]
        G --> H["Bulk Insert into MongoDB\nchunks collection"]
        H --> I["Update Document\nstatus: 'ready'"]
    end

    subgraph Query["RAG Query & Citation Pipeline (POST /api/chat)"]
        Q["User Question +\nOptional documentId Filter"] --> QE["embeddings.js (@google/genai)\ngemini-embedding-001 (768d)\ntaskType: RETRIEVAL_QUERY"]
        QE --> VS["MongoDB $vectorSearch\nindex: vector_index, limit: 5\nOptional filter: documentId"]
        VS --> CTX["Assemble Numbered Context\n[docTitle, p. X] + snippet"]
        CTX --> LLM["Gemini 3.5 Flash-Lite\nStrict Grounding System Prompt"]
        LLM --> RES["JSON Response:\nanswer + sources with score"]
        RES --> UI["Frontend Renders Inline Citations\n& Clickable Citation Chips"]
        UI -->|Click citation| PDF["PDF.js Right Panel\nLoads PDF & Jumps to Exact Page"]
    end
```

---

## Folder Structure

```text
academic-rag-assistant/
├── .env.example
├── .gitignore
├── package.json
├── README.md
├── rules.md
├── uploads/
├── src/
│   ├── server.js
│   ├── config/
│   │   └── db.js
│   ├── models/
│   │   ├── Document.js
│   │   └── Chunk.js
│   ├── services/
│   │   ├── pdfParser.js
│   │   ├── embeddings.js
│   │   └── ragService.js
│   └── routes/
│       ├── upload.js
│       └── chat.js
└── public/
    ├── index.html
    ├── style.css
    ├── particles.js
    └── app.js
```

---

## MongoDB Atlas Vector Search Index (`vector_index`)

After creating a MongoDB Atlas cluster and database, create a **Search Index** (JSON Editor) on the **`chunks`** collection with the exact name **`vector_index`**:

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 768,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "documentId"
    },
    {
      "type": "filter",
      "path": "userId"
    }
  ]
}
```

> **Important:** The `numDimensions` value (`768`) matches the `EMBEDDING_DIMENSIONS` default used with `gemini-embedding-001` in `src/services/embeddings.js`. If you change `EMBEDDING_DIMENSIONS` in `.env`, recreate `vector_index` with the matching dimension count (supported values for `gemini-embedding-001` include `768`, `1536`, and `3072`).

---

## Setup Instructions

### 1. Prerequisites
- **Node.js** v18+ (tested on v24+)
- A **MongoDB Atlas** cluster (M0 Free Tier works)
- A **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)

### 2. Install Dependencies
```bash
cd academic-rag-assistant
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your credentials:
```bash
cp .env.example .env
```
(On Windows PowerShell: `Copy-Item .env.example .env`)

```env
PORT=3000
MONGO_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/academic_rag?retryWrites=true&w=majority
GEMINI_API_KEY=your_gemini_api_key_here
JWT_SECRET=a_long_random_secret_string_at_least_32_chars
GEMINI_MODEL=gemini-3.5-flash-lite
EMBEDDING_MODEL=gemini-embedding-001
EMBEDDING_DIMENSIONS=768
```

### 4. Create the Atlas Vector Index
In MongoDB Atlas:
1. Open your cluster → **Atlas Search** → **Create Search Index**.
2. Choose **Atlas Vector Search** → **JSON Editor**.
3. Select your database and the **`chunks`** collection.
4. Set the index name to **`vector_index`**.
5. Paste the JSON definition from the section above and click **Create Search Index**.
6. Wait until the index status turns **Active**.

### 5. Run the Application
```bash
# Development mode (auto-reloads on edits)
npm run dev

# Production mode
npm start
```
Open **http://localhost:3000** in your browser.

---

## API Reference

### `POST /api/upload`
Upload and ingest a PDF (`multipart/form-data`, field name: `pdf`).
- **Constraints:** `.pdf` only, max **15 MB**, must contain selectable text.
- **Response (`201 Created`):**
  ```json
  {
    "message": "Document uploaded and indexed successfully.",
    "document": {
      "_id": "66f...",
      "title": "Lecture3.pdf",
      "filename": "1735012345-a1b2c3d4-Lecture3.pdf",
      "filePath": "uploads/1735012345-a1b2c3d4-Lecture3.pdf",
      "totalPages": 12,
      "status": "ready",
      "uploadedAt": "2026-12-24T03:30:00.000Z"
    },
    "chunksIndexed": 18
  }
  ```
- **Error (`400 Bad Request`):**
  - Scanned/image-only PDF: `{ "error": "No selectable text found in this PDF." }`
  - Wrong file type / oversized file: descriptive error message.

### `GET /api/documents`
List all uploaded documents sorted by most recent (`uploadedAt` descending), including chunk counts.
- **Response (`200 OK`):**
  ```json
  {
    "documents": [
      {
        "_id": "66f...",
        "title": "Lecture3.pdf",
        "filename": "1735012345-a1b2c3d4-Lecture3.pdf",
        "url": "/uploads/1735012345-a1b2c3d4-Lecture3.pdf",
        "totalPages": 12,
        "status": "ready",
        "chunkCount": 18,
        "uploadedAt": "2026-12-24T03:30:00.000Z"
      }
    ]
  }
  ```

### `DELETE /api/documents/:id`
Delete a document record, all associated chunks from MongoDB, and the PDF file from `uploads/`.
- **Response (`200 OK`):** `{ "message": "Document deleted successfully." }`

### `POST /api/chat`
Ask a question grounded in uploaded PDFs.
- **Request Body:**
  ```json
  {
    "question": "What is the time complexity of merge sort?",
    "documentId": "66f..."
  }
  ```
  - `documentId` is optional (single ID string). `documentIds` (array of ID strings) is also supported for multi-document filtering.
- **Response (`200 OK`):**
  ```json
  {
    "answer": "Merge sort has a worst-case time complexity of O(n log n) [Lecture3.pdf, p. 4].",
    "sources": [
      {
        "documentId": "66f...",
        "docTitle": "Lecture3.pdf",
        "filename": "1735012345-a1b2c3d4-Lecture3.pdf",
        "url": "/uploads/1735012345-a1b2c3d4-Lecture3.pdf",
        "pageNumber": 4,
        "score": 0.8924,
        "snippet": "Merge sort divides the input array into two halves..."
      }
    ]
  }
  ```

### `GET /api/health`
Health check returning server and database connection status.

---

## Troubleshooting
- **`No selectable text found in this PDF.`**: The PDF appears to be scanned images without an embedded OCR text layer. Run OCR (e.g., Adobe Acrobat, Tesseract) or upload a digitally exported PDF.
- **Vector Search returns empty results**:
  1. Ensure the Atlas Search index is named **exactly** `vector_index` on the `chunks` collection and its status is **Active**.
  2. Verify `numDimensions` in `vector_index` matches `EMBEDDING_DIMENSIONS` (`768` by default).
  3. Confirm documents have `status: "ready"`.
- **Gemini API errors / rate limits**: Confirm `GEMINI_API_KEY` is valid and has quota in Google AI Studio.
