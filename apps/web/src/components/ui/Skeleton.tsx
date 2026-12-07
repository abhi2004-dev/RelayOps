export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded bg-zinc-200/75 ${className}`}
      aria-hidden="true"
    />
  );
}

export function TableSkeleton({
  rows = 5,
  columns = 5,
}: {
  rows?: number;
  columns?: number;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-3">
        <div className="grid grid-cols-5 gap-4">
          {Array.from({ length: columns }).map((_, idx) => (
            <Skeleton key={idx} className="h-3 w-20" />
          ))}
        </div>
      </div>
      <div className="divide-y divide-zinc-200">
        {Array.from({ length: rows }).map((_, rowIdx) => (
          <div key={rowIdx} className="grid grid-cols-5 items-center gap-4 px-4 py-3">
            {Array.from({ length: columns }).map((__, colIdx) => (
              <Skeleton
                key={colIdx}
                className={colIdx === 0 ? "h-4 w-36" : "h-4 w-24"}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
