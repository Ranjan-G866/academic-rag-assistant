/* ============================================================================
   Academic Knowledge Base & Citation Assistant — Frontend Logic (ES6+)
   Handles: Drag-and-drop PDF upload, document library & filtering,
            citation-grounded RAG chat, clickable inline & chip citations,
            and Mozilla PDF.js embedded page jumping.
   ============================================================================ */

const PDFJS_WORKER_SRC =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

if (window.pdfjsLib) {
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
}

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------
const state = {
  user: null, // { id, name, email, isGuest }
  documents: [],
  pendingUploads: [], // { tempId, title }
  selectedFilterIds: new Set(), // Empty = search all documents
  chatHistory: [], // [{ role: 'user' | 'assistant', text }]
  isAsking: false,
  // PDF.js viewer state
  activeDoc: null, // { _id, title, url }
  pdfDoc: null,
  currentPage: 1,
  totalPages: 0,
  zoom: 1,
  fitMode: true,
  renderTask: null,
};

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------
const el = {
  userChip: document.getElementById('userChip'),
  userAvatar: document.getElementById('userAvatar'),
  userNameLabel: document.getElementById('userNameLabel'),
  signOutBtn: document.getElementById('signOutBtn'),
  logoutBtn: document.getElementById('logoutBtn'),

  authOverlay: document.getElementById('authOverlay'),
  tabLogin: document.getElementById('tabLogin'),
  tabRegister: document.getElementById('tabRegister'),
  authError: document.getElementById('authError'),
  loginForm: document.getElementById('loginForm'),
  loginEmail: document.getElementById('loginEmail'),
  loginPassword: document.getElementById('loginPassword'),
  loginSubmitBtn: document.getElementById('loginSubmitBtn'),
  registerForm: document.getElementById('registerForm'),
  registerName: document.getElementById('registerName'),
  registerEmail: document.getElementById('registerEmail'),
  registerPassword: document.getElementById('registerPassword'),
  registerSubmitBtn: document.getElementById('registerSubmitBtn'),
  guestBtn: document.getElementById('guestBtn'),

  themeToggle: document.getElementById('themeToggle'),
  statusPill: document.getElementById('statusPill'),
  statusLabel: document.getElementById('statusLabel'),

  docCount: document.getElementById('docCount'),
  refreshDocsBtn: document.getElementById('refreshDocsBtn'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  filterAllCheckbox: document.getElementById('filterAllCheckbox'),
  filterSummary: document.getElementById('filterSummary'),
  docList: document.getElementById('docList'),
  emptyLibrary: document.getElementById('emptyLibrary'),

  chatScopeText: document.getElementById('chatScopeText'),
  clearChatBtn: document.getElementById('clearChatBtn'),
  chatMessages: document.getElementById('chatMessages'),
  chatWelcome: document.getElementById('chatWelcome'),
  chatForm: document.getElementById('chatForm'),
  questionInput: document.getElementById('questionInput'),
  sendBtn: document.getElementById('sendBtn'),

  viewerDocTitle: document.getElementById('viewerDocTitle'),
  viewerStatusMeta: document.getElementById('viewerStatusMeta'),
  openExternalBtn: document.getElementById('openExternalBtn'),
  prevPageBtn: document.getElementById('prevPageBtn'),
  nextPageBtn: document.getElementById('nextPageBtn'),
  pageInput: document.getElementById('pageInput'),
  pageCountLabel: document.getElementById('pageCountLabel'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  jumpBanner: document.getElementById('jumpBanner'),
  viewerStage: document.getElementById('viewerStage'),
  viewerEmpty: document.getElementById('viewerEmpty'),
  viewerLoading: document.getElementById('viewerLoading'),
  canvasWrapper: document.getElementById('canvasWrapper'),
  pdfCanvas: document.getElementById('pdfCanvas'),

  workspace: document.getElementById('workspace'),
  panelLibrary: document.getElementById('panelLibrary'),
  panelViewer: document.getElementById('panelViewer'),
  resizerLeft: document.getElementById('resizerLeft'),
  resizerRight: document.getElementById('resizerRight'),

  toastContainer: document.getElementById('toastContainer'),
};

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info', duration = 4200) {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);

  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.25s ease';
    window.setTimeout(() => toast.remove(), 260);
  }, duration);
}

function formatPercent(score) {
  const numeric = Number(score);
  if (!Number.isFinite(numeric)) return '0%';
  return `${Math.round(Math.max(0, Math.min(1, numeric)) * 100)}%`;
}

// ---------------------------------------------------------------------------
// Theme Toggle
// ---------------------------------------------------------------------------
function initTheme() {
  const saved = localStorage.getItem('academic-rag-theme');
  const preferred =
    saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', preferred);

  el.themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('academic-rag-theme', next);
  });
}

