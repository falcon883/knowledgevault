import { useRef, useState } from 'react';
import { uploadDocument } from '../api.js';
import {
  IconAlertCircle,
  IconBookOpen,
  IconCheckCircle,
  IconCopy,
  IconFile,
  IconFileText,
  IconFolder,
  IconPen,
  IconPlus,
  IconSave,
  IconSearch,
  IconTag,
  IconUploadCloud,
} from '../icons.jsx';
import folderArt from '../assets/folder-art.webp';

/**
 * KV-19 — Capture / upload screen.
 * KV-29 — Polish: client-side validation with visible messages, a file
 * size check that states the limit, per-case readable messages for the
 * backend errors from KV-24/KV-25, a Browse link on success, titles
 * derived from the first line for notes/articles, and .txt file picking.
 * KV-49 — upload progress: a determinate progress bar while the bytes
 * are going up (api.js reports it through XMLHttpRequest), then a
 * processing state; the "Saved" confirmation links straight to the
 * saved document in Browse instead of only to the list.
 * KV-58 — error messages come from the API: each backend error code
 * (backend README, "Upload errors") gets its own heading and the
 * backend's detail text is shown verbatim, so what the user reads is
 * what the server said. The screen stays usable after an error — no
 * reload, the form keeps its contents, Retry re-sends the same file.
 *
 * The backend accepts application/pdf and text/plain only, so notes and
 * article text are uploaded as .txt files; the title field becomes the
 * filename since the API has no separate title field.
 *
 * Nov 2026 theme — on desktop the card splits into two columns: the
 * form on the left and a rail on the right carrying the folder
 * illustration and the three things the backend does after a save
 * (auto-tagging, summary, semantic indexing). The rail stacks below
 * the form on narrow screens.
 */

const KINDS = ['PDF', 'Note', 'Article'];
const KIND_ICONS = { PDF: IconFile, Note: IconPen, Article: IconBookOpen };

// From the KV-24 upload validation story: files over the maximum size
// are rejected with HTTP 413 and the limit stated in the message.
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_LABEL = '10 MB';
const TITLE_MAX = 80; // sanitizeFilename cap, in characters

