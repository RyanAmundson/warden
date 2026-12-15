import { useEffect } from "react";

const ATTEMPTS = 40;

const reveal = (id, left) => {
  const target = document.getElementById(id);
  if (target) return target.scrollIntoView({ block: "start" });
  if (left > 0) requestAnimationFrame(() => reveal(id, left - 1));
};

export const useHashTarget = (at) => {
  useEffect(() => {
    if (at.hash.length > 1) reveal(decodeURIComponent(at.hash.slice(1)), ATTEMPTS);
  }, [at]);
};
