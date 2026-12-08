/* ==========================================================================
   VoxFlow Data Catalog, 100+ Languages & Seeded Wispr Flow Android State
   ========================================================================== */

export const BUBBLE_SIZE_STOPS = [0.7, 0.85, 1.0, 1.15];
export const MAX_SNIPPET_TRIGGER_LEN = 60;
export const MAX_SESSION_SECONDS = 300; // 5-minute Android session cap

export const APK_RELEASE_INFO = {
  version: 'v1.4.2-android',
  size: '18.4 MB',
  minAndroid: 'Android 11+',
  sha256: 'e3b0c44298fc1c14...8b7a91c4',
  downloadUrl: 'https://github.com/naimish/voxflow-android/releases/latest/download/VoxFlow-release.apk',
  releasesUrl: 'https://github.com/naimish/voxflow-android/releases'
};

export const QUICK_LANGUAGES = [
  { code: 'en-US', label: 'English (en-US)' },
  { code: 'hi-IN', label: 'Hindi (hi-IN)' },
  { code: 'hi-Latn', label: 'Hinglish' }
];

export const CONTEXT_PILLS = [
  {
    id: 'flow_clean',
    label: 'Flow Clean',
    category: 'other',
    tone: 'casual',
    desc: 'Zero fillers & smart cleanup',
    demoSpeech: 'hey um like let us sync on Friday I mean Saturday at 8:00 actually make that 9:30 am'
  },
  {
    id: 'email_draft',
    label: 'Email Draft',
    category: 'email',
    tone: 'formal',
    desc: 'Structured formal emails',
    demoSpeech: 'hi team um please review the updated spec first check dictionary sync second reply to my email'
  },
  {
    id: 'chat_whatsapp',
    label: 'Chat/WhatsApp',
    category: 'personal',
    tone: 'very_casual',
    desc: 'Natural lowercase chat',
    demoSpeech: 'hey yaar matlab uh grabbing coffee around 8:00 actually make that 8:30 pm'
  },
  {
    id: 'dev_prompt',
    label: 'Dev Prompt',
    category: 'dev',
    tone: 'dev',
    desc: 'camelCase, snake_case & @file',
    demoSpeech: 'uh refactor at file app dot js to wire camel case flow pill dock and snake case audio gain node on my github'
  }
];

export const STYLE_CATEGORIES = [
  {
    id: 'personal',
    label: 'Personal Messages',
    apps: 'WhatsApp, Telegram, SMS, Signal',
    sampleRaw: 'hey um yeah let us grab coffee tomorrow at 3 wait no 4 pm sounds good'
  },
  {
    id: 'work',
    label: 'Work Messages',
    apps: 'Slack, Microsoft Teams, Discord',
    sampleRaw: 'uh quick update the vercel deploy is green and uh let me know if you need anything'
  },
  {
    id: 'email',
    label: 'Email',
    apps: 'Gmail, Outlook, Superhuman',
    sampleRaw: 'hi sarah um thanks for sending the deck over i will review it before friday'
  },
  {
    id: 'other',
    label: 'Other Apps',
    apps: 'Docs, Google Keep, ChatGPT, Notion',
    sampleRaw: 'note to self uh first polish the mobile bubble second test offline pwa caching'
  }
];

export const STYLE_TONES = [
  { id: 'formal', label: 'Formal', desc: 'Proper capitalization & full punctuation' },
  { id: 'casual', label: 'Casual', desc: 'Natural capitalization, lighter punctuation' },
  { id: 'very_casual', label: 'Very Casual', desc: 'Lowercase tone, minimal periods' },
  { id: 'excited', label: 'Excited!', desc: 'Energetic punctuation & emphasis' }
];

