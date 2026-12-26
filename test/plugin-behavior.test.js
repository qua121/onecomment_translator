'use strict'

// plugin.js の現在の動きを固定するテスト。実行: npm test
// わんコメと同じく公開メソッドだけを呼ぶ。HTTPはモックし、外部へは通信しない。

const { test, describe, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const http = require('node:http')
const https = require('node:https')

const PLUGIN_PATH = require.resolve('../plugin.js')
const NOW = '2026-01-02T03:04:05.000Z'

let plugin
let state
let requests

/** わんコメのstoreの代わり。値の受け渡しは複製で行い、set漏れを検出できるようにする */
function createStore() {
  return {
    get: (key) => structuredClone(state[key]),
    set: (key, value) => { state[key] = structuredClone(value) },
  }
}

/** http(s).request / http.get の代わり。記録した内容に対し、テスト側から応答やエラーを返す */
function fakeRequest(protocol) {
  return (options, onResponse) => {
    const req = new EventEmitter()
    const record = {
      protocol, options, body: '', ended: false, destroyed: false, timeoutMs: undefined,
      reply(statusCode, payload) {
        const res = new EventEmitter()
        res.statusCode = statusCode
        onResponse(res)
        const data = typeof payload === 'string' ? payload : JSON.stringify(payload)
        const middle = Math.floor(data.length / 2)
        res.emit('data', data.slice(0, middle))
        res.emit('data', data.slice(middle))
        res.emit('end')
      },
      fail: (message) => req.emit('error', new Error(message)),
      timeout: () => (record.onTimeout ? record.onTimeout() : req.emit('timeout')),
    }
    req.write = (chunk) => { record.body += chunk }
    req.end = () => { record.ended = true }
    req.destroy = () => { record.destroyed = true }
    req.setTimeout = (ms, callback) => { record.timeoutMs = ms; record.onTimeout = callback }
    requests.push(record)
    return req
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const logs = () => state.debugLog.map((entry) => entry.message)
const deepl = (text) => ({ translations: [{ text }] })
const ollama = (content) => ({ message: { content } })

function start(overrides = {}) {
  state = { ...structuredClone(plugin.defaultState), ...overrides }
  plugin.init({ dir: '/plugin-dir', store: createStore() }, {})
}

const startDeepL = (overrides) => start({ apiKey: 'test-key:fx', ...overrides })
const startOllama = (overrides) => start({ engine: 'ollama', ...overrides })

/** コメントを流し、送信待ちになるまで進める */
async function comment(text, id = 'c1') {
  const input = { id, data: { comment: text, displayName: 'viewer' } }
  assert.equal(plugin.filterComment(input, {}, {}), input)
  await flush()
}

async function reply(index, statusCode, payload) {
  requests[index].reply(statusCode, payload)
  await flush()
}

beforeEach(() => {
  requests = []
  mock.timers.enable({ apis: ['Date'], now: new Date(NOW) })
  mock.method(console, 'info', () => {})
  mock.method(http, 'request', fakeRequest('http'))
  mock.method(http, 'get', fakeRequest('http'))
  mock.method(https, 'request', fakeRequest('https'))
  delete require.cache[PLUGIN_PATH]
  plugin = require(PLUGIN_PATH)
})

afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
})

describe('DeepL', () => {
  test('送信内容と、成功時に保存する翻訳履歴', async () => {
    startDeepL()
    await comment('Hello & world')

    const { protocol, options, body, ended, timeoutMs } = requests[0]
    assert.deepEqual({ protocol, options, body, ended, timeoutMs }, {
      protocol: 'https',
      options: {
        hostname: 'api-free.deepl.com',
        path: '/v2/translate',
        method: 'POST',
        headers: {
          'Authorization': 'DeepL-Auth-Key test-key:fx',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': 35,
        },
      },
      body: 'text=Hello+%26+world&target_lang=JA',
      ended: true,
      timeoutMs: 30000,
    })

    await reply(0, 200, deepl('こんにちは'))
    assert.deepEqual(state.translations, [{
      id: 'c1', name: 'viewer', lang: 'OTHER', original: 'Hello & world',
      engine: 'deepl', translated: 'こんにちは', timestamp: NOW, status: 'ok',
    }])
    assert.deepEqual(state.errors, [])
  })

  test('Proキーは有料版のホストへ送る', async () => {
    startDeepL({ apiKey: 'pro-key', targetLang: 'EN-US' })
    await comment('こんにちは')
    assert.equal(requests[0].options.hostname, 'api.deepl.com')
    assert.match(requests[0].body, /target_lang=EN-US$/)
  })

  test('APIキーが空なら送信しない', async () => {
    start()
    await comment('Hello world')
    assert.equal(requests.length, 0)
    assert.deepEqual(state.errors, [])
    assert.match(logs()[0], /APIキー未設定/)
  })

  for (const [status, cause] of [
    [403, /APIキーが無効/], [429, /集中/], [456, /無料枠/], [500, /不明なエラー \(500\)/],
  ]) {
    test(`HTTP ${status} をエラーログに残す`, async () => {
      startDeepL()
      await comment('Hello world')
      await reply(0, status, 'server says no')
      assert.equal(state.errors.length, 1)
      const [error] = state.errors
      assert.equal(error.code, status)
      assert.match(error.cause, cause)
      assert.equal(error.message, `${error.cause} — "Hello world" [raw: server says no]`)
      assert.equal(error.timestamp, NOW)
      assert.equal(logs()[0], `[${status}] ${error.message}`)
      assert.deepEqual(state.translations, [])
    })
  }

  test('壊れた応答、接続失敗、タイムアウト', async () => {
    startDeepL()
    await comment('Hello one')
    await reply(0, 200, 'not json')
    await comment('Hello two')
    requests[1].fail('ECONNREFUSED')
    await flush()
    await comment('Hello three')
    requests[2].timeout()
    await flush()

    assert.deepEqual(state.errors.map((e) => e.code), ['TIMEOUT', 'NETWORK_ERROR', 'PARSE_ERROR'])
    assert.match(state.errors[1].message, /\[raw: ECONNREFUSED\]$/)
    assert.equal(requests[2].destroyed, true)
  })

  test('同時に送るのは2件まで', async () => {
    startDeepL()
    for (const text of ['Hello one', 'Hello two', 'Hello three']) await comment(text)
    assert.equal(requests.length, 2)
    await reply(0, 200, deepl('一'))
    assert.equal(requests.length, 3)
  })
})

describe('Ollama', () => {
  test('送信内容と初回だけ長いタイムアウト', async () => {
    startOllama({ ollamaModel: '' })
    await comment('Hello world')

    const { protocol, options, body, ended, timeoutMs } = requests[0]
    const payload = JSON.parse(body)
    assert.deepEqual({ protocol, options, ended, timeoutMs }, {
      protocol: 'http',
      options: {
        hostname: 'localhost',
        port: 11434,
        path: '/api/chat',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      ended: true,
      timeoutMs: 3600000,
    })
    assert.equal(payload.model, 'translategemma:4b')
    assert.equal(payload.stream, false)
    assert.match(payload.messages[0].content, /^You are a translator\. .* to Japanese\. Output ONLY/)
    assert.deepEqual(payload.messages[1], { role: 'user', content: 'Hello world' })

    await reply(0, 200, ollama('「こんにちは」'))
    assert.equal(state.translations[0].translated, 'こんにちは')

    await comment('Good morning')
    assert.equal(requests[1].timeoutMs, 300000)
  })

  test('モデルと言語による指示文の違い', async () => {
    startOllama({ targetLang: 'EN-US' })
    await comment('こんにちは')
    const { messages } = JSON.parse(requests[0].body)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].role, 'user')
    assert.match(messages[0].content, /^You are a professional Japanese \(ja\) to English \(en\) translator\./)
    assert.match(messages[0].content, /Produce only the English translation/)
    assert.match(messages[0].content, /into English:\n\n\nこんにちは$/)
    await reply(0, 200, ollama('Hello'))

    state.ollamaModel = 'Qwen3:8b'
    await comment('おはよう')
    assert.match(JSON.parse(requests[1].body).messages[0].content, /^\/no_think\nYou are a translator\./)
  })

  test('韓国語の俗語は Ollama に渡す文でだけ直し、履歴には元のコメントを残す', async () => {
    startOllama()
    await comment('방종이냐')
    assert.match(JSON.parse(requests[0].body).messages[0].content, /방송 종료이냐$/)
    await reply(0, 200, ollama('配信終了なの'))
    assert.equal(state.translations[0].original, '방종이냐')
  })

  test('Hy-MT3 1.8B には、会話の型を使わず公式の形で送る', async () => {
    startOllama({ ollamaModel: 'hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M' })
    await comment('방종이냐')
    assert.equal(requests[0].options.path, '/api/generate')
    const payload = JSON.parse(requests[0].body)
    assert.equal(payload.model, 'hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M')
    assert.equal(payload.raw, true)
    assert.equal(payload.stream, false)
    assert.equal(
      payload.prompt,
      '<｜hy_begin▁of▁sentence｜><｜hy_User｜>Reference the following translations:\n방종 translates to 配信終了\n\n' +
      'Translate the following text into Japanese. Note that you should only output the translated result ' +
      'without any additional explanation:\n\n방종이냐<｜hy_Assistant｜>'
    )
    await reply(0, 200, { response: '配信終了なの？' })
    assert.equal(state.translations[0].translated, '配信終了なの？')
  })

  test('Hy-MT3 7B には会話として送り、日本語以外へ訳すときは用語集を付けない', async () => {
    startOllama({ ollamaModel: 'hf.co/tencent/Hy-MT3-7B-GGUF:Q4_K_M', targetLang: 'EN-US' })
    await comment('방종이냐')
    assert.equal(requests[0].options.path, '/api/chat')
    const { messages } = JSON.parse(requests[0].body)
    assert.equal(messages.length, 1)
    assert.match(messages[0].content, /^Translate the following text into English\. [\s\S]*\n\n방송 종료이냐$/)
    await reply(0, 200, ollama('Ending the stream?'))
    assert.equal(state.translations[0].translated, 'Ending the stream?')
  })

  test('空の応答は1回だけ送り直す', async () => {
    startOllama()
    await comment('Hello world')
    await reply(0, 200, ollama(''))
    assert.equal(requests.length, 2)
    assert.equal(requests[1].body, requests[0].body)
    assert.equal(requests[1].timeoutMs, requests[0].timeoutMs)
    await reply(1, 200, ollama('こんにちは'))
    assert.equal(state.translations.length, 1)

    await comment('Good morning')
    await reply(2, 200, {})
    await reply(3, 200, ollama(''))
    assert.equal(requests.length, 4)
    assert.equal(state.errors[0].code, 'OLLAMA_EMPTY')
  })

  test('各種エラーは送り直さずエラーログに残す', async () => {
    startOllama()
    const cases = [
      ['OLLAMA_MODEL_NOT_FOUND', (r) => r.reply(404, 'no model'), /\[raw: no model\]$/],
      ['OLLAMA_ERROR', (r) => r.reply(500, 'boom'), /\[raw: HTTP 500: boom\]$/],
      ['PARSE_ERROR', (r) => r.reply(200, 'not json'), /./],
      ['OLLAMA_CONNECT_ERROR', (r) => r.fail('ECONNREFUSED'), /\[raw: ECONNREFUSED\]$/],
      ['TIMEOUT', (r) => r.timeout(), /\[raw: Request timed out\]$/],
    ]
    for (const [index, [code, act, message]] of cases.entries()) {
      await comment(`Hello ${code}`)
      act(requests[index])
      await flush()
      assert.equal(requests.length, index + 1)
      assert.equal(state.errors[0].code, code)
      assert.match(state.errors[0].message, message)
    }
    assert.equal(requests.at(-1).destroyed, true)
  })

  test('同時に送るのは1件まで', async () => {
    startOllama()
    await comment('Hello one')
    await comment('Hello two')
    assert.equal(requests.length, 1)
    await reply(0, 200, ollama('一'))
    assert.equal(requests.length, 2)
  })
})

