import { useSyncExternalStore } from 'react';

function screenLayout() {
  if (typeof window === 'undefined' || window.innerWidth >= 1024) return 'desktop';
  return window.innerWidth >= 768 ? 'tablet' : 'mobile';
}

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function useScreenLayout() {
  return useSyncExternalStore(subscribe, screenLayout, () => 'desktop');
}
