'use strict'

// 本物のHTTP通信で、分かれて届く応答と、途中で切れる応答を確かめる。外部へは通信しない。

const { test, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const https = require('node:https')

const plugin = require('../plugin.js')

const realRequest = http.request
let server
let respond
let received
let data

const ENGINES = {
  deepl: { state: { apiKey: 'test:fx' }, body: { translations: [{ text: 'こんにちは' }] }, error: 'NETWORK_ERROR', concurrency: 2 },
  google: { state: { googleApiKey: 'test' }, body: { data: { translations: [{ translatedText: 'こんにちは' }] } }, error: 'GOOGLE_NETWORK_ERROR', concurrency: 2 },
  ollama: { state: {}, body: { message: { content: 'こんにちは' } }, error: 'OLLAMA_CONNECT_ERROR', concurrency: 1 },
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(condition) {
  for (let i = 0; i < 100 && !condition(); i++) await wait(10)
  assert.ok(condition(), '時間内に終わらなかった')
}

/** 「に」の1バイト目の直後で2回に分けて送る */
async function sendSplit(res, body) {
  const buffer = Buffer.from(JSON.stringify(body))
  const middle = buffer.indexOf(Buffer.from('に')) + 1
  res.write(buffer.subarray(0, middle))
  await wait(30)
  res.end(buffer.subarray(middle))
}

/** 本文の一部を送ってから接続を切る */
async function cutOff(res) {
  res.write('{"transl')
  await wait(30)
  res.destroy()
}

function start(engine) {
  data = { ...structuredClone(plugin.defaultState), engine, ...ENGINES[engine].state }
  plugin.init({ dir: 'test', store: { get: (k) => data[k], set: (k, v) => { data[k] = v } } }, {})
}

const comment = (text) => plugin.filterComment({ id: text, data: { comment: text, name: 'a' } })

beforeEach(async () => {
  received = 0
  server = http.createServer((req, res) => { received++; req.resume(); respond(res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const toServer = (options, onResponse) =>
    realRequest({ ...options, hostname: '127.0.0.1', port, agent: false }, onResponse)
  mock.method(console, 'info', () => {})
  mock.method(http, 'request', toServer)
  mock.method(https, 'request', toServer)
  mock.method(http, 'get', (options, onResponse) => {
    const req = toServer(options, onResponse)
    req.end()
    return req
  })
})

afterEach(async () => {
  plugin.destroy()
  mock.restoreAll()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

for (const [engine, { body, error, concurrency }] of Object.entries(ENGINES)) {
  test(`${engine}: 文字の途中で分かれて届いても化けない`, async () => {
    respond = (res) => sendSplit(res, body)
    start(engine)
    comment('Hello world')
    await until(() => data.translations.length === 1)
    assert.equal(data.translations[0].translated, 'こんにちは')
  })

  test(`${engine}: 応答の途中で切れたらエラーにし、次のコメントは翻訳する`, async () => {
    respond = cutOff
    start(engine)
    for (let i = 0; i < concurrency; i++) comment(`Hello number ${'abc'[i]}`)
    await until(() => data.errors.length === concurrency)
    assert.equal(data.errors[0].code, error)

    respond = (res) => res.end(JSON.stringify(body))
    comment('Hello again')
    await until(() => data.translations.length === 1)
    assert.equal(received, concurrency + 1)
  })
}

test('接続テスト: 分かれて届くモデル名と、途中で切れた応答', async () => {
  start('ollama')
  const run = async () => (await plugin.request({ method: 'GET', params: { type: 'ollama_test' } })).response
  respond = (res) => sendSplit(res, { models: [{ name: 'こんにちは' }] })
  assert.deepEqual(await run(), { ok: true, models: [{ name: 'こんにちは' }] })
  respond = cutOff
  assert.equal((await run()).ok, false)
})