describe('コメントの判定', () => {
  /** 送信されれば判定した言語、されなければnull */
  async function detect(text, targetLang = 'FR') {
    startDeepL({ targetLang })
    const before = requests.length
    await comment(text)
    if (requests.length === before) return null
    await reply(before, 200, deepl('ok'))
    return state.translations[0].lang
  }

  for (const [text, lang] of [
    ['こんにちは', 'JA'],
    ['今日は良い天気', 'JA'],
    ['안녕하세요', 'KO'],
    ['你好世界', 'ZH'],
    ['Hello world', 'OTHER'],
    ['Hello の world', 'OTHER'],          // 1文字だけの混入
    ['Hello wonderful world です', 'OTHER'], // 占有率が低い
    ['abcdefです', 'JA'],                  // 占有率がちょうど25%
    ['abcdefgです', 'OTHER'],
  ]) {
    test(`言語判定: ${text}`, async () => assert.equal(await detect(text), lang))
  }

  for (const text of ['', '   ', 'w', '888', '!?!?', '😀😀😀', '☀☀', 'https://example.com/a', '@someone', '#tag']) {
    test(`翻訳しない: ${JSON.stringify(text)}`, async () => assert.equal(await detect(text), null))
  }

  test('翻訳先と同じ言語は翻訳しない', async () => {
    assert.equal(await detect('こんにちは', 'JA'), null)
    assert.equal(await detect('Hello world', 'EN-US'), null)
    assert.equal(await detect('你好世界', 'JA'), 'ZH')
    assert.equal(await detect('こんにちは', 'EN-US'), 'JA')
  })

  const EMOJI = '<img src="https://yt3.ggpht.com/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789=w48-h48" alt=":_smile:">'

  test('絵文字画像が付いても、言語の判定は変わらない', async () => {
    assert.equal(await detect(`かわいい${EMOJI}`, 'JA'), null)
    assert.equal(await detect(`最高${EMOJI}${EMOJI}`, 'JA'), null)
    assert.equal(await detect(`안녕하세요${EMOJI}`, 'JA'), 'KO')
    assert.equal(await detect(`${EMOJI}你好世界`, 'JA'), 'ZH')
    assert.equal(await detect(`Hello world${EMOJI}`, 'JA'), 'OTHER')
  })

  test('絵文字画像だけのコメントは翻訳しない', async () => {
    assert.equal(await detect(EMOJI, 'JA'), null)
    assert.equal(await detect(`${EMOJI} ${EMOJI}`, 'JA'), null)
  })

  for (const [name, input, expected] of [
    ['画像タグ', `Hello${EMOJI}world ${EMOJI}`, 'Hello world'],
    ['改行とリンク', 'see<br><a href="https://example.com">this</a>', 'see this'],
    ['属性の中の「>」', `Hi <img alt='a>b' src="x">there`, 'Hi there'],
    ['文字参照', 'Tom &amp; Jerry &lt;3 it&#39;s &quot;ok&quot;', `Tom & Jerry <3 it's "ok"`],
    ['視聴者が書いたタグは残す', 'use &lt;img&gt; tag', 'use <img> tag'],
    ['二重には戻さない', 'type &amp;lt; here', 'type &lt; here'],
    ['タグではない「<」', 'I <3 you, a < b > c', 'I <3 you, a < b > c'],
  ]) {
    test(`視聴者が書いた文字だけを送る: ${name}`, async () => {
      startDeepL()
      await comment(input)
      assert.equal(new URLSearchParams(requests[0].body).get('text'), expected)
    })
  }

  test('元のコメントは書き換えない', async () => {
    startDeepL()
    await comment(`Hello${EMOJI}`)
    const input = { id: 'x', data: { comment: `Hi there${EMOJI}` } }
    plugin.filterComment(input)
    assert.equal(input.data.comment, `Hi there${EMOJI}`)
  })

  test('コメントの形の違いを吸収する', async () => {
    startDeepL()
    for (const input of [
      { id: 'a', data: { text: 'Hello one', name: 'n1' } },
      { data: { id: 'b', comment: 'Hello two' }, name: 'n2' },
      { id: 'c', comment: 'Hello three' },
    ]) {
      plugin.filterComment(input)
      await flush()
      await reply(requests.length - 1, 200, deepl('訳'))
    }
    assert.deepEqual(state.translations.map(({ id, name }) => [id, name]),
      [['c', 'unknown'], ['b', 'n2'], ['a', 'n1']])
    assert.equal(plugin.filterComment(null), null)
  })
})

