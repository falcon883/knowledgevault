import { render, screen, fireEvent } from '@testing-library/react';
import SearchScreen from './SearchScreen.jsx';
import { searchDocuments, getDocument } from '../api.js';

// KV-58 — per-case error messages from the API's own detail text, with
// the screen staying usable and a retry for transient failures.
vi.mock('../api.js', () => ({
  searchDocuments: vi.fn(),
  getDocument: vi.fn(),
}));

function searchError({ status, code, detail }) {
  const err = new Error(detail);
  err.status = status;
  err.code = code;
  err.detail = detail;
  return err;
}

function runQuery(query = 'transformers') {
  render(<SearchScreen />);
  fireEvent.change(screen.getByLabelText('Describe what you want to find'), {
    target: { value: query },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}

describe('SearchScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDocument.mockResolvedValue({});
  });

  it('shows the backend detail for an unavailable search and retries (KV-58)', async () => {
    searchDocuments
      .mockRejectedValueOnce(
        searchError({
          status: 503,
          code: 'search_unavailable',
          detail:
            'The search service is temporarily unavailable. Try again in a moment.',
        }),
      )
      .mockResolvedValueOnce({
        query: 'transformers',
        results: [
          {
            document_id: 1,
            filename: 'a.pdf',
            score: 0.9,
            snippet: 'about transformers',
            tags: '',
            summary: 's',
          },
        ],
      });
    runQuery();

    expect(
      await screen.findByText('Search is unavailable right now.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The search service is temporarily unavailable. Try again in a moment.',
      ),
    ).toBeInTheDocument();
    // The query stays in the box; nothing needs a reload.
    expect(
      screen.getByLabelText('Describe what you want to find'),
    ).toHaveValue('transformers');

    fireEvent.click(screen.getByRole('button', { name: /retry search/i }));
    expect(
      await screen.findByText('1 result for “transformers” · ranked by relevance'),
    ).toBeInTheDocument();
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
    expect(searchDocuments).toHaveBeenCalledTimes(2);
  });

  it('shows the backend detail for a too-long query, with no retry (KV-58)', async () => {
    searchDocuments.mockRejectedValue(
      searchError({
        status: 400,
        code: 'query_too_long',
        detail: 'Searches are limited to 500 characters.',
      }),
    );
    runQuery('x'.repeat(501));

    expect(await screen.findByText('That search is too long.')).toBeInTheDocument();
    expect(
      screen.getByText('Searches are limited to 500 characters.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /retry/i }),
    ).not.toBeInTheDocument();
  });

  it('an unreachable server offers a retry (KV-58)', async () => {
    searchDocuments.mockRejectedValue(new Error('Search failed.'));
    runQuery();

    expect(await screen.findByText('Can’t reach the server.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /retry search/i }),
    ).toBeInTheDocument();
  });
});
