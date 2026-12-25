// Counting every idle poll would cost a row write per poll. With every = N, about
// one idle call in N is recorded with weight N, so totals stay unbiased estimates.
// The development server keeps 1 (exact); the hosted service raises it.
export const sampling = { every: 1, random: Math.random };

// The weight to record, or 0 to record nothing.
export const sampled = () =>
  sampling.every <= 1
    ? 1
    : sampling.random() * sampling.every < 1
      ? sampling.every
      : 0;