describe('キャッシュと件数の上限', () => {
  test('同じ文は送信せずキャッシュから返す', async () => {
    startDeepL()
    await comment('Hello world', 'first')
    await reply(0, 200, deepl('こんにちは'))
    await comment('Hello world', 'second')
    assert.equal(requests.length, 1)
    assert.deepEqual(state.translations[0], {
      id: 'second', name: 'viewer', lang: 'OTHER', original: 'Hello world',
      engine: 'deepl', translated: 'こんにちは', timestamp: NOW, status: 'ok',
    })
    assert.equal(state.translations.length, 2)
  })

  test('翻訳設定を変えるとキャッシュを捨てる', async () => {
    startDeepL()
    let sent = 0
    for (const body of [{ engine: 'deepl' }, { targetLang: 'JA' }, { ollamaModel: 'm' }]) {
      await comment('Hello world')
      await reply(sent++, 200, deepl('こんにちは'))
      await plugin.request({ method: 'POST', body })
      await comment('Hello world')
      await reply(sent++, 200, deepl('こんにちは'))
      await plugin.request({ method: 'POST', body })
    }
    assert.equal(requests.length, 6)
  })

  for (const [name, before, body] of [
    ['翻訳先', { apiKey: 'k:fx' }, { targetLang: 'KO' }],
    ['エンジン', { apiKey: 'k:fx', googleApiKey: 'k' }, { engine: 'google' }],
    ['モデル', { engine: 'ollama' }, { ollamaModel: 'qwen3:8b' }],
  ]) {
    test(`応答を待つ間に${name}を変えても、前の訳を使い回さない`, async () => {
      start(before)
      await comment('Hello world')
      await plugin.request({ method: 'POST', body })
      await reply(0, 200, before.engine === 'ollama' ? ollama('前の訳') : deepl('前の訳'))
      await comment('Hello world')
      assert.equal(requests.length, 2)
    })
  }

  test('キャッシュは100件までで、使われていないものから消える', async () => {
    startDeepL()
    for (let i = 0; i < 100; i++) {
      await comment(`Hello ${i}`)
      await reply(i, 200, deepl('訳'))
    }
    await comment('Hello 0')    // 使い直したので残る
    await comment('Hello new')
    await reply(100, 200, deepl('訳'))
    await comment('Hello 0')
    assert.equal(requests.length, 101)
    await comment('Hello 1')
    assert.equal(requests.length, 102)
  })

  test('履歴50件、エラー20件、デバッグログ100件で古いものから切る', async () => {
    startDeepL()
    for (let i = 0; i < 55; i++) {
      await comment(`Hello ${i}`, `t${i}`)
      await reply(i, 200, deepl('訳'))
    }
    for (let i = 55; i < 80; i++) {
      await comment(`Hello ${i}`)
      await reply(i, 429, `e${i}`)
    }
    assert.equal(state.translations.length, 50)
    assert.equal(state.translations[0].id, 't54')
    assert.equal(state.translations.at(-1).id, 't5')
    assert.equal(state.errors.length, 20)
    assert.match(state.errors[0].message, /e79\]$/)
    assert.equal(state.debugLog.length, 100)
  })
})

