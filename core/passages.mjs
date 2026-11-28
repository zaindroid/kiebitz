// A transcript cut into overlapping passages. Each line keeps its timestamp, so a quote is always an
// exact line of the source and is never written by a model.

// a message can have several lines; for the model it is one line, so the [seconds] prefix stays unambiguous
export const oneLine = (text) => String(text).replace(/\s*\n\s*/g, " ");
export const lineOf = (s) => `[${Math.round(s.timeSeconds)}s] ${s.speaker}: ${oneLine(s.text)}`;
export const transcriptText = (transcript) => transcript.segments.map(lineOf).join("\n");

export function makePassages(segments, size = 14, overlap = 4) {
  const passages = [], step = Math.max(1, size - overlap);
  for (let start = 0; start < segments.length; start += step) {
    const lines = segments.slice(start, start + size);
    passages.push({ index: passages.length, start, end: start + lines.length - 1, lines, text: lines.map(lineOf).join("\n") });
    if (start + size >= segments.length) break;
  }
  return passages;
}

/** A quote is a line of the source, copied, with where it came from. Never text written by a model. */
export function quoteOf(line, before, score, sure) {
  return {
    timeSeconds: line.timeSeconds, speaker: line.speaker, text: line.text, context: before ? `${before.speaker}: ${before.text}` : null, score, sure,
    ...(line.origin && line.origin !== "transcript" ? { origin: line.origin } : {}), ...(line.message ? { message: true, at: line.at } : {}),
  };
}
