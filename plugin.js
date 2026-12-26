'use strict'

const https = require('https')
const http  = require('http')

const PLUGIN_UID = 'com.qua121.comment-translator'
const DEEPL_FREE_API_HOST   = 'api-free.deepl.com'
const DEEPL_PRO_API_HOST    = 'api.deepl.com'
const DEEPL_API_PATH        = '/v2/translate'
const GOOGLE_TRANSLATE_HOST = 'translation.googleapis.com'
const GOOGLE_TRANSLATE_PATH = '/language/translate/v2'
const OLLAMA_HOST = 'localhost'
const OLLAMA_PORT = 11434
const OLLAMA_PATH = '/api/chat'
const OLLAMA_TAGS_PATH = '/api/tags'
const OLLAMA_GENERATE_PATH = '/api/generate'
const DEFAULT_OLLAMA_MODEL = 'translategemma:4b'
const MAX_TRANSLATIONS = 50
const MAX_ERRORS = 20
const MAX_DEBUG = 100
const QUEUE_CONCURRENCY = 2
const REQUEST_TIMEOUT_MS = 30000
const OLLAMA_TIMEOUT_MS       = 300000   // 通常翻訳: 5分
const OLLAMA_FIRST_TIMEOUT_MS = 3600000  // 初回モデルロード: 1時間
const OLLAMA_TEST_TIMEOUT_MS  = 5000     // 接続テスト: 5秒

const GOOGLE_LANG_MAP = {
  'JA':    'ja',
  'EN-US': 'en',
  'EN-GB': 'en',
  'ZH':    'zh',
  'KO':    'ko',
  'FR':    'fr',
  'DE':    'de',
  'ES':    'es',
}

const LANG_NAME_FOR_PROMPT = {
  'JA':    'Japanese',
  'EN-US': 'English',
  'EN-GB': 'English',
  'ZH':    'Chinese',
  'KO':    'Korean',
  'FR':    'French',
  'DE':    'German',
  'ES':    'Spanish',
}

const SOURCE_LANG_FOR_PROMPT = {
  'JA':    { name: 'Japanese', code: 'JA' },
  'KO':    { name: 'Korean',   code: 'KO' },
  'ZH':    { name: 'Chinese',  code: 'ZH' },
  'OTHER': { name: 'English',  code: 'EN' }, // OTHERは英語として扱う（最頻ケース）
}

/** 言語判定に使う文字の範囲。detectLangはこの並び順で判定する */
const LANG_PATTERNS = {
  JA: /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9D]/g, // 半角カナを含む。顔文字に多い半角の濁点と半濁点は除く
  KO: /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g,
  ZH: /[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}]/gu,
}

/** 言語判定に必要な最低スクリプト文字数。1文字の混入による誤判定を防ぐ */
const SCRIPT_MIN_COUNT = 2
/** 全文字中の該当スクリプト占有率の閾値。英語主体コメントの誤判定を抑制 */
const SCRIPT_RATIO_THRESHOLD = 0.25

/** 日本の新字体や国字など、中国語では使わない漢字(と「々」)。漢字だけの日本語を見分ける */
const JA_ONLY_KANJI = /[々両乗亀仏仮価働円処剣効勧勲匂単厳収咲営団囲図圏圧塩壊壱売変奨姉娯嬢実対専峠巣巻帯帰広廃弾従徳応恵悩悪懐戦戻抜択拝拠拡挙挿捜掲揺摂撃斉斎暁暦枠栄桜検楽様権歓歩歯歳毎気沢浄涙渇済渉渋満滝瀬焼犠猟獣産畑畳痩発県砕稲穏窓竜粋粛経絵継続総緑縁縄縦繊聡聴脳臓艶蔵薬蛍覚覧観訳読謡譲賛転軽辺込遅郷酔醤釈鉄銭録関闘陥険隠雑霊頬頼顔駅駆騒験髪鶏麺黒黙]/

/**
 * 字の形では中国語と区別できない、配信コメントでよく使う日本語。
 * コメント全体がこの語だけ(末尾の「w」は可)でできているときに日本語とみなす
 */
const JA_KANJI_WORDS = /^(?:最高|最強|神回|神曲|神業|神展開|大草原|草|笑|神|乙|了解|感謝|感動|天才|完璧|優勝|勝利|初見|大丈夫|無理|余裕|同意|同感|納得|正解|正論|爆笑|爆死|流石|素敵|上手|下手|美味|本当|今日|拍手|復活|待機|乾杯|降臨|優秀|名曲|名言|朗報|悲報|確定)+[wｗ]*$/i

/** 漢字と隣り合うかな1文字(「神回だ」「お疲」)。顔文字のかな(「(￣▽￣)ノ」)は隣り合わない */
const KANA_NEXT_TO_KANJI = /\p{Script=Han}[ぁ-ゖァ-ヺー]|[ぁ-ゖァ-ヺー]\p{Script=Han}/u
/** 「你の名字」のように、かなが混ざっていても中国語とわかる漢字 */
const ZH_ONLY_HANZI = /[你您她们們这這吗嗎吧呢啊很]/

/** かなが少ない、または漢字だけの日本語かどうか */
function isKanjiHeavyJapanese(text) {
  const letters = text.replace(/[\s\p{P}\p{S}\p{N}]/gu, '')
  if (JA_KANJI_WORDS.test(letters)) return true
  if (text.match(LANG_PATTERNS.KO) || ZH_ONLY_HANZI.test(text)) return false
  if (!JA_ONLY_KANJI.test(text) && !KANA_NEXT_TO_KANJI.test(text)) return false

  const count = (text.match(/[\p{Script=Han}ぁ-ゖァ-ヺー]/gu) || []).length
  return count >= SCRIPT_MIN_COUNT && count / letters.length >= SCRIPT_RATIO_THRESHOLD
}