// ---------------------------------------------------------------------------
// Backend Health Check
// ---------------------------------------------------------------------------
async function checkHealth() {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (data.database === 'connected') {
      el.statusPill.className = 'status-pill status-ok';
      el.statusLabel.textContent = 'Atlas Connected';
      el.statusPill.title = `LLM: ${data.models?.llm} · Embeddings: ${data.models?.embedding} (${data.models?.dimensions}d)`;
    } else {
      el.statusPill.className = 'status-pill status-error';
      el.statusLabel.textContent = 'DB Disconnected';
    }
  } catch {
    el.statusPill.className = 'status-pill status-error';
    el.statusLabel.textContent = 'Server Offline';
  }
}

// ---------------------------------------------------------------------------
// Authentication & Private Workspace Isolation
// ---------------------------------------------------------------------------
function setAuthError(message) {
  if (!message) {
    el.authError.textContent = '';
    el.authError.classList.add('hidden');
    return;
  }
  el.authError.textContent = message;
  el.authError.classList.remove('hidden');
}

function switchAuthTab(mode) {
  setAuthError('');
  const isLogin = mode === 'login';
  el.tabLogin.classList.toggle('is-active', isLogin);
  el.tabLogin.setAttribute('aria-selected', String(isLogin));
  el.tabRegister.classList.toggle('is-active', !isLogin);
  el.tabRegister.setAttribute('aria-selected', String(!isLogin));
  el.loginForm.classList.toggle('hidden', !isLogin);
  el.registerForm.classList.toggle('hidden', isLogin);
}

function showAuthOverlay(message = '') {
  state.user = null;
  state.documents = [];
  state.selectedFilterIds.clear();
  state.chatHistory = [];
  el.userChip.classList.add('hidden');
  el.signOutBtn.classList.add('hidden');
  el.logoutBtn.classList.add('hidden');
  resetViewer();
  renderDocumentList();
  updateFilterUI();
  el.chatMessages.querySelectorAll('.msg').forEach((m) => m.remove());
  el.chatWelcome.classList.remove('hidden');
  setAuthError(message);
  el.authOverlay.classList.remove('hidden');
}

function applyAuthenticatedUser(user) {
  state.user = user;
  const label = user.isGuest ? 'Guest (Private)' : user.name || 'User';
  el.userNameLabel.textContent = label;
  el.userAvatar.textContent = (user.name || 'U').trim().charAt(0).toUpperCase();
  el.userChip.title = user.isGuest
    ? 'Private anonymous workspace — only your browser can view these PDFs'
    : `Signed in as ${user.email}`;
  el.userChip.classList.remove('hidden');
  el.signOutBtn.classList.remove('hidden');
  el.logoutBtn.classList.remove('hidden');
  el.authOverlay.classList.add('hidden');
  setAuthError('');
}

async function checkSession() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) {
      showAuthOverlay();
      return false;
    }
    const data = await res.json();
    applyAuthenticatedUser(data.user);
    await loadDocuments();
    return true;
  } catch {
    showAuthOverlay();
    return false;
  }
}