describe('request', () => {
  const get = (params) => plugin.request({ method: 'GET', params })
  const remove = (target) => plugin.request({ method: 'DELETE', params: { target } })

  test('init前は500、未対応メソッドは405', async () => {
    assert.deepEqual(await get(), { code: 500, response: { error: 'store not initialized' } })
    start()
    assert.deepEqual(await plugin.request({ method: 'PUT' }),
      { code: 405, response: { error: 'method not allowed' } })
  })

  test('GET: 一覧と設定', async () => {
    startDeepL({ translations: [{ id: 1 }], errors: [{ code: 2 }] })
    assert.deepEqual(await get({ type: 'translations' }), { code: 200, response: { translations: [{ id: 1 }] } })
    assert.deepEqual(await get({ type: 'errors' }), { code: 200, response: { errors: [{ code: 2 }] } })
    assert.deepEqual(await get({ type: 'debug' }), { code: 200, response: { debugLog: state.debugLog } })

    state.ollamaModel = ''
    const { code, response } = await get({ type: 'settings' })
    assert.equal(code, 200)
    assert.equal(response.apiKeySet, true)
    assert.equal(response.engine, 'deepl')
    assert.equal(response.targetLang, 'JA')
    assert.equal(response.ollamaModel, 'translategemma:4b')
    assert.ok(!JSON.stringify(response).includes('test-key'), 'APIキーそのものは返さない')

    state.translations = undefined
    assert.deepEqual(await get({ type: 'translations' }), { code: 200, response: { translations: [] } })
  })

  test('GET: バージョンが同じなら中身を返さない', async () => {
    startDeepL()
    const { version } = (await get()).response
    const full = {
      code: 200,
      response: { translations: [], errors: [], debugLog: state.debugLog, version, missingKey: null },
    }
    assert.deepEqual(await get(), full)
    assert.deepEqual(await get({ version: '-1' }), full)
    assert.deepEqual(await get({ type: 'constructor' }), full)
    assert.deepEqual(await get({ version: String(version) }), { code: 200, response: { changed: false, version } })

    await comment('Hello world')
    await reply(0, 200, deepl('こんにちは'))
    const { response } = await get({ version: String(version) })
    assert.ok(response.version > version)
    assert.equal(response.translations.length, 1)
  })

  test('GET: 選んでいるエンジンのキーが未設定なら知らせる', async () => {
    start()
    const missing = async (body) => {
      const { version } = (await get()).response
      await plugin.request({ method: 'POST', body })
      return (await get({ version: String(version) })).response.missingKey
    }
    assert.equal((await get()).response.missingKey, 'deepl')
    assert.equal(await missing({ engine: 'google' }), 'google')
    assert.equal(await missing({ googleApiKey: 'key' }), null)
    assert.equal(await missing({ engine: 'deepl' }), 'deepl')
    assert.equal(await missing({ apiKey: 'key:fx' }), null)
    assert.equal(await missing({ apiKey: '', engine: 'ollama' }), null)
    assert.deepEqual(state.errors.filter((e) => e.code !== 'RESOLVED'), [])
  })

  test('GET: ログが増えただけでも、新しい中身を返す', async () => {
    startDeepL()
    const { version } = (await get()).response
    await comment('こんにちは')
    const { response } = await get({ version: String(version) })
    assert.match(response.debugLog[0].message, /^skip \(JA=target\)/)
  })

  test('GET: Ollamaの接続テスト', async () => {
    start()
    const cases = [
      [(r) => r.reply(200, { models: [{ name: 'm' }] }), { ok: true, models: [{ name: 'm' }] }],
      [(r) => r.reply(200, {}), { ok: true, models: [] }],
      [(r) => r.reply(200, 'not json'), { ok: false, error: 'レスポンス解析エラー' }],
      [(r) => r.reply(503, ''), { ok: false, error: 'HTTP 503' }],
      [(r) => r.fail('ECONNREFUSED'), { ok: false, error: '接続失敗: ECONNREFUSED' }],
      [(r) => r.timeout(), { ok: false, error: 'タイムアウト' }],
    ]
    for (const [index, [act, response]] of cases.entries()) {
      const pending = get({ type: 'ollama_test' })
      act(requests[index])
      assert.deepEqual(await pending, { code: 200, response })
    }
    assert.deepEqual(requests[0].options,
      { hostname: 'localhost', port: 11434, path: '/api/tags', timeout: 5000 })
    assert.equal(requests.at(-1).destroyed, true)
  })

  test('POST: 設定を保存し、APIキーはログに出さない', async () => {
    start()
    const body = { apiKey: 'secret-key', engine: 'ollama', targetLang: 'KO', ollamaModel: 'qwen3:8b' }
    assert.deepEqual(await plugin.request({ method: 'POST', body }), { code: 200, response: { ok: true } })
    for (const [key, value] of Object.entries(body)) assert.equal(state[key], value)
    assert.equal(logs()[0],
      'settings updated: {"apiKey":"***","engine":"ollama","targetLang":"KO","ollamaModel":"qwen3:8b"}')

    await plugin.request({ method: 'POST', body: { engine: 'unknown' } })
    assert.equal(state.engine, 'ollama')
    assert.deepEqual(await plugin.request({ method: 'POST' }), { code: 200, response: { ok: true } })
  })

  for (const body of [{ ollamaModel: 123 }, { targetLang: 1 }, { targetLang: 'XX' }, { targetLang: 'toString' }, { apiKey: null }]) {
    test(`POST: 使えない値は保存しない ${JSON.stringify(body)}`, async () => {
      start()
      const before = structuredClone(state)
      const { code } = await plugin.request({ method: 'POST', body: { engine: 'ollama', ...body } })
      assert.equal(code, 400)
      assert.deepEqual(state, before)
    })
  }

  test('保存済みのモデル名が壊れていても、直せば翻訳が再開する', async () => {
    startOllama({ ollamaModel: 123 })
    await comment('Hello one')
    assert.equal(state.errors.length, 1)
    await plugin.request({ method: 'POST', body: { ollamaModel: 'qwen3:8b' } })
    await comment('Hello two')
    assert.equal(requests.length, 1)
  })

  test('POST: APIキーを設定すると未設定エラーを解決済みに置き換える', async () => {
    start({ errors: [{ code: 'API_KEY_EMPTY' }, { code: 403 }, { code: 'API_KEY_EMPTY' }] })
    const { version } = (await get()).response
    await plugin.request({ method: 'POST', body: { apiKey: 'key' } })
    assert.deepEqual(state.errors.map((e) => e.code), ['RESOLVED', 403])
    assert.equal(state.errors[0].timestamp, NOW)
    assert.ok((await get()).response.version > version)
  })

  test('DELETE: 指定した一覧だけを消す', async () => {
    startDeepL({ translations: [{ id: 1 }], errors: [{ code: 2 }] })
    const ok = { code: 200, response: { ok: true } }
    const { version } = (await get()).response

    assert.deepEqual(await remove('translations'), ok)
    assert.deepEqual(state.translations, [])
    assert.equal(state.errors.length, 1)
    assert.equal(logs()[0], 'translations cleared')

    assert.deepEqual(await remove('errors'), ok)
    assert.deepEqual(state.errors, [])
    assert.equal(logs()[0], 'errors cleared')

    assert.deepEqual(await remove('debug'), ok)
    assert.deepEqual(logs(), ['debug log cleared'])
    assert.ok((await get()).response.version > version)

    for (const target of [undefined, 'debugLog', 'apiKey', 'constructor']) {
      assert.deepEqual(await remove(target),
        { code: 400, response: { error: 'unknown target. use: translations | errors | debug' } })
    }
    assert.equal(state.apiKey, 'test-key:fx')
  })
})

