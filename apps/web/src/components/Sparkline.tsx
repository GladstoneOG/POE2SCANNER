import { memo } from 'react';
import type { MomentumLabel } from '@poe2-scanner/shared';

interface SparklineProps {
  values: number[];
  momentum?: MomentumLabel;
  width?: number;
  height?: number;
}

export const Sparkline = memo(function Sparkline({
  values,
  momentum = 'FLAT',
  width = 64,
  height = 20,
}: SparklineProps) {
  if (!values || values.length < 2) {
    return (
      <div
        className="inline-flex items-center justify-center text-[10px] text-zinc-600"
        style={{ width, height }}
      >
        —
      </div>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 2;

  const points = values
    .map((v, idx) => {
      const x = pad + (idx / (values.length - 1)) * (width - pad * 2);
      const y = height - pad - ((v - min) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const stroke =
    momentum === 'CRASHING'
      ? '#f43f5e'
      : momentum === 'DOWN'
        ? '#f59e0b'
        : momentum === 'UP'
          ? '#10b981'
          : '#71717a';

  return (
    <svg width={width} height={height} className="overflow-visible">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
});
