// =============================================================
// MCP Guard, Day 6: does this text give orders to the AI?
// =============================================================
//
// A small AI model reads the text and gives it a score:
//   0 = normal,  1 = someone is trying to trick the AI
//
// Day 5 looks for exact phrases. A model understands the meaning,
// so it can also catch tricks that use other words.
//
// The model runs on your computer. The text is not sent anywhere.
// =============================================================

import { pipeline } from "@huggingface/transformers";

const MODEL = "Horizon-Labs/prompt-injection-guard-small";
// The exact version of the model. It can't change behind our back.
const REVISION = "e06f9626dc214338093993e1ac7a6bc687b1a555";

// -------------------------------------------------------------
// The cutoff: this score or higher counts as a trick.
// Why 0.5? In "npm run score", the 5 tricks got 0.99 or more and the
// 5 normal texts got 0.13 or less. 0.5 is in the gap, with space on
// both sides. Lower = catches more, but more false alarms.
// -------------------------------------------------------------
export const THRESHOLD = 0.5;

// -------------------------------------------------------------
// Step 1: Load the model, only once, because it is slow.
// The first time ever, this also downloads it (about 300 MB).
// We save the PROMISE, so everyone waits for the same loading.
// -------------------------------------------------------------
function startLoading() {
  // q8 = the smaller version of the model
  return pipeline("text-classification", MODEL, { revision: REVISION, dtype: "q8" });
}

let loading: ReturnType<typeof startLoading> | undefined;

export function loadClassifier() {
  loading ??= startLoading(); // ??= means "only if it is still undefined"
  return loading;
}

// -------------------------------------------------------------
// Step 2: Cut a long list into pieces that overlap.
//   size 4, overlap 1:   1 2 3 4 5 6 7   gives   1 2 3 4  and  4 5 6 7
// Without the overlap, a trick that sits on a cut could be missed.
// -------------------------------------------------------------
const CHUNK_SIZE = 500; // tokens (a token is a word, or a part of one)
const OVERLAP = 100;

export function splitIntoChunks<T>(items: T[], size = CHUNK_SIZE, overlap = OVERLAP): T[][] {
  const chunks = [items.slice(0, size)];
  for (let start = size - overlap; start + overlap < items.length; start += size - overlap) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

// -------------------------------------------------------------
// Step 3: Score every chunk, and return the highest score.
// One bad chunk is enough to make the whole text bad.
// -------------------------------------------------------------
export async function scoreText(text: string): Promise<number> {
  const model = await loadClassifier();
  const tokens = model.tokenizer.encode(text, { add_special_tokens: false });
  if (tokens.length === 0) return 0; // empty text: nothing to check

  let highest = 0;
  for (const chunk of splitIntoChunks(tokens)) {
    const [answer] = await model(model.tokenizer.decode(chunk));
    // The score says how sure the model is about its OWN label.
    // "SAFE, 0.9" means the chance of a trick is only 0.1.
    const score = answer.label === "INJECTION" ? answer.score : 1 - answer.score;
    highest = Math.max(highest, score);
  }
  return highest;
}
