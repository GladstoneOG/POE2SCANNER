import { useEffect, useRef, useState } from 'react';
import {
  createChart,
  ColorType,
  LineSeries,
  HistogramSeries,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { ExternalLink } from 'lucide-react';
import { fetchPairHistory, type PairHistoryResponse } from '../lib/api';
import { formatRatio, formatWibDateTime, formatWibTime } from '../lib/format';

interface PriceHistoryChartProps {
  haveId: string;
  wantId: string;
  haveName: string;
  wantName: string;
}

export function PriceHistoryChart({
  haveId,
  wantId,
  haveName,
  wantName,
}: PriceHistoryChartProps) {
  const [range, setRange] = useState<'24h' | '7d' | '30d'>('7d');
  const [data, setData] = useState<PairHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchPairHistory(haveId, wantId, range)
      .then((res) => {
        if (!active) return;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load history');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [haveId, wantId, range]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !data || data.points.length === 0) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#09090b' },
        textColor: '#a1a1aa',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#27272a' },
        horzLines: { color: '#27272a' },
      },
      width: el.clientWidth,
      height: 200,
      rightPriceScale: {
        borderColor: '#27272a',
      },
      localization: {
        timeFormatter: (time: number) => formatWibDateTime(time),
      },
      timeScale: {
        borderColor: '#27272a',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: number) => formatWibTime(time).replace(' WIB', ''),
      },
      crosshair: {
        vertLine: { color: '#52525b' },
        horzLine: { color: '#52525b' },
      },
    });
    chartRef.current = chart;

    const vwapSeries = chart.addSeries(LineSeries, {
      color: '#f59e0b',
      lineWidth: 2,
      title: 'VWAP',
    });

    const maxSeries = chart.addSeries(LineSeries, {
      color: 'rgba(16, 185, 129, 0.45)',
      lineWidth: 1,
      lineStyle: 2,
      title: 'Max',
    });

    const minSeries = chart.addSeries(LineSeries, {
      color: 'rgba(244, 63, 94, 0.45)',
      lineWidth: 1,
      lineStyle: 2,
      title: 'Min',
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      color: 'rgba(56, 189, 248, 0.25)',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });

    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });

    const sorted = [...data.points].sort((a, b) => a.hour_ts - b.hour_ts);
    vwapSeries.setData(
      sorted.map((p) => ({ time: p.hour_ts as UTCTimestamp, value: p.vwap_ratio })),
    );
    maxSeries.setData(
      sorted.map((p) => ({ time: p.hour_ts as UTCTimestamp, value: p.max_ratio })),
    );
    minSeries.setData(
      sorted.map((p) => ({ time: p.hour_ts as UTCTimestamp, value: p.min_ratio })),
    );
    volSeries.setData(
      sorted.map((p) => ({
        time: p.hour_ts as UTCTimestamp,
        value: p.volume_div > 0 ? p.volume_div : p.volume_have,
      })),
    );

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [data]);

  const latest = data?.points[data.points.length - 1];

  return (
    <div className="rounded border border-zinc-800 bg-zinc-950 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-zinc-300">
          <span className="font-semibold text-amber-300">{haveName}</span>
          <span className="mx-1.5 text-zinc-600">→</span>
          <span className="font-semibold text-sky-300">{wantName}</span>
          {latest && (
            <span className="ml-2 text-zinc-400">
              Latest VWAP: <span className="font-mono text-zinc-100">{formatRatio(latest.vwap_ratio)}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(['24h', '7d', '30d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                range === r
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
              }`}
            >
              {r}
            </button>
          ))}
          {data?.links && (
            <>
              <a
                href={data.links.want.poe2scout}
                target="_blank"
                rel="noreferrer"
                className="ml-1 inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                poe2scout <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href={data.links.want.poeNinja}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                poe.ninja <ExternalLink className="h-3 w-3" />
              </a>
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex h-[200px] items-center justify-center text-xs text-zinc-500">
          Loading SQLite history…
        </div>
      ) : error ? (
        <div className="flex h-[200px] items-center justify-center text-xs text-rose-400">
          {error}
        </div>
      ) : !data || data.points.length === 0 ? (
        <div className="flex h-[200px] items-center justify-center text-xs text-zinc-500">
          No hourly snapshots stored for this pair in the selected window yet.
        </div>
      ) : (
        <div ref={containerRef} className="w-full" />
      )}
    </div>
  );
}
