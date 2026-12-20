import { Skeleton } from "@/component/ui/skeleton";

/**
 * Placeholder with the same frame, title, legend, canvas and axis rows as the
 * market page's `InteractiveChart`, so the chart replaces it at equal height.
 */
export function PriceChartSkeleton() {
  return (
    <div className="space-y-4 rounded-xl border border-white/10 bg-slate-900/50 p-6">
      {/* Chart title skeleton */}
      <Skeleton className="h-7 w-32 bg-white/10 motion-reduce:animate-none" />

      {/* Legend skeleton */}
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 w-32 rounded-lg bg-white/10 motion-reduce:animate-none" />
      </div>

      {/* Chart canvas skeleton */}
      <Skeleton className="h-80 w-full rounded-lg bg-slate-950/50 motion-reduce:animate-none" />

      {/* X-axis labels skeleton */}
      <div className="mt-3 flex justify-between">
        <Skeleton className="h-4 w-20 bg-white/10 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-20 bg-white/10 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-20 bg-white/10 motion-reduce:animate-none" />
      </div>
    </div>
  );
}

/**
 * Loading skeleton for the market detail page that matches the actual layout
 * to prevent layout shifts during content loading.
 */
export function MarketDetailSkeleton() {
  return (
    <div
      className="min-h-screen bg-gradient-to-br from-gray-900 via-black to-gray-900 p-6 md:p-10"
      role="status"
      aria-label="Loading market details"
    >
      <div className="mx-auto max-w-4xl">
        {/* Back button skeleton */}
        <Skeleton className="mb-6 h-5 w-32 bg-white/10 motion-reduce:animate-none" />

        {/* Main market card skeleton */}
        <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-8">
          {/* Header section */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex-1 min-w-0 space-y-3">
              {/* Title */}
              <Skeleton className="h-8 w-full max-w-xl bg-white/15 motion-reduce:animate-none" />
              
              {/* Badges row */}
              <div className="flex flex-wrap items-center gap-3">
                <Skeleton className="h-[22px] w-20 rounded-md bg-white/10 motion-reduce:animate-none" />
                <Skeleton className="h-[22px] w-16 rounded-md bg-white/10 motion-reduce:animate-none" />
                <Skeleton className="h-4 w-32 bg-white/10 motion-reduce:animate-none" />
              </div>
            </div>
            
            {/* Predict button skeleton */}
            <Skeleton className="h-9 w-28 rounded-full bg-orange-500/30 motion-reduce:animate-none" />
          </div>

          {/* Description skeleton */}
          <div className="mt-6 text-sm leading-relaxed">
            <div className="flex h-[1lh] items-center">
              <Skeleton className="h-4 w-full bg-white/10 motion-reduce:animate-none" />
            </div>
            <div className="flex h-[1lh] items-center">
              <Skeleton className="h-4 w-5/6 bg-white/10 motion-reduce:animate-none" />
            </div>
          </div>

          {/* Stats grid skeleton */}
          <div className="mt-8 grid grid-cols-1 gap-8 md:grid-cols-3">
            {/* The closing date is set in smaller type than the other two values */}
            {["h-9", "h-9", "h-7"].map((valueHeight, i) => (
              <div
                key={i}
                className="rounded-xl border border-white/10 bg-white/5 p-5 text-center space-y-2"
              >
                <Skeleton className="mx-auto h-4 w-28 bg-white/10 motion-reduce:animate-none" />
                <Skeleton className={`mx-auto ${valueHeight} w-20 bg-white/15 motion-reduce:animate-none`} />
              </div>
            ))}
          </div>
        </div>

        {/* Price history chart skeleton */}
        <div className="mt-8">
          {/* Tab bar skeleton */}
          <div className="flex gap-1 rounded-xl border border-white/10 bg-white/5 p-1 w-fit">
            <Skeleton className="h-9 w-36 rounded-lg bg-orange-500/30 motion-reduce:animate-none" />
          </div>

          {/* Chart header */}
          <div className="flex items-center justify-between mb-4 mt-6">
            <div className="flex items-center gap-2">
              <Skeleton className="h-5 w-5 rounded bg-white/10 motion-reduce:animate-none" />
              <Skeleton className="h-6 w-32 bg-white/15 motion-reduce:animate-none" />
            </div>
            
            {/* Range selector skeleton */}
            <div className="flex gap-1 rounded-lg border border-white/10 bg-white/5 p-1">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton
                  key={i}
                  className="h-7 w-12 rounded-md bg-white/10 motion-reduce:animate-none"
                />
              ))}
            </div>
          </div>

          <PriceChartSkeleton />
        </div>
      </div>
      
      <span className="sr-only">Loading market details...</span>
    </div>
  );
}
