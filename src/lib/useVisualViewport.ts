import { useEffect, useRef, useState } from 'react';

interface KeyboardViewport {
  height: number;
  bottom: number;
}

export function useVisualViewport(editorFocused: boolean): KeyboardViewport | null {
  const resting = useRef({ width: 0, height: 0 });
  const [keyboard, setKeyboard] = useState<KeyboardViewport | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;

    function measure() {
      if (!viewport) return;
      const touch = (navigator.maxTouchPoints ?? 0) > 0 || window.matchMedia?.('(any-pointer: coarse)').matches;
      if (Math.abs(viewport.scale - 1) > 0.03) {
        setKeyboard(null);
        return;
      }

      const width = window.innerWidth;
      const offset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      if (Math.abs(resting.current.width - width) > 50) resting.current = { width, height: window.innerHeight };
      if (!editorFocused && offset < 100) resting.current.height = window.innerHeight;
      const lostHeight = Math.max(offset, resting.current.height - viewport.height);
      const next = touch && editorFocused && lostHeight >= 130
        ? { height: Math.round(viewport.height), bottom: offset }
        : null;
      setKeyboard(current => current?.height === next?.height && current?.bottom === next?.bottom ? current : next);
    }

    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    };
    schedule();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [editorFocused]);

  return keyboard;
}
