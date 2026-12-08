/* ==========================================================================
   VoxFlow On-Device AI Text Polishing & Live Strikethrough Diff Engine
   - Strips filler words (um, uh, erm, ah, you know)
   - Resolves mid-sentence self-corrections ("wait no", "actually make that", etc.)
   - Normalizes Personal Dictionary terms & phonetic matches
   - Expands Snippets (voice shortcuts)
   - Formats structured numbered lists & App-Category Style Tones
   - Generates live strikethrough HTML tokens (<del class="vf-strike">)
   ========================================================================== */

const FILLER_CORE_RX = /\b(uh+|um+|erm+|ah+|hmm+|matlab|you know,|sort of,|kind of,|basically,)\b/gi;
const FILLER_LIKE_RX = /(?:(?<=\b(?:uh|uhh|um|umm|matlab|so|and|but|just|really|well)\s+)|(?<=,\s*)|^)\b(like)\b,?(?=\s|$)|(?:\b(like),)(?=\s|$)|\b(like)\s+(?=(?:let|let's|we|they|it|maybe|around|at|on|in|tomorrow|today|tonight|friday|monday|tuesday|wednesday|thursday|saturday|sunday|\d))/gi;

const REPHRASE_SEPARATORS = [
  /\s+\bwait no\b[\s,]*/i,
  /\s+\bno wait\b[\s,]*/i,
  /\s+\bactually make (?:it|that)\b[\s,]*/i,
  /\s+\bsorry i mean\b[\s,]*/i,
  /\s+\bi mean\b[\s,]*/i,
  /\s+\bscratch that\b[\s,]*/i,
  /\s+\bor rather\b[\s,]*/i
];

// Matches the 1-2 superseded tokens right before a course-correction cue
// without eating verbs or prepositions like "meet", "at", "on", "to", "for".
const SUPERSEDED_TAIL_RX = /((?:(?:next|this|last|about|around)\s+)?(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)?|[\w:'.-]+))[\s,]*$/i;

function extractSupersededTail(before) {
  const m = SUPERSEDED_TAIL_RX.exec(before);
  if (!m) return { prefix: before, superseded: '' };
  const candidate = m[1].trim();
  const stopWords = new Set(['meet', 'at', 'on', 'to', 'in', 'for', 'by', 'is', 'are', 'was', 'be', 'let', "let's", 'send', 'set', 'call']);
  if (stopWords.has(candidate.toLowerCase())) {
    return { prefix: before, superseded: '' };
  }
  return {
    prefix: before.slice(0, m.index),
    superseded: candidate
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

function resolveSelfCorrections(text) {
  let working = text;
  let rephrasesFixed = 0;

  for (const sep of REPHRASE_SEPARATORS) {
    let guard = 0;
    while (sep.test(working) && guard < 6) {
      guard += 1;
      const match = sep.exec(working);
      if (!match) break;
      const before = working.slice(0, match.index);
      const after = working.slice(match.index + match[0].length);
      const { prefix } = extractSupersededTail(before);
      working = `${prefix} ${after}`.replace(/\s{2,}/g, ' ').trim();
      rephrasesFixed += 1;
    }
  }
  return { text: working, rephrasesFixed };
}

function normalizeSpokenTimes(text) {
  return text
    .replace(/\b(\d{1,2})\s+([0-5]\d)\s*(am|pm|a\.m\.|p\.m\.)\b/gi, (_, h, m, mer) => {
      return `${h}:${m} ${mer.replace(/\./g, '').toLowerCase()}`;
    })
    .replace(/\b(\d{1,2})\s*(am|pm)\b/gi, (_, h, mer) => `${h} ${mer.toLowerCase()}`);
}

function applyDictionary(text, dictionary = []) {
  let out = text;
  let dictHits = 0;
  for (const entry of dictionary) {
    if (!entry.term) continue;
    const exactRx = new RegExp(`\\b${escapeRegex(entry.term)}\\b`, 'gi');
    if (exactRx.test(out)) {
      out = out.replace(exactRx, entry.term);
      dictHits += 1;
    }

    if (entry.phonetic && entry.phonetic.trim()) {
      const aliases = entry.phonetic.split(',').map((s) => s.trim()).filter(Boolean);
      for (const alias of aliases) {
        const aliasRx = new RegExp(`\\b${escapeRegex(alias)}\\b`, 'gi');
        if (aliasRx.test(out)) {
          out = out.replace(aliasRx, entry.term);
          dictHits += 1;
        }
      }
    }
  }
  return { text: out, dictHits };
}

function expandSnippets(text, snippets = []) {
  let out = text;
  const triggered = [];
  const sorted = [...snippets].sort((a, b) => (b.trigger?.length || 0) - (a.trigger?.length || 0));
  for (const snip of sorted) {
    if (!snip.trigger) continue;
    const rx = new RegExp(`\\b${escapeRegex(snip.trigger.trim())}\\b`, 'gi');
    if (rx.test(out)) {
      out = out.replace(rx, snip.expansion);
      triggered.push(snip);
    }
  }
  return { text: out, triggered };
}

function applySmartListFormatting(text) {
  let out = text;

  // Spoken bullet markers ("bullet ... next bullet ...", "point one ... point two ...")
  if (/\b(?:bullet|point\s+(?:one|1))\b/i.test(out)) {
    out = out
      .replace(/\s*\b(?:next\s+)?bullet[,:]?\s+/gi, '\n• ')
      .replace(/\s*\bpoint\s+(?:one|two|three|four|1|2|3|4)[,:]?\s+/gi, '\n• ')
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
    .trim();
}

const QUESTION_LEAD_RX = /^(what|when|where|who|whom|whose|why|how|can|could|would|will|should|did|do|does|is|are|was|were|have|has|kya)\b/i;

function punctuateLine(line, tone) {
  const trimmed = line.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('• ')) {
    return trimmed.charAt(2).toUpperCase() ? `• ${trimmed.slice(2, 3).toUpperCase()}${trimmed.slice(3)}` : trimmed;
  }
  if (/[.!?]$/.test(trimmed) || /https?:\/\/\S+$/.test(trimmed)) return trimmed;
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
    .replace(/(^\s*|[.!?]\s+|\n•\s+|\n\d+\.\s+|\n)([a-z])/g, (m, p1, ch) => p1 + ch.toUpperCase())
    .replace(/\bi\b/g, 'I')
    .replace(/\bi'm\b/gi, "I'm")
    .replace(/\bi'll\b/gi, "I'll")
    .replace(/\bi've\b/gi, "I've");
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
    /\bcamel\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,3})/gi,
    (_, phrase) => {
      const parts = phrase.trim().toLowerCase().split(/\s+/);
      return parts.map((w, idx) => (idx === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1))).join('');
    }
  );

  // Format spoken snake_case ("snake case audio gain node" -> "audio_gain_node")
  out = out.replace(
    /\bsnake\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,3})/gi,
    (_, phrase) => phrase.trim().toLowerCase().split(/\s+/).join('_')
  );

  // Format spoken kebab-case ("kebab case flow pill dock" -> "flow-pill-dock")
  out = out.replace(
    /\bkebab\s+case\s+([a-z0-9]+(?:\s+[a-z0-9]+){1,3})/gi,
    (_, phrase) => phrase.trim().toLowerCase().split(/\s+/).join('-')
  );

  return out;
}

function applyStyleTone(text, tone) {
  let out = text.trim();
  if (!out) return '';

  out = out
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\n\s+/g, '\n');

  switch (tone) {
    case 'formal':
    case 'casual': {
      out = capitalizeSentences(out);
      out = out
        .split('\n')
        .map((line) => punctuateLine(line, tone))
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
        .split('\n')
        .map((line) => punctuateLine(line, 'very_casual'))
        .filter(Boolean)
        .join('\n');
      break;
    }
    case 'excited': {
      out = capitalizeSentences(out)
        .split('\n')
        .map((line) => punctuateLine(line.replace(/[.]+$/g, ''), 'excited'))
        .filter(Boolean)
        .join('\n');
      break;
    }
    case 'dev': {
      out = capitalizeSentences(out);
      out = out
        .split('\n')
        .map((line) => punctuateLine(line, 'casual'))
        .filter(Boolean)
        .join('\n');
      break;
    }
    default:
      out = capitalizeSentences(out);
  }
  return out;
}

/**
 * Generates live annotated HTML with <del class="vf-strike"> for fillers and
 * superseded self-corrections, plus <span class="vf-insert"> for replacements.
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

  // Highlight mid-sentence self-corrections (e.g. "Friday I mean", "8:00 actually make that")
  if (styles.autoCorrectRephrase !== false) {
    for (const sep of REPHRASE_SEPARATORS) {
      let guard = 0;
      while (sep.test(working) && guard < 4) {
        guard += 1;
        const match = sep.exec(working);
        if (!match) break;
        const before = working.slice(0, match.index);
        const cue = match[0].trim();
        const after = working.slice(match.index + match[0].length);
        const { prefix, superseded } = extractSupersededTail(before);
        const combinedStrike = superseded ? `${superseded} ${cue}` : cue;
        working = `${prefix}<del class="vf-strike">${combinedStrike}</del> ${after}`;
        rephrasesFixedCount += 1;
      }
    }
  }

  // Highlight filler words ('um', 'uh', 'like', 'matlab', etc.) token-by-token
  if (styles.removeFillers !== false) {
    const markFiller = (str) => {
      let res = str.replace(FILLER_CORE_RX, (m) => {
        removedFillersCount += 1;
        return `<del class="vf-strike">${m}</del>`;
      });
      res = res.replace(FILLER_LIKE_RX, (m) => {
        removedFillersCount += 1;
        return `<del class="vf-strike">${m.trim()}</del>`;
      });
      return res;
    };
    const parts = working.split(/(<[^>]+>)/g);
    working = parts
      .map((part) => (part.startsWith('<') ? part : markFiller(part)))
      .join('');
  }

  // Subtle underline for Dictionary normalized matches
  const dictParts = working.split(/(<[^>]+>)/g);
  working = dictParts
    .map((part) => {
      if (part.startsWith('<')) return part;
      let seg = part;
      for (const entry of dictionary) {
        if (!entry.term) continue;
        const terms = [entry.term, ...(entry.phonetic ? entry.phonetic.split(',').map((s) => s.trim()).filter(Boolean) : [])];
        for (const t of terms) {
          const rx = new RegExp(`\\b(${escapeRegex(t)})\\b`, 'gi');
          seg = seg.replace(rx, `<span class="vf-dict-hit" title="Dictionary: ${escapeHtml(entry.term)}">${escapeHtml(entry.term)}</span>`);
        }
      }
      return seg;
    })
    .join('');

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
      tone: styles[category] || 'casual',
      wordCount: 0,
      wpm: 0,
      timeSavedSec: 0,
      triggeredSnippets: []
    };
  }

  const liveCleanup = buildLiveCleanupPreview(text, { styles, dictionary });

  // 1. Remove filler words ('um', 'uh', 'like', 'matlab', etc.)
  if (styles.removeFillers !== false) {
    text = text
      .replace(FILLER_CORE_RX, ' ')
      .replace(FILLER_LIKE_RX, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  // 2. Resolve mid-sentence corrections ("wait no", "actually make that", etc.)
  let rephrasesFixedCount = liveCleanup.rephrasesFixedCount;
  if (styles.autoCorrectRephrase !== false) {
    const corr = resolveSelfCorrections(text);
    text = corr.text;
    rephrasesFixedCount = corr.rephrasesFixed;
  }

  // 3. Normalize spoken times
  text = normalizeSpokenTimes(text);

  // 4. Smart bulleted list structuring & Dev Prompt code formatting
  if (styles.smartFormatting !== false) {
    text = applySmartListFormatting(text);
  }
  if (category === 'dev' || options.toneOverride === 'dev') {
    text = applyDevPromptFormatting(text);
  }

  // 5. Expand Snippets
  const { text: afterSnippets, triggered } = expandSnippets(text, snippets);
  text = afterSnippets;

  // 6. Apply Style Tone
  const tone = options.toneOverride || styles[category] || 'casual';
  text = applyStyleTone(text, tone);

  // 7. Apply Personal Dictionary casing LAST
  const dictRes = applyDictionary(text, dictionary);
  text = dictRes.text;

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
  const dictTerms = (options.dictionary || []).map((d) => d.term).filter(Boolean).join(', ');
  const snippetHints = (options.snippets || []).map((s) => `"${s.trigger}" -> "${s.expansion}"`).join('; ');
  const tone = offline.tone;

  const systemPrompt = [
    'You are VoxFlow, an effortless voice dictation formatter.',
    'Clean the raw speech transcript strictly following these rules:',
    '1. Remove filler words (um, uh, like, matlab, erm, ah, you know).',
    '2. Resolve mid-sentence course-corrections by keeping ONLY the final intended phrase.',
    '3. Auto-punctuate naturally, preserve Hinglish/Hindi/English accurately, and format multi-item lists using clean bullet points (• ).',
    `4. Style tone: ${tone}.`,
    dictTerms ? `5. Preferred Dictionary spellings: ${dictTerms}.` : '',
    snippetHints ? `6. Expand spoken snippets if present: ${snippetHints}.` : '',
    'Return ONLY the final polished text without quotes or commentary.'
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
    const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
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