/** 日本語の笑いの「w」。英単語の一部(wow、www.example.com)や、1文字だけの半角 w(w/ など)は含めない */
const JA_LAUGH = /ｗ+|(?<![a-z0-9])w{2,}(?![a-z0-9.])|(?<=[\u3040-\u30FF\u3400-\u9FFF])w+(?![a-z0-9])/gi

/** URL、メンション、ハッシュタグを除く。英字が多く、本文の言語とは関係がない。URLの直後に続く日本語は残す */
function stripLinks(text) {
  return text
    .replace(/https?:\/\/[\x21-\x7E]+/g, '')
    .replace(/@\S+/g, '')
    .replace(/#\S+/g, '')
}

function detectLang(comment) {
  const body = stripLinks(comment)
  const text = body.replace(JA_LAUGH, '')
  const laughs = text !== body
  if (isKanjiHeavyJapanese(text)) return 'JA'
  // 漢字だけの語に笑いが付いていれば、中国語ではなく日本語とみなす
  if (laughs && /\p{Script=Han}/u.test(text) && !/[a-z]/i.test(text) &&
    !ZH_ONLY_HANZI.test(text) && !text.match(LANG_PATTERNS.KO)) return 'JA'

  const letters = text.replace(/[\s\p{P}\p{S}\p{N}]/gu, '').length
  // shouldSkipを通過しても絵文字のみ等でlettersが0になるケースへの防御
  if (letters === 0) return 'OTHER'

  for (const [lang, pattern] of Object.entries(LANG_PATTERNS)) {
    const count = (text.match(pattern) || []).length
    if (count >= SCRIPT_MIN_COUNT && count / letters >= SCRIPT_RATIO_THRESHOLD) return lang
  }

  return 'OTHER'
}

/** わんコメがコメント本文に入れるHTMLタグ。絵文字は <img> で届く */
const COMMENT_TAG = /<\/?(?:img|br|a|span)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi
const HTML_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&', '#39': "'", '#039': "'", '#x27': "'" }

/**
 * コメント本文(HTML)を、視聴者が書いた文字だけに戻す。
 * タグの英字が残ると、日本語を英語と誤判定し、タグごと翻訳に送ってしまう。
 * 視聴者が入力した「<」は &lt; で届くため、先にタグを消してから文字参照を戻す
 */
function toPlainText(html) {
  const withoutTags = html.replace(COMMENT_TAG, ' ')
  const text = withoutTags === html ? html : withoutTags.replace(/\s+/g, ' ').trim()
  return text.replace(/&(lt|gt|quot|apos|nbsp|amp|#0?39|#x27);/gi, (_, name) => HTML_ENTITIES[name.toLowerCase()])
}

function shouldSkip(text) {
  const stripped = stripLinks(text)
    .replace(/[\u{1F000}-\u{1FFFF}]/gu, '')
    .replace(/[\u2600-\u27BF]/g, '')
    .replace(JA_LAUGH, '')
    .trim()
  if (stripped.length <= 1) return true
  if (/^[0-9\s\p{P}\p{S}]+$/u.test(stripped)) return true
  return false
}

class AsyncQueue {
  constructor(concurrency) {
    this.concurrency = concurrency
    this.running = 0
    this.queue = []
  }

  add(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject })
      this._run()
    })
  }

  clear() {
    const pending = this.queue.splice(0)
    for (const { reject } of pending) {
      reject({ code: 'CANCELLED', message: 'Queue cleared' })
    }
  }

  _run() {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const { task, resolve, reject } = this.queue.shift()
      this.running++
      // task がその場で例外を投げても、実行中の件数が必ず戻るようにする
      Promise.resolve()
        .then(task)
        .then(resolve)
        .catch(reject)
        .finally(() => {
          this.running--
          this._run()
        })
    }
  }
}

const CACHE_MAX_SIZE = 100

class LRUCache {
  constructor(maxSize) {
    this.maxSize = maxSize
    this.cache = new Map()
  }

  get(key) {
    if (!this.cache.has(key)) return undefined
    const value = this.cache.get(key)
    this.cache.delete(key)
    this.cache.set(key, value)
    return value
  }

  set(key, value) {
    if (this.cache.has(key)) this.cache.delete(key)
    this.cache.set(key, value)
    if (this.cache.size > this.maxSize) {
      const oldest = this.cache.keys().next().value
      this.cache.delete(oldest)
    }
  }

  clear() {
    this.cache.clear()
  }
}

/**
 * 応答の本文を最後まで受け取ってから onEnd(data) を呼ぶ。
 * 文字の途中で分かれて届くことがあるため、全部つないでから文字列にする。
 * 応答の途中で接続が切れても req の error は起きないので、ここで onError を呼ぶ
 */
function readBody(res, onEnd, onError) {
  const chunks = []
  res.on('data', (chunk) => { chunks.push(Buffer.from(chunk)) })
  res.on('end', () => onEnd(Buffer.concat(chunks).toString('utf8')))
  res.on('error', onError)
}

/**
 * POSTを送り、応答の本文を最後まで受け取ってから onEnd(statusCode, data) を呼ぶ。
 * 通信エラーとタイムアウトはここで reject する。
 */
