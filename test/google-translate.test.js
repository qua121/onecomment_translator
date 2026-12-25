'use strict'

const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const https = require('node:https')

const plugin = require('../plugin.js')

const KEY = 'AIzaDummyKeyForTest'
const originalRequest = https.request
const originalInfo = console.info
let consoleLines
let sent

function createStore(state = {}) {
  const data = { ...structuredClone(plugin.defaultState), ...state }
  return { data, get: (k) => data[k], set: (k, v) => { data[k] = v } }
}

// Google の応答を模擬する。実際の通信はしない
function mockGoogle(statusCode, body) {
  https.request = (options, onResponse) => {
    const req = new EventEmitter()
    req.setTimeout = () => {}
    req.write = (chunk) => { sent = { options, body: JSON.parse(chunk) } }
    req.end = () => {
      const res = new EventEmitter()
      res.statusCode = statusCode
      onResponse(res)
      res.emit('data', JSON.stringify(body))
      res.emit('end')
    }
    return req
  }
}

function start(state) {
  const store = createStore(state)
  plugin.init({ dir: 'test', store }, {})
  return store
}

const translate = (text) => plugin._translateAsync({ id: '1', name: 'a', lang: 'OTHER', text })
const get = async (params) => (await plugin.request({ method: 'GET', params })).response

beforeEach(() => {
  consoleLines = []
  sent = null
  console.info = (line) => consoleLines.push(line)
})

afterEach(() => {
  plugin.destroy()
  https.request = originalRequest
  console.info = originalInfo
})

test('保存した API キーは、ログにも画面への応答にも出ない', async () => {
  const store = start()
  await plugin.request({ method: 'POST', body: { engine: 'google', apiKey: 'deepl-secret:fx', googleApiKey: KEY } })
  assert.equal(store.data.googleApiKey, KEY)

  const exposed = JSON.stringify([
    consoleLines, store.data.debugLog,
    await get({}), await get({ type: 'debug' }), await get({ type: 'settings' }),
  ])
  assert.ok(!exposed.includes(KEY))
  assert.ok(!exposed.includes('deepl-secret'))
  assert.equal((await get({ type: 'settings' })).googleApiKeySet, true)
})

test('Google 翻訳の結果を、エンジン名と一緒に履歴へ残す(キャッシュ利用時も同じ)', async () => {
  mockGoogle(200, { data: { translations: [{ translatedText: 'こんにちは' }] } })
  const store = start({ engine: 'google', googleApiKey: KEY })
  await translate('hello')
  await translate('hello')

  assert.equal(sent.options.hostname, 'translation.googleapis.com')
  assert.deepEqual(sent.body, { q: 'hello', target: 'ja', format: 'text' })
  assert.deepEqual(store.data.translations.map((t) => [t.translated, t.engine]),
    [['こんにちは', 'google'], ['こんにちは', 'google']])
})

test('無効なキー(HTTP 400)は、キーの確認を促すエラーになる', async () => {
  mockGoogle(400, { error: { code: 400, details: [{ reason: 'API_KEY_INVALID' }] } })
  const store = start({ engine: 'google', googleApiKey: KEY })
  await translate('hello')
  assert.equal(store.data.errors[0].code, 'GOOGLE_INVALID_KEY')
  assert.ok(!JSON.stringify([store.data.errors, consoleLines]).includes(KEY))
})

test('キー以外が原因の 400 は、別のエラーのまま', async () => {
  mockGoogle(400, { error: { code: 400, message: 'Invalid Value' } })
  const store = start({ engine: 'google', googleApiKey: KEY })
  await translate('hello')
  assert.equal(store.data.errors[0].code, 'GOOGLE_400')
})

test('Google の設定がない v0.3.1 の設定を、そのまま引き継ぐ', async () => {
  const store = start({ apiKey: 'deepl-secret:fx', engine: 'deepl', targetLang: 'EN-US' })
  delete store.data.googleApiKey
  const settings = await get({ type: 'settings' })
  assert.deepEqual(
    [settings.engine, settings.targetLang, settings.apiKeySet, settings.googleApiKeySet],
    ['deepl', 'EN-US', true, false])
})