function sanitizeFilename(title, extension) {
  const base = (title || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, TITLE_MAX) || 'untitled';
  return `${base}.${extension}`;
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 bytes';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function firstLineOf(text) {
  return (text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';
}

function validatePdfFile(chosen) {
  const looksPdf =
    chosen.type === 'application/pdf' || chosen.name.toLowerCase().endsWith('.pdf');
  if (!looksPdf) {
    return 'That file is not a PDF. Choose a PDF file, or switch to Note or Article to save text instead.';
  }
  if (chosen.size === 0) {
    return 'That file is empty (0 bytes), so there is nothing to save.';
  }
  if (chosen.size > MAX_FILE_BYTES) {
    return `That file is ${formatBytes(chosen.size)}. Uploads are limited to ${MAX_FILE_LABEL}.`;
  }
  return '';
}

/**
 * Map an upload failure to a readable message for its specific case
 * (KV-58). The backend (KV-52) returns every error in the same shape —
 * a plain-language `detail` that can be shown as it is, and a stable
 * `code` the screen branches on — so the heading comes from the code
 * and the message is the backend's own detail, verbatim. The fallback
 * at the end covers codes the screen does not know yet: it still shows
 * the backend's detail rather than inventing its own wording.
 */
const UPLOAD_ERROR_HEADINGS = {
  no_file: 'No file was sent.',
  unsupported_type: 'That file type is not supported.',
  file_too_large: 'That file is too large.',
  empty_file: 'That file is empty.',
  unreadable_pdf: 'That file could not be read.',
  password_protected_pdf: 'That PDF needs a password.',
  unreadable_text: 'That file could not be read.',
  no_text: 'No readable text found.',
  text_too_long: 'That document is too long.',
  duplicate_document: 'Already in your vault.',
  processing_failed: 'Saving failed.',
  service_unavailable: 'The server is unavailable.',
};

function describeUploadError(err) {
  const detail = err?.detail;
  const detailText =
    typeof detail === 'string'
      ? detail
      : detail && typeof detail === 'object'
        ? detail.message || ''
        : '';

  // fetch/XHR itself rejected: the backend is down or unreachable.
  if (err && err.status == null) {
    return {
      tone: 'error',
      heading: 'Can’t reach the server.',
      message:
        'The KnowledgeVault backend is not responding. Make sure it is running, then try again.',
      retry: true,
    };
  }

  if (err.code === 'duplicate_document') {
    const existing = err.existing;
    const existingName =
      (existing && existing.filename) ||
      detailText.match(/["“]([^"”]+)["”]/)?.[1] ||
      '';
    return {
      tone: 'duplicate',
      heading: 'Already in your vault.',
      message:
        detailText ||
        (existingName
          ? `This content is already saved as “${existingName}”. Nothing was added.`
          : 'This content is already saved in your vault. Nothing was added.'),
      retry: false,
      // Link the confirmation to the document already stored, when the
      // backend told us which one it is (KV-25 `existing.id`).
      documentId: existing && existing.id != null ? existing.id : null,
      browse: true,
    };
  }

  if (err.code && UPLOAD_ERROR_HEADINGS[err.code]) {
    return {
      tone: 'error',
      heading: UPLOAD_ERROR_HEADINGS[err.code],
      message:
        detailText ||
        err?.message ||
        'Please try again.',
      // A failure on the server side (or a too-long text) is worth one
      // retry with the same file; a rejected file is not — retrying the
      // same file would fail the same way.
      retry: err.code === 'processing_failed' || err.code === 'service_unavailable',
    };
  }

  return {
    tone: 'error',
    heading: 'Upload failed.',
    message: detailText || err?.message || 'Please try again.',
    retry: true,
  };
}

export default function UploadScreen({ onNavigate } = {}) {
  const [kind, setKind] = useState('PDF');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState(null);
  const [text, setText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | uploading | ready | error
  const [progress, setProgress] = useState(null); // KV-49: 0-100 while uploading, null otherwise
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const [fileError, setFileError] = useState('');
  const [textError, setTextError] = useState('');
  const fileInputRef = useRef(null);
  const textInputRef = useRef(null);

  const isPdfKind = kind === 'PDF';
  const canSave =
    status !== 'uploading' &&
    (isPdfKind ? !!file : text.trim().length > 0);
  const derivedName =
    !isPdfKind && !title.trim() && text.trim()
      ? sanitizeFilename(firstLineOf(text), 'txt')
      : null;

  function pickFile(chosen) {
    if (!chosen) return;
    const problem = validatePdfFile(chosen);
    if (problem) {
      setFileError(problem);
      setFile(null);
      return;
    }
    setFileError('');
    setFile(chosen);
  }

  async function pickTextFile(chosen) {
    if (!chosen) return;
    const looksText =
      chosen.type === 'text/plain' || chosen.name.toLowerCase().endsWith('.txt');
    if (!looksText) {
      setTextError('That file is not a plain text file. Choose a .txt file.');
      return;
    }
    if (chosen.size === 0) {
      setTextError('That file is empty (0 bytes), so there is nothing to load.');
      return;
    }
    if (chosen.size > MAX_FILE_BYTES) {
      setTextError(
        `That file is ${formatBytes(chosen.size)}. Uploads are limited to ${MAX_FILE_LABEL}.`,
      );
      return;
    }
    try {
      const content = await chosen.text();
      setText(content);
      setTextError('');
      if (!title.trim()) {
        setTitle(chosen.name.replace(/\.txt$/i, ''));
      }
    } catch {
      setTextError('That file could not be read.');
    }
  }

  function clearFile() {
    setFile(null);
    setFileError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function onDrop(e) {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files?.[0]);
  }

  async function handleSave() {
    setFailure(null);
    setResult(null);

    // Re-check before upload so nothing invalid reaches the backend.
    if (isPdfKind) {
      const problem = file ? validatePdfFile(file) : 'Choose a PDF file first.';
      if (problem) {
        setFileError(problem);
        return;
      }
    } else if (!text.trim()) {
      setTextError('Write or paste some text first, or choose a .txt file.');
      return;
    }

    let uploadFile;
    try {
      if (isPdfKind) {
        const filename = title.trim()
          ? sanitizeFilename(title, 'pdf')
          : file.name;
        uploadFile = new File([file], filename, { type: 'application/pdf' });
      } else {
        const nameSource = title.trim() || firstLineOf(text);
        uploadFile = new File([text.trim()], sanitizeFilename(nameSource, 'txt'), {
          type: 'text/plain',
        });
      }
    } catch {
      setStatus('error');
      setFailure({
        tone: 'error',
        heading: 'Upload failed.',
        message: 'Could not prepare the file for upload.',
        retry: false,
      });
      return;
    }

    setStatus('uploading');
    setProgress(0);
    try {
      // KV-49: onProgress drives the progress bar below; the upload
      // itself is the first phase, the backend's processing (extract,
      // tag, summarise, index) is the second — the bar hitting 100%
      // means the bytes are up, not that the document is saved yet.
      const saved = await uploadDocument(uploadFile, {
        onProgress: (pct) => setProgress(pct),
      });
      setResult(saved);
      setProgress(null);
      setStatus('ready');
    } catch (err) {
      setFailure(describeUploadError(err));
      setProgress(null);
      setStatus('error');
    }
  }

  function reset() {
    setStatus('idle');
    setProgress(null);
    setResult(null);
    setFailure(null);
    setFileError('');
    setTextError('');
    setFile(null);
    setText('');
    setTitle('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (textInputRef.current) textInputRef.current.value = '';
  }

  const tags = (result?.tags || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  return (
    <section className="kv-card kv-capture2" aria-labelledby="capture-heading">
      <h2 id="capture-heading">Add to your vault</h2>
      <p className="kv-lede">
        Save a PDF, a note, or article text. It will be extracted, indexed for
        semantic search, and automatically tagged with a summary.
      </p>

      <div className="kv-capture2-grid">
        <div className="kv-capture2-main">
      <div className="kv-kind-toggle" role="group" aria-label="Document kind">
        {KINDS.map((k) => {
          const KindIcon = KIND_ICONS[k];
          return (
            <button
              key={k}
              type="button"
              className="kv-kind-btn"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setFileError('');
                setTextError('');
                setFailure(null);
                if (status === 'error') setStatus('idle');
              }}
            >
              <KindIcon size={15} />
              {k}
            </button>
          );
        })}
      </div>

      <label className="kv-label" htmlFor="kv-title">
        Title
      </label>
      <input
        id="kv-title"
        className="kv-input"
        type="text"
        placeholder="Document title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-describedby="kv-title-hint"
      />
      <p className="kv-meta" id="kv-title-hint">
        {isPdfKind
          ? 'Optional — used as the saved filename. Leave blank to keep the file’s own name.'
          : 'Optional — if blank, the first line of your text becomes the title.'}
        {title.length > 0 && ` ${title.length}/${TITLE_MAX}`}
      </p>

      {isPdfKind ? (
        <>
          <div
            className={`kv-drop${dragging ? ' dragging' : ''}${fileError ? ' invalid' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            aria-label="Choose a PDF file to upload"
            aria-invalid={!!fileError}
            aria-describedby={fileError ? 'kv-file-error' : undefined}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
          >
            <span className="kv-drop-icon">
              <IconUploadCloud size={30} />
            </span>
            <p>{file ? file.name : 'Drop a PDF here, or click to choose one'}</p>
            <p className="kv-meta">PDF files only, up to {MAX_FILE_LABEL}.</p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              aria-label="Choose PDF"
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = '';
              }}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
          {fileError && (
            <p className="kv-field-error" id="kv-file-error" role="alert">
              {fileError}
            </p>
          )}
          {file && !fileError && (
            <div className="kv-filebar">
              <IconFileText size={17} />
              <span className="kv-filebar-name">{file.name}</span>
              <span className="kv-meta">{formatBytes(file.size)}</span>
              <button
                type="button"
                className="kv-btn kv-btn-secondary kv-btn-small"
                onClick={clearFile}
              >
                Remove
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <label className="kv-label" htmlFor="kv-text">
            {kind === 'Note' ? 'Note' : 'Article text'}
          </label>
          <textarea
            id="kv-text"
            className="kv-textarea"
            placeholder="Paste or write your text here"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (e.target.value.trim()) setTextError('');
            }}
            aria-invalid={!!textError}
            aria-describedby={textError ? 'kv-text-error' : undefined}
          />
          <div className="kv-text-tools">
            <button
              type="button"
              className="kv-btn kv-btn-secondary kv-btn-small"
              onClick={() => textInputRef.current?.click()}
            >
              <IconFileText size={15} />
              Choose a .txt file
            </button>
            <input
              ref={textInputRef}
              type="file"
              hidden
              accept=".txt,text/plain"
              aria-label="Choose a plain text file"
              onChange={(e) => {
                pickTextFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <span className="kv-meta">
              {text.length} character{text.length === 1 ? '' : 's'}
              {derivedName && ` · will be saved as “${derivedName}”`}
            </span>
          </div>
          {textError && (
            <p className="kv-field-error" id="kv-text-error" role="alert">
              {textError}
            </p>
          )}
        </>
      )}

      <button
        type="button"
        className="kv-btn kv-capture2-save"
        disabled={!canSave}
        onClick={handleSave}
      >
        {status === 'uploading' ? (
          <>
            <span className="kv-spinner" aria-hidden="true" />
            Uploading…
          </>
        ) : (
          <>
            <IconSave size={17} />
            Save to vault
          </>
        )}
      </button>

      <div className="kv-status" aria-live="polite">
        {status === 'uploading' && (
          <div className="kv-status info">
            {progress != null && progress < 100 ? (
              <>
                <span className="kv-progress-label">
                  Uploading… {progress}%
                </span>
                <span
                  className="kv-progress"
                  role="progressbar"
                  aria-label="Upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress}
                >
                  <i style={{ width: `${progress}%` }} />
                </span>
                <span className="kv-meta">
                  {file ? formatBytes(file.size) : ''} — the document is
                  processed after the upload finishes.
                </span>
              </>
            ) : (
              <>
                <span className="kv-spinner" aria-hidden="true" />
                Uploaded — processing your document…
              </>
            )}
          </div>
        )}
        {status === 'ready' && result && (
          <div className="kv-status ok">
            <IconCheckCircle size={17} />
            <strong>Saved.</strong> “{result.filename}” is indexed
            {result.chunk_count != null && ` (${result.chunk_count} chunks)`}.
            {tags.length > 0 && (
              <div style={{ marginTop: '0.5rem' }}>
                {tags.map((t) => (
                  <span key={t} className="kv-chip">
                    {t}
                  </span>
                ))}
              </div>
            )}
            {result.summary && (
              <p style={{ margin: '0.5rem 0 0' }}>{result.summary}</p>
            )}
            <div className="kv-row" style={{ marginTop: '0.75rem' }}>
              {onNavigate && result.id != null && (
                <button
                  type="button"
                  className="kv-btn"
                  style={{ marginTop: 0 }}
                  onClick={() => onNavigate('browse', { documentId: result.id })}
                >
                  <IconFolder size={15} />
                  View in Browse
                </button>
              )}
              {onNavigate && result.id == null && (
                <button
                  type="button"
                  className="kv-btn"
                  style={{ marginTop: 0 }}
                  onClick={() => onNavigate('browse')}
                >
                  <IconFolder size={15} />
                  View in Browse
                </button>
              )}
              <button
                type="button"
                className="kv-btn kv-btn-secondary"
                style={{ marginTop: 0 }}
                onClick={reset}
              >
                <IconPlus size={15} />
                Add another
              </button>
            </div>
          </div>
        )}
        {status === 'error' && failure && (
          <div className={`kv-status ${failure.tone === 'duplicate' ? 'duplicate' : 'error'}`}>
            {failure.tone === 'duplicate' ? (
              <IconCopy size={17} />
            ) : (
              <IconAlertCircle size={17} />
            )}
            <strong>{failure.heading}</strong> {failure.message}
            <div className="kv-row" style={{ marginTop: '0.75rem' }}>
              {failure.retry && (
                <button
                  type="button"
                  className="kv-btn kv-btn-secondary"
                  style={{ marginTop: 0 }}
                  onClick={handleSave}
                  disabled={!canSave}
                >
                  Retry
                </button>
              )}
              {failure.browse && onNavigate && failure.documentId != null && (
                <button
                  type="button"
                  className="kv-btn kv-btn-secondary"
                  style={{ marginTop: 0 }}
                  onClick={() => onNavigate('browse', { documentId: failure.documentId })}
                >
                  <IconFolder size={15} />
                  View in Browse
                </button>
              )}
              {failure.browse && onNavigate && failure.documentId == null && (
                <button
                  type="button"
                  className="kv-btn kv-btn-secondary"
                  style={{ marginTop: 0 }}
                  onClick={() => onNavigate('browse')}
                >
                  <IconFolder size={15} />
                  View in Browse
                </button>
              )}
              {failure.tone === 'duplicate' && (
                <button
                  type="button"
                  className="kv-btn kv-btn-secondary"
                  style={{ marginTop: 0 }}
                  onClick={reset}
                >
                  Add something else
                </button>
              )}
            </div>
          </div>
        )}
      </div>
        </div>

        <aside className="kv-capture2-rail" aria-label="What happens after saving">
          <img className="kv-capture2-art" src={folderArt} alt="" aria-hidden="true" />
          <h3 className="kv-capture2-rail-title">After saving</h3>
          <ul className="kv-capture2-steps">
            <li>
              <span className="kv-capture2-chip">
                <IconTag size={17} />
              </span>
              <span className="kv-capture2-step-text">
                <strong>Auto-tagging</strong>
                <span>Relevant tags are added automatically.</span>
              </span>
              <span className="kv-capture2-check">
                <IconCheckCircle size={18} />
              </span>
            </li>
            <li>
              <span className="kv-capture2-chip">
                <IconFileText size={17} />
              </span>
              <span className="kv-capture2-step-text">
                <strong>Smart summary</strong>
                <span>Key points extracted for quick reading.</span>
              </span>
              <span className="kv-capture2-check">
                <IconCheckCircle size={18} />
              </span>
            </li>
            <li>
              <span className="kv-capture2-chip">
                <IconSearch size={17} />
              </span>
              <span className="kv-capture2-step-text">
                <strong>Semantic search</strong>
                <span>Find it later with natural language.</span>
              </span>
              <span className="kv-capture2-check">
                <IconCheckCircle size={18} />
              </span>
            </li>
          </ul>
          <p className="kv-meta">Tags and a summary appear after processing.</p>
        </aside>
      </div>
    </section>
  );
}
