import { act, render, screen, fireEvent } from '@testing-library/react';
import UploadScreen from './UploadScreen.jsx';
import { uploadDocument } from '../api.js';

// KV-49 — upload progress and the "Saved" link to the document.
// KV-58 — per-case error messages from the API's own detail text.
vi.mock('../api.js', () => ({
  uploadDocument: vi.fn(),
}));

function uploadError({ status, code, detail, existing = null }) {
  const err = new Error(detail);
  err.status = status;
  err.code = code;
  err.detail = detail;
  err.existing = existing;
  return err;
}

function saveNote(onNavigate = vi.fn(), text = 'hello world') {
  render(<UploadScreen onNavigate={onNavigate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Note' }));
  fireEvent.change(screen.getByLabelText('Note'), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: /save to vault/i }));
}

describe('UploadScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('links the Saved confirmation to the saved document (KV-49)', async () => {
    const onNavigate = vi.fn();
    uploadDocument.mockResolvedValue({
      id: 7,
      filename: 'hello-world.txt',
      chunk_count: 2,
      tags: '',
      summary: '',
    });
    saveNote(onNavigate);

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /view in browse/i }));
    expect(onNavigate).toHaveBeenCalledWith('browse', { documentId: 7 });
  });

  it('shows upload progress, then the processing state at 100% (KV-49)', async () => {
    let resolveUpload;
    let report;
    uploadDocument.mockImplementation((file, { onProgress } = {}) => {
      report = onProgress;
      onProgress?.(42);
      return new Promise((res) => {
        resolveUpload = res;
      });
    });
    saveNote();

    const bar = await screen.findByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText('Uploading… 42%')).toBeInTheDocument();

    await act(async () => {
      report(100);
    });
    expect(
      screen.getByText('Uploaded — processing your document…'),
    ).toBeInTheDocument();

    await act(async () => {
      resolveUpload({ id: 1, filename: 'hello-world.txt' });
    });
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('shows the backend detail for a too-large file and stays usable (KV-58)', async () => {
    uploadDocument.mockRejectedValue(
      uploadError({
        status: 413,
        code: 'file_too_large',
        detail:
          'This file is larger than the 10 MB limit. Try a smaller file, or split it into parts.',
      }),
    );
    saveNote();

    expect(await screen.findByText('That file is too large.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This file is larger than the 10 MB limit. Try a smaller file, or split it into parts.',
      ),
    ).toBeInTheDocument();
    // No reload, no reset: the text is still there and Save works.
    expect(screen.getByLabelText('Note')).toHaveValue('hello world');
    expect(
      screen.getByRole('button', { name: /save to vault/i }),
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: /retry/i }),
    ).not.toBeInTheDocument();
  });

  it('links a duplicate to the document already stored (KV-58)', async () => {
    const onNavigate = vi.fn();
    uploadDocument.mockRejectedValue(
      uploadError({
        status: 409,
        code: 'duplicate_document',
        detail: 'This looks like a file you already uploaded: "notes.txt".',
        existing: { id: 3, filename: 'notes.txt' },
      }),
    );
    saveNote(onNavigate);

    expect(await screen.findByText('Already in your vault.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This looks like a file you already uploaded: "notes.txt".',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /view in browse/i }));
    expect(onNavigate).toHaveBeenCalledWith('browse', { documentId: 3 });
  });

  it('an unreachable server offers a retry that re-sends the file (KV-58)', async () => {
    const networkError = new Error('Upload failed (network error)');
    uploadDocument
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce({ id: 5, filename: 'hello-world.txt' });
    saveNote();

    expect(await screen.findByText('Can’t reach the server.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(uploadDocument).toHaveBeenCalledTimes(2);
  });

  it('uploads a chosen PDF file (KV-49)', async () => {
    uploadDocument.mockResolvedValue({ id: 2, filename: 'a.pdf' });
    render(<UploadScreen onNavigate={vi.fn()} />);
    const file = new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Choose PDF'), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: /save to vault/i }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(uploadDocument).toHaveBeenCalledTimes(1);
    expect(uploadDocument.mock.calls[0][0].name).toBe('a.pdf');
  });
});
