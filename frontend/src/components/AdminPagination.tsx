export function AdminPagination({
  page,
  totalPages,
  setPage,
}: {
  page: number;
  totalPages: number;
  setPage: (page: number) => void;
}) {
  return (
    <nav className="pagination" aria-label="Strony wyników">
      <button
        className="button secondary"
        type="button"
        disabled={page <= 1}
        onClick={() => setPage(page - 1)}
      >
        Poprzednia
      </button>
      <span>
        Strona {page} z {Math.max(1, totalPages)}
      </span>
      <button
        className="button secondary"
        type="button"
        disabled={page >= totalPages}
        onClick={() => setPage(page + 1)}
      >
        Następna
      </button>
    </nav>
  );
}
