'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

/**
 * plugin.js はわんコメ向けに plugin オブジェクトだけを公開しているため、
 * ソースを読み込んで内部関数を取り出す。配布物にテスト用の export を足さずに済む。
 */
function loadInternals() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'plugin.js'), 'utf8')
  const mod = { exports: {} }
  const load = new Function(
    'require', 'module', 'exports',
    `${source}\nreturn { detectLang, shouldSkip, cleanLLMOutput, expandKoreanSlang, findGlossaryTerms }`
  )
  return load(require, mod, mod.exports)
}

const { detectLang, shouldSkip, cleanLLMOutput, expandKoreanSlang, findGlossaryTerms } = loadInternals()

function testTable(title, fn, cases) {
  for (const [input, expected] of cases) {
    test(`${title}: ${JSON.stringify(input)}`, () => {
      assert.equal(fn(input), expected)
    })
  }
}

testTable('言語判定', detectLang, [
  ['了解です', 'JA'],
  ['アニメ best', 'JA'],
  ['안녕하세요', 'KO'],
  ['ㅋㅋㅋ', 'KO'],
  ['你好世界', 'ZH'],
  // 漢字の多い日本語
  ['最高', 'JA'],
  ['最高！！', 'JA'],
  ['最高wwwwwwww', 'JA'],
  ['草草草', 'JA'],
  ['神回確定', 'JA'],
  ['神回だ', 'JA'],
  ['神だ', 'JA'],
  ['配信楽', 'JA'],
  ['神対応', 'JA'],
  ['色々', 'JA'],
  // 笑いの「w」が続く日本語
  ['ちょｗｗｗｗｗｗｗｗｗ', 'JA'],
  ['ねーよwwwwwwwwwwwwwwwwwwww', 'JA'],
  ['店長ｗｗｗ', 'JA'],
  ['犯罪w', 'JA'],
  // 半角カナ
  ['ｷﾀｰｰｰ!!', 'JA'],
  ['ﾜﾛｽｗｗｗ', 'JA'],
  ['ｽｺﾞｽ', 'JA'],
  // 半角カナの記号を使った顔文字は、言語の判定に影響しない
  ['你好(ﾟ∀ﾟ)', 'ZH'],
  ['hello (ﾟДﾟ)ﾉ', 'OTHER'],
  // URL、メンション、ハッシュタグの英字は数えない
  ['この動画おすすめです https://www.youtube.com/watch?v=abcdefghijk', 'JA'],
  ['https://www.youtube.com/watch?v=abcdefghijkこれすごい', 'JA'],
  ['@example_viewer_name ありがとう', 'JA'],
  ['楽しかった #ExampleStreamTag2026', 'JA'],
  ['@さくら hi there', 'OTHER'],
  ['@example_viewer_name 감사합니다', 'KO'],
  ['look at this https://example.com/abc', 'OTHER'],
  // 笑いではない「w」
  ['wow that was great', 'OTHER'],
  ['see www.example.com', 'OTHER'],
  ['I watched 最高 yesterday ww', 'OTHER'],
  ['你好世界www', 'ZH'],
  // 中国語は中国語のまま
  ['主播加油', 'ZH'],
  ['太可爱了', 'ZH'],
  ['這個好好笑', 'ZH'],
  ['今天最高温度', 'ZH'],
  ['大家好(￣▽￣)ノ', 'ZH'],
  ['你の名字', 'ZH'],
  // 漢字やかなが混ざった韓国語は韓国語のまま
  ['안녕하세요 神だ', 'KO'],
  ['Hello world', 'OTHER'],
  ['I watched 最高 yesterday', 'OTHER'],
  ['hola', 'OTHER'],
  // 日本語が少し混ざっただけの英語は、英語として扱う
  ['hello は', 'OTHER'],
  ['I love アニメ so much', 'OTHER'],
  // 文字を含まない
  ['👍👍', 'OTHER'],
])

testTable('翻訳しないコメント', shouldSkip, [
  ['👍👍', true],
  ['8888', true],
  ['ｗｗｗｗ', true],
  ['wwwwww', true],
  ['ww!?', true],
  ['wow', false],
  ['w/ friends', false],
  ['!?', true],
  ['https://example.com/abc', true],
  ['@bob', true],
  ['#tag', true],
  ['https://example.com/abc 見て', false],
  ['Hello world', false],
  ['@bob hi there', false],
  ['안녕하세요', false],
])

