/**
 * Layout from available CSS viewport size and aspect ratio (no device detection).
 *  phone     – tall portrait: bottom tabs, one column (e.g. 402×874)
 *  folded    – short, broad portrait: narrow right rail, compact single pane (382×580)
 *  landscape – short landscape: left rail, two-column grids (594×368)
 *  tablet    – roomy portrait: bottom tabs, two-column content, stacked panes (669×867)
 *  split     – wide landscape: right rail and two side-by-side panes (951×585, desktop)
 */
import { useEffect, useState } from 'react';

export type Layout = 'phone' | 'folded' | 'landscape' | 'tablet' | 'split';

export function computeLayout(w: number, h: number): Layout {
  if (w >= 840 && w >= h) return 'split';
  if (w >= 520 && h < 520 && w > h) return 'landscape';
  if (w >= 600) return 'tablet';
  if (h / w < 1.68) return 'folded';
  return 'phone';
}

export const navPlacement = (l: Layout): 'bottom' | 'rail-left' | 'rail-right' =>
  l === 'phone' || l === 'tablet' ? 'bottom' : l === 'landscape' ? 'rail-left' : 'rail-right';

function read(): Layout {
  return computeLayout(window.innerWidth, window.innerHeight);
}

export function useLayout(): Layout {
  const [layout, setLayout] = useState<Layout>(read);
  useEffect(() => {
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setLayout(read()));
    };
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
    };
  }, []);
  return layout;
}