function initAuthEvents() {
  el.tabLogin.addEventListener('click', () => switchAuthTab('login'));
  el.tabRegister.addEventListener('click', () => switchAuthTab('register'));

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const email = el.loginEmail.value.trim();
    const password = el.loginPassword.value;
    if (!email || !password) {
      setAuthError('Please enter your email and password.');
      return;
    }

    el.loginSubmitBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign in failed.');

      el.loginPassword.value = '';
      applyAuthenticatedUser(data.user);
      await loadDocuments();
      showToast(`Welcome back, ${data.user.name}!`, 'success', 3000);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      el.loginSubmitBtn.disabled = false;
    }
  });

  el.registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const name = el.registerName.value.trim();
    const email = el.registerEmail.value.trim();
    const password = el.registerPassword.value;

    if (name.length < 2) {
      setAuthError('Please enter your name (at least 2 characters).');
      return;
    }
    if (!email || password.length < 6) {
      setAuthError('Enter a valid email and a password of at least 6 characters.');
      return;
    }

    el.registerSubmitBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create account.');

      el.registerPassword.value = '';
      applyAuthenticatedUser(data.user);
      await loadDocuments();
      showToast('Private account created! Your PDFs are only visible to you.', 'success', 4000);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      el.registerSubmitBtn.disabled = false;
    }
  });

  el.guestBtn.addEventListener('click', async () => {
    setAuthError('');
    el.guestBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/guest', {
        method: 'POST',
        credentials: 'same-origin',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start guest workspace.');

      applyAuthenticatedUser(data.user);
      await loadDocuments();
      showToast('Private guest workspace started — your PDFs stay isolated.', 'info', 4000);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      el.guestBtn.disabled = false;
    }
  });

  el.signOutBtn.addEventListener('click', async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {}
    showAuthOverlay();
    showToast('Signed out. Log back in anytime with your email and password.', 'info', 3500);
  });

  el.logoutBtn.addEventListener('click', async () => {
    const confirmed = window.confirm(
      'Log out will PERMANENTLY DELETE your account and all uploaded PDFs.\n\nIf you want to keep your account and sign back in later, click "Cancel" and use "Sign out" instead.\n\nDo you want to permanently delete your account?'
    );
    if (!confirmed) return;

    el.logoutBtn.disabled = true;
    try {
      const res = await fetch('/api/auth/account', {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not delete account.');
      }

      showAuthOverlay();
      showToast('Account and all uploaded PDFs permanently deleted. Register again to use the app.', 'info', 5000);
    } catch (err) {
      showToast(err.message || 'Failed to delete account.', 'error', 4500);
    } finally {
      el.logoutBtn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Document Library & Filtering
// ---------------------------------------------------------------------------
async function loadDocuments() {
  if (!state.user) return;
  try {
    const res = await fetch('/api/documents', { credentials: 'same-origin' });
    if (res.status === 401) {
      showAuthOverlay('Session expired. Please sign in again.');
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to load documents.');
    }

    state.documents = Array.isArray(data.documents) ? data.documents : [];

    // Drop any filter selections whose documents were deleted
    const validIds = new Set(state.documents.map((d) => String(d._id)));
    for (const id of [...state.selectedFilterIds]) {
      if (!validIds.has(id)) {
        state.selectedFilterIds.delete(id);
      }
    }

    renderDocumentList();
    updateFilterUI();
  } catch (err) {
    showToast(err.message || 'Could not load documents.', 'error');
  }
}

function updateFilterUI() {
  const count = state.selectedFilterIds.size;

  if (count === 0) {
    el.filterAllCheckbox.checked = true;
    el.filterSummary.textContent = 'All';
    el.chatScopeText.textContent =
      state.documents.length > 0
        ? `Grounded across all ${state.documents.filter((d) => d.status === 'ready').length} ready PDF(s)`
        : 'Upload a PDF to start asking questions';
  } else if (count === 1) {
    el.filterAllCheckbox.checked = false;
    const onlyId = [...state.selectedFilterIds][0];
    const doc = state.documents.find((d) => String(d._id) === onlyId);
    el.filterSummary.textContent = '1 selected';
    el.chatScopeText.textContent = `Filtered to: ${doc?.title || 'Selected PDF'}`;
  } else {
    el.filterAllCheckbox.checked = false;
    el.filterSummary.textContent = `${count} selected`;
    el.chatScopeText.textContent = `Filtered to ${count} selected PDFs`;
  }
}

function getStatusBadgeHtml(status) {
  if (status === 'ready') {
    return `<span class="badge badge-ready"><span class="badge-dot"></span>Ready</span>`;
  }
  if (status === 'failed') {
    return `<span class="badge badge-failed"><span class="badge-dot"></span>Failed</span>`;
  }
  return `<span class="badge badge-processing"><span class="badge-dot"></span>Processing</span>`;
}

function renderDocumentList() {
  const totalCount = state.documents.length;
  el.docCount.textContent = String(totalCount);

  el.docList.innerHTML = '';

  if (totalCount === 0 && state.pendingUploads.length === 0) {
    el.docList.appendChild(el.emptyLibrary);
    el.emptyLibrary.classList.remove('hidden');
    return;
  }

  // Render in-flight uploads immediately with a live "processing" badge
  for (const item of state.pendingUploads) {
    const card = document.createElement('div');
    card.className = 'doc-card is-uploading';
    card.innerHTML = `
      <div class="doc-body">
        <div class="doc-title-btn" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
        <div class="doc-meta-row">
          ${getStatusBadgeHtml('processing')}
          <span>Extracting &amp; embedding…</span>
        </div>
      </div>
    `;
    el.docList.appendChild(card);
  }

  for (const doc of state.documents) {
    const id = String(doc._id);
    const isChecked = state.selectedFilterIds.has(id);
    const isActive = state.activeDoc && String(state.activeDoc._id) === id;
    const isReady = doc.status === 'ready';

    const card = document.createElement('div');
    card.className = `doc-card${isActive ? ' is-active' : ''}`;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'doc-checkbox';
    checkbox.checked = isChecked;
    checkbox.disabled = !isReady;
    checkbox.title = isReady ? 'Include this PDF in chat filter' : 'Document is not ready for search';
    checkbox.setAttribute('aria-label', `Filter chat to ${doc.title}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        state.selectedFilterIds.add(id);
      } else {
        state.selectedFilterIds.delete(id);
      }
      updateFilterUI();
    });

    const body = document.createElement('div');
    body.className = 'doc-body';

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'doc-title-btn';
    titleBtn.textContent = doc.title;
    titleBtn.title = `Preview ${doc.title}`;
    titleBtn.addEventListener('click', () => {
      openPdfAtPage({
        documentId: id,
        docTitle: doc.title,
        url: doc.url,
        pageNumber: 1,
        fromCitation: false,
      });
    });

    const metaRow = document.createElement('div');
    metaRow.className = 'doc-meta-row';
    metaRow.innerHTML = `
      ${getStatusBadgeHtml(doc.status)}
      <span>${doc.totalPages}p · ${doc.chunkCount || 0} chunks</span>
    `;

    body.appendChild(titleBtn);
    body.appendChild(metaRow);

    if (doc.status === 'failed' && doc.errorMessage) {
      const errP = document.createElement('p');
      errP.className = 'doc-error-text';
      errP.textContent = doc.errorMessage;
      body.appendChild(errP);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'delete-btn';
    delBtn.title = `Delete ${doc.title}`;
    delBtn.setAttribute('aria-label', `Delete ${doc.title}`);
    delBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="3 6 5 6 21 6"></polyline>
        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
        <path d="M10 11v6"></path>
        <path d="M14 11v6"></path>
        <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
      </svg>
    `;
    delBtn.addEventListener('click', () => deleteDocument(doc));

    card.appendChild(checkbox);
    card.appendChild(body);
    card.appendChild(delBtn);

    el.docList.appendChild(card);
  }
}

async function deleteDocument(doc) {
  const confirmed = window.confirm(
    `Delete "${doc.title}" and all its indexed vector chunks?`
  );
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/documents/${encodeURIComponent(doc._id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    if (res.status === 401) {
      showAuthOverlay('Session expired. Please sign in again.');
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to delete document.');
    }

    state.selectedFilterIds.delete(String(doc._id));

    if (state.activeDoc && String(state.activeDoc._id) === String(doc._id)) {
      resetViewer();
    }

    showToast(`Deleted "${doc.title}".`, 'success');
    await loadDocuments();
  } catch (err) {
    showToast(err.message || 'Delete failed.', 'error');
  }
}

// ---------------------------------------------------------------------------
// PDF Upload (Drag & Drop + File Picker)
// ---------------------------------------------------------------------------
async function uploadPdfFile(file) {
  if (!file) return;

  const isPdfName = file.name.toLowerCase().endsWith('.pdf');
  if (!isPdfName || (file.type && file.type !== 'application/pdf')) {
    showToast('Only PDF (.pdf) files are allowed.', 'error');
    return;
  }

  if (file.size > 15 * 1024 * 1024) {
    showToast('PDF file exceeds the 15 MB size limit.', 'error');
    return;
  }

  const tempId = `upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  state.pendingUploads.unshift({ tempId, title: file.name });
  renderDocumentList();

  const formData = new FormData();
  formData.append('pdf', file);

  try {
    const res = await fetch('/api/upload', {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
    });
    if (res.status === 401) {
      showAuthOverlay('Session expired. Please sign in again.');
      return;
    }
    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || 'Upload failed.');
    }

    showToast(
      `Indexed "${data.document.title}" (${data.chunksIndexed} chunks across ${data.document.totalPages} pages).`,
      'success',
      5000
    );

    await loadDocuments();

    // Auto-preview first uploaded PDF if viewer is empty
    if (!state.activeDoc && data.document?.url) {
      openPdfAtPage({
        documentId: data.document._id,
        docTitle: data.document.title,
        url: data.document.url,
        pageNumber: 1,
        fromCitation: false,
      });
    }
  } catch (err) {
    showToast(err.message || 'Failed to upload PDF.', 'error', 5500);
    await loadDocuments();
  } finally {
    state.pendingUploads = state.pendingUploads.filter((u) => u.tempId !== tempId);
    renderDocumentList();
  }
}

function initUploadEvents() {
  el.dropZone.addEventListener('click', () => el.fileInput.click());

  el.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    files.forEach(uploadPdfFile);
    el.fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    el.dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.dropZone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((eventName) => {
    el.dropZone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.dropZone.classList.remove('drag-over');
    });
  });

  el.dropZone.addEventListener('drop', (e) => {
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;
    uploadPdfFile(files[0]);
  });

  el.filterAllCheckbox.addEventListener('change', () => {
    if (el.filterAllCheckbox.checked) {
      state.selectedFilterIds.clear();
      renderDocumentList();
      updateFilterUI();
    } else if (state.selectedFilterIds.size === 0) {
      // Keep checked until user picks a specific document checkbox
      el.filterAllCheckbox.checked = true;
      showToast('Select a checkbox next to any PDF to filter chat scope.', 'info', 3000);
    }
  });

  el.refreshDocsBtn.addEventListener('click', () => loadDocuments());
}

// ---------------------------------------------------------------------------
// Citation Resolution & Safe Answer Formatting
// ---------------------------------------------------------------------------
function resolveSourceForCitation(citedTitle, citedPage, sources) {
  const normalizedTitle = String(citedTitle || '').trim().toLowerCase();

  // First try exact title + page match in retrieved sources
  let match = sources.find(
    (s) =>
      String(s.docTitle || '').trim().toLowerCase() === normalizedTitle &&
      Number(s.pageNumber) === Number(citedPage)
  );

  // Fallback: match by title inside retrieved sources (keeping citedPage)
  if (!match) {
    match = sources.find(
      (s) => String(s.docTitle || '').trim().toLowerCase() === normalizedTitle
    );
  }

  // Fallback: match by partial filename in state.documents
  if (!match) {
    const docMatch = state.documents.find(
      (d) =>
        String(d.title || '').trim().toLowerCase() === normalizedTitle ||
        String(d.title || '').trim().toLowerCase().includes(normalizedTitle)
    );
    if (docMatch) {
      return {
        documentId: String(docMatch._id),
        docTitle: docMatch.title,
        url: docMatch.url,
        pageNumber: Number(citedPage) || 1,
      };
    }
    return null;
  }

  return {
    documentId: match.documentId,
    docTitle: match.docTitle,
    url: match.url,
    pageNumber: Number(citedPage) || match.pageNumber || 1,
  };
}

/**
 * Formats plain assistant text safely (escapes HTML first!) with minimal
 * markdown (**bold**, *italic*, `code`, bullet lists) and interactive
 * inline citation badges for `[docTitle, p. X]`.
 */
function formatAnswerHtml(rawText, sources = []) {
  const escaped = escapeHtml(rawText);

  // Replace inline citations [docTitle, p. X] (and multi-page [docTitle, pp. 1, 3]) using placeholder tokens
  const citationTokens = [];
  const withPlaceholders = escaped.replace(
    /\[([^[\]\n]+?),\s*pp?\.\s*(\d+(?:\s*,\s*\d+)*)\]/gi,
    (fullMatch, rawTitle, rawPages) => {
      const unescapedTitle = rawTitle
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");

      const pageNumbers = rawPages
        .split(',')
        .map((n) => Number.parseInt(n.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0);

      const buttonsHtml = pageNumbers
        .map((pageNum) => {
          const resolved = resolveSourceForCitation(unescapedTitle, pageNum, sources);
          const label = pageNumbers.length > 1
            ? `[${rawTitle.trim()}, p. ${pageNum}]`
            : fullMatch;
          if (resolved?.url) {
            return `<button type="button" class="inline-cite" data-doc-id="${escapeHtml(resolved.documentId)}" data-doc-title="${escapeHtml(resolved.docTitle)}" data-url="${escapeHtml(resolved.url)}" data-page="${resolved.pageNumber}" title="Jump to ${escapeHtml(resolved.docTitle)}, page ${resolved.pageNumber}">${label}</button>`;
          }
          return `<span class="inline-cite inline-cite-static">${label}</span>`;
        })
        .join(' ');

      const tokenIndex = citationTokens.length;
      citationTokens.push(buttonsHtml || fullMatch);
      return `@@CITE_TOKEN_${tokenIndex}@@`;
    }
  );

  // Basic safe inline markdown
  let formatted = withPlaceholders
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  // Split into paragraphs / bullet lists
  const lines = formatted.split('\n');
  const htmlParts = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${bulletMatch[1]}</li>`);
    } else {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      htmlParts.push(`<p>${trimmed}</p>`);
    }
  }

  if (inList) {
    htmlParts.push('</ul>');
  }

  let result = htmlParts.join('');
  result = result.replace(/@@CITE_TOKEN_(\d+)@@/g, (_m, idx) => citationTokens[Number(idx)] || '');
  return result;
}

// ---------------------------------------------------------------------------
// Chat UI
// ---------------------------------------------------------------------------
function scrollChatToBottom() {
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

function appendUserMessage(text) {
  el.chatWelcome.classList.add('hidden');

  const wrapper = document.createElement('div');
  wrapper.className = 'msg msg-user';
  wrapper.innerHTML = `
    <div class="msg-role">You</div>
    <div class="msg-bubble">${escapeHtml(text).replace(/\n/g, '<br />')}</div>
  `;

  el.chatMessages.appendChild(wrapper);
  scrollChatToBottom();
}

function appendThinkingIndicator() {
  const wrapper = document.createElement('div');
  wrapper.className = 'msg msg-assistant';
  wrapper.id = 'thinkingBubble';
  wrapper.innerHTML = `
    <div class="msg-role">Assistant</div>
    <div class="msg-bubble">
      <div class="thinking-row">
        <div class="dots" aria-hidden="true"><span></span><span></span><span></span></div>
        <span>Searching vector index &amp; generating cited answer…</span>
      </div>
    </div>
  `;
  el.chatMessages.appendChild(wrapper);
  scrollChatToBottom();
  return wrapper;
}

function appendAssistantMessage({ answer, sources = [], isError = false }) {
  const wrapper = document.createElement('div');
  wrapper.className = `msg msg-assistant${isError ? ' msg-error' : ''}`;

  const role = document.createElement('div');
  role.className = 'msg-role';
  role.textContent = isError ? 'System' : 'Assistant';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  if (isError) {
    bubble.textContent = answer;
  } else {
    bubble.innerHTML = formatAnswerHtml(answer, sources);

    // Attach click handlers to inline [docTitle, p. X] buttons
    bubble.querySelectorAll('.inline-cite[data-url]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openPdfAtPage({
          documentId: btn.dataset.docId,
          docTitle: btn.dataset.docTitle,
          url: btn.dataset.url,
          pageNumber: Number.parseInt(btn.dataset.page, 10) || 1,
          fromCitation: true,
        });
      });
    });
  }

  wrapper.appendChild(role);
  wrapper.appendChild(bubble);

  // Render clickable citation chips below answer
  if (!isError && Array.isArray(sources) && sources.length > 0) {
    const sourcesWrap = document.createElement('div');
    sourcesWrap.className = 'sources-wrap';

    const label = document.createElement('div');
    label.className = 'sources-label';
    label.textContent = `Sources (${sources.length})`;

    const chips = document.createElement('div');
    chips.className = 'source-chips';

    for (const src of sources) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'source-chip';
      const scorePct = formatPercent(src.score);
      chip.title = src.snippet
        ? `${src.docTitle} — Page ${src.pageNumber} (${scorePct})\n\n"${src.snippet}"`
        : `Jump to ${src.docTitle}, page ${src.pageNumber}`;

      chip.innerHTML = `
        <span>[</span><span class="source-chip-title">${escapeHtml(src.docTitle)}</span><span>, p. ${src.pageNumber} ·</span><span class="source-chip-score">${scorePct}</span><span>]</span>
      `;

      if (src.url) {
        chip.addEventListener('click', () => {
          openPdfAtPage({
            documentId: src.documentId,
            docTitle: src.docTitle,
            url: src.url,
            pageNumber: Number(src.pageNumber) || 1,
            fromCitation: true,
          });
        });
      } else {
        chip.disabled = true;
      }

      chips.appendChild(chip);
    }

    sourcesWrap.appendChild(label);
    sourcesWrap.appendChild(chips);
    wrapper.appendChild(sourcesWrap);
  }

  el.chatMessages.appendChild(wrapper);
  scrollChatToBottom();
}

