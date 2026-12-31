import { useEffect, useState } from 'react';
import { Swords, Trophy } from 'lucide-react';
import type { LivePkState } from '../types.ts';

function formatExactTr(n: number): string {
  return new Intl.NumberFormat('tr-TR').format(Math.max(0, Math.round(n)));
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface LivePkScoreBarProps {
  pk: LivePkState;
  compact?: boolean;
}

export function LivePkScoreBar({ pk, compact = false }: LivePkScoreBarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!pk.active || !pk.endTimeMs) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [pk.active, pk.endTimeMs]);

  if (pk.participants.length === 0) return null;

  const left = pk.participants[0];
  const right = pk.participants[1] ?? null;
  const total = Math.max(1, (left?.score ?? 0) + (right?.score ?? 0));
  const leftPct = right
    ? left.score === 0 && right.score === 0
      ? 50
      : Math.max(8, Math.min(92, Math.round((left.score / total) * 100)))
    : 100;

  const remainingMs = pk.endTimeMs && pk.phase === 'started' ? Math.max(0, pk.endTimeMs - nowMs) : null;

  const phaseLabel =
    pk.phase === 'punish'
      ? 'CEZA'
      : pk.phase === 'finished'
      ? 'BİTTİ'
      : pk.phase === 'cancelled'
      ? 'İPTAL'
      : 'PK';

  return (
    <div
      data-no-swipe="true"
      className={`rounded-xl border border-[#EC4899]/45 bg-[#09080E]/90 backdrop-blur-md shadow-xl ${
        compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
      }`}
    >
      {/* Top Row: Participants + Exact PK Numbers */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {left.result === 'win' && <Trophy className="h-3.5 w-3.5 text-[#FDE047] shrink-0" />}
          <span className="font-mono-tabular font-extrabold text-[#F472B6] text-sm leading-none shrink-0">
            {formatExactTr(left.score)}
          </span>
          <span className="text-[10px] text-zinc-300 truncate">@{left.uniqueId}</span>
        </div>

        <div className="flex items-center gap-1 rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[9px] font-mono-tabular font-bold uppercase tracking-wider text-white shrink-0">
          <Swords className="h-3 w-3 text-[#EC4899]" />
          <span>{phaseLabel}</span>
          {remainingMs !== null && remainingMs > 0 && (
            <span className="text-[#7DD3FC]">{formatCountdown(remainingMs)}</span>
          )}
        </div>

        {right ? (
          <div className="flex items-center justify-end gap-1.5 min-w-0 flex-1">
            <span className="text-[10px] text-zinc-300 truncate">@{right.uniqueId}</span>
            <span className="font-mono-tabular font-extrabold text-[#38BDF8] text-sm leading-none shrink-0">
              {formatExactTr(right.score)}
            </span>
            {right.result === 'win' && <Trophy className="h-3.5 w-3.5 text-[#FDE047] shrink-0" />}
          </div>
        ) : (
          <div className="flex-1 text-right text-[10px] font-mono-tabular text-zinc-400">
            Toplam: {formatExactTr(pk.totalScore)}
          </div>
        )}
      </div>

      {/* VS Tug-of-War Bar */}
      {right && (
        <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-white/[0.1]">
          <div
            className="h-full bg-gradient-to-r from-[#EF4444] to-[#EC4899] transition-[width] duration-300"
            style={{ width: `${leftPct}%` }}
          />
          <div
            className="h-full bg-gradient-to-r from-[#38BDF8] to-[#2563EB] transition-[width] duration-300"
            style={{ width: `${100 - leftPct}%` }}
          />
        </div>
      )}

      {/* Extra participants for 2v2 / Team PK */}
      {pk.participants.length > 2 && !compact && (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[10px] text-zinc-300 font-mono-tabular">
          {pk.participants.slice(2).map((p) => (
            <span key={p.userId} className="truncate">
              @{p.uniqueId}: <strong className="text-white">{formatExactTr(p.score)}</strong>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
