const ARABIC_DIACRITICS_REGEX = /[\u064B-\u065F\u0670]/g
const ARABIC_INDIC_DIGITS_MAP = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
}

export const normalizeModerationText = (text = '') => {
  if (!text || typeof text !== 'string') return ''

  const mappedDigits = text.replace(
    /[٠-٩]/g,
    (d) => ARABIC_INDIC_DIGITS_MAP[d] || d,
  )

  return mappedDigits
    .replace(ARABIC_DIACRITICS_REGEX, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/(.)\1{2,}/g, '$1$1')
    .trim()
}

const FORBIDDEN_PATTERNS = [
  /\b(whats\s*app|whatsapp|wts|w\.a|wa\.me)\b/i,
  /(واتس|واتساب|وتس|وتساب|واستاب)/i,

  /\b(telegram|tg|t\.me)\b/i,
  /(تليجرام|تلجرام|تيليجرام|تيلجرام)/i,

  /\b(instagram|insta|ig)\b/i,
  /(انستا|انستجرام|انستغرام|انستقرام)/i,

  /\b(snap\s*chat|snapchat|snap\.com|snap)\b/i,
  /(السناب\s*شات|السنابشات|سناب\s*شات|سنابشات|السناب|سنابات|سنابي|سنابك|سناب)/i,

  /\b(facebook|fb|messenger|fb\.com)\b/i,
  /(فيس|فيسبوك|فيس\s*بوك|ماسنجر|مسنجر)/i,

  /\b(tiktok|tik\s*tok|discord|twitter|x\.com|linkedin|youtube|youtu\.be)\b/i,
  /(تيك\s*توك|تيكتوك|ديسكورد|تويتر|لينكد\s*ان|لينكدان|يوتيوب)/i,

  /\b(zoom(\s*link)?|meet\.google|google\s*meet|teams|microsoft\s*teams|skype|viber|signal|wechat|line)\b/i,
  /(زووم|جوجل\s*ميت|تيمز|سكايب|فايبر|سيجنال|وي\s*شات|لاين)/i,

  /\b(sms|sns)\b/i,
  /(اس\s*ام\s*اس|اس\s*إم\s*إس|رساله\s*نصيه|رسائل\s*نصيه|اس\s*ان\s*اس|اس\s*إن\s*إس|شبكات\s*التواصل|مواقع\s*التواصل|تواصل\s*خارجي)/i,

  /(https?:\/\/|www\.)\S+/i,
  /(?:\+?\d[\d\s\-().]{7,15}\d)/,
  /\b\d{8,16}\b/,
]

export const detectExternalContact = (text = '') => {
  if (!text || typeof text !== 'string') {
    return { flagged: false, matchedRules: [] }
  }

  const candidates = [text, normalizeModerationText(text)]
  const matchedRulesSet = new Set()

  for (const candidate of candidates) {
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (pattern.test(candidate)) {
        matchedRulesSet.add(pattern.source)
      }
    }
  }

  const matchedRules = [...matchedRulesSet]

  return {
    flagged: matchedRules.length > 0,
    matchedRules,
  }
}