function updateSendButtonState() {
  const hasText = el.questionInput.value.trim().length > 0;
  el.sendBtn.disabled = !hasText || state.isAsking;
}

function autoResizeTextarea() {
  el.questionInput.style.height = 'auto';
  el.questionInput.style.height = `${Math.min(el.questionInput.scrollHeight, 130)}px`;
}

async function handleChatSubmit(e) {
  e.preventDefault();
  if (state.isAsking) return;

  const question = el.questionInput.value.trim();
  if (!question) {
    showToast('Please enter a question first.', 'info', 2500);
    el.questionInput.focus();
    return;
  }

  state.isAsking = true;
  el.questionInput.value = '';
  autoResizeTextarea();
  updateSendButtonState();

  appendUserMessage(question);
  const thinkingEl = appendThinkingIndicator();

  const payload = {
    question,
    history: state.chatHistory.slice(-6),
  };
  const selectedIds = [...state.selectedFilterIds];
  if (selectedIds.length === 1) {
    payload.documentId = selectedIds[0];
  } else if (selectedIds.length > 1) {
    payload.documentIds = selectedIds;
  }

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      thinkingEl.remove();
      showAuthOverlay('Session expired. Please sign in again.');
      return;
    }

    const data = await res.json();
    thinkingEl.remove();

    if (!res.ok) {
      throw new Error(data.error || 'Failed to get an answer.');
    }

    appendAssistantMessage({
      answer: data.answer,
      sources: data.sources || [],
    });

    state.chatHistory.push({ role: 'user', text: question });
    state.chatHistory.push({ role: 'assistant', text: data.answer });
    if (state.chatHistory.length > 12) {
      state.chatHistory = state.chatHistory.slice(-12);
    }
  } catch (err) {
    thinkingEl.remove();
    appendAssistantMessage({
      answer: err.message || 'An error occurred while searching your documents.',
      isError: true,
    });
  } finally {
    state.isAsking = false;
    updateSendButtonState();
    el.questionInput.focus();
  }
}