export const SANDBOX_APPS = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    category: 'personal',
    color: '#198754',
    iconKey: 'whatsapp',
    headerTitle: 'Maya Lin',
    headerSub: 'online',
    isSearchField: false,
    placeholder: 'Message Maya...',
    contextMessages: [
      { from: 'them', text: 'Are we still on for the design sync later today?', time: '10:41 AM' },
      { from: 'me', text: 'yes! just wrapping up the mobile prototype', time: '10:42 AM' }
    ],
    demoSpeech: 'hey um yeah let us meet at blue bottle at 2 wait no 3 30 pm works way better see you soon'
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'work',
    color: '#4A154B',
    iconKey: 'slack',
    headerTitle: '#eng-mobile-pwa',
    headerSub: '24 members • VoxFlow Team',
    isSearchField: false,
    placeholder: 'Message #eng-mobile-pwa',
    contextMessages: [
      { from: 'them', text: 'Devon: Anyone verified the Vercel headers for sw.js yet?', time: '09:15 AM' }
    ],
    demoSpeech: 'uh quick update on vox flow i pushed the floating bubble physics to vercel and uh my email is ready if clients need access'
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'email',
    color: '#C5221F',
    iconKey: 'gmail',
    headerTitle: 'Compose',
    headerSub: 'To: product@studio.design',
    isSearchField: false,
    placeholder: 'Compose email...',
    contextMessages: [],
    demoSpeech: 'hi team um following up on the vox flow android release first we nailed the 60 character snippet guard second the offline cache is live calendly link'
  },
  {
    id: 'search',
    name: 'Play / Search',
    category: 'other',
    color: '#034F46',
    iconKey: 'search',
    headerTitle: 'Android Search Field',
    headerSub: 'Tests "Shrink bubble in search fields"',
    isSearchField: true,
    placeholder: 'Search apps, messages, or commands...',
    contextMessages: [],
    demoSpeech: 'vox flow android accessibility settings'
  },
  {
    id: 'keep',
    name: 'Google Keep',
    category: 'other',
    color: '#C98218',
    iconKey: 'keep',
    headerTitle: 'Quick Scratchpad',
    headerSub: 'Notes • Synced',
    isSearchField: false,
    placeholder: 'Take a voice note...',
    contextMessages: [],
    demoSpeech: 'ideas for tonight uh first test kubernetes pod scaling wait no check termux storage second ship the pwa icons'
  }
];

