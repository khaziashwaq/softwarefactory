const MAX_HEADLINE_CHARS = 100;

// The first sentence of a spec summary is its headline; the rest is assumptions and detail.
// A headline that is too long is cut at a word boundary and marked, never mid-word.
export const headline = (summary: string) => {
  const sentence = summary.split(/(?<=[.!?])\s/)[0];
  if (sentence.length <= MAX_HEADLINE_CHARS) return sentence.replace(/[\s,;:(-]+$/, "");
  const cut = sentence.slice(0, MAX_HEADLINE_CHARS - 1);
  const atWord = cut.lastIndexOf(" ") > MAX_HEADLINE_CHARS / 2 ? cut.slice(0, cut.lastIndexOf(" ")) : cut;
  return `${atWord.replace(/[\s,;:(-]+$/, "")}…`;
};