describe('init と destroy', () => {
  test('公開する項目と起動ログ', () => {
    assert.equal(plugin.uid, 'com.qua121.comment-translator')
    assert.deepEqual(plugin.permissions, ['filter.comment'])
    for (const name of ['init', 'destroy', 'filterComment', 'request']) {
      assert.equal(typeof plugin[name], 'function')
    }
    start()
    assert.deepEqual(logs(), [
      'DeepL APIキーが未設定です。設定ページから入力してください。',
      'engine: deepl / targetLang: JA',
      'plugin dir: /plugin-dir',
      `plugin initialized (v${plugin.version})`,
    ])
  })

  for (const [engine, begin, concurrency] of [['DeepL', startDeepL, 2], ['Ollama', startOllama, 1]]) {
    test(`destroyで${engine}の送信待ちを捨て、エラーにはしない`, async () => {
      begin()
      for (const text of ['Hello one', 'Hello two', 'Hello three']) await comment(text)
      assert.equal(requests.length, concurrency)
      plugin.destroy()
      await flush()
      assert.equal(logs()[0], 'plugin destroyed')
      requests[0].fail('closed')
      await flush()
      await comment('Hello four')
      assert.equal(requests.length, concurrency)
      assert.deepEqual(state.errors, [])
      assert.equal((await plugin.request({ method: 'GET' })).code, 500)
    })
  }

  test('終了後に届いた応答やエラーは、履歴に書き込まない', async () => {
    startDeepL()
    await comment('Hello one')
    await comment('Hello two')
    plugin.destroy()
    await reply(0, 200, deepl('一'))
    requests[1].fail('ECONNRESET')
    await flush()
    assert.deepEqual(state.translations, [])
    assert.deepEqual(state.errors, [])
  })

  test('init前のdestroyは例外にならない', () => plugin.destroy())
})
