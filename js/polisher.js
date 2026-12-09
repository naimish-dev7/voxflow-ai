/* ==========================================================================
   VoxFlow On-Device AI Text Polishing & Live Strikethrough Diff Engine
   - Strips English & Hinglish filler words + collapses duplicate stutters
   - Resolves mid-sentence self-corrections ("wait no", "let me rephrase", etc.)
   - Normalizes Indian/Hinglish & Developer STT spellings (PHONETIC_CORRECTIONS)
   - Personal Dictionary exact, phonetic-alias & bounded fuzzy phonetic matching
   - Boundary-safe, multi-line preserving Snippet expansion
   - Context-aware Style tones (formal, casual, very_casual, excited, dev)
   - Optional Gemini API upgrade with safe timeout & offline fallback
   ========================================================================== */

import { PHONETIC_CORRECTIONS } from './data.js';

// Core hesitation & discourse fillers (handles optional trailing comma cleanly)
const FILLER_CORE_RX = /(?:^|(?<=[\s,(]))(?:(?:uhh+|uh+|um+)\s+matlab(?:\s+na)?|matlab(?:\s+na)?|basically\s+na|u+h+|u+m+|e+r+m+|e+r{2,}|a+h+|h+m+|m+h+m+)(?:\s*,)?(?=\s|$|[.!?])/gi;

const FILLER_DISCOURSE_RX = /(?:(?:^|(?<=[\s,]))(?:uh+|um+|erm+)?\s*\byou know\b(?=\s*,|\s+(?:like|um+|uh+|i\s+mean|let|we|it|so|actually|basically)\b|$)|,\s*\byou know\b(?=\s*,|\s*$)|(?:^|(?<=[\s,]))\b(?:sort of|kind of|basically)\b(?=\s*,|\s+(?:like|um+|uh+|na)\b)|(?:^|(?<=,\s))\bbasically\b\s*,?)/gi;

// Trailing or comma-hesitation "actually" (runs after self-corrections so "actually make that" is never touched)
const FILLER_TRAILING_ACTUALLY_RX = /(?:,\s*\bactually\b(?:\s*,|\s*$)|\bactually\b\s*,(?=\s|$)|^\s*\bactually\b\s*,\s*)/gi;

const FILLER_LIKE_RX = /(?:(?<=\b(?:uh|uhh|um|umm|erm|matlab|yaar|so|and|but|just|really|well)\s+)|(?<=,\s*)|^)\b(like)\b,?(?=\s|$)|(?:\b(like),)(?=\s|$)|\b(like)\s+(?=(?:let|let's|we|they|it|maybe|around|at|on|in|for|tomorrow|today|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday|\d))/gi;

// Duplicate-word stutter collapse (keeps rare valid English "had had" / "that that")
const STUTTER_WORD_RX = /\b([a-z']{1,16})((?:\s+\1)+)\b/gi;
const VALID_DOUBLES = new Set(['had', 'that']);

const REPHRASE_CUE_PATTERN =
  '(?:wait\\s+no|no\\s+wait|actually\\s+make\\s+(?:it|that)|sorry(?:\\s*,)?\\s+i\\s+mean|i\\s+mean|scratch\\s+that|or\\s+rather|let\\s+me\\s+rephrase|correction)';

const REPHRASE_COMBINED_RX = new RegExp(
  `\\s+${REPHRASE_CUE_PATTERN}(?:(?:\\s*,\\s*|\\s+)${REPHRASE_CUE_PATTERN})*[\\s,:]*`,
  'i'
);

const STOP_WORDS = new Set([
  'meet', 'at', 'on', 'to', 'in', 'for', 'by', 'is', 'are', 'was', 'were',
  'be', 'let', "let's", 'send', 'set', 'call', 'with', 'from', 'of', 'the', 'a', 'an', 'and', 'or'
]);

const PREPOSITIONS = new Set(['on', 'at', 'to', 'for', 'in', 'with', 'by', 'from', 'around', 'about']);

// Matches the 1-2 superseded tokens (including spoken times like "3 30 pm" or "8:00 am")
const SUPERSEDED_TAIL_RX =
  /((?:(?:next|this|last|about|around)\s+)?(?:\d{1,2}(?:[:\s][0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)?|[\w:'.-]+))[\s,]*$/i;

const DEV_STOP_WORDS = new Set([
  'and', 'or', 'to', 'with', 'on', 'in', 'for', 'from', 'by', 'at', 'into',
  'that', 'which', 'is', 'are', 'the', 'a', 'an', 'of', 'as', 'using', 'via'
]);

const QUESTION_LEAD_RX =
  /^(what|when|where|who|whom|whose|why|how|can|could|would|will|should|did|do|does|is|are|was|were|have|has|kya)\b/i;

const CONTRACTIONS_TABLE = [
  [/\bim\b/gi, "I'm"],
  [/\bdont\b/gi, "don't"],
  [/\bcant\b/gi, "can't"],
  [/\bwont\b/gi, "won't"],
  [/\bdidnt\b/gi, "didn't"],
  [/\bdoesnt\b/gi, "doesn't"],
  [/\bisnt\b/gi, "isn't"],
  [/\barent\b/gi, "aren't"],
  [/\bwasnt\b/gi, "wasn't"],
  [/\bwerent\b/gi, "weren't"],
  [/\bwouldnt\b/gi, "wouldn't"],
  [/\bcouldnt\b/gi, "couldn't"],
  [/\bshouldnt\b/gi, "shouldn't"],
  [/\bhavent\b/gi, "haven't"],
  [/\bhasnt\b/gi, "hasn't"],
  [/\bhadnt\b/gi, "hadn't"],
  [/\byoure\b/gi, "you're"],
  [/\btheyre\b/gi, "they're"],
  [/\bwhats\b/gi, "what's"],
  [/\bthats\b/gi, "that's"],
  [/\btheres\b/gi, "there's"],
  [/\bheres\b/gi, "here's"],
  [/\bive\b/gi, "I've"]
];

const LETS_VERB_RX =
  /(?<!\b(?:it|that|which|this|what|he|she|app|tool|system|option)\s+)\blets\b(?=\s+(?:go|meet|sync|do|get|make|take|check|test|ship|run|start|try|see|talk|call|grab|keep|put|set|use|fix|build|push|deploy|write|read|open|close|work|have|be|move|wait|look|ask|tell|find|give|help|send|review|add|plan|wrap|catch)\b)/gi;

// Common English words guarded against over-eager fuzzy dictionary snapping
const COMMON_ENGLISH_GUARD = new Set([
  'about', 'above', 'after', 'again', 'always', 'around', 'before', 'better',
  'button', 'cancel', 'change', 'client', 'coming', 'could', 'detail', 'during',
  'family', 'father', 'friend', 'future', 'having', 'kernel', 'letter', 'listen',
  'making', 'market', 'minute', 'moment', 'mother', 'number', 'office', 'people',
  'person', 'please', 'really', 'school', 'screen', 'second', 'server', 'should',
  'simple', 'status', 'stream', 'system', 'taking', 'temple', 'thanks', 'trying',
  'update', 'vessel', 'within', 'without', 'would', 'asking', 'saying'
]);

const PHONETIC_CANONICAL_SET = new Set(
  PHONETIC_CORRECTIONS.map((e) => e.canonical.toLowerCase())
);

// Precompile sorted phonetic alias entries (longest alias first)
const COMPILED_PHONETIC_ENTRIES = buildCompiledPhoneticEntries();

function buildCompiledPhoneticEntries() {
  const flat = [];
  for (const item of PHONETIC_CORRECTIONS) {
    for (const alias of item.aliases) {
      flat.push({
        alias,
        canonical: item.canonical,
        preserveCase: item.preserveCase !== false,
        rx: buildBoundaryRegex(alias)
      });
    }
  }
  flat.sort((a, b) => b.alias.length - a.alias.length);
  return {
    prose: flat.filter((e) => !e.preserveCase),
    brands: flat.filter((e) => e.preserveCase)
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBoundaryRegex(phrase, flags = 'gi') {
  const trimmed = phrase.trim();
  const escaped = escapeRegex(trimmed).replace(/\s+/g, '\\s+');
  const startBoundary = /^\w/.test(trimmed) ? '\\b' : '(?:^|(?<=[\\s(\\[\\"\'.,!?]))';
  const endBoundary = /\w$/.test(trimmed) ? '\\b' : '(?=$|[\\s)\\]\\"\'.,!?;:])';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, flags);
}

function matchCaseLike(source, target) {
  if (!source) return target;
  if (source === source.toUpperCase() && source !== source.toLowerCase()) {
    return target.toUpperCase();
  }
  if (/^[A-Z]/.test(source)) {
    return target.charAt(0).toUpperCase() + target.slice(1);
  }
  return target;
}

function extractSupersededSegment(before, cue, after) {
  const isFullClauseCue = /\b(?:let\s+me\s+rephrase|scratch\s+that)\b/i.test(cue);
  const afterFirstWord = (after.trim().match(/^([a-z']+)/i)?.[1] || '').toLowerCase();

  if (isFullClauseCue) {
    // 1. If replacement restarts with a verb that appeared in the recent clause, slice back to that verb
    if (afterFirstWord && afterFirstWord.length >= 2) {
      const tokens = before.trimEnd().split(/\s+/);
      const searchStart = Math.max(0, tokens.length - 7);
      for (let i = tokens.length - 1; i >= searchStart; i -= 1) {
        const cleaned = tokens[i].replace(/^[,.;:!?-]+|[,.;:!?-]+$/g, '').toLowerCase();
        if (cleaned === afterFirstWord) {
          const idx = before.toLowerCase().lastIndexOf(tokens[i].toLowerCase());
          if (idx >= 0) {
            return {
              prefix: before.slice(0, idx),
              superseded: before.slice(idx).trim()
            };
          }
        }
      }
    }

    // 2. Otherwise if there is a comma/semicolon clause break nearby, replace that clause tail
    const punctMatch = /[,;—-]\s+([^,;—-]+)$/.exec(before);
    if (punctMatch && punctMatch[1].trim().split(/\s+/).length <= 7) {
      const cutAt = punctMatch.index + punctMatch[0].indexOf(punctMatch[1]);
      return {
        prefix: before.slice(0, cutAt),
        superseded: punctMatch[1].trim()
      };
    }
  }

  const m = SUPERSEDED_TAIL_RX.exec(before);
  if (!m) return { prefix: before, superseded: '' };
  const candidate = m[1].trim();
  if (STOP_WORDS.has(candidate.toLowerCase())) {
    return { prefix: before, superseded: '' };
  }
  return {
    prefix: before.slice(0, m.index),
    superseded: candidate
  };
}

function trimDuplicatePreposition(prefix, after) {
  const prefixLast = prefix.trimEnd().split(/\s+/).pop()?.toLowerCase() || '';
  const afterFirst = after.trimStart().split(/\s+/)[0]?.toLowerCase() || '';
  if (prefixLast && prefixLast === afterFirst && PREPOSITIONS.has(prefixLast)) {
    return after.trimStart().slice(afterFirst.length).trimStart();
  }
  return after;
}

function resolveSelfCorrections(text) {
  let working = text;
  let rephrasesFixed = 0;
  let guard = 0;

  while (guard < 8) {
    const match = REPHRASE_COMBINED_RX.exec(working);
    if (!match) break;
    guard += 1;
    const before = working.slice(0, match.index);
    const cue = match[0].trim();
    let after = working.slice(match.index + match[0].length);
    const { prefix } = extractSupersededSegment(before, cue, after);
    after = trimDuplicatePreposition(prefix, after);
    working = `${prefix} ${after}`.replace(/\s{2,}/g, ' ').trim();
    rephrasesFixed += 1;
  }

  return { text: working, rephrasesFixed };
}

function collapseDuplicateStutters(text) {
  return text.replace(STUTTER_WORD_RX, (full, word, repeats) => {
    const repeatCount = repeats.trim().split(/\s+/).length;
    if (VALID_DOUBLES.has(word.toLowerCase()) && repeatCount === 1) {
      return full;
    }
    return word;
  });
}

function stripFillers(text, removeFillers = true) {
  if (!removeFillers) return text;
  let out = text
    .replace(FILLER_CORE_RX, ' ')
    .replace(FILLER_DISCOURSE_RX, ' ')
    .replace(FILLER_LIKE_RX, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  out = collapseDuplicateStutters(out);
  return out;
}

function normalizeSpokenTimes(text) {
  return text
    .replace(/\b(\d{1,2})\s+([0-5]\d)\s*(am|pm|a\.m\.|p\.m\.)\b/gi, (_, h, m, mer) => {
      return `${h}:${m} ${mer.replace(/\./g, '').toLowerCase()}`;
    })
    .replace(/\b(\d{1,2}:[0-5]\d)\s*(a\.m\.|p\.m\.)\b/gi, (_, hm, mer) => {
      return `${hm} ${mer.replace(/\./g, '').toLowerCase()}`;
    })
    .replace(/\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)\b/gi, (_, h, mer) => {
      return `${h} ${mer.replace(/\./g, '').toLowerCase()}`;
    });
}

function normalizeContractions(text) {
  let out = text;
  for (const [rx, replacement] of CONTRACTIONS_TABLE) {
    out = out.replace(rx, (m) => {
      if (replacement.startsWith('I')) return replacement;
      return /^[A-Z]/.test(m)
        ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
        : replacement;
    });
  }
  out = out.replace(LETS_VERB_RX, (m) => (/^[A-Z]/.test(m) ? "Let's" : "let's"));
  return out;
}

function phoneticInitial(ch) {
  const c = (ch || '').toLowerCase();
  if (c === 'c' || c === 'k' || c === 'q') return 'k';
  if (c === 'f' || c === 'p') return 'f';
  if (c === 'v' || c === 'w') return 'v';
  if (c === 's' || c === 'z') return 's';
  if (c === 'j' || c === 'g') return 'j';
  if (c === 'i' || c === 'y' || c === 'e') return 'i';
  return c;
}

function phoneticSkeleton(word) {
  return word
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck|qu|q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/w/g, 'v')
    .replace(/z/g, 's')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/bh/g, 'b')
    .replace(/ee|ea|ie|ei|ey/g, 'i')
    .replace(/oo|ou/g, 'u')
    .replace(/ai|ay/g, 'e')
    .replace(/aa/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

function boundedLevenshtein(a, b, maxDist = 3) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function isFuzzyMatch(tokenLower, termLower, termSkeleton) {
  if (Math.abs(tokenLower.length - termLower.length) > 2) return false;
  if (phoneticInitial(tokenLower[0]) !== phoneticInitial(termLower[0])) return false;

  const editDist = boundedLevenshtein(tokenLower, termLower, 3);
  if (editDist > 3) return false;

  const tokenSkeleton = phoneticSkeleton(tokenLower);
  const skDist = boundedLevenshtein(tokenSkeleton, termSkeleton, 2);

  if (termLower.length <= 6) {
    return editDist <= 1 || (editDist <= 2 && skDist === 0);
  }
  if (termLower.length <= 9) {
    return editDist <= 1 || (editDist <= 2 && skDist <= 1);
  }
  return editDist <= 2 || (editDist <= 3 && skDist <= 1);
}

function applyPhoneticCorrections(text, entries) {
  let out = text;
  let phoneticHits = 0;
  for (const entry of entries) {
    if (!entry.rx.test(out)) continue;
    entry.rx.lastIndex = 0;
    out = out.replace(entry.rx, (matched) => {
      phoneticHits += 1;
      return entry.preserveCase ? entry.canonical : matchCaseLike(matched, entry.canonical);
    });
  }
  return { text: out, phoneticHits };
}

function applyDictionary(text, dictionary = []) {
  let out = text;
  let dictHits = 0;
  const exactTermSet = new Set();
  const fuzzyTargets = [];

  for (const entry of dictionary) {
    if (!entry.term) continue;
    const canonical = entry.term.trim();
    if (!canonical) continue;
    exactTermSet.add(canonical.toLowerCase());

    const exactRx = buildBoundaryRegex(canonical);
    if (exactRx.test(out)) {
      exactRx.lastIndex = 0;
      out = out.replace(exactRx, canonical);
      dictHits += 1;
    }

    if (entry.phonetic && entry.phonetic.trim()) {
      const aliases = entry.phonetic.split(',').map((s) => s.trim()).filter(Boolean);
      for (const alias of aliases) {
        exactTermSet.add(alias.toLowerCase());
        const aliasRx = buildBoundaryRegex(alias);
        if (aliasRx.test(out)) {
          aliasRx.lastIndex = 0;
          out = out.replace(aliasRx, canonical);
          dictHits += 1;
        }
      }
    }

    if (/^[a-z0-9]{5,}$/i.test(canonical)) {
      fuzzyTargets.push({
        term: canonical,
        termLower: canonical.toLowerCase(),
        termSkeleton: phoneticSkeleton(canonical)
      });
    }
  }

  if (fuzzyTargets.length > 0) {
    out = out.replace(/\b[a-z]{4,}\b/gi, (token) => {
      const lower = token.toLowerCase();
      if (exactTermSet.has(lower)) return token;
      if (COMMON_ENGLISH_GUARD.has(lower) || PHONETIC_CANONICAL_SET.has(lower)) return token;

      let best = null;
      let bestScore = Infinity;
      for (const target of fuzzyTargets) {
        if (!isFuzzyMatch(lower, target.termLower, target.termSkeleton)) continue;
        const score = boundedLevenshtein(lower, target.termLower, 3) * 2
          + boundedLevenshtein(phoneticSkeleton(lower), target.termSkeleton, 2);
        if (score < bestScore) {
          bestScore = score;
          best = target;
        }
      }
      if (best) {
        dictHits += 1;
        return best.term;
      }
      return token;
    });
  }

  return { text: out, dictHits };
}

function expandSnippets(text, snippets = []) {
  let out = text;
  const triggered = [];
  const multiLineProtections = new Set();
  const sorted = [...snippets].sort((a, b) => (b.trigger?.length || 0) - (a.trigger?.length || 0));

  for (const snip of sorted) {
    if (!snip.trigger || !snip.trigger.trim()) continue;
    const rx = buildBoundaryRegex(snip.trigger.trim());
    if (rx.test(out)) {
      rx.lastIndex = 0;
      const expansion = String(snip.expansion ?? '');
      out = out.replace(rx, (match, offset, fullStr) => {
        if (expansion.includes('\n')) {
          multiLineProtections.add(expansion);
          const before = fullStr.slice(0, offset);
          return before.trim().length > 0 && !before.endsWith('\n') ? `\n${expansion}` : expansion;
        }
        return expansion;
      });
      triggered.push(snip);
    }
  }
  return { text: out, triggered, multiLineProtections };
}

function captureDevIdentifierWords(phraseChunk) {
  const rawWords = phraseChunk.trim().split(/\s+/);
  const kept = [];
  for (let i = 0; i < rawWords.length && kept.length < 4; i += 1) {
    const w = rawWords[i].toLowerCase();
    if (i >= 1 && DEV_STOP_WORDS.has(w)) break;
    kept.push(w);
  }
  return kept;
}

function applyDevPromptFormatting(text) {
  let out = text;

  // Format spoken @file references ("at file app dot js" or "at index dot html" -> "@app.js", "@index.html")
  out = out.replace(
    /\b(?:at\s+file|at)\s+([a-z0-9_-]+)\s+dot\s+([a-z0-9]{1,6})\b/gi,
    (_, name, ext) => `@${name.toLowerCase()}.${ext.toLowerCase()}`
  );
  out = out.replace(
    /\b(?:at\s+file)\s+([a-z0-9_.-]+)\b/gi,
    (_, fname) => `@${fname}`
  );

  // Format spoken camelCase ("camel case user profile card" -> "userProfileCard")
  out = out.replace(
    /\bcamel\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,4})/gi,
    (full, phrase) => {
      const words = captureDevIdentifierWords(phrase);
      if (words.length < 2) return full;
      const ident = words.map((w, idx) => (idx === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1))).join('');
      const consumedLen = words.join(' ').length;
      return ident + phrase.slice(consumedLen);
    }
  );

  // Format spoken snake_case ("snake case audio gain node" -> "audio_gain_node")
  out = out.replace(
    /\bsnake\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,4})/gi,
    (full, phrase) => {
      const words = captureDevIdentifierWords(phrase);
      if (words.length < 2) return full;
      const ident = words.join('_');
      const consumedLen = words.join(' ').length;
      return ident + phrase.slice(consumedLen);
    }
  );

  // Format spoken kebab-case ("kebab case flow pill dock" -> "flow-pill-dock")
  out = out.replace(
    /\bkebab\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,4})/gi,
    (full, phrase) => {
      const words = captureDevIdentifierWords(phrase);
      if (words.length < 2) return full;
      const ident = words.join('-');
      const consumedLen = words.join(' ').length;
      return ident + phrase.slice(consumedLen);
    }
  );

  // Format spoken CONSTANT_CASE ("constant case max session seconds" -> "MAX_SESSION_SECONDS")
  out = out.replace(
    /\b(?:constant|const|screaming\s+snake)\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,4})/gi,
    (full, phrase) => {
      const words = captureDevIdentifierWords(phrase);
      if (words.length < 2) return full;
      const ident = words.join('_').toUpperCase();
      const consumedLen = words.join(' ').length;
      return ident + phrase.slice(consumedLen);
    }
  );

  return out;
}

const ORDINAL_MAP = { one: '1', two: '2', three: '3', four: '4', five: '5', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5' };

function applySmartListFormatting(text) {
  let out = text;

  // Spoken numbered steps ("number one ... number two ...", "step one ... step two ...")
  if (/\b(?:number|step)\s+(?:one|1)\b/i.test(out) && /\b(?:number|step)\s+(?:two|2)\b/i.test(out)) {
    out = out
      .replace(/\s*\b(?:number|step)\s+(one|two|three|four|five|1|2|3|4|5)[,:]?\s+/gi, (_, n) => {
        return `\n${ORDINAL_MAP[n.toLowerCase()] || n}. `;
      })
      .trim();
    return out;
  }

  // Spoken bullet markers ("bullet ... next bullet ...", "point one ... point two ...")
  if (/\b(?:bullet|point\s+(?:one|1))\b/i.test(out)) {
    out = out
      .replace(/\s*\b(?:next\s+)?bullet[,:]?\s+/gi, '\n• ')
      .replace(/\s*\bpoint\s+(?:one|two|three|four|five|1|2|3|4|5)[,:]?\s+/gi, '\n• ')
      .trim();
    return out;
  }

  // Spoken ordinal markers ("first ... second ... third ...") -> clean bulleted list
  const hasFirst = /\bfirst\b/i.test(out);
  const hasSecond = /\bsecond\b/i.test(out);
  if (!hasFirst || !hasSecond) return out;

  return out
    .replace(/\s*\bfirst[,:]?\s+/i, '\n• ')
    .replace(/\s*\bsecond[,:]?\s+/i, '\n• ')
    .replace(/\s*\bthird[,:]?\s+/i, '\n• ')
    .replace(/\s*\bfourth[,:]?\s+/i, '\n• ')
    .replace(/\s*\bfifth[,:]?\s+/i, '\n• ')
    .trim();
}

function endsWithProtectedLiteral(line, tokens) {
  const m = /\uE000(\d+)\uE001$/.exec(line);
  if (!m) return false;
  const val = tokens[Number(m[1])] || '';
  return /^(?:https?:\/\/|[\w.-]+@|[a-z0-9-]+\.[a-z]{2,}\/)/i.test(val) || val.includes('\n') || /[.!?]$/.test(val);
}

function punctuateLine(line, tone, protectedTokens = []) {
  const trimmed = line.trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('• ')) {
    const rest = trimmed.slice(2).trim();
    if (!rest) return '';
    return `• ${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
  }

  const numMatch = /^(\d+\.)\s+(.*)$/.exec(trimmed);
  if (numMatch) {
    const rest = numMatch[2].trim();
    if (!rest) return '';
    const cased = `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
    if (/[.!?]$/.test(cased) || endsWithProtectedLiteral(cased, protectedTokens)) {
      return `${numMatch[1]} ${cased}`;
    }
    return tone === 'formal' ? `${numMatch[1]} ${cased}.` : `${numMatch[1]} ${cased}`;
  }

  if (/[.!?]$/.test(trimmed) || /https?:\/\/\S+$/.test(trimmed) || endsWithProtectedLiteral(trimmed, protectedTokens)) {
    return trimmed;
  }
  if (tone === 'very_casual') {
    return QUESTION_LEAD_RX.test(trimmed) ? `${trimmed}?` : trimmed;
  }
  if (tone === 'excited') {
    return QUESTION_LEAD_RX.test(trimmed) ? `${trimmed}?` : `${trimmed}!`;
  }
  return QUESTION_LEAD_RX.test(trimmed) ? `${trimmed}?` : `${trimmed}.`;
}

function capitalizeSentences(str) {
  return str
    .replace(/(^\s*|[.!?]\s+|\n•\s+|\n\d+\.\s+|\n)([a-z])/g, (_, p1, ch) => p1 + ch.toUpperCase())
    .replace(/\bi\b/g, 'I')
    .replace(/\bi'm\b/gi, "I'm")
    .replace(/\bi'll\b/gi, "I'll")
    .replace(/\bi've\b/gi, "I've")
    .replace(/\bi'd\b/gi, "I'd");
}

function applyStyleTone(text, tone, protectedTokens = []) {
  let out = text.trim();
  if (!out) return '';

  out = out
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/\n[^\S\n]+/g, '\n');

  switch (tone) {
    case 'formal':
    case 'casual': {
      out = capitalizeSentences(out);
      out = out
        .split('\n')
        .map((line) => punctuateLine(line, tone, protectedTokens))
        .filter(Boolean)
        .join('\n');
      break;
    }
    case 'very_casual': {
      out = out
        .toLowerCase()
        .replace(/\bi\b/g, 'I')
        .replace(/\bi'm\b/g, "I'm")
        .replace(/\bi'll\b/g, "I'll")
        .replace(/\bi've\b/g, "I've")
        .replace(/\bi'd\b/g, "I'd")
        .split('\n')
        .map((line) => punctuateLine(line, 'very_casual', protectedTokens))
        .filter(Boolean)
        .join('\n');
      break;
    }
    case 'excited': {
      out = capitalizeSentences(out)
        .split('\n')
        .map((line) => punctuateLine(line.replace(/[.]+$/g, ''), 'excited', protectedTokens))
        .filter(Boolean)
        .join('\n');
      break;
    }
    case 'dev': {
      out = capitalizeSentences(out)
        .split('\n')
        .map((line) => punctuateLine(line, 'casual', protectedTokens))
        .filter(Boolean)
        .join('\n');
      break;
    }
    default:
      out = capitalizeSentences(out);
  }
  return out;
}

function protectImmutableTokens(text, extraLiterals = new Set()) {
  const tokens = [];
  const stash = (val) => {
    const idx = tokens.length;
    tokens.push(val);
    return `\uE000${idx}\uE001`;
  };

  let out = text;

  // Protect multi-line snippet blocks verbatim first
  for (const literal of extraLiterals) {
    if (!literal) continue;
    const rx = new RegExp(escapeRegex(literal), 'g');
    out = out.replace(rx, (m) => stash(m));
  }

  // Protect URLs, email addresses, bare domain paths, @file tokens, and code identifiers
  const immutableRx =
    /(?:https?:\/\/\S+|[\w.-]+@[\w.-]+\.[a-z]{2,}|(?:[a-z0-9-]+\.)+(?:com|dev|io|app|org|net|in|ai|co)(?:\/\S*)?|@[a-z0-9_.-]+|\b[A-Z0-9]{2,}(?:_[A-Z0-9]+)+\b|\b[a-z0-9]+(?:_[a-z0-9]+)+\b|\b[a-z0-9]+(?:-[a-z0-9]+)+\b|\b[a-z]+[A-Z][a-zA-Z0-9]*\b)/g;

  out = out.replace(immutableRx, (m) => {
    if (m.includes('\uE000')) return m;
    return stash(m);
  });

  return { text: out, tokens };
}

function restoreImmutableTokens(text, tokens) {
  return text.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? '');
}

/**
 * Generates live annotated HTML with <del class="vf-strike"> for fillers,
 * duplicate stutters, and superseded self-corrections, plus <span class="vf-dict-hit">
 * for dictionary / phonetic matches.
 */
export function buildLiveCleanupPreview(rawSpeech, options = {}) {
  const { styles = {}, dictionary = [] } = options;
  const raw = String(rawSpeech || '').trim();
  if (!raw) {
    return { html: '', removedFillersCount: 0, rephrasesFixedCount: 0 };
  }

  let working = escapeHtml(raw);
  let removedFillersCount = 0;
  let rephrasesFixedCount = 0;

  // 1. Highlight filler words & duplicate stutters first (FILLER_LIKE_RX before core fillers so "uh like" marks both)
  if (styles.removeFillers !== false) {
    const markFillersAndStutters = (str) => {
      let res = str.replace(FILLER_LIKE_RX, (m) => {
        removedFillersCount += 1;
        return `<del class="vf-strike">${m.trim()}</del>`;
      });

      const mapOutsideDel = (s, fn) =>
        s.split(/(<del\b[^>]*>.*?<\/del>)/gi).map((p) => (p.startsWith('<del') ? p : fn(p))).join('');

      res = mapOutsideDel(res, (seg) =>
        seg.replace(FILLER_CORE_RX, (m) => {
          removedFillersCount += 1;
          return `<del class="vf-strike">${m}</del>`;
        })
      );
      res = mapOutsideDel(res, (seg) =>
        seg.replace(FILLER_DISCOURSE_RX, (m) => {
          removedFillersCount += 1;
          return `<del class="vf-strike">${m.trim()}</del>`;
        })
      );
      res = mapOutsideDel(res, (seg) =>
        seg.replace(STUTTER_WORD_RX, (full, word, repeats) => {
          const repeatCount = repeats.trim().split(/\s+/).length;
          if (VALID_DOUBLES.has(word.toLowerCase()) && repeatCount === 1) {
            return full;
          }
          removedFillersCount += repeatCount;
          return `${word} <del class="vf-strike">${repeats.trim()}</del>`;
        })
      );
      return res;
    };

    working = markFillersAndStutters(working);
  }

  // 2. Highlight mid-sentence self-corrections left-to-right, looking past trailing filler <del> tags
  if (styles.autoCorrectRephrase !== false) {
    let guard = 0;
    while (guard < 6) {
      const parts = working.split(/(<del\b[^>]*>.*?<\/del>)/gi);
      let changed = false;
      for (let i = 0; i < parts.length; i += 1) {
        if (parts[i].startsWith('<del')) continue;
        const match = REPHRASE_COMBINED_RX.exec(parts[i]);
        if (!match) continue;

        const beforeFull = parts.slice(0, i).join('') + parts[i].slice(0, match.index);
        const cue = match[0].trim();
        const after = parts[i].slice(match.index + match[0].length) + parts.slice(i + 1).join('');

        const trailingDelMatch = /((?:\s*<del\b[^>]*>.*?<\/del>)+)\s*$/i.exec(beforeFull);
        const trailingDelHtml = trailingDelMatch ? trailingDelMatch[1].trim() : '';
        const headHtml = trailingDelMatch
          ? beforeFull.slice(0, trailingDelMatch.index)
          : beforeFull;

        const lastTagEnd = headHtml.lastIndexOf('</del>');
        const fixedHead = lastTagEnd >= 0 ? headHtml.slice(0, lastTagEnd + 6) : '';
        const plainTail = lastTagEnd >= 0 ? headHtml.slice(lastTagEnd + 6) : headHtml;

        const { prefix, superseded } = extractSupersededSegment(plainTail, cue, after);
        const supersededHtml = superseded
          ? `${prefix}<del class="vf-strike">${superseded}</del>`
          : plainTail.trimEnd();
        const middleDel = trailingDelHtml ? ` ${trailingDelHtml}` : '';
        const prefixSpace = supersededHtml && !/\s$/.test(supersededHtml) ? ' ' : '';
        const cuePrefix = middleDel ? ' ' : prefixSpace;

        working = `${fixedHead}${supersededHtml}${middleDel}${cuePrefix}<del class="vf-strike">${cue}</del> ${after}`;
        rephrasesFixedCount += 1;
        guard += 1;
        changed = true;
        break;
      }
      if (!changed) break;
    }
  }

  // 3. Subtle underline for Dictionary normalized & fuzzy matches outside <del>/<span> tags
  const mapOutsideTags = (htmlStr, transformFn) => {
    return htmlStr
      .split(/(<del\b[^>]*>.*?<\/del>|<span\b[^>]*>.*?<\/span>|<[^>]+>)/gi)
      .map((part) => (part.startsWith('<') ? part : transformFn(part)))
      .join('');
  };

  for (const entry of dictionary) {
    if (!entry.term) continue;
    const canonical = entry.term.trim();
    const terms = [
      canonical,
      ...(entry.phonetic ? entry.phonetic.split(',').map((s) => s.trim()).filter(Boolean) : [])
    ];
    for (const t of terms) {
      const rx = buildBoundaryRegex(t);
      working = mapOutsideTags(working, (seg) =>
        seg.replace(
          rx,
          `<span class="vf-dict-hit" title="Dictionary: ${escapeHtml(canonical)}">${escapeHtml(canonical)}</span>`
        )
      );
    }
  }

  // Fuzzy phonetic dictionary highlight for minor STT typos (terms >= 5 chars)
  const fuzzyEntries = dictionary
    .filter((d) => d.term && /^[a-z0-9]{5,}$/i.test(d.term.trim()))
    .map((d) => ({
      term: d.term.trim(),
      termLower: d.term.trim().toLowerCase(),
      termSkeleton: phoneticSkeleton(d.term.trim())
    }));

  if (fuzzyEntries.length > 0) {
    const exactKnown = new Set(fuzzyEntries.map((f) => f.termLower));
    working = mapOutsideTags(working, (seg) =>
      seg.replace(/\b[a-z]{4,}\b/gi, (tok) => {
        const lower = tok.toLowerCase();
        if (exactKnown.has(lower) || COMMON_ENGLISH_GUARD.has(lower) || PHONETIC_CANONICAL_SET.has(lower)) {
          return tok;
        }
        for (const f of fuzzyEntries) {
          if (isFuzzyMatch(lower, f.termLower, f.termSkeleton)) {
            return `<span class="vf-dict-hit" title="Dictionary: ${escapeHtml(f.term)}">${escapeHtml(f.term)}</span>`;
          }
        }
        return tok;
      })
    );
  }

  return {
    html: working.replace(/\s{2,}/g, ' ').trim(),
    removedFillersCount,
    rephrasesFixedCount
  };
}

export function polishTranscript(rawSpeech, options = {}) {
  const {
    styles = {},
    dictionary = [],
    snippets = [],
    category = 'other',
    durationSec = 4
  } = options;

  let text = String(rawSpeech || '').trim();
  if (!text) {
    return {
      raw: '',
      polished: '',
      cleanupHtml: '',
      removedFillersCount: 0,
      rephrasesFixedCount: 0,
      tone: options.toneOverride || styles[category] || (category === 'dev' ? 'dev' : 'casual'),
      wordCount: 0,
      wpm: 0,
      timeSavedSec: 0,
      triggeredSnippets: [],
      engine: 'offline'
    };
  }

  const liveCleanup = buildLiveCleanupPreview(text, { styles, dictionary });

  // 1. Remove core fillers & duplicate stutters (before self-corrections so "8:00 um wait no 9:30" joins cleanly)
  text = stripFillers(text, styles.removeFillers !== false);

  // 2. Normalize spoken times early so "3 30 pm wait no 4 15 pm" resolves cleanly
  text = normalizeSpokenTimes(text);

  // 3. Resolve mid-sentence corrections ("wait no", "let me rephrase", "actually make that", etc.)
  let rephrasesFixedCount = liveCleanup.rephrasesFixedCount;
  if (styles.autoCorrectRephrase !== false) {
    const corr = resolveSelfCorrections(text);
    text = corr.text;
    rephrasesFixedCount = corr.rephrasesFixed;
  }

  // 4. Remove trailing/comma-hesitation "actually" after self-corrections
  if (styles.removeFillers !== false) {
    text = text.replace(FILLER_TRAILING_ACTUALLY_RX, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  // 5. Normalize common missing-apostrophe contractions
  text = normalizeContractions(text);

  // 6. Smart bulleted/numbered list structuring & Dev Prompt code formatting
  if (styles.smartFormatting !== false) {
    text = applySmartListFormatting(text);
  }
  if (category === 'dev' || options.toneOverride === 'dev') {
    text = applyDevPromptFormatting(text);
  }

  // 7. Expand Snippets (boundary-safe, preserves multi-line expansions)
  const { text: afterSnippets, triggered, multiLineProtections } = expandSnippets(text, snippets);
  text = afterSnippets;

  // 8. Protect URLs, emails, @files, code identifiers & multi-line snippets before casing passes
  const protectedState = protectImmutableTokens(text, multiLineProtections);
  text = protectedState.text;

  // 9. Normalize lowercase Hinglish prose spellings before style capitalization
  text = applyPhoneticCorrections(text, COMPILED_PHONETIC_ENTRIES.prose).text;

  // 10. Apply Style Tone
  const tone = options.toneOverride || styles[category] || (category === 'dev' ? 'dev' : 'casual');
  text = applyStyleTone(text, tone, protectedState.tokens);

  // 11. Apply curated Indian/Hinglish/Dev brand spellings, then Personal Dictionary LAST (user overrides always win)
  const brandRes = applyPhoneticCorrections(text, COMPILED_PHONETIC_ENTRIES.brands);
  const dictRes = applyDictionary(brandRes.text, dictionary);
  text = restoreImmutableTokens(dictRes.text, protectedState.tokens);

  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const safeDuration = Math.max(1.5, durationSec);
  const rawWpm = Math.round((wordCount / safeDuration) * 60);
  const wpm = Math.min(240, Math.max(95, rawWpm));
  const typingTimeSec = Math.round((wordCount / 38) * 60);
  const timeSavedSec = Math.max(0, Math.round(typingTimeSec - safeDuration));

  return {
    raw: rawSpeech.trim(),
    polished: text,
    cleanupHtml: liveCleanup.html,
    removedFillersCount: liveCleanup.removedFillersCount,
    rephrasesFixedCount,
    dictCorrectionsCount: brandRes.phoneticHits + dictRes.dictHits,
    tone,
    wordCount,
    wpm,
    timeSavedSec,
    triggeredSnippets: triggered,
    engine: 'offline'
  };
}

/**
 * Runs instant offline Flow Polish, then optionally upgrades via user-supplied
 * Gemini API key stored in localStorage. Falls back gracefully if offline or key fails.
 */
export async function polishWithOptionalGemini(rawSpeech, options = {}) {
  const offline = polishTranscript(rawSpeech, options);
  const ai = options.ai || {};
  const apiKey = String(ai.geminiApiKey || '').trim();
  if (!ai.useGemini || !apiKey || !offline.raw || navigator.onLine === false) {
    return offline;
  }

  const model = ai.geminiModel || 'gemini-2.5-flash';
  const category = options.category || 'other';
  const tone = offline.tone;
  const dictTerms = (options.dictionary || [])
    .map((d) => (d.phonetic ? `${d.term} (aliases: ${d.phonetic})` : d.term))
    .filter(Boolean)
    .join('; ');
  const snippetHints = (options.snippets || [])
    .map((s) => `"${s.trigger}" -> "${s.expansion}"`)
    .join('; ');

  const systemPrompt = [
    'You are VoxFlow, an effortless voice dictation formatter.',
    'Clean the raw speech transcript strictly following these rules:',
    '1. Remove filler words (um, uh, erm, ah, like, matlab, you know, sort of, basically) and collapse accidental duplicate-word stutters.',
    '2. Resolve mid-sentence course-corrections (wait no, no wait, I mean, actually make that, scratch that, let me rephrase) by keeping ONLY the final intended phrase.',
    '3. Auto-punctuate naturally, preserve Hinglish/Hindi/English seamlessly (normalize Indian/dev terms like Bengaluru, Aadhaar, PhonePe, GPay, Paytm, UPI, VoxFlow, GitHub, TypeScript, Kubernetes), and format multi-item lists cleanly.',
    `4. Context category: ${category}. Style tone: ${tone}.`,
    category === 'dev' || tone === 'dev'
      ? '5. Format spoken developer references: @file.ext, camelCase, snake_case, kebab-case, CONSTANT_CASE.'
      : '',
    dictTerms ? `Preferred Personal Dictionary spellings: ${dictTerms}.` : '',
    snippetHints ? `Expand spoken snippets verbatim if present: ${snippetHints}.` : '',
    'Return ONLY the final polished text without surrounding quotes, markdown fences, or commentary.'
  ].filter(Boolean).join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${systemPrompt}\n\nRaw speech:\n${offline.raw}` }] }],
          generationConfig: { temperature: 0.15, maxOutputTokens: 512 }
        })
      }
    );
    clearTimeout(timeout);
    if (!resp.ok) return offline;
    const data = await resp.json();
    let aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!aiText) return offline;

    // Strip accidental surrounding markdown fences or quotes
    aiText = aiText
      .replace(/^```[\w-]*\n([\s\S]*?)\n```$/m, '$1')
      .replace(/^["']([\s\S]*)["']$/, '$1')
      .trim();
    if (!aiText) return offline;

    const words = aiText.split(/\s+/).filter(Boolean);
    return {
      ...offline,
      polished: aiText,
      wordCount: words.length,
      engine: 'gemini'
    };
  } catch {
    clearTimeout(timeout);
    return offline;
  }
}