testTable('訳文の整形', cleanLLMOutput, [
  // 余計なものがない訳文は変えない
  ['こんにちは', 'こんにちは'],
  ['  こんにちは\n', 'こんにちは'],
  // モデルが付け足す文字列を取り除く
  ['こんにちは<|im_end|>', 'こんにちは'],
  ['こんにちは\nuser hello', 'こんにちは'],
  ['こんにちは（注：挨拶）', 'こんにちは'],
  ['こんにちは (Note: greeting)', 'こんにちは'],
  ['こんにちは Wait, maybe', 'こんにちは'],
  ['翻訳: こんにちは', 'こんにちは'],
  ['Here is the translation: Hello', 'Hello'],
  ['「こんにちは」', 'こんにちは'],
  ['"こんにちは"', 'こんにちは'],
  ['<think></think>\nこんにちは', 'こんにちは'],
  // 思考過程は中身ごと取り除く
  ['<think>Okay, translate this.</think>\nこんにちは', 'こんにちは'],
  ['<think>\nLet me check.\n「やあ」かな\n</think>\n\nこんにちは', 'こんにちは'],
  ['Okay, translate this.</think>\nこんにちは', 'こんにちは'],
  ['こんにちは<think>Is this right?', 'こんにちは'],
  // 思考過程だけの応答は空にする（呼び出し側で「応答が空」のエラーになる）
  ['<think>Okay, translate this.</think>', ''],
  ['<think>Okay, the user said', ''],
  ['こんにちは<|im_end|><|im_start|>user\nhello', 'こんにちは'],
  ['こんにちはuser\nhello', 'こんにちは'],
  ['こんにちは! 😀 Let me check', 'こんにちは! 😀'],
  ['Hello\nUser: hi', 'Hello'],
  ['Hello<|im_end|>\n<|im_start|>user\nhi', 'Hello'],
  ['Hello!\n\nWait, the user said hello', 'Hello!'],
  // 訳文の一部である英語は残す
  ['The system is down', 'The system is down'],
  ['Every user can join', 'Every user can join'],
  ['System is down', 'System is down'],
  ['That was great, I think', 'That was great, I think'],
  ["Thanks! I'll come again", "Thanks! I'll come again"],
  ['Oh! Wait, what?', 'Oh! Wait, what?'],
  ['Please let me know', 'Please let me know'],
  ['このゲームの system は最高', 'このゲームの system は最高'],
  ['Here is the schedule, we start at 10:30', 'Here is the schedule, we start at 10:30'],
  ["Here's the thing: I love this game", "Here's the thing: I love this game"],
  ['翻訳機能すごい！配信は10:30から', '翻訳機能すごい！配信は10:30から'],
  ['今日のゲーム（注目の新作）楽しみ', '今日のゲーム（注目の新作）楽しみ'],
  ['I bought it (notebook PC) yesterday', 'I bought it (notebook PC) yesterday'],
  ['He said "hello"', 'He said "hello"'],
  ['「おはよう」と言ってた', '「おはよう」と言ってた'],
  ['「おはよう」「こんばんは」', '「おはよう」「こんばんは」'],
  // ラベルや引用符の、ほかの形
  ['翻訳結果：こんにちは', 'こんにちは'],
  ['日本語訳: 「こんにちは」', 'こんにちは'],
  ['Japanese translation: こんにちは', 'こんにちは'],
  ["Here's the Japanese translation of the message:\n\nこんにちは", 'こんにちは'],
  ['Translation (Japanese): "こんにちは"', 'こんにちは'],
  ['『「こんにちは」』', 'こんにちは'],
  // 整形で空になる応答は、元の応答を返す
  ['翻訳:', '翻訳:'],
])

testTable('韓国の配信の俗語を標準の言い方に直す', expandKoreanSlang, [
  ['방종이냐', '방송 종료이냐'],
  ['오늘 노방종', '오늘 방송 종료 없이 계속 방송'],
  ['낭만은 ㅇㅈ', '낭만은 인정'],
  ['ㅇㅈㄹ', '이 지랄'],
  // 一覧にない子音の並びと、ふつうの韓国語は変えない
  ['ㅇㅈㅋㅋ', 'ㅇㅈㅋㅋ'],
  ['ㅋㅋㅋ 안녕하세요', 'ㅋㅋㅋ 안녕하세요'],
])

test('韓国語の用語集: コメントに出る語だけを、重ねずに選ぶ', () => {
  assert.deepEqual(findGlossaryTerms('별풍선 감사 ㅇㅈ ㅇㅈ'), [['별풍선', 'スターバルーン'], ['ㅇㅈ', 'わかる']])
  assert.deepEqual(findGlossaryTerms('노방종'), [['노방종', '配信を終わらせず続けること']])
  assert.deepEqual(findGlossaryTerms('안녕하세요 ㅇㅈㅋㅋ'), [])
})