// 100+ Dictation Languages & Regional Dialects (Matching Wispr Flow Android spec)
export const LANGUAGES_CATALOG = [
  { code: 'en-US', name: 'English (United States)', native: 'English' },
  { code: 'en-GB', name: 'English (United Kingdom)', native: 'English' },
  { code: 'en-IN', name: 'English (India)', native: 'English' },
  { code: 'en-AU', name: 'English (Australia)', native: 'English' },
  { code: 'en-CA', name: 'English (Canada)', native: 'English' },
  { code: 'hi-Latn', name: 'Hinglish (Hindi + English)', native: 'Hinglish' },
  { code: 'hi-IN', name: 'Hindi', native: 'हिन्दी' },
  { code: 'es-ES', name: 'Spanish (Spain)', native: 'Español' },
  { code: 'es-MX', name: 'Spanish (Mexico)', native: 'Español' },
  { code: 'es-AR', name: 'Spanish (Argentina)', native: 'Español' },
  { code: 'es-CO', name: 'Spanish (Colombia)', native: 'Español' },
  { code: 'fr-FR', name: 'French (France)', native: 'Français' },
  { code: 'fr-CA', name: 'French (Canada)', native: 'Français' },
  { code: 'de-DE', name: 'German (Germany)', native: 'Deutsch' },
  { code: 'de-CH', name: 'German (Switzerland)', native: 'Deutsch' },
  { code: 'de-AT', name: 'German (Austria)', native: 'Deutsch' },
  { code: 'pt-BR', name: 'Portuguese (Brazil)', native: 'Português' },
  { code: 'pt-PT', name: 'Portuguese (Portugal)', native: 'Português' },
  { code: 'it-IT', name: 'Italian', native: 'Italiano' },
  { code: 'ja-JP', name: 'Japanese', native: '日本語' },
  { code: 'ko-KR', name: 'Korean', native: '한국어' },
  { code: 'zh-CN', name: 'Mandarin Chinese (Simplified)', native: '简体中文' },
  { code: 'zh-TW', name: 'Mandarin Chinese (Traditional)', native: '繁體中文' },
  { code: 'zh-HK', name: 'Cantonese (Hong Kong)', native: '粵語' },
  { code: 'ar-SA', name: 'Arabic (Saudi Arabia)', native: 'العربية' },
  { code: 'ar-AE', name: 'Arabic (UAE)', native: 'العربية' },
  { code: 'ar-EG', name: 'Arabic (Egypt)', native: 'العربية' },
  { code: 'nl-NL', name: 'Dutch (Netherlands)', native: 'Nederlands' },
  { code: 'nl-BE', name: 'Dutch (Belgium)', native: 'Nederlands' },
  { code: 'pl-PL', name: 'Polish', native: 'Polski' },
  { code: 'ru-RU', name: 'Russian', native: 'Русский' },
  { code: 'tr-TR', name: 'Turkish', native: 'Türkçe' },
  { code: 'vi-VN', name: 'Vietnamese', native: 'Tiếng Việt' },
  { code: 'th-TH', name: 'Thai', native: 'ไทย' },
  { code: 'id-ID', name: 'Indonesian', native: 'Bahasa Indonesia' },
  { code: 'ms-MY', name: 'Malay', native: 'Bahasa Melayu' },
  { code: 'fil-PH', name: 'Filipino / Tagalog', native: 'Tagalog' },
  { code: 'bn-IN', name: 'Bengali (India)', native: 'বাংলা' },
  { code: 'bn-BD', name: 'Bengali (Bangladesh)', native: 'বাংলা' },
  { code: 'ta-IN', name: 'Tamil', native: 'தமிழ்' },
  { code: 'te-IN', name: 'Telugu', native: 'తెలుగు' },
  { code: 'mr-IN', name: 'Marathi', native: 'मराठी' },
  { code: 'gu-IN', name: 'Gujarati', native: 'ગુજરાતી' },
  { code: 'kn-IN', name: 'Kannada', native: 'ಕನ್ನಡ' },
  { code: 'ml-IN', name: 'Malayalam', native: 'മലയാളം' },
  { code: 'pa-IN', name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  { code: 'ur-PK', name: 'Urdu', native: 'اردو' },
  { code: 'sv-SE', name: 'Swedish', native: 'Svenska' },
  { code: 'no-NO', name: 'Norwegian', native: 'Norsk' },
  { code: 'da-DK', name: 'Danish', native: 'Dansk' },
  { code: 'fi-FI', name: 'Finnish', native: 'Suomi' },
  { code: 'is-IS', name: 'Icelandic', native: 'Íslenska' },
  { code: 'el-GR', name: 'Greek', native: 'Ελληνικά' },
  { code: 'he-IL', name: 'Hebrew', native: 'עברית' },
  { code: 'uk-UA', name: 'Ukrainian', native: 'Українська' },
  { code: 'cs-CZ', name: 'Czech', native: 'Čeština' },
  { code: 'sk-SK', name: 'Slovak', native: 'Slovenčina' },
  { code: 'ro-RO', name: 'Romanian', native: 'Română' },
  { code: 'hu-HU', name: 'Hungarian', native: 'Magyar' },
  { code: 'bg-BG', name: 'Bulgarian', native: 'Български' },
  { code: 'hr-HR', name: 'Croatian', native: 'Hrvatski' },
  { code: 'sr-RS', name: 'Serbian', native: 'Српски' },
  { code: 'sl-SI', name: 'Slovenian', native: 'Slovenščina' },
  { code: 'lt-LT', name: 'Lithuanian', native: 'Lietuvių' },
  { code: 'lv-LV', name: 'Latvian', native: 'Latviešu' },
  { code: 'et-EE', name: 'Estonian', native: 'Eesti' },
  { code: 'ca-ES', name: 'Catalan', native: 'Català' },
  { code: 'gl-ES', name: 'Galician', native: 'Galego' },
  { code: 'eu-ES', name: 'Basque', native: 'Euskara' },
  { code: 'ga-IE', name: 'Irish', native: 'Gaeilge' },
  { code: 'cy-GB', name: 'Welsh', native: 'Cymraeg' },
  { code: 'af-ZA', name: 'Afrikaans', native: 'Afrikaans' },
  { code: 'sw-KE', name: 'Swahili (Kenya)', native: 'Kiswahili' },
  { code: 'sw-TZ', name: 'Swahili (Tanzania)', native: 'Kiswahili' },
  { code: 'am-ET', name: 'Amharic', native: 'አማርኛ' },
  { code: 'zu-ZA', name: 'Zulu', native: 'isiZulu' },
  { code: 'yo-NG', name: 'Yoruba', native: 'Yorùbá' },
  { code: 'ha-NG', name: 'Hausa', native: 'Hausa' },
  { code: 'fa-IR', name: 'Persian (Farsi)', native: 'فارسی' },
  { code: 'ps-AF', name: 'Pashto', native: 'پښتو' },
  { code: 'ne-NP', name: 'Nepali', native: 'नेपाली' },
  { code: 'si-LK', name: 'Sinhala', native: 'සිංහල' },
  { code: 'my-MM', name: 'Burmese', native: 'မြန်မာ' },
  { code: 'km-KH', name: 'Khmer', native: 'ខ្មែរ' },
  { code: 'lo-LA', name: 'Lao', native: 'ລາວ' },
  { code: 'ka-GE', name: 'Georgian', native: 'ქართული' },
  { code: 'hy-AM', name: 'Armenian', native: 'Հայերեն' },
  { code: 'az-AZ', name: 'Azerbaijani', native: 'Azərbaycan' },
  { code: 'kk-KZ', name: 'Kazakh', native: 'Қазақ' },
  { code: 'uz-UZ', name: 'Uzbek', native: 'Oʻzbek' },
  { code: 'mn-MN', name: 'Mongolian', native: 'Монгол' },
  { code: 'sq-AL', name: 'Albanian', native: 'Shqip' },
  { code: 'mk-MK', name: 'Macedonian', native: 'Македонски' },
  { code: 'bs-BA', name: 'Bosnian', native: 'Bosanski' },
  { code: 'mt-MT', name: 'Maltese', native: 'Malti' },
  { code: 'be-BY', name: 'Belarusian', native: 'Беларуская' },
  { code: 'jv-ID', name: 'Javanese', native: 'Basa Jawa' },
  { code: 'su-ID', name: 'Sundanese', native: 'Basa Sunda' },
  { code: 'en-NZ', name: 'English (New Zealand)', native: 'English' },
  { code: 'en-IE', name: 'English (Ireland)', native: 'English' },
  { code: 'en-SG', name: 'English (Singapore)', native: 'English' },
  { code: 'en-ZA', name: 'English (South Africa)', native: 'English' },
  { code: 'es-CL', name: 'Spanish (Chile)', native: 'Español' },
  { code: 'es-PE', name: 'Spanish (Peru)', native: 'Español' }
];

export const PRACTICE_PROMPTS = [
  '“Hey um like let us meet on Friday I mean Saturday at 8:00 actually make that 9:30 am!”',
  '“Uh matlab quick note to self: first add Kubernetes to my dictionary, second test my email.”',
  '“Yeah I am uh like running ten minutes late so grab a table outside!”'
];

export function createDefaultState() {
  const now = Date.now();
  const hour = 3600 * 1000;
  const day = 24 * hour;

  return {
    version: 2,
    activeTab: 'home',
    activeContextPill: 'flow_clean',
    theme: 'light', // 'light' | 'dark' | 'system'
    onboardingDone: false,
    onboardingStep: 0,
    user: {
      name: 'Naimish',
      email: 'naimish@voxflow.app',
      authProvider: 'Google',
      plan: 'pro', // 'pro' | 'free'
      weeklyWordsUsed: 1420,
      weeklyWordLimit: 2000,
      streakDays: 12,
      avgWpm: 158,
      totalWords: 18420,
      lastSyncedAt: now - 120 * 1000
    },
    languages: ['en-US', 'en-IN', 'hi-Latn'],
    permissions: {
      microphone: false,
      overlay: true,
      accessibility: true,
      batteryUnrestricted: true
    },
    bubble: {
      enabled: true,
      size: 0.85, // 0.7 | 0.85 | 1.0 | 1.15
      shrinkIdle: true,
      shrinkDot: false,
      shrinkSearch: true,
      interactionMode: 'both', // 'tap' | 'hold' | 'both'
      whisperMode: false,
      autoCopy: true,
      haptics: true,
      needsRepair: false,
      xEdge: 'right',
      yRatio: 0.72
    },
    tts: {
      useElevenLabs: false,
      elevenLabsApiKey: '',
      voiceId: '21m00Tcm4TlvDq8ikWAM'
    },
    privacy: {
      zeroDataRetention: false
    },
    ai: {
      useGemini: false,
      geminiApiKey: '',
      geminiModel: 'gemini-2.5-flash'
    },
    styles: {
      personal: 'very_casual',
      work: 'casual',
      email: 'formal',
      other: 'casual',
      removeFillers: true,
      autoCorrectRephrase: true,
      smartFormatting: true
    },
    dictionary: [
      { id: 'd1', term: 'VoxFlow', phonetic: 'vox flow', source: 'manual', uses: 42 },
      { id: 'd2', term: 'Naimish', phonetic: 'nay mish', source: 'manual', uses: 28 },
      { id: 'd3', term: 'Vercel', phonetic: 'ver sell', source: 'auto', uses: 19 },
      { id: 'd4', term: 'Kubernetes', phonetic: 'kube netes', source: 'manual', uses: 14 },
      { id: 'd5', term: 'Shizuku', phonetic: 'shi zu ku', source: 'auto', uses: 11 },
      { id: 'd6', term: 'Termux', phonetic: 'ter mux', source: 'manual', uses: 9 },
      { id: 'd7', term: 'Hinglish', phonetic: 'hing lish', source: 'auto', uses: 7 }
    ],
    snippets: [
      {
        id: 's1',
        trigger: 'my email',
        expansion: 'naimish.dev7@gmail.com',
        uses: 31
      },
      {
        id: 's2',
        trigger: 'my github',
        expansion: 'github.com/naimish-dev7',
        uses: 24
      },
      {
        id: 's3',
        trigger: 'calendly link',
        expansion: 'Pick a time that works best on my calendar: https://cal.com/naimish/25min',
        uses: 18
      },
      {
        id: 's4',
        trigger: 'standup update',
        expansion: 'Yesterday: Finalized floating pill dock & live diff.\nToday: Shipping VoxFlow PWA to Vercel.\nBlockers: None.',
        uses: 12
      }
    ],
    transcripts: [
      {
        id: 't1',
        appId: 'whatsapp',
        appName: 'WhatsApp',
        appColor: '#198754',
        category: 'personal',
        tone: 'very_casual',
        raw: 'hey um yeah let us grab coffee around 3 wait no 4 15 pm works way better for me',
        polished: 'hey yeah let us grab coffee around 4:15 pm works way better for me',
        wordCount: 15,
        wpm: 164,
        createdAt: now - 0.8 * hour
      },
      {
        id: 't2',
        appId: 'slack',
        appName: 'Slack',
        appColor: '#4A154B',
        category: 'work',
        tone: 'casual',
        raw: 'uh quick update on vox flow the service worker offline fallback and vercel headers are live now',
        polished: 'Quick update on VoxFlow: the service worker offline fallback and Vercel headers are live now.',
        wordCount: 16,
        wpm: 152,
        createdAt: now - 3.2 * hour
      },
      {
        id: 't3',
        appId: 'gmail',
        appName: 'Gmail',
        appColor: '#C5221F',
        category: 'email',
        tone: 'formal',
        raw: 'hi maya um thanks for reviewing the prototype first i tightened the bubble scaling stops second i added the dictionary auto learn tag',
        polished: 'Hi Maya, thanks for reviewing the prototype.\n1. I tightened the bubble scaling stops.\n2. I added the dictionary auto-learn tag.',
        wordCount: 22,
        wpm: 148,
        createdAt: now - 1 * day - 2 * hour
      },
      {
        id: 't4',
        appId: 'keep',
        appName: 'Google Keep',
        appColor: '#C98218',
        category: 'other',
        tone: 'casual',
        raw: 'remind naimish to test shizuku permission flow on vivo y35 before friday release',
        polished: 'Remind Naimish to test Shizuku permission flow on Vivo Y35 before Friday release.',
        wordCount: 13,
        wpm: 161,
        createdAt: now - 2 * day - 4 * hour
      }
    ],
    notes: [
      {
        id: 'n1',
        title: 'VoxFlow Android PWA Launch Checklist',
        type: 'meeting',
        createdAt: now - 4 * hour,
        durationSec: 184,
        summary: 'Aligned on editorial ivory styling, 4-stop Flow Bubble scale physics, 60-character snippet guardrails, and zero-build Vercel headers.',
        transcript: 'Team synced on shipping VoxFlow as an installable mobile-first PWA. We confirmed the 5-second idle shrink timing, search field auto-shrink trigger, and full Personal Dictionary sync.',
        actionItems: [
          { id: 'a1', text: 'Verify 0.7× to 1.15× Flow Bubble snap slider', done: true },
          { id: 'a2', text: 'Test offline fallback page with Service Worker', done: false },
          { id: 'a3', text: 'Share Vercel preview URL with design team', done: false }
        ]
      },
      {
        id: 'n2',
        title: 'Late Night Product Thought — Voice in Motion',
        type: 'memo',
        createdAt: now - 1 * day - 5 * hour,
        durationSec: 62,
        summary: 'Keep dictation invisible and ergonomic so users never feel like they are talking to a clunky chatbot.',
        transcript: 'Great voice tools disappear when you are not speaking. Shrink idle bubble to a gentle dot after five seconds, snap cleanly to screen edges, and preserve natural cadence.',
        actionItems: [
          { id: 'a4', text: 'Add Whisper Mode sensitivity badge', done: true }
        ]
      }
    ]
  };
}
