import { memo } from 'react';
import { ITEM_IDS, getItemMetadata } from '@poe2-scanner/shared';

interface CurrencyOrbBadgeProps {
  itemId: string;
}

function getDotColor(itemId: string): string {
  if (itemId === ITEM_IDS.DIVINE) return 'bg-amber-400';
  if (itemId === ITEM_IDS.MIRROR) return 'bg-cyan-300';
  if (itemId === ITEM_IDS.CHAOS || itemId === ITEM_IDS.GREATER_CHAOS || itemId === ITEM_IDS.PERFECT_CHAOS) {
    return 'bg-zinc-400';
  }
  if (itemId === ITEM_IDS.EXALTED || itemId === ITEM_IDS.GREATER_EXALTED || itemId === ITEM_IDS.PERFECT_EXALTED) {
    return 'bg-orange-400';
  }
  if (itemId === ITEM_IDS.ANNUL) return 'bg-sky-400';

  const meta = getItemMetadata(itemId);
  switch (meta.category) {
    case 'Omens':
      return 'bg-pink-400';
    case 'UncutGems':
    case 'LineageSupportGems':
      return 'bg-emerald-400';
    case 'AbyssalBones':
      return 'bg-teal-400';
    case 'VaalCurrency':
      return 'bg-rose-400';
    case 'Essences':
      return 'bg-indigo-400';
    case 'DeliriumLiquids':
      return 'bg-purple-400';
    default:
      return 'bg-zinc-500';
  }
}

export const CurrencyOrbBadge = memo(function CurrencyOrbBadge({ itemId }: CurrencyOrbBadgeProps) {
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${getDotColor(itemId)}`}
      aria-hidden="true"
    />
  );
});
