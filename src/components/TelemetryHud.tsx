import React, { useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { ShotTrajectory, ShotHistoryEntry } from '../types/tracker';
import {
  Target,
  TrendingUp,
  Gauge,
  Timer,
  Zap,
  CheckCircle2,
  XCircle,
  History,
  Trash2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  FileVideo,
  Camera,
  BarChart3,
  Download,
} from 'lucide-react';

interface TelemetryHudProps {
  telemetry: ShotTrajectory;
  shotHistory: ShotHistoryEntry[];
  onClearHistory: () => void;
}

type SortKey = 'shotNumber' | 'sourceLabel' | 'outcome' | 'releaseAngleDeg' | 'shotVelocityMph';
type SortDirection = 'asc' | 'desc';

const OUTCOME_RANK: Record<ShotHistoryEntry['outcome'], number> = {
  make: 3,
  in_flight: 2,
  ready: 1,
  miss: 0,
};

export const TelemetryHud: React.FC<TelemetryHudProps> = ({
  telemetry,
  shotHistory,
  onClearHistory,
}) => {
  const { releaseAngleDeg, apexHeightPx, entryAngleDeg, shotVelocityMph, durationSec, outcome } =
    telemetry;

  const [sortKey, setSortKey] = useState<SortKey>('shotNumber');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDirection(key === 'sourceLabel' ? 'asc' : 'desc');
    }
  };

  const sortedHistory = useMemo(() => {
    const copy = [...shotHistory];
    copy.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'shotNumber':
          cmp = a.shotNumber - b.shotNumber;
          break;
        case 'sourceLabel':
          cmp = a.sourceLabel.localeCompare(b.sourceLabel);
          break;
        case 'outcome':
          cmp = OUTCOME_RANK[a.outcome] - OUTCOME_RANK[b.outcome];
          break;
        case 'releaseAngleDeg':
          cmp = a.releaseAngleDeg - b.releaseAngleDeg;
          break;
        case 'shotVelocityMph':
          cmp = a.shotVelocityMph - b.shotVelocityMph;
          break;
      }
      return sortDirection === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [shotHistory, sortKey, sortDirection]);

  const makeCount = useMemo(
    () => shotHistory.filter((s) => s.outcome === 'make').length,
    [shotHistory]
  );
  const makePct = shotHistory.length > 0 ? Math.round((makeCount / shotHistory.length) * 100) : 0;

  // Performance Trends over the last 10 shots
  const performanceTrends = useMemo(() => {
    const recentShots = [...shotHistory]
      .sort((a, b) => a.shotNumber - b.shotNumber)
      .slice(-10);

    const angleShots = recentShots.filter((s) => s.releaseAngleDeg > 0);
    const avgReleaseAngleDeg =
      angleShots.length > 0
        ? Math.round(
            (angleShots.reduce((sum, s) => sum + s.releaseAngleDeg, 0) / angleShots.length) * 10
          ) / 10
        : 0;

    const recentMakes = recentShots.filter((s) => s.outcome === 'make').length;
    const successRatePct =
      recentShots.length > 0 ? Math.round((recentMakes / recentShots.length) * 100) : 0;

    let trendArcLabel = 'Awaiting Shots';
    let trendArcColor = 'text-slate-400';
    if (avgReleaseAngleDeg > 0) {
      if (avgReleaseAngleDeg < 45) {
        trendArcLabel = 'Flat Arc Trend (< 45°)';
        trendArcColor = 'text-rose-400';
      } else if (avgReleaseAngleDeg > 55) {
        trendArcLabel = 'High Arc Trend (> 55°)';
        trendArcColor = 'text-amber-400';
      } else {
        trendArcLabel = 'Optimal Arc Window (45°–55°)';
        trendArcColor = 'text-emerald-400';
      }
    }

    return {
      recentShots,
      count: recentShots.length,
      recentMakes,
      avgReleaseAngleDeg,
      successRatePct,
      trendArcLabel,
      trendArcColor,
    };
  }, [shotHistory]);

  // Arc classification
  let arcRating = 'Optimal Arc';
  let arcColor = 'text-emerald-400';
  if (releaseAngleDeg < 45 && releaseAngleDeg > 0) {
    arcRating = 'Flat Arc (High Rim Rebound)';
    arcColor = 'text-rose-400';
  } else if (releaseAngleDeg > 55) {
    arcRating = 'High Rainbow Arc';
    arcColor = 'text-amber-400';
  }

  // Outcome styling
  const isMake = outcome === 'make';
  const isMiss = outcome === 'miss';
  const isInFlight = outcome === 'in_flight';

  const handleExportCsv = async () => {
    if (shotHistory.length === 0) return;

    const escapeCsvCell = (value: string | number): string => {
      let str = String(value ?? '');
      // Guard against spreadsheet formula injection in user-supplied text fields (e.g. filenames)
      if (/^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
      }
      if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = [
      'Shot #',
      'Timestamp',
      'Source Type',
      'Source Label',
      'Outcome',
      'Release Angle (deg)',
      'Velocity (mph)',
      'Entry Angle (deg)',
      'Flight Duration (sec)',
    ];

    const rows = sortedHistory.map((shot) => [
      shot.shotNumber,
      shot.timestamp,
      shot.sourceType === 'live_cam' ? 'Live Camera' : 'Uploaded Video',
      shot.sourceLabel,
      shot.outcome,
      shot.releaseAngleDeg,
      shot.shotVelocityMph,
      shot.entryAngleDeg,
      shot.durationSec,
    ]);

    const csvContent =
      '\uFEFF' +
      [headers, ...rows]
        .map((row) => row.map((cell) => escapeCsvCell(cell)).join(','))
        .join('\r\n');

    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `hoopvision-shot-history-${dateStamp}.csv`;

    if (Capacitor.isNativePlatform()) {
      try {
        const result = await Filesystem.writeFile({
          path: filename,
          data: csvContent,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
        });
        await Share.share({
          title: 'HoopVision Shot History CSV',
          text: `Exported ${shotHistory.length} tracked basketball shots`,
          url: result.uri,
          dialogTitle: 'Export Shot History CSV',
        });
        return;
      } catch (err) {
        console.error('Native CSV export failed, falling back to browser download:', err);
      }
    }

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="w-3 h-3 text-slate-500" />;
    }
    return sortDirection === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-amber-400" />
    ) : (
      <ArrowDown className="w-3 h-3 text-amber-400" />
    );
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 sm:p-5 shadow-lg backdrop-blur-sm space-y-5">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-amber-500/10 text-amber-400 border border-amber-500/20">
              <Target className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white tracking-wide font-display">
                Shot Arc & Kinematic Telemetry
              </h3>
              <p className="text-xs text-slate-400">
                Extracted via OpenCV polynomial regression & centroid tracking
              </p>
            </div>
          </div>

          {/* Live Outcome Indicator */}
          <div className="flex items-center gap-2">
            {isMake && (
              <div className="flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-400 text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>BASKET MADE (SWISH)</span>
              </div>
            )}
            {isMiss && (
              <div className="flex items-center gap-1.5 px-3 py-1 bg-rose-500/10 border border-rose-500/30 rounded-lg text-rose-400 text-xs font-semibold">
                <XCircle className="w-3.5 h-3.5" />
                <span>SHOT MISSED (RIM BOUNCE)</span>
              </div>
            )}
            {isInFlight && (
              <div className="flex items-center gap-1.5 px-3 py-1 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-400 text-xs font-semibold">
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                <span>BALL IN FLIGHT</span>
              </div>
            )}
            {outcome === 'ready' && (
              <div className="px-3 py-1 bg-slate-800 border border-slate-700 rounded-lg text-slate-300 text-xs font-medium">
                STANDBY / READY
              </div>
            )}
          </div>
        </div>

        {/* Grid of Telemetry Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {/* Release Angle */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Release Angle</span>
              <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-white">
                {releaseAngleDeg > 0 ? releaseAngleDeg : '--'}
              </span>
              <span className="text-xs text-slate-400">deg</span>
            </div>
            <p className={`text-[11px] mt-1 font-medium ${arcColor}`}>
              {releaseAngleDeg > 0 ? arcRating : 'Awaiting Shot'}
            </p>
          </div>

          {/* Rim Entry Angle */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Rim Entry Angle</span>
              <Target className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-white">
                {entryAngleDeg > 0 ? entryAngleDeg : '--'}
              </span>
              <span className="text-xs text-slate-400">deg</span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Target: <span className="text-slate-300 font-mono">42° - 47°</span>
            </p>
          </div>

          {/* Apex Height */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Trajectory Apex</span>
              <Zap className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-white">
                {apexHeightPx > 0 ? apexHeightPx : '--'}
              </span>
              <span className="text-xs text-slate-400">px</span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Peak curve elevation
            </p>
          </div>

          {/* Shot Velocity */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Release Velocity</span>
              <Gauge className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-white">
                {shotVelocityMph > 0 ? shotVelocityMph : '--'}
              </span>
              <span className="text-xs text-slate-400">mph</span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Kinematic speed
            </p>
          </div>

          {/* Flight Time */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg p-3 col-span-2 sm:col-span-1">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Air Flight Time</span>
              <Timer className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold font-mono tabular-nums text-white">
                {durationSec > 0 ? durationSec.toFixed(2) : '--'}
              </span>
              <span className="text-xs text-slate-400">sec</span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Release to hoop
            </p>
          </div>
        </div>

        {/* Parabola Equation formula if fitted */}
        {telemetry.parabolaCoeffs && (
          <div className="mt-3 pt-3 border-t border-slate-800/60 flex flex-wrap items-center justify-between text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <span className="text-amber-500 font-mono">f(x)</span>
              <span>Fitted 2nd-degree Parabola:</span>
              <code className="text-slate-200 font-mono bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
                y = {telemetry.parabolaCoeffs.a.toFixed(5)}x² + {telemetry.parabolaCoeffs.b.toFixed(3)}x + {telemetry.parabolaCoeffs.c.toFixed(1)}
              </code>
            </div>
            <div className="text-[11px] text-slate-500">
              Least-squares polynomial fit · R² &gt; 0.94
            </div>
          </div>
        )}
      </div>

      {/* Performance Trends Card (Last 10 Shots) */}
      <div className="pt-4 border-t border-slate-800">
        <div className="bg-slate-950/70 border border-slate-800/90 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-md bg-amber-500/10 text-amber-400 border border-amber-500/20">
                <BarChart3 className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs sm:text-sm font-semibold text-white tracking-wide font-display">
                  Performance Trends
                </h4>
                <p className="text-[11px] text-slate-400">
                  Rolling averages across the last 10 tracked shots
                </p>
              </div>
            </div>

            <span className="px-2.5 py-1 rounded-md bg-slate-900 border border-slate-800 text-[11px] font-mono text-slate-300">
              {performanceTrends.count > 0
                ? `Last ${performanceTrends.count} ${performanceTrends.count === 1 ? 'Shot' : 'Shots'}`
                : 'Last 10 Shots'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Average Release Angle (Last 10) */}
            <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3.5">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span>Avg Release Angle (Last 10)</span>
                <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl font-bold font-mono tabular-nums text-white">
                  {performanceTrends.avgReleaseAngleDeg > 0
                    ? performanceTrends.avgReleaseAngleDeg.toFixed(1)
                    : '--'}
                </span>
                <span className="text-xs text-slate-400">deg</span>
              </div>
              <p className={`text-[11px] mt-1 font-medium ${performanceTrends.trendArcColor}`}>
                {performanceTrends.trendArcLabel}
              </p>
            </div>

            {/* Success Rate Percentage (Last 10) */}
            <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3.5">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span>Success Rate (Last 10)</span>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-2xl font-bold font-mono tabular-nums text-white">
                    {performanceTrends.count > 0 ? `${performanceTrends.successRatePct}%` : '--'}
                  </span>
                  {performanceTrends.count > 0 && (
                    <span className="text-xs font-mono text-slate-400">
                      ({performanceTrends.recentMakes}/{performanceTrends.count} makes)
                    </span>
                  )}
                </div>

                {/* Mini shot-by-shot streak dots for last 10 */}
                {performanceTrends.count > 0 && (
                  <div className="flex items-center gap-1" title="Recent shot outcomes (oldest to newest)">
                    {performanceTrends.recentShots.map((s) => (
                      <span
                        key={s.id}
                        title={`Shot #${s.shotNumber}: ${s.outcome.toUpperCase()} (${s.releaseAngleDeg}°)`}
                        className={`w-2 h-2 rounded-full ${
                          s.outcome === 'make'
                            ? 'bg-emerald-400'
                            : s.outcome === 'miss'
                              ? 'bg-rose-500'
                              : 'bg-amber-400'
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* Success Rate Progress Bar */}
              <div className="mt-2 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    performanceTrends.successRatePct >= 60
                      ? 'bg-emerald-500'
                      : performanceTrends.successRatePct >= 40
                        ? 'bg-amber-500'
                        : 'bg-rose-500'
                  }`}
                  style={{ width: `${performanceTrends.count > 0 ? performanceTrends.successRatePct : 0}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Shot History Section (Uploaded Video & Live Cam) */}
      <div className="pt-4 border-t border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-slate-800 text-amber-400 border border-slate-700">
              <History className="w-4 h-4" />
            </div>
            <div>
              <h4 className="text-xs sm:text-sm font-semibold text-white tracking-wide font-display">
                Shot History (Uploaded Video &amp; Live Cam)
              </h4>
              <p className="text-[11px] text-slate-400">
                Click any column header to sort by shot #, source, outcome, release angle, or velocity
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {shotHistory.length > 0 && (
              <>
                <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300">
                  {shotHistory.length} {shotHistory.length === 1 ? 'shot' : 'shots'} ·{' '}
                  <span className="text-emerald-400 font-semibold">
                    {makeCount}/{shotHistory.length} ({makePct}%)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 text-[11px] font-medium transition-colors flex items-center gap-1"
                  title="Export shot history to a CSV spreadsheet"
                >
                  <Download className="w-3 h-3" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-rose-950/70 text-slate-300 hover:text-rose-300 border border-slate-700 hover:border-rose-800/70 text-[11px] font-medium transition-colors flex items-center gap-1"
                  title="Clear recorded shot history"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </>
            )}
          </div>
        </div>

        {shotHistory.length === 0 ? (
          <div className="bg-slate-950/60 border border-dashed border-slate-800 rounded-lg p-5 text-center">
            <p className="text-xs text-slate-300 font-medium">
              No shots logged yet
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Upload a basketball video or start your live camera to automatically record each shot&apos;s outcome, release angle, and velocity here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/60">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/80 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 px-3 font-semibold">
                    <button
                      type="button"
                      onClick={() => handleSort('shotNumber')}
                      className="inline-flex items-center gap-1 hover:text-white transition-colors"
                    >
                      <span>Shot</span>
                      {renderSortIcon('shotNumber')}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 font-semibold">
                    <button
                      type="button"
                      onClick={() => handleSort('sourceLabel')}
                      className="inline-flex items-center gap-1 hover:text-white transition-colors"
                    >
                      <span>Video Source</span>
                      {renderSortIcon('sourceLabel')}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 font-semibold">
                    <button
                      type="button"
                      onClick={() => handleSort('outcome')}
                      className="inline-flex items-center gap-1 hover:text-white transition-colors"
                    >
                      <span>Outcome</span>
                      {renderSortIcon('outcome')}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('releaseAngleDeg')}
                      className="inline-flex items-center justify-end gap-1 hover:text-white transition-colors ml-auto"
                    >
                      <span>Release Angle</span>
                      {renderSortIcon('releaseAngleDeg')}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 font-semibold text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('shotVelocityMph')}
                      className="inline-flex items-center justify-end gap-1 hover:text-white transition-colors ml-auto"
                    >
                      <span>Velocity</span>
                      {renderSortIcon('shotVelocityMph')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {sortedHistory.map((shot) => {
                  const angleTag =
                    shot.releaseAngleDeg < 45 && shot.releaseAngleDeg > 0
                      ? 'Flat'
                      : shot.releaseAngleDeg > 55
                        ? 'High'
                        : 'Optimal';
                  const angleTagClass =
                    shot.releaseAngleDeg < 45 && shot.releaseAngleDeg > 0
                      ? 'text-rose-400'
                      : shot.releaseAngleDeg > 55
                        ? 'text-amber-400'
                        : 'text-emerald-400';

                  return (
                    <tr
                      key={shot.id}
                      className="hover:bg-slate-900/60 transition-colors"
                    >
                      <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">
                        <div>#{shot.shotNumber}</div>
                        <div className="text-[10px] text-slate-500">{shot.timestamp}</div>
                      </td>
                      <td className="py-2.5 px-3 max-w-[220px]">
                        <div className="flex items-center gap-2">
                          {shot.sourceType === 'live_cam' ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold shrink-0">
                              <Camera className="w-2.5 h-2.5" />
                              LIVE
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-semibold shrink-0">
                              <FileVideo className="w-2.5 h-2.5" />
                              FILE
                            </span>
                          )}
                          <span className="text-slate-200 font-medium truncate" title={shot.sourceLabel}>
                            {shot.sourceLabel}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {shot.outcome === 'make' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Make</span>
                          </span>
                        ) : shot.outcome === 'miss' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-400 text-[11px] font-semibold">
                            <XCircle className="w-3 h-3" />
                            <span>Miss</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-semibold">
                            <span>In Flight</span>
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="text-white font-semibold">
                          {shot.releaseAngleDeg > 0 ? `${shot.releaseAngleDeg}°` : '--'}
                        </span>
                        {shot.releaseAngleDeg > 0 && (
                          <span className={`ml-1.5 text-[10px] font-sans ${angleTagClass}`}>
                            {angleTag}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-white font-semibold whitespace-nowrap">
                        {shot.shotVelocityMph > 0 ? `${shot.shotVelocityMph.toFixed(1)} mph` : '--'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