function initChatEvents() {
  el.chatForm.addEventListener('submit', handleChatSubmit);

  el.questionInput.addEventListener('input', () => {
    autoResizeTextarea();
    updateSendButtonState();
  });

  el.questionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!el.sendBtn.disabled) {
        el.chatForm.requestSubmit();
      }
    }
  });

  el.clearChatBtn.addEventListener('click', () => {
    const messages = el.chatMessages.querySelectorAll('.msg');
    messages.forEach((m) => m.remove());
    state.chatHistory = [];
    el.chatWelcome.classList.remove('hidden');
    el.questionInput.focus();
  });

  document.querySelectorAll('.suggestion-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prompt = btn.dataset.prompt || '';
      el.questionInput.value = prompt;
      autoResizeTextarea();
      updateSendButtonState();
      el.questionInput.focus();
    });
  });
}

// ---------------------------------------------------------------------------
// Mozilla PDF.js Viewer
// ---------------------------------------------------------------------------
function updateViewerControls() {
  const loaded = Boolean(state.pdfDoc);
  el.prevPageBtn.disabled = !loaded || state.currentPage <= 1;
  el.nextPageBtn.disabled = !loaded || state.currentPage >= state.totalPages;
  el.pageInput.disabled = !loaded;
  el.zoomOutBtn.disabled = !loaded;
  el.zoomInBtn.disabled = !loaded;
  el.zoomFitBtn.disabled = !loaded;

  el.pageInput.value = loaded ? String(state.currentPage) : '1';
  el.pageInput.max = loaded ? String(state.totalPages) : '1';
  el.pageCountLabel.textContent = loaded ? String(state.totalPages) : '0';
  el.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function resetViewer() {
  if (state.renderTask) {
    try {
      state.renderTask.cancel();
    } catch {}
    state.renderTask = null;
  }

  state.activeDoc = null;
  state.pdfDoc = null;
  state.currentPage = 1;
  state.totalPages = 0;

  el.viewerDocTitle.textContent = 'PDF Viewer';
  el.viewerStatusMeta.textContent = 'Click a document or citation to inspect';
  el.openExternalBtn.href = '#';
  el.openExternalBtn.classList.add('disabled-link');
  el.jumpBanner.classList.add('hidden');
  el.viewerLoading.classList.add('hidden');
  el.canvasWrapper.classList.add('hidden');
  el.viewerEmpty.classList.remove('hidden');

  updateViewerControls();
  renderDocumentList();
}

function showJumpBanner(docTitle, pageNumber) {
  el.jumpBanner.textContent = `Jumped to ${docTitle} · Page ${pageNumber}`;
  el.jumpBanner.classList.remove('hidden');
  el.canvasWrapper.classList.remove('highlight-pulse');
  // Force reflow so pulse restarts cleanly on repeated clicks
  void el.canvasWrapper.offsetWidth;
  el.canvasWrapper.classList.add('highlight-pulse');

  window.clearTimeout(showJumpBanner._timer);
  showJumpBanner._timer = window.setTimeout(() => {
    el.canvasWrapper.classList.remove('highlight-pulse');
  }, 1500);
}

async function renderPage(pageNumber, { pulse = false } = {}) {
  if (!state.pdfDoc) return;

  const targetPage = Math.max(1, Math.min(pageNumber, state.totalPages));
  state.currentPage = targetPage;
  updateViewerControls();

  if (state.renderTask) {
    try {
      state.renderTask.cancel();
    } catch {}
    state.renderTask = null;
  }

  el.viewerEmpty.classList.add('hidden');
  el.viewerLoading.classList.remove('hidden');

  try {
    const page = await state.pdfDoc.getPage(targetPage);

    if (state.fitMode) {
      const unscaledViewport = page.getViewport({ scale: 1 });
      const availableWidth = Math.max(el.viewerStage.clientWidth - 40, 260);
      state.zoom = Math.max(0.5, Math.min(2.2, availableWidth / unscaledViewport.width));
    }

    const viewport = page.getViewport({ scale: state.zoom });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = el.pdfCanvas;
    const context = canvas.getContext('2d');

    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const renderTask = page.render({ canvasContext: context, viewport });
    state.renderTask = renderTask;
    await renderTask.promise;

    state.renderTask = null;
    el.viewerLoading.classList.add('hidden');
    el.canvasWrapper.classList.remove('hidden');
    el.viewerStatusMeta.textContent = `Page ${targetPage} of ${state.totalPages}`;
    updateViewerControls();

    if (pulse && state.activeDoc) {
      showJumpBanner(state.activeDoc.title, targetPage);
      el.viewerStage.scrollTop = 0;
    }
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') {
      return;
    }
    el.viewerLoading.classList.add('hidden');
    showToast(`Could not render page ${targetPage}: ${err.message}`, 'error');
  }
}

