import { useEffect, useRef } from "react";

const ATTEMPTS = 40;

export const useHashTarget = (at) => {
  const container = useRef(null);
  useEffect(() => {
    if (at.hash.length <= 1) return;
    const id = decodeURIComponent(at.hash.slice(1));
    const root = container.current;
    let frame;
    let remaining = ATTEMPTS;
    const reveal = () => {
      const target = root.id === id ? root : root.querySelector(`#${CSS.escape(id)}`);
      if (target) return target.scrollIntoView({ block: "start" });
      if (remaining-- > 0) frame = requestAnimationFrame(reveal);
    };
    reveal();
    return () => cancelAnimationFrame(frame);
  }, [at]);
  return container;
};