function postRequest(transport, options, body, { timeoutMs, networkErrorCode, reject, onEnd }) {
  const onError = (e) => reject({ code: networkErrorCode, message: e.message })
  const req = transport.request(options, (res) => {
    readBody(res, (data) => onEnd(res.statusCode, data), onError)
  })

  req.on('error', onError)

  req.setTimeout(timeoutMs, () => {
    req.destroy()
    reject({ code: 'TIMEOUT', message: 'Request timed out' })
  })

  req.write(body)
  req.end()
}

function isDeepLFreeKey(apiKey) {
  return apiKey.endsWith(':fx')
}

function callGoogleTranslateAPI(text, apiKey, targetLang = 'JA') {
  return new Promise((resolve, reject) => {
    const target = GOOGLE_LANG_MAP[targetLang] || targetLang.toLowerCase().split('-')[0]
    const body = JSON.stringify({ q: text, target, format: 'text' })

    const options = {
      hostname: GOOGLE_TRANSLATE_HOST,
      path: `${GOOGLE_TRANSLATE_PATH}?key=${encodeURIComponent(apiKey)}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }

    postRequest(https, options, body, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      networkErrorCode: 'GOOGLE_NETWORK_ERROR',
      reject,
      onEnd: (statusCode, data) => {
        if (statusCode === 200) {
          try {
            const json = JSON.parse(data)
            resolve(json.data.translations[0].translatedText)
          } catch (e) {
            reject({ code: 'PARSE_ERROR', message: e.message })
          }
        } else {
          // 無効なキーでも 403 ではなく 400 が返るため、応答の理由で見分ける
          const code = data.includes('API_KEY_INVALID') ? 'GOOGLE_INVALID_KEY' : `GOOGLE_${statusCode}`
          reject({ code, message: data })
        }
      },
    })
  })
}

function callDeepLAPI(text, apiKey, targetLang = 'JA') {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams({ text, target_lang: targetLang }).toString()
    const hostname = isDeepLFreeKey(apiKey) ? DEEPL_FREE_API_HOST : DEEPL_PRO_API_HOST

    const options = {
      hostname,
      path: DEEPL_API_PATH,
      method: 'POST',
      headers: {
        'Authorization': `DeepL-Auth-Key ${apiKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
    }

    postRequest(https, options, body, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      networkErrorCode: 'NETWORK_ERROR',
      reject,
      onEnd: (statusCode, data) => {
        if (statusCode === 200) {
          try {
            const json = JSON.parse(data)
            resolve(json.translations[0].text)
          } catch (e) {
            reject({ code: 'PARSE_ERROR', message: e.message })
          }
        } else {
          reject({ code: statusCode, message: data })
        }
      },
    })
  })
}

/**
 * 訳文の後ろに続く、次の発言のロール名。普通の英単語でもあるため、
 * 行頭にあるか、日本語などの直後で改行を伴うときだけロール名とみなす
 */
const LEAKED_ROLE = /(?:\n\s*(?:(?:user|assistant|system)\b|(?:User|Assistant|System)\s*[:：])|(?<=[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF][^A-Za-z\n]*)(?:user|assistant|system)\s*\n)[\s\S]*$/

/**
 * 訳文の後ろに続く、モデルの独り言。英語の訳文にも現れる言い回しのため、
 * 行頭にあるか、日本語などの訳文の後ろにあるときだけ独り言とみなす
 */
