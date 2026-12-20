import type { Metadata } from "next";
import Link from "next/link";

interface RankShareSummary {
  username: string;
  rank: number;
  score: number;
  season: string;
}

type RankShareSearchParams = Record<string, string | string[] | undefined>;

interface RankSharePageProps {
  searchParams: Promise<RankShareSearchParams>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseRankSummary(
  params: RankShareSearchParams,
): RankShareSummary | null {
  const username = firstParam(params.username)?.trim().slice(0, 60);
  const season = firstParam(params.season)?.trim().slice(0, 80);
  const rank = Number(firstParam(params.rank));
  const score = Number(firstParam(params.score));

  if (
    !username ||
    !season ||
    !Number.isSafeInteger(rank) ||
    rank < 1 ||
    !Number.isFinite(score) ||
    score < 0
  ) {
    return null;
  }

  return { username, rank, score, season };
}

function summaryDescription(summary: RankShareSummary): string {
  return `${summary.username} is ranked #${summary.rank} with ${summary.score.toLocaleString()} points in ${summary.season} on InsightArena.`;
}

export async function generateMetadata({
  searchParams,
}: RankSharePageProps): Promise<Metadata> {
  const summary = parseRankSummary(await searchParams);
  if (!summary) {
    return {
      title: "Leaderboard Rank | InsightArena",
      description: "See leaderboard rankings on InsightArena.",
    };
  }

  const title = `${summary.username}'s Leaderboard Rank | InsightArena`;
  const description = summaryDescription(summary);
  const params = new URLSearchParams({
    username: summary.username,
    rank: String(summary.rank),
    score: String(summary.score),
    season: summary.season,
  });
  const url = `/leaderboard/share?${params.toString()}`;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      type: "website",
      siteName: "InsightArena",
      url,
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function RankSharePage({
  searchParams,
}: RankSharePageProps) {
  const summary = parseRankSummary(await searchParams);

  if (!summary) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-2xl font-bold text-white">Rank card unavailable</h1>
        <p className="text-gray-400">
          This leaderboard share link is missing valid rank details.
        </p>
        <Link
          className="text-orange-400 hover:text-orange-300"
          href="/leaderboard"
        >
          View leaderboard
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-8 px-6">
      <article
        aria-label="Shared leaderboard rank card"
        className="w-full rounded-3xl border border-[#F5C451]/30 bg-gradient-to-br from-[#1b2233] to-[#111726] p-8 text-center shadow-2xl"
      >
        <p className="text-sm font-semibold uppercase tracking-[0.24em] text-[#F5C451]">
          {summary.season}
        </p>
        <h1 className="mt-5 text-3xl font-bold text-white">
          {summary.username}
        </h1>
        <p className="mt-3 text-6xl font-extrabold text-[#F5C451]">
          #{summary.rank}
        </p>
        <p className="mt-4 text-lg text-gray-300">
          {summary.score.toLocaleString()} points
        </p>
      </article>
      <Link
        className="rounded-lg bg-orange-500 px-5 py-3 font-semibold text-white transition hover:bg-orange-600"
        href="/leaderboard"
      >
        View leaderboard
      </Link>
    </main>
  );
}
