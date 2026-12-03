export const matchesPracticeId = (practice, id) => practice.id === id || (id === "review-gate" && practice.pack === "review" && practice.id === "review-gate-first");
