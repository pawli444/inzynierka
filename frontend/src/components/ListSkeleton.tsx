export function ListSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="loading-list" role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">
        {Array.from({ length: Math.max(1, Math.min(6, rows)) }, (_, index) => (
          <div className="loading-card" key={index}>
            <span />
            <span />
          </div>
        ))}
      </div>
    </div>
  );
}