const LEAKED_THOUGHT = /(?:\n\s*|(?<=[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF][^A-Za-z\n]*))(?:Wait,|Okay,|Let me\b|Actually,|I'll\b|I think\b|Looking at\b|So I\b)[\s\S]*$/i

/**
 * 訳文の前に付くラベル(「翻訳:」「Here is the translation:」など)。
 * 「Here is the schedule, ... 10:30」のような訳文を消さないよう、決まった形だけを対象にする
 */
const OUTPUT_LABEL = /^(?:(?:[a-z]+ )?translation(?: (?:in|into|to) [a-z]+)?(?: \([^)\n]*\))?|(?:日本語)?(?:翻訳|訳)(?:結果|文)?|output|result|here(?: is|['’]s) [^:：\n]{0,40}translation[^:：\n]{0,60})\s*[:：]\s*/i

const QUOTE_PAIRS = [['"', '"'], ["'", "'"], ['`', '`'], ['“', '”'], ['「', '」'], ['『', '』']]

/** 全体を囲む引用符だけを外す。「おはよう」と言ってた、のような文の一部は残す */
function unwrapQuotes(text) {
  for (const [open, close] of QUOTE_PAIRS) {
    if (text.length < 2 || !text.startsWith(open) || !text.endsWith(close)) continue
    const inner = text.slice(1, -1)
    if (!inner.includes(open) && !inner.includes(close)) return unwrapQuotes(inner.trim())
  }
  return text
}

function cleanLLMOutput(text) {
  // 思考過程を中身ごと除去する。タグだけを消す後段の処理より先に行うこと。
  // 開始タグなし（</think> のみ）や、閉じずに途切れた応答にも対応する
  const answer = text
    .replace(/^[\s\S]*<\/think>/i, '')
    .replace(/<think>[\s\S]*$/i, '')

  const cleaned = answer
    // LLM制御トークン除去（Qwen, Gemma, Llama等）
    .replace(/<\|[^|]*\|>/g, '\n')
    .replace(/<\/?(?:think|im_start|im_end|endoftext|pad|s|\/s)\b[^>]*>/gi, '')
    // チャットロールラベル以降を切り捨て（user/assistant/systemの再出現）
    .replace(LEAKED_ROLE, '')
    // 注釈・補足説明を除去（「（注：...）」「(Note: ...)」「※...」等）
    .replace(/\s*[（(]\s*(?:注|注釈|補足|Note)\s*[:：][\s\S]*$/i, '')
    // 「Wait,」「Okay,」「Let me」等の思考フレーズ以降を切り捨て
    .replace(LEAKED_THOUGHT, '')
    // ラベルプレフィックス除去
    .replace(OUTPUT_LABEL, '')
    .trim()
  // 後処理で空になった場合は元テキストを返す（ラベルだけ返す異常応答への対処）
  return unwrapQuotes(cleaned) || answer.trim()
}

/**
 * 韓国の配信でよく使う略語や俗語と、その標準的な言い方。小さなモデルは意味を知らないことが多い。
 * 別の意味でも使う語(「업」「나락」など)は入れない。長い語を先に置く
 */
const KO_CHAT_SLANG = [
  ['노방종', '방송 종료 없이 계속 방송'],
  ['방종', '방송 종료'],
  ['뱅온', '방송 시작'],
  ['팬갑', '팬클럽 가입'],
  ['별풍선', '스타벌룬'],
  ['별풍', '스타벌룬'],
  ['비제이', '스트리머'],
  ['먹방', '먹는 방송'],
  ['즐찾', '즐겨찾기'],
  ['눈팅', '채팅 없이 시청'],
  ['뉴비', '초보자'],
  ['억까', '억지 비난'],
  ['꿀잼', '정말 재미있다'],
  ['강퇴', '강제 퇴장'],
  ['팩폭', '뼈아픈 사실 지적'],
  ['먹튀', '돈만 받고 도망'],
]
/** 子音だけの略語。「ㅇㅈㄹ」の一部を「ㅇㅈ」と間違えないよう、子音の並び全体が一致するときだけ置き換える */
const KO_CHAT_INITIALS = {
  ㅇㅈ: '인정', ㅇㅈㅇㅈ: '인정 인정', ㅇㅈㄹ: '이 지랄', ㄹㅇ: '진짜', ㅎㅇ: '안녕',
  ㄱㄱ: '가자', ㄱㅅ: '감사', ㅈㅅ: '죄송', ㅊㅋ: '축하', ㅁㅊ: '미친', ㄴㄴ: '아니', ㅇㅋ: '오케이', ㅅㄱ: '수고',
}

function expandKoreanSlang(text) {
  const expanded = text.replace(/[ㄱ-ㅎ]+/g, (run) => (Object.hasOwn(KO_CHAT_INITIALS, run) ? KO_CHAT_INITIALS[run] : run))
  return KO_CHAT_SLANG.reduce((result, [slang, standard]) => result.replaceAll(slang, standard), expanded)
}

/** 韓国の配信の俗語と、日本の配信での言い方。用語集を渡せるモデル(Hy-MT3)に使う。長い語を先に置く */
const KO_JA_GLOSSARY = [
  ['노방종', '配信を終わらせず続けること'],
  ['방종', '配信終了'],
  ['방셀', '配信中の自撮り'],
  ['뱅온', '配信開始'],
  ['팬갑', 'ファンクラブ加入'],
  ['별풍선', 'スターバルーン'],
  ['별풍', 'スターバルーン'],
  ['비제이', '配信者'],
  ['먹방', '食べる配信'],
  ['숲지기', 'モデレーター'],
  ['즐찾', 'お気に入り登録'],
  ['눈팅', '見るだけ'],
  ['뉴비', '初心者'],
  ['억까', '言いがかり'],
  ['쉴드', '擁護'],
  ['꿀잼', 'めっちゃ面白い'],
  ['강퇴', '追放'],
  ['팩폭', '図星'],
  ['먹튀', 'もらい逃げ'],
  ['물소', '貢ぐ男'],
  ['주작', 'やらせ'],
  ['어그로', '煽り'],
]
/** 子音だけの略語。子音の並び全体が一致するときだけ使う */
const KO_JA_INITIALS = {
  ㅇㅈ: 'わかる', ㅇㅈㅇㅈ: 'わかるわかる', ㅇㅈㄹ: '何言ってんだ', ㄹㅇ: 'マジ', ㄷㄷ: 'やば', ㅎㅇ: 'やあ',
  ㄱㄱ: '行こう', ㄱㅅ: 'ありがとう', ㅈㅅ: 'ごめん', ㅊㅋ: 'おめでとう', ㅁㅊ: 'やばい', ㄴㄴ: '違う', ㅇㅋ: 'オーケー', ㅅㄱ: 'お疲れ',
}

/** コメントに出てくる俗語だけを [原語, 訳語] で返す */
function findGlossaryTerms(text) {
  const terms = []
  let rest = text
  for (const [slang, japanese] of KO_JA_GLOSSARY) {
    if (!rest.includes(slang)) continue
    terms.push([slang, japanese])
    rest = rest.replaceAll(slang, ' ') // 「별풍선」の中の「별풍」を重ねて数えない
  }
  for (const run of new Set(text.match(/[ㄱ-ㅎ]+/g))) {
    if (Object.hasOwn(KO_JA_INITIALS, run)) terms.push([run, KO_JA_INITIALS[run]])
  }
  return terms
}

/** Hy-MT3 の公式の指示文。用語集もこの形で渡す。https://huggingface.co/tencent/Hy-MT3-1.8B */
function buildHyMt3Prompt(comment, targetLang, sourceLang) {
  const targetName = LANG_NAME_FOR_PROMPT[targetLang] || targetLang
  const useGlossary = sourceLang === 'KO' && targetLang === 'JA'
  const text = sourceLang === 'KO' && !useGlossary ? expandKoreanSlang(comment) : comment
  const terms = useGlossary ? findGlossaryTerms(comment) : []
  const glossary = terms.length
    ? `Reference the following translations:\n${terms.map(([from, to]) => `${from} translates to ${to}`).join('\n')}\n\n`
    : ''
  return `${glossary}Translate the following text into ${targetName}. ` +
    `Note that you should only output the translated result without any additional explanation:\n\n${text}`
}

// 配布元が推奨する設定。https://huggingface.co/tencent/Hy-MT3-1.8B
const HY_MT3_OPTIONS = { temperature: 0.7, top_p: 0.6, top_k: 20, repeat_penalty: 1.05 }

/** モデルに合わせた送り先と本文を作る */
function buildOllamaRequest(text, model, targetLang, sourceLang) {
  const modelLower = model.toLowerCase()
  if (!modelLower.includes('hy-mt3')) {
    return { path: OLLAMA_PATH, body: { model, stream: false, messages: buildOllamaMessages(text, model, targetLang, sourceLang) } }
  }
  const prompt = buildHyMt3Prompt(text, targetLang, sourceLang)
  // 1.8B は、Hugging Face から入れると会話の型が壊れていて訳せない。型を使わず、公式の形をそのまま送る
  if (modelLower.includes('1.8b')) {
    return {
      path: OLLAMA_GENERATE_PATH,
      body: {
        model,
        stream: false,
        raw: true,
        prompt: `<｜hy_begin▁of▁sentence｜><｜hy_User｜>${prompt}<｜hy_Assistant｜>`,
        options: HY_MT3_OPTIONS,
      },
    }
  }
  return {
    path: OLLAMA_PATH,
    body: { model, stream: false, messages: [{ role: 'user', content: prompt }], options: HY_MT3_OPTIONS },
  }
}

function buildOllamaMessages(comment, model, targetLang, sourceLang) {
  const text = sourceLang === 'KO' ? expandKoreanSlang(comment) : comment
  const targetName = LANG_NAME_FOR_PROMPT[targetLang] || targetLang
  const targetCode = targetLang.split('-')[0] // 'EN-US' → 'EN'
  const modelLower = model.toLowerCase()

  // TranslateGemma は公式の形(1つの発言に指示、空行2つ、本文)で渡す。
  // 指示が足りないと、訳さずに韓国語で返事をしたり、解説を書いたりする。
  // https://ollama.com/library/translategemma
  // 言語を特定できない OTHER には使わない
  if (modelLower.startsWith('translategemma') && sourceLang !== 'OTHER') {
    const src = SOURCE_LANG_FOR_PROMPT[sourceLang]
    return [{
      role: 'user',
      content:
        `You are a professional ${src.name} (${src.code.toLowerCase()}) to ${targetName} (${targetCode.toLowerCase()}) translator. ` +
        `Your goal is to accurately convey the meaning and nuances of the original ${src.name} text ` +
        `while adhering to ${targetName} grammar, vocabulary, and cultural sensitivities.\n` +
        `Produce only the ${targetName} translation, without any additional explanations or commentary. ` +
        `Please translate the following ${src.name} text into ${targetName}:\n\n\n${text}`,
    }]
  }

  const systemPrompt =
    `You are a translator. Translate the user's message to ${targetName}. ` +
    'Output ONLY the translated text. No explanations, no notes, no labels, no quotation marks, no parenthetical comments.'
  return [
    // Qwen3系のthinking（推論）モードを無効化
    { role: 'system', content: modelLower.startsWith('qwen') ? '/no_think\n' + systemPrompt : systemPrompt },
    { role: 'user', content: text },
  ]
}

function callOllamaAPI(text, model, targetLang, sourceLang = 'OTHER', timeoutMs = OLLAMA_TIMEOUT_MS) {
  const request = buildOllamaRequest(text, model, targetLang, sourceLang)
  const body = JSON.stringify(request.body)

  return new Promise((resolve, reject) => {
    const options = {
      hostname: OLLAMA_HOST,
      port: OLLAMA_PORT,
      path: request.path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }

    postRequest(http, options, body, {
      timeoutMs,
      networkErrorCode: 'OLLAMA_CONNECT_ERROR',
      reject,
      onEnd: (statusCode, data) => {
        if (statusCode === 200) {
          try {
            const json = JSON.parse(data)
            const raw = json.message?.content ?? json.response // /api/chat と /api/generate で場所が違う
            if (!raw) return reject({ code: 'OLLAMA_EMPTY', message: 'Empty response from Ollama' })
            const translated = cleanLLMOutput(raw)
            if (!translated) return reject({ code: 'OLLAMA_EMPTY', message: 'No translation in Ollama response' })
            resolve(translated)
          } catch (e) {
            reject({ code: 'PARSE_ERROR', message: e.message })
          }
        } else if (statusCode === 404) {
          reject({ code: 'OLLAMA_MODEL_NOT_FOUND', message: data })
        } else {
          reject({ code: 'OLLAMA_ERROR', message: `HTTP ${statusCode}: ${data}` })
        }
      },
    })
  })
}

/** Ollamaの接続テスト。失敗も結果として返すので、rejectはしない */
function testOllamaConnection() {
  return new Promise((resolve) => {
    const finish = (result) => resolve({ code: 200, response: result })
    const options = {
      hostname: OLLAMA_HOST,
      port: OLLAMA_PORT,
      path: OLLAMA_TAGS_PATH,
      timeout: OLLAMA_TEST_TIMEOUT_MS,
    }

    const onError = (e) => finish({ ok: false, error: `接続失敗: ${e.message}` })
    const req = http.get(options, (res) => {
      readBody(res, (data) => {
        if (res.statusCode !== 200) {
          finish({ ok: false, error: `HTTP ${res.statusCode}` })
          return
        }
        try {
          const json = JSON.parse(data)
          finish({ ok: true, models: json.models || [] })
        } catch (e) {
          finish({ ok: false, error: 'レスポンス解析エラー' })
        }
      }, onError)
    })
    req.on('error', onError)
    req.on('timeout', () => {
      req.destroy()
      finish({ ok: false, error: 'タイムアウト' })
    })
  })
}

const ERROR_CATALOG = {
  API_KEY_EMPTY: {
    cause: 'APIキーが入力されていません',
    solution: '設定ページからDeepL APIキーを入力してください',
    link: 'https://www.deepl.com/account/summary',
  },
  403: {
    cause: 'APIキーが無効、またはキー種別とエンドポイントが一致しません',
    solution: 'Freeキーは末尾が :fx です。ProキーをFree APIで使用していないか確認してください',
    link: 'https://www.deepl.com/account/summary',
  },
  456: {
    cause: 'DeepLの文字数の上限（無料枠など）に達しました',
    solution: 'DeepLのアカウント画面で残りの文字数を確認するか、設定で別の翻訳エンジンに切り替えてください',
    link: 'https://www.deepl.com/pro',
  },
  429: {
    cause: 'リクエストが集中しています',
    solution: 'しばらく待つと自動回復します',
    link: null,
  },
  NETWORK_ERROR: {
    cause: 'DeepLサーバーに接続できません',
    solution: 'インターネット接続を確認してください',
    link: null,
  },
  TIMEOUT: {
    cause: '翻訳リクエストがタイムアウトしました',
    solution: '次のコメントから再開します',
    link: null,
  },
  PARSE_ERROR: {
    cause: 'APIレスポンスの解析に失敗しました',
    solution: 'デバッグログを確認してください',
    link: null,
  },
  OLLAMA_CONNECT_ERROR: {
    cause: 'Ollamaに接続できません',
    solution: 'Ollamaが起動しているか確認してください（ollama serve）',
    link: null,
  },
  OLLAMA_EMPTY: {
    cause: 'Ollamaからの応答が空でした',
    solution: 'モデルが正しく動作しているか確認してください',
    link: null,
  },
  OLLAMA_MODEL_NOT_FOUND: {
    cause: '指定したOllamaモデルが見つかりません',
    solution: '設定のモデル名を確認してください（例: translategemma:4b, qwen3.5:9b）',
    link: null,
  },
  OLLAMA_ERROR: {
    cause: 'Ollamaでエラーが発生しました',
    solution: 'デバッグログを確認してください',
    link: null,
  },
  GOOGLE_INVALID_KEY: {
    cause: 'Google APIキーが無効です',
    solution: '設定ページのGoogle Cloud APIキーが正しいか確認してください',
    link: 'https://console.cloud.google.com/apis/credentials',
  },
  GOOGLE_403: {
    cause: 'Google翻訳APIの利用が拒否されました',
    solution: 'Google Cloud Consoleで、Cloud Translation APIの有効化、課金の設定、APIキーの制限、割り当ての上限を確認してください',
    link: 'https://console.cloud.google.com/apis/library/translate.googleapis.com',
  },
  GOOGLE_400: {
    cause: 'Google翻訳APIへのリクエストが不正です',
    solution: 'デバッグログを確認してください',
    link: null,
  },
  GOOGLE_429: {
    cause: 'Google翻訳APIのレート制限に達しました',
    solution: 'しばらく待つと自動回復します',
    link: null,
  },
  GOOGLE_NETWORK_ERROR: {
    cause: 'Google翻訳サーバーに接続できません',
    solution: 'インターネット接続を確認してください',
    link: null,
  },
}

function categorizeError(code) {
  return ERROR_CATALOG[code] ?? {
    cause: `不明なエラー (${code})`,
    solution: 'デバッグログを確認してください',
    link: null,
  }
}

/** 画面から取得と消去ができる一覧。キーはAPIで使う名前 */
const STORE_LISTS = new Map([
  ['translations', { storeKey: 'translations', logLabel: 'translations' }],
  ['errors',       { storeKey: 'errors',       logLabel: 'errors' }],
  ['debug',        { storeKey: 'debugLog',     logLabel: 'debug log' }],
])

/** storeの一覧の先頭に追加し、上限を超えた古いものを捨てる */
function prependToStore(store, key, entry, maxLength) {
  const list = store.get(key) || []
  list.unshift(entry)
  if (list.length > maxLength) list.length = maxLength
  store.set(key, list)
}

function addTranslation(store, { id, name, lang, engine, text, translated }) {
  const entry = {
    id,
    name,
    lang,
    engine,
    original: text,
    translated,
    timestamp: new Date().toISOString(),
    status: 'ok',
  }
  prependToStore(store, 'translations', entry, MAX_TRANSLATIONS)
}

/** APIキー未設定のエラーがあれば取り除き、代わりに「解決済み」を先頭に置く */
function resolveApiKeyErrors(store) {
  const errors = store.get('errors') || []
  const hadApiKeyError = errors.some((e) => e.code === 'API_KEY_EMPTY')
  const filtered = errors.filter((e) => e.code !== 'API_KEY_EMPTY')
  if (hadApiKeyError) {
    filtered.unshift({
      code: 'RESOLVED',
      message: 'APIキーが設定されました',
      cause: '解決済み',
      solution: 'APIキーのエラーは解消されました',
      link: null,
      timestamp: new Date().toISOString(),
    })
  }
  store.set('errors', filtered)
}

/** 保存すると翻訳が止まる値(文字列以外、対応していない翻訳先)を持つ項目の名前を返す */
function findInvalidSetting(body) {
  for (const key of ['apiKey', 'googleApiKey', 'engine', 'targetLang', 'ollamaModel']) {
    if (body[key] !== undefined && typeof body[key] !== 'string') return key
  }
  if (body.targetLang !== undefined && !Object.hasOwn(LANG_NAME_FOR_PROMPT, body.targetLang)) return 'targetLang'
  return null
}

/** 選んでいるエンジンに必要な API キーが未設定なら、そのエンジン名を返す */
function findMissingKey(store) {
  const engine = store.get('engine') || 'deepl'
  if (engine === 'deepl' && !store.get('apiKey')) return 'deepl'
  if (engine === 'google' && !store.get('googleApiKey')) return 'google'
  return null
}

const plugin = {
  name: 'コメント翻訳',
  uid: PLUGIN_UID,
  version: '0.3.1',
  author: 'qua121',
  url: `http://localhost:11180/plugins/${PLUGIN_UID}/index.html`,
  permissions: ['filter.comment'],

  defaultState: {
    apiKey: '',
    googleApiKey: '',
    engine: 'deepl',
    targetLang: 'JA',
    ollamaModel: DEFAULT_OLLAMA_MODEL,
    translations: [],
    errors: [],
    debugLog: [],
  },

  _store: null,
  _queue: null,
  _ollamaQueue: null,
  _translationCache: null,
  _destroyed: false,
  _ollamaFirstRequest: true,
  _commentStructureLogged: false,
  _stateVersion: 0,

  init({ dir, store }, initialData) {
    this._store = store
    this._queue = new AsyncQueue(QUEUE_CONCURRENCY)
    this._ollamaQueue = new AsyncQueue(1)
    this._translationCache = new LRUCache(CACHE_MAX_SIZE)
    this._destroyed = false
    this._ollamaFirstRequest = true
    this._log('INFO', `plugin initialized (v${this.version})`)
    this._log('INFO', `plugin dir: ${dir}`)
    this._log('INFO', `engine: ${store.get('engine')} / targetLang: ${store.get('targetLang')}`)

    const engine = store.get('engine')
    if (engine === 'deepl' && !store.get('apiKey')) {
      this._log('INFO', 'DeepL APIキーが未設定です。設定ページから入力してください。')
    } else if (engine === 'google' && !store.get('googleApiKey')) {
      this._log('INFO', 'Google APIキーが未設定です。設定ページから入力してください。')
    }
  },

  destroy() {
    this._log('INFO', 'plugin destroyed')
    this._destroyed = true
    if (this._queue) this._queue.clear()
    if (this._ollamaQueue) this._ollamaQueue.clear()
    this._store = null
  },

  filterComment(comment, service, userData) {
    if (!this._commentStructureLogged) {
      this._log('DEBUG', `[structure check] ${JSON.stringify(comment)}`)
      this._commentStructureLogged = true
    }

    const body =
      comment?.data?.comment ??
      comment?.data?.text ??
      comment?.comment ??
      ''
    const text = typeof body === 'string' ? toPlainText(body) : ''

    const name =
      comment?.data?.displayName ??
      comment?.data?.name ??
      comment?.name ??
      'unknown'

    const id =
      comment?.id ??
      comment?.data?.id ??
      `${Date.now()}-${Math.random().toString(36).slice(2)}`

    if (!text || text.trim() === '' || shouldSkip(text)) {
      return comment
    }

    const targetLang = (this._store?.get('targetLang') || 'JA').split('-')[0]
    const lang = detectLang(text)

    if (lang === targetLang || (lang === 'OTHER' && targetLang === 'EN')) {
      this._log('DEBUG', `skip (${lang}=target): "${text.slice(0, 40)}"`)
      return comment
    }
    this._log('INFO', `queued (${lang}): "${text.slice(0, 40)}"`)

    this._translateAsync({ id, name, lang, text }).catch((e) => {
      this._log('ERROR', `_translateAsync unexpected error: ${e?.message ?? e}`)
    })

    return comment
  },

  async _translateAsync({ id, name, lang, text }) {
    if (this._destroyed) return
    const store = this._store
    if (!store) return

    const engine = store.get('engine') || 'deepl'
    const targetLang = store.get('targetLang') || 'JA'

    const missingKey = findMissingKey(store)
    if (missingKey) {
      const keyName = missingKey === 'google' ? 'Google' : 'DeepL'
      this._log('DEBUG', `翻訳スキップ: ${keyName} APIキー未設定 (text="${text.slice(0, 20)}")`)
      return
    }

    const model = store.get('ollamaModel') || DEFAULT_OLLAMA_MODEL
    // 設定を変えた後に、前の設定で頼んだ訳が届くことがあるため、設定もキーに含める
    const cacheKey = JSON.stringify([engine, targetLang, engine === 'ollama' ? model : '', text])
    const cached = this._translationCache?.get(cacheKey)
    if (cached) {
      this._log('INFO', `cache hit: "${text.slice(0, 20)}"`)
      addTranslation(store, { id, name, lang, engine, text, translated: cached })
      this._stateVersion++
      return
    }

    try {
      let translated
      if (engine === 'ollama') {
        const isFirst = this._ollamaFirstRequest
        this._ollamaFirstRequest = false
        const timeout = isFirst ? OLLAMA_FIRST_TIMEOUT_MS : OLLAMA_TIMEOUT_MS
        if (isFirst) {
          this._log('INFO', `ollama first request (${model}), timeout=${timeout / 1000}s: "${text.slice(0, 20)}"`)
        } else {
          this._log('INFO', `ollama (${model}): "${text.slice(0, 20)}"`)
        }
        const translate = () => this._ollamaQueue.add(() =>
          callOllamaAPI(text, model, targetLang, lang, timeout)
        )
        try {
          translated = await translate()
        } catch (retryErr) {
          if (retryErr?.code === 'OLLAMA_EMPTY') {
            this._log('INFO', `ollama empty response, retrying: "${text.slice(0, 20)}"`)
            translated = await translate()
          } else {
            throw retryErr
          }
        }
      } else if (engine === 'google') {
        const googleApiKey = store.get('googleApiKey')
        this._log('INFO', `google translate: "${text.slice(0, 20)}"`)
        translated = await this._queue.add(() =>
          callGoogleTranslateAPI(text, googleApiKey, targetLang)
        )
      } else {
        const apiKey = store.get('apiKey')
        translated = await this._queue.add(() =>
          callDeepLAPI(text, apiKey, targetLang)
        )
      }

      if (this._store !== store) return // 待っている間にプラグインが終了した

      this._log('INFO', `ok: "${text.slice(0, 20)}" → "${translated.slice(0, 20)}"`)
      if (this._translationCache) this._translationCache.set(cacheKey, translated)

      addTranslation(store, { id, name, lang, engine, text, translated })
      this._stateVersion++
    } catch (err) {
      if (err?.code === 'CANCELLED' || this._store !== store) return
      const code = err?.code ?? 'UNKNOWN'
      const info = categorizeError(code)
      this._pushError(code, `${info.cause} — "${text.slice(0, 20)}" [raw: ${err?.message ?? JSON.stringify(err)}]`)
    }
  },

  _log(level, message) {
    if (this._store) {
      const entry = { level, message, timestamp: new Date().toISOString() }
      prependToStore(this._store, 'debugLog', entry, MAX_DEBUG)
      this._stateVersion++ // デバッグタブにも新しいログを届ける
    }
    console.info(`[${level}] ${message}`)
  },

  _pushError(code, message) {
    if (!this._store) return
    const info = categorizeError(code)
    const entry = {
      code,
      message,
      cause: info.cause,
      solution: info.solution,
      link: info.link,
      timestamp: new Date().toISOString(),
    }
    prependToStore(this._store, 'errors', entry, MAX_ERRORS)
    this._stateVersion++
    this._log('ERROR', `[${code}] ${message}`)
  },

  async request(req) {
    const store = this._store
    if (!store) return { code: 500, response: { error: 'store not initialized' } }

    switch (req.method) {
      case 'GET': {
        const type = req.params?.type

        const list = STORE_LISTS.get(type)
        if (list) {
          return { code: 200, response: { [list.storeKey]: store.get(list.storeKey) || [] } }
        }
        if (type === 'ollama_test') {
          return testOllamaConnection()
        }
        if (type === 'settings') {
          return {
            code: 200,
            response: {
              apiKeySet: !!store.get('apiKey'),
              googleApiKeySet: !!store.get('googleApiKey'),
              engine: store.get('engine'),
              targetLang: store.get('targetLang'),
              ollamaModel: store.get('ollamaModel') || DEFAULT_OLLAMA_MODEL,
            },
          }
        }

        const clientVersion = req.params?.version !== undefined
          ? parseInt(req.params.version, 10)
          : -1
        if (clientVersion === this._stateVersion) {
          return { code: 200, response: { changed: false, version: this._stateVersion } }
        }
        return {
          code: 200,
          response: {
            translations: store.get('translations') || [],
            errors: store.get('errors') || [],
            debugLog: store.get('debugLog') || [],
            version: this._stateVersion,
            missingKey: findMissingKey(store),
          },
        }
      }

      case 'POST': {
        const body = req.body || {}
        const invalid = findInvalidSetting(body)
        if (invalid) return { code: 400, response: { error: `invalid value: ${invalid}` } }

        if (body.apiKey !== undefined) {
          store.set('apiKey', body.apiKey)
          this._commentStructureLogged = false
        }
        if (body.googleApiKey !== undefined) {
          store.set('googleApiKey', body.googleApiKey)
        }
        if (body.engine !== undefined && (body.engine === 'deepl' || body.engine === 'ollama' || body.engine === 'google')) {
          store.set('engine', body.engine)
          if (this._translationCache) this._translationCache.clear()
        }
        if (body.targetLang !== undefined) {
          store.set('targetLang', body.targetLang)
          if (this._translationCache) this._translationCache.clear()
        }
        if (body.ollamaModel !== undefined) {
          store.set('ollamaModel', body.ollamaModel)
          if (this._translationCache) this._translationCache.clear()
        }

        const logBody = {
          ...body,
          apiKey: body.apiKey !== undefined ? '***' : undefined,
          googleApiKey: body.googleApiKey !== undefined ? '***' : undefined,
        }
        this._log('INFO', `settings updated: ${JSON.stringify(logBody)}`)

        if (body.apiKey) {
          resolveApiKeyErrors(store)
          this._stateVersion++
        }

        return { code: 200, response: { ok: true } }
      }

      case 'DELETE': {
        const list = STORE_LISTS.get(req.params?.target)
        if (list) {
          store.set(list.storeKey, [])
          this._stateVersion++
          this._log('INFO', `${list.logLabel} cleared`)
          return { code: 200, response: { ok: true } }
        }
        return { code: 400, response: { error: 'unknown target. use: translations | errors | debug' } }
      }

      default:
        return { code: 405, response: { error: 'method not allowed' } }
    }
  },
}

module.exports = plugin