async function openPdfAtPage({ documentId, docTitle, url, pageNumber = 1, fromCitation = false }) {
  if (!window.pdfjsLib) {
    showToast('PDF.js failed to load from CDN. Check your internet connection.', 'error');
    return;
  }

  if (!url) {
    showToast('PDF file URL is unavailable for this citation.', 'error');
    return;
  }

  const sameDocument = state.activeDoc && state.activeDoc.url === url && state.pdfDoc;

  if (sameDocument) {
    await renderPage(pageNumber, { pulse: fromCitation });
    if (!fromCitation) {
      el.jumpBanner.classList.add('hidden');
    }
    return;
  }

  state.activeDoc = { _id: documentId, title: docTitle, url };
  el.viewerDocTitle.textContent = docTitle;
  el.viewerStatusMeta.textContent = 'Loading PDF…';
  el.openExternalBtn.href = url;
  el.openExternalBtn.classList.remove('disabled-link');
  el.viewerEmpty.classList.add('hidden');
  el.canvasWrapper.classList.add('hidden');
  el.viewerLoading.classList.remove('hidden');
  el.jumpBanner.classList.add('hidden');

  renderDocumentList();

  try {
    const loadingTask = window.pdfjsLib.getDocument({
      url,
      withCredentials: true,
    });
    const pdfDoc = await loadingTask.promise;

    state.pdfDoc = pdfDoc;
    state.totalPages = pdfDoc.numPages;
    state.fitMode = true;

    await renderPage(pageNumber, { pulse: fromCitation });
  } catch (err) {
    el.viewerLoading.classList.add('hidden');
    el.viewerEmpty.classList.remove('hidden');
    el.viewerStatusMeta.textContent = 'Failed to load PDF';
    showToast(`Failed to open "${docTitle}": ${err.message}`, 'error');
  }
}

function initViewerEvents() {
  el.prevPageBtn.addEventListener('click', () => {
    if (state.currentPage > 1) {
      renderPage(state.currentPage - 1);
    }
  });

  el.nextPageBtn.addEventListener('click', () => {
    if (state.currentPage < state.totalPages) {
      renderPage(state.currentPage + 1);
    }
  });

  el.pageInput.addEventListener('change', () => {
    const target = Number.parseInt(el.pageInput.value, 10);
    if (Number.isFinite(target)) {
      renderPage(target);
    } else {
      el.pageInput.value = String(state.currentPage);
    }
  });

  el.zoomOutBtn.addEventListener('click', () => {
    state.fitMode = false;
    state.zoom = Math.max(0.4, Number((state.zoom - 0.15).toFixed(2)));
    renderPage(state.currentPage);
  });

  el.zoomInBtn.addEventListener('click', () => {
    state.fitMode = false;
    state.zoom = Math.min(3, Number((state.zoom + 0.15).toFixed(2)));
    renderPage(state.currentPage);
  });

  el.zoomFitBtn.addEventListener('click', () => {
    state.fitMode = true;
    renderPage(state.currentPage);
  });

  // Re-fit canvas cleanly when viewport resizes
  let resizeTimer;
  window.addEventListener('resize', () => {
    if (!state.pdfDoc || !state.fitMode) return;
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => renderPage(state.currentPage), 180);
  });
}

// ---------------------------------------------------------------------------
// Draggable Split-Panel Resizers
// ---------------------------------------------------------------------------
function initResizers() {
  function attachResizer(handle, onDrag) {
    let dragging = false;

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      dragging = true;
      handle.classList.add('is-dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      onDrag(e);
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('is-dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (state.pdfDoc && state.fitMode) {
        renderPage(state.currentPage);
      }
    });
  }

  attachResizer(el.resizerLeft, (e) => {
    const rect = el.workspace.getBoundingClientRect();
    const width = Math.max(240, Math.min(460, e.clientX - rect.left));
    el.panelLibrary.style.flexBasis = `${width}px`;
  });

  attachResizer(el.resizerRight, (e) => {
    const rect = el.workspace.getBoundingClientRect();
    const width = Math.max(300, Math.min(rect.width * 0.65, rect.right - e.clientX));
    el.panelViewer.style.flexBasis = `${width}px`;
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function init() {
  initTheme();
  initAuthEvents();
  initUploadEvents();
  initChatEvents();
  initViewerEvents();
  initResizers();
  updateViewerControls();
  checkHealth();
  checkSession();
}

init();
