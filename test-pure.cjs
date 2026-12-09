// Test harness: load client.js with stubbed module table, exercise _pure.
const path = require('path')

let definition = null
global.window = {
  __ModuleLoader__: { load (def) { definition = def } },
}
global.Node = { TEXT_NODE: 3 }
global.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} }

require(path.join(__dirname, 'client.js'))

if (definition === null) throw new Error('client.js did not register with __ModuleLoader__')

const noop = () => {}
const stubReact = {
  createElement: (...a) => ({ type: a[0], props: a[1] }),
  useState: (v) => [typeof v === 'function' ? v() : v, noop],
  useEffect: noop,
  useRef: () => ({ current: null }),
  useCallback: (fn) => fn,
}
const mod = definition.factory((id) => {
  if (id === 'react') return stubReact
  if (id === 'react-dom') return { createPortal: (el) => el }
  throw new Error('unexpected require: ' + id)
})
const P = mod._pure

const SETTINGS = {
  indentUnit: 2,
  autoRenumber: true,
  orderedStyles: ['arabic', 'letter', 'circle', 'paren', 'greek', 'arabic'],
  bulletStyles: ['-', '*', '+', '•', '○', '▪'],
}

let failures = 0
let passes = 0
const eq = (actual, expected, label) => {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) {
    failures += 1
    console.error(`FAIL ${label}\n  actual   ${a}\n  expected ${b}`)
  } else {
    passes += 1
    console.log(`ok   ${label}`)
  }
}
const ok = (cond, label) => {
  if (cond !== true) {
    failures += 1
    console.error(`FAIL ${label}`)
  } else {
    passes += 1
    if (!label.startsWith('fuzz')) console.log(`ok   ${label}`)
  }
}
const apply = (text, plan) => text.slice(0, plan.start) + plan.text + text.slice(plan.end)

// --- renderOrderedCore ---
eq(P.renderOrderedCore('arabic', 3), '3.', 'render arabic')
eq(P.renderOrderedCore('letter', 1), 'a.', 'render letter 1')
eq(P.renderOrderedCore('letter', 27), 'aa.', 'render letter 27')
eq(P.renderOrderedCore('greek', 3), 'γ.', 'render greek')
eq(P.renderOrderedCore('paren', 12), '(12)', 'render paren')
eq(P.renderOrderedCore('circle', 3), '③', 'render circle 3')

// --- parseItem: every style ---
eq(P.parseItem('1. a'), { indent: '', indentLen: 0, ordered: true, num: 1, style: 'arabic', bullet: '-', coreLen: 2, rest: ' a', emptyItem: false }, 'parse arabic')
eq(P.parseItem('b. x'), { indent: '', indentLen: 0, ordered: true, num: 2, style: 'letter', bullet: '-', coreLen: 2, rest: ' x', emptyItem: false }, 'parse letter')
eq(P.parseItem('α. x'), { indent: '', indentLen: 0, ordered: true, num: 1, style: 'greek', bullet: '-', coreLen: 2, rest: ' x', emptyItem: false }, 'parse greek')
eq(P.parseItem('(4) x'), { indent: '', indentLen: 0, ordered: true, num: 4, style: 'paren', bullet: '-', coreLen: 3, rest: ' x', emptyItem: false }, 'parse paren')
eq(P.parseItem('③ x'), { indent: '', indentLen: 0, ordered: true, num: 3, style: 'circle', bullet: '-', coreLen: 1, rest: ' x', emptyItem: false }, 'parse circle')
eq(P.parseItem('- x'), { indent: '', indentLen: 0, ordered: false, num: null, style: 'arabic', bullet: '-', coreLen: 1, rest: ' x', emptyItem: false }, 'parse bullet')
eq(P.parseItem('plain'), null, 'parse non-item')

// --- renumberPlan: per-level styles ---
{
  const text = '1. a\n  1. x\n    1. y\n2. b'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(apply(text, plan), '1. a\n  a. x\n    ① y\n2. b', 'renumber normalizes to level styles')
}
{
  const text = '1. a\n  3. x\n2. b'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(apply(text, plan), '1. a\n  a. x\n2. b', 'renumber L2 letter style')
}
{
  const text = '5. a\n6. b'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(apply(text, plan), '1. a\n2. b', 'renumber reset to 1')
}
{
  const text = '1. a\n  a. x\n  a. y\n2. b'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(apply(text, plan), '1. a\n  a. x\n  b. y\n2. b', 'renumber letter sequence')
}
{
  const text = '1. a\n    9. deep\n2. b'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(apply(text, plan), '1. a\n    ① deep\n2. b', 'renumber L3 circle style') // 4-space indent = level 2
}

// --- continuationPlan ---
{
  // Continuation follows the current line's own style (here arabic at L2).
  const r = P.continuationPlan('1. a\n  1. b', 9, 9, SETTINGS)
  eq({ consume: r.consume, text: r.plan.text }, { consume: true, text: '\n  2. ' }, 'continue keeps line style')
}
{
  const r = P.continuationPlan('a. x', 4, 4, SETTINGS)
  eq(r.plan.text, '\nb. ', 'continue letter next')
}
{
  const r = P.continuationPlan('① x', 3, 3, SETTINGS)
  eq(r.plan.text, '\n② ', 'continue circle next')
}
{
  // Empty item exits by leaving an empty plain line: consecutive breaks can
  // then blank a line after the list.
  const r = P.continuationPlan('1. a\n2. b\n3. ', 13, 13, SETTINGS)
  eq(r.plan, { start: 9, end: 13, text: '\n\n' }, 'empty item exits into empty plain line')
}
{
  // First-line empty item also de-markers in place, keeping the line.
  const r = P.continuationPlan('1. \n2. x', 3, 3, SETTINGS)
  eq(r.plan, { start: 0, end: 3, text: '' }, 'first empty item leaves empty line')
}
{
  // Indented empty item strips indent and marker together.
  const r = P.continuationPlan('1. a\n  1. ', 9, 9, SETTINGS)
  eq(r.plan, { start: 4, end: 10, text: '\n\n' }, 'indented empty item clears prefix')
}
eq(P.continuationPlan('plain', 1, 1, SETTINGS).consume, false, 'plain line not consumed')

// --- backspacePlan: whole-marker deletion / level promotion ---
{
  const r = P.backspacePlan('1. a\n2. bc', 8, SETTINGS)
  eq({ consume: r.consume, plan: r.plan, mode: r.mode }, { consume: true, plan: { start: 5, end: 8, text: '' }, mode: 'delete' }, 'backspace deletes marker only')
}
{
  const r = P.backspacePlan('1. a\n2. ', 8, SETTINGS)
  eq({ consume: r.consume, plan: r.plan, mode: r.mode }, { consume: true, plan: { start: 4, end: 8, text: '' }, mode: 'exit' }, 'backspace empty item joins previous')
}
eq(P.backspacePlan('1. abc', 3, SETTINGS).consume, true, 'backspace at marker end')
eq(P.backspacePlan('1. abc', 5, SETTINGS).consume, false, 'backspace mid-content native')
eq(P.backspacePlan('plain', 3, SETTINGS).consume, false, 'backspace plain native')

// --- togglePlan: level styles + on/off cycling ---
eq(apply('a\nb', P.togglePlan('a\nb', 0, 1, 'ordered', SETTINGS).plan), '1. a\n2. b', 'toggle ordered on L1')
eq(apply('1. a\n2. b', P.togglePlan('1. a\n2. b', 0, 1, 'ordered', SETTINGS).plan), 'a\nb', 'toggle ordered off')
eq(apply('a\n  b', P.togglePlan('a\n  b', 0, 1, 'ordered', SETTINGS).plan), '1. a\n  a. b', 'toggle ordered per level')
eq(apply('x', P.togglePlan('x', 0, 0, 'bullet', SETTINGS).plan), '- x', 'toggle bullet on')
eq(apply('- x', P.togglePlan('- x', 0, 0, 'bullet', SETTINGS).plan), 'x', 'toggle bullet off')
eq(apply('* x', P.togglePlan('* x', 0, 0, 'bullet', SETTINGS).plan), 'x', 'toggle any bullet off')
eq(apply('1. x', P.togglePlan('1. x', 0, 0, 'bullet', SETTINGS).plan), '- x', 'ordered to bullet')

// --- togglePlan with a caret: the caret keeps its content offset ---
{
  // 'hello| world' → ordered: the plan replaces up to the caret and its
  // text ends at the caret's content offset (plan.start + plan.text.length
  // is where insertText parks the caret — the same content character).
  const text = 'hello world'
  const { pre, plan } = P.togglePlan(text, 0, 0, 'ordered', SETTINGS, 5)
  eq(pre, null, 'caret toggle: no pre edit when nothing trails')
  eq(apply(text, plan), '1. hello world', 'caret toggle ordered: text')
  eq(plan.end, 5, 'caret toggle: replacement ends at the caret')
  eq(plan.start + plan.text.length, 8, 'caret toggle: caret after "hello" (same character)')
}
{
  // The reported repro: press the toggle shortcuts repeatedly; the caret
  // must keep its content offset through the whole on/off cycle.
  let text = 'hello world'
  let caret = 5 // right after 'hello'
  const step = (kind) => {
    const { pre, plan } = P.togglePlan(text, 0, 0, kind, SETTINGS, caret)
    eq(pre, null, 'cycle: single edit each press')
    text = apply(text, plan)
    caret = plan.start + plan.text.length
  }
  step('ordered')
  eq(text, '1. hello world', 'cycle 1: ordered on')
  eq(caret, 8, 'cycle 1: caret keeps content offset')
  step('bullet')
  eq(text, '- hello world', 'cycle 2: ordered → bullet')
  eq(caret, 7, 'cycle 2: caret keeps content offset')
  step('bullet')
  eq(text, 'hello world', 'cycle 3: bullet off')
  eq(caret, 5, 'cycle 3: caret back on the original character')
  step('bullet')
  eq(text, '- hello world', 'cycle 4: bullet on')
  eq(caret, 7, 'cycle 4: caret keeps content offset')
}
{
  // Caret inside the marker/indent clamps to the new marker end.
  const { plan } = P.togglePlan('1. abc', 0, 0, 'bullet', SETTINGS, 2)
  eq(apply('1. abc', plan), '- abc', 'caret inside marker: converts')
  eq(plan.start + plan.text.length, 2, 'caret inside marker: parks after new marker')
}
{
  // Toggle under an existing ordered block: the number continues (3.) in
  // the SAME edit — the auto-renumber reaction would otherwise re-edit the
  // draft and drag the caret to its own replacement end.
  const text = '1. a\n2. b\nx'
  const { pre, plan } = P.togglePlan(text, 2, 2, 'ordered', SETTINGS, 11)
  eq(pre, null, 'toggle under list: single edit')
  eq(apply(text, plan), '1. a\n2. b\n3. x', 'toggle under list: numbering continues')
  eq(plan.start + plan.text.length, 14, 'toggle under list: caret stays at line end')
  eq(P.renumberPlan(apply(text, plan), SETTINGS), null, 'toggle under list: reaction has nothing left')
}
{
  // Toggling beside a suspended hand-written single item merges it into
  // the block: the plan reaches back over the predecessor line, the caret
  // target is unaffected.
  const text = 'a. x\nz'
  const { pre, plan } = P.togglePlan(text, 1, 1, 'ordered', SETTINGS, 6)
  eq(pre, null, 'predecessor merge: single edit')
  eq(apply(text, plan), '1. x\n2. z', 'predecessor merges and renumbers')
  eq(plan.start + plan.text.length, 9, 'predecessor merge: caret at line end')
}
{
  // Toggling OFF mid-block splits the list: the two-item tail renumbers
  // through `pre` (applied first), keeping the caret on its line.
  const text = '1. a\n2. b\n3. c\n4. d'
  const { pre, plan } = P.togglePlan(text, 1, 1, 'ordered', SETTINGS, 8)
  ok(pre !== null, 'tail renumber goes through pre')
  eq(apply(apply(text, pre), plan), '1. a\nb\n1. c\n2. d', 'tail renumbers to 1., 2.')
  eq(plan.start + plan.text.length, 5, 'tail: caret lands after "b"')
  ok(pre.start >= plan.end, 'tail: pre edits after the caret span')
}
{
  // Inserting an item BETWEEN two ordered items: the later sibling shifts
  // through `pre`, the caret keeps its offset on the inserted line.
  const text = '1. a\nx\n2. b'
  const { pre, plan } = P.togglePlan(text, 1, 1, 'ordered', SETTINGS, 6)
  ok(pre !== null, 'between items: later sibling shifts via pre')
  eq(apply(apply(text, pre), plan), '1. a\n2. x\n3. b', 'between items: full block renumbers')
  eq(plan.start + plan.text.length, 9, 'between items: caret after "x"')
  eq(P.renumberPlan(apply(apply(text, pre), plan), SETTINGS), null, 'between items: reaction idle')
}

// --- indentPlan: level styles follow the shift ---
eq(apply('1. a', P.indentPlan('1. a', 0, 0, 1, SETTINGS)), '  a. a', 'indent demotes to L2 letter')
eq(apply('  a. a', P.indentPlan('  a. a', 0, 0, -1, SETTINGS)), '1. a', 'outdent promotes to L1 arabic')
eq(apply('1. a\n2. b', P.indentPlan('1. a\n2. b', 0, 1, 1, SETTINGS)), '  a. a\n  b. b', 'indent block renumbers as L2')
eq(apply('- x', P.indentPlan('- x', 0, 0, 1, SETTINGS)), '  * x', 'indent bullet follows level symbol')
eq(P.indentPlan('plain', 0, 0, 1, SETTINGS), null, 'indent plain line skipped')
eq(apply('1. a\nplain\n2. b', P.indentPlan('1. a\nplain\n2. b', 0, 2, 1, SETTINGS)), '  a. a\nplain\n  a. b', 'indent separate blocks number independently')
eq(apply('1. a\n  9. x\n2. b', P.indentPlan('1. a\n  9. x\n2. b', 1, 1, 1, SETTINGS)), '1. a\n    ① x\n2. b', 'indent nested item shifts two levels')

// --- indentPlan with a caret: level change keeps the caret position ---
{
  // Caret mid-content ('a'|bc): Tab demotes the line and the caret stays
  // between a and bc — the plan text ends exactly at the caret's content
  // offset (plan.start + plan.text.length is the new caret).
  const text = '1. a\n2. abc'
  const plan = P.indentPlan(text, 1, 1, 1, SETTINGS, 9)
  eq(apply(text, plan), '1. a\n  a. abc', 'caret Tab: line demotes')
  eq(plan.end, 9, 'caret Tab: replacement ends at the caret')
  eq(plan.start + plan.text.length, 11, 'caret Tab: new caret = same content offset (a|bc)')
}
{
  const text = '  a. abc'
  const plan = P.indentPlan(text, 0, 0, -1, SETTINGS, 7)
  eq(apply(text, plan), '1. abc', 'caret Shift+Tab: line promotes')
  eq(plan.start + plan.text.length, 5, 'caret Shift+Tab: new caret = same content offset (a|bc)')
}
{
  // Caret between marker and space: content offset clamps to 0, caret lands
  // right after the new marker.
  const text = '1. a'
  const plan = P.indentPlan(text, 0, 0, 1, SETTINGS, 2)
  eq(apply(text, plan), '  a. a', 'caret inside marker: clamps to marker end')
  eq(plan.start + plan.text.length, 5, 'caret inside marker: new caret after new marker')
}
{
  // Collapsed scope stops at the caret line; the following sibling renumbers
  // through the auto-renumber reaction instead of this plan.
  const text = '1. a\n2. b\n3. c'
  const plan = P.indentPlan(text, 1, 1, 1, SETTINGS, 6)
  eq(apply(text, plan), '1. a\n  a. b\n3. c', 'caret Tab: later sibling left to auto-renumber')
}

// --- line helpers ---
eq(P.lineBounds('ab\ncd\nef', 4), { start: 3, end: 5 }, 'lineBounds')
eq(P.lineRange('ab\ncd\nef', 1, 2), { start: 3, end: 8 }, 'lineRange')

// --- arrowJump: marker prefix is one hop for ← / → ---
eq(P.arrowJump('1. abc', 3, -1), 0, '← from marker right to line start in one hop')
eq(P.arrowJump('1. abc', 0, 1), 3, '→ from line start past marker in one hop')
eq(P.arrowJump('1. abc', 2, -1), null, '← mid-content native')
eq(P.arrowJump('1. abc', 3, 1), null, '→ from marker right native')
eq(P.arrowJump('1. abc', 0, -1), null, '← from line start native')
eq(P.arrowJump('plain', 2, -1), null, 'plain line has no marker hop')
eq(P.arrowJump('  - x', 4, -1), 0, '← hop covers indent plus bullet')
eq(P.arrowJump('  - x', 0, 1), 4, '→ hop lands after bullet and indent')
eq(P.arrowJump('1. a\n  b. x', 10, -1), 5, '← on L2 jumps to that line start')
eq(P.arrowJump('(12) x', 5, -1), 0, '← hop over paren marker')

// --- marker-scope plans: replacement ends at the marker, not the line end ---
{
  const { pre, plan } = P.togglePlan('task text here', 0, 0, 'bullet', SETTINGS)
  eq(pre, null, 'toggle plain: no pre edit')
  eq({ start: plan.start, end: plan.end, text: plan.text }, { start: 0, end: 0, text: '- ' }, 'toggle plain replaces only the prefix')
}
{
  const plan = P.indentPlan('1. a\n2. b', 0, 1, 1, SETTINGS)
  eq({ end: plan.end, text: plan.text }, { end: 8, text: '  a. a\n  b. ' }, 'indent block ends at last marker')
}

// --- meaningless-text filter ---
eq(P.meaninglessText('策划四百'), true, 'meaningless: too short')
eq(P.meaninglessText('啊啊啊啊啊啊啊'), true, 'meaningless: single repeated char')
eq(P.meaninglessText('123456789'), true, 'meaningless: digits only')
eq(P.meaninglessText('!!!!????####'), true, 'meaningless: symbols only')
eq(P.meaninglessText('asdfasdf'), true, 'meaningless: repeated fragment')
eq(P.meaninglessText('策划四百策划四百'), true, 'meaningless: repeated CJK fragment')
eq(P.meaninglessText('帮我写一份周报，包含本周进展和下周计划'), false, 'meaningful CJK passes')
eq(P.meaninglessText('Write a weekly report with progress and plans'), false, 'meaningful EN passes')

// ====================================================================
// Regression & adversarial suite (2026-11 round)
// ====================================================================

// --- renderOrderedCore: alphabet math and overflow fallbacks ---
eq(P.renderOrderedCore('letter', 26), 'z.', 'letter 26')
eq(P.renderOrderedCore('letter', 27), 'aa.', 'letter 27 rolls to aa')
eq(P.renderOrderedCore('letter', 28), 'ab.', 'letter 28')
eq(P.renderOrderedCore('letter', 52), 'az.', 'letter 52')
eq(P.renderOrderedCore('letter', 702), 'zz.', 'letter 702 bijective base-26')
eq(P.renderOrderedCore('greek', 24), 'ω.', 'greek 24')
eq(P.renderOrderedCore('greek', 25), '25.', 'greek beyond ω falls back to arabic')
eq(P.renderOrderedCore('circle', 20), '⑳', 'circle 20')
eq(P.renderOrderedCore('circle', 21), '㉑', 'circle 21 second range')
eq(P.renderOrderedCore('circle', 50), '㊿', 'circle 50 last')
eq(P.renderOrderedCore('circle', 51), '51.', 'circle beyond 50 falls back')
eq(P.renderOrderedCore('arabic', 0), '0.', 'arabic 0 renders as-is')
eq(P.renderOrderedCore('arabic', -2), '-2.', 'arabic negative renders as-is')
eq(P.renderOrderedCore('arabic', 1.5), '1.5.', 'arabic non-integer renders as-is')
eq(P.renderOrderedCore('unknown', 3), '3.', 'unknown style falls back to arabic')

// --- parseItem: every accepted shape plus look-alike rejections ---
eq(P.parseItem('1) x'), { indent: '', indentLen: 0, ordered: true, num: 1, style: 'arabic', bullet: '-', coreLen: 2, rest: ' x', emptyItem: false }, 'parse arabic close paren')
eq(P.parseItem('12. x').coreLen, 3, 'parse two-digit arabic coreLen')
eq(P.parseItem('A. x').num, 1, 'parse uppercase letter normalizes to 1')
eq(P.parseItem('Z. x').num, 26, 'parse letter Z is 26')
eq(P.parseItem('1.').emptyItem, true, 'bare marker is an empty item')
eq(P.parseItem('- ').emptyItem, true, 'bare bullet is an empty item')
eq(P.parseItem('(12)').emptyItem, true, 'bare paren marker empty item')
eq(P.parseItem('①').emptyItem, true, 'bare circled marker empty item')
eq(P.parseItem('1.x'), null, 'marker without spacing is not an item')
eq(P.parseItem('--'), null, 'double dash is not an item')
eq(P.parseItem('--x'), null, 'double dash prefix rejected')
eq(P.parseItem('– x').bullet, '–', 'en dash bullet accepted')
eq(P.parseItem('0. x').num, 0, 'zero parses as item (renumber fixes it)')
eq(P.parseItem('\t1. x').indentLen, 1, 'tab indent counts one char')
eq(P.parseItem('      1. x').indentLen, 6, 'six-space indent')

// --- renumberPlan: never fights the user, normalizes multi-item blocks ---
eq(P.renumberPlan('5. x', SETTINGS), null, 'lone hand-numbered item untouched')
eq(P.renumberPlan('5. x\nplain', SETTINGS), null, 'plain neighbor does not form a block')
eq(P.renumberPlan('- x\n- y', SETTINGS), null, 'bullets untouched by auto renumber')
eq(apply('1. a\nb. x\n2. c', P.renumberPlan('1. a\nb. x\n2. c', SETTINGS)), '1. a\n2. x\n3. c', 'mixed styles normalized in one block')
eq(apply('0. a\n0. b', P.renumberPlan('0. a\n0. b', SETTINGS)), '1. a\n2. b', 'zero numbers renumbered')
{
  // Marker-scope shape: replacement ends at the last marker, text carries
  // full lines between but only the marker prefix of the last line.
  const plan = P.renumberPlan('5. a\n9. b', SETTINGS)
  eq({ start: plan.start, end: plan.end, text: plan.text }, { start: 0, end: 8, text: '1. a\n2. ' }, 'renumber plan marker scope')
}

// --- onlyMarkerEdit: hand marker edits suspend auto-renumber ---
eq(P.onlyMarkerEdit('1. a', '1. a'), true, 'identical drafts are marker-only')
eq(P.onlyMarkerEdit('1. a', '2. a'), true, 'hand digit edit suspended')
eq(P.onlyMarkerEdit('12. a', '1. a'), true, 'hand digit delete suspended')
eq(P.onlyMarkerEdit('1. a\n2. b', '1. a\n3. b'), true, 'later-line digit edit suspended')
eq(P.onlyMarkerEdit('1. a', '1. ab'), false, 'content edit renumbers')
eq(P.onlyMarkerEdit('1. a\n2. b', '1. a\n2. c'), false, 'later-line content edit renumbers')
eq(P.onlyMarkerEdit('a\nb', 'a\nb\nc'), false, 'line insertion is not a marker edit')
eq(P.onlyMarkerEdit('a\n1. x', 'a\nx'), false, 'marker deletion is not a marker edit')

// --- continuationPlan: every style, selection, exit join ---
eq(P.continuationPlan('- a\n- b', 4, 4, SETTINGS).plan.text, '\n- ', 'continue bullet')
eq(P.continuationPlan('(3) x', 5, 5, SETTINGS).plan.text, '\n(4) ', 'continue paren')
eq(P.continuationPlan('α. x', 4, 4, SETTINGS).plan.text, '\nβ. ', 'continue greek')
eq(P.continuationPlan('z. x', 4, 4, SETTINGS).plan.text, '\naa. ', 'continue letter rolls over')
eq(P.continuationPlan('1. abc', 2, 5, SETTINGS).plan, { start: 2, end: 5, text: '\n2. ' }, 'continue replaces selection')
eq(P.continuationPlan('1. abc', 5, 5, SETTINGS).plan, { start: 5, end: 5, text: '\n2. ' }, 'continue splits at caret')
eq(P.continuationPlan('1. ', 3, 3, SETTINGS).plan, { start: 0, end: 3, text: '' }, 'exit only item empties draft')
eq(P.continuationPlan('1. a\n2. \n3. b', 8, 8, SETTINGS).plan, { start: 4, end: 8, text: '\n\n' }, 'exit middle empty item')
// Exit collapses a following blank run so the visual matches a fresh exit.
eq(P.continuationPlan('1. a\n2. \n\n', 8, 8, SETTINGS).plan, { start: 4, end: 10, text: '\n\n' }, 'exit collapses one trailing blank')
eq(P.continuationPlan('1. a\n2. \n\n\n', 8, 8, SETTINGS).plan, { start: 4, end: 11, text: '\n\n' }, 'exit collapses a blank run')
eq(apply('1. a\n2. \n\n\nX', P.continuationPlan('1. a\n2. \n\n\nX', 8, 8, SETTINGS).plan), '1. a\n\n\nX', 'exit before content keeps content, drops extra blanks')

// --- backspacePlan: marker-only deletion shapes ---
eq(P.backspacePlan('1.', 2, SETTINGS).plan, { start: 0, end: 2, text: '' }, 'bare marker deleted whole')
eq(apply('1.\tx', P.backspacePlan('1.\tx', 3, SETTINGS).plan), 'x', 'tab spacing deleted with marker')
eq(apply('1. x', P.backspacePlan('1. x', 2, SETTINGS).plan), 'x', 'caret between marker and space deletes both')
eq(P.backspacePlan('1. a\n2. bc', 9, SETTINGS).consume, false, 'caret in content native')

// --- backspacePlan: level promotion (L2+ marker backspace promotes a level) ---
{
  const r = P.backspacePlan('1. a\n  b. x', 10, SETTINGS)
  eq({ consume: r.consume, mode: r.mode }, { consume: true, mode: 'promote' }, 'L2 marker backspace promotes')
  eq(apply('1. a\n  b. x', r.plan), '1. a\n2. x', 'user example: b. promotes to 2.')
}
eq(apply('  b. x', P.backspacePlan('  b. x', 5, SETTINGS).plan), '1. x', 'lone L2 promotes to 1.')
eq(apply('  - x', P.backspacePlan('  - x', 4, SETTINGS).plan), '- x', 'L2 bullet promotes to L1 symbol')
eq(apply('    - x', P.backspacePlan('    - x', 6, SETTINGS).plan), '  * x', 'L3 bullet promotes to L2 symbol')
eq(apply('1. a\n  b. x\n    ① y', P.backspacePlan('1. a\n  b. x\n    ① y', 18, SETTINGS).plan), '1. a\n  a. x\n  b. y', 'L3 promotes to L2 and sibling renumbers')
eq(apply('1. a\n  b. x\n9. c', P.backspacePlan('1. a\n  b. x\n9. c', 10, SETTINGS).plan), '1. a\n2. x\n9. c', 'promote scope stops at the caret line')
eq(P.backspacePlan('1. a\n  b. x', 7, SETTINGS).mode, 'none', 'caret mid-marker is native')

// --- promote covers EMPTY level-2+ items (fresh Tab-indented marker lines) ---
{
  // The reported flow: '1. xxx' → Shift+Enter → Tab gives an empty L2 marker
  // line; Backspace at its marker must promote it to an empty L1 item.
  const r = P.backspacePlan('1. a\n  b. ', 9, SETTINGS)
  eq({ consume: r.consume, mode: r.mode }, { consume: true, mode: 'promote' }, 'empty L2 item promotes (user flow)')
  eq(apply('1. a\n  b. ', r.plan), '1. a\n2. ', 'empty L2 b. promotes to empty 2.')
}
{
  const r = P.backspacePlan('1. a\n  - ', 9, SETTINGS)
  eq(r.mode, 'promote', 'empty L2 bullet promotes, not exits')
  eq(apply('1. a\n  - ', r.plan), '1. a\n- ', 'empty L2 bullet promotes to L1 symbol')
}
eq(P.backspacePlan('1. a\n2. ', 8, SETTINGS).mode, 'exit', 'empty L1 item still exits')

// --- promote trigger: any non-zero indent, even off the unit grid ---
{
  // Hand-typed 2-space child under a 4-space unit: must still promote.
  const S4 = { ...SETTINGS, indentUnit: 4 }
  const r = P.backspacePlan('1. a\n  b. x', 10, S4)
  eq({ consume: r.consume, mode: r.mode }, { consume: true, mode: 'promote' }, 'off-grid 2-space indent promotes under unit 4')
  eq(apply('1. a\n  b. x', r.plan), '1. a\n2. x', 'off-grid promote lands the caret line as L1')
}
{
  const S4 = { ...SETTINGS, indentUnit: 4 }
  eq(apply('      b. x', P.backspacePlan('      b. x', 9, S4).plan), '  1. x', '6-space indent under unit 4 drops one unit to L1')
}

// --- togglePlan: mixed selections, empty lines, subsets ---
eq(apply('1. a\n- b', P.togglePlan('1. a\n- b', 0, 1, 'ordered', SETTINGS).plan), '1. a\n2. b', 'mixed to ordered')
eq(apply('x\n- y', P.togglePlan('x\n- y', 0, 1, 'ordered', SETTINGS).plan), '1. x\n2. y', 'plain and bullet to ordered')
eq(apply('', P.togglePlan('', 0, 0, 'ordered', SETTINGS).plan), '1. ', 'toggle on empty draft starts a list')
eq(apply('1. a\n2. b\n3. c', P.togglePlan('1. a\n2. b\n3. c', 1, 2, 'bullet', SETTINGS).plan), '1. a\n- b\n- c', 'toggle subset keeps other lines')
eq(apply('a. x\nb. y', P.togglePlan('a. x\nb. y', 0, 1, 'ordered', SETTINGS).plan), 'x\ny', 'any ordered kind toggles off')
eq(apply('  x', P.togglePlan('  x', 0, 0, 'bullet', SETTINGS).plan), '  * x', 'toggle keeps existing indent')

// --- indentPlan: level clamps and no-op guard ---
eq(apply('      1. x', P.indentPlan('      1. x', 0, 0, -1, SETTINGS)), '    ① x', 'outdent L3 restyles to L2 circle')
eq(apply('          ▪ x', P.indentPlan('          ▪ x', 0, 0, 1, SETTINGS)), '            ▪ x', 'indent past cap grows indent, marker stays L6')
eq(apply('  - ', P.indentPlan('  - ', 0, 0, 1, SETTINGS)), '    + ', 'indent empty item restyles bullet')
eq(P.indentPlan('1. x', 0, 0, -1, SETTINGS), null, 'outdent at top level is a no-op (native Tab)')
eq(apply('a. x', P.indentPlan('a. x', 0, 0, -1, SETTINGS)), '1. x', 'outdent at top still normalizes style')

// --- lineIndexOf ---
eq(P.lineIndexOf('ab\ncd\nef', 0), 0, 'lineIndexOf 0')
eq(P.lineIndexOf('ab\ncd\nef', 2), 0, 'lineIndexOf newline belongs to its line')
eq(P.lineIndexOf('ab\ncd\nef', 3), 1, 'lineIndexOf next line start')
eq(P.lineIndexOf('ab\ncd\nef', 8), 2, 'lineIndexOf clamps past end')
eq(P.lineIndexOf('', 0), 0, 'lineIndexOf empty text')

// --- meaninglessText: exact boundaries ---
eq(P.meaninglessText('abcdef'), false, 'exactly six chars passes')
eq(P.meaninglessText('abcde'), true, 'five chars too short')
eq(P.meaninglessText('ab cd ef'), false, 'whitespace stripped before measuring')
eq(P.meaninglessText('ababab'), true, 'two-char fragment repeated')
eq(P.meaninglessText('aabbcc'), false, 'six distinct chars not repeated')
eq(P.meaninglessText('一二三四五六'), false, 'six distinct CJK pass')
eq(P.meaninglessText('12345678901234567890'), true, 'digits only however long')

// --- renumber idempotency on tricky inputs ---
for (const text of ['1. a\n1. a\n1. a', '1. a\n  9. b\n    5. c\n2. d', 'a. x\nb. y', '(2) p\n(9) q']) {
  const once = apply(text, P.renumberPlan(text, SETTINGS))
  eq(P.renumberPlan(once, SETTINGS), null, `renumber idempotent: ${JSON.stringify(text)}`)
}

// ====================================================================
// Deterministic fuzz: no planner may throw or produce out-of-range plans
// ====================================================================
{
  let seed = 42
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const PIECES = ['', ' ', 'x', '1.', '2. ', '9. x', 'a. x', 'z. y', '- y', '* ', '• b', 'plain text', '  indent', '(3) z', '① w', 'α. v', '3) q', '\t', '0. zero', '5.']
  const validPlan = (text, plan, label) => {
    if (plan === null) return
    ok(Number.isInteger(plan.start) && Number.isInteger(plan.end), `${label} integer bounds`)
    ok(plan.start >= 0 && plan.end <= text.length && plan.start <= plan.end, `${label} within text`)
    ok(typeof plan.text === 'string', `${label} string payload`)
  }
  const ROUNDS = 400
  for (let n = 0; n < ROUNDS; n++) {
    const lineCount = 1 + Math.floor(rnd() * 8)
    const lines = []
    for (let i = 0; i < lineCount; i++) lines.push(PIECES[Math.floor(rnd() * PIECES.length)])
    const text = lines.join('\n')
    const caret = Math.floor(rnd() * (text.length + 1))
    const a = Math.floor(rnd() * lines.length)
    const b = Math.floor(rnd() * lines.length)
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const kind = rnd() < 0.5 ? 'bullet' : 'ordered'
    const dir = rnd() < 0.5 ? 1 : -1
    let threw = null
    try {
      const r0 = P.renumberPlan(text, SETTINGS)
      validPlan(text, r0, `fuzz renumber #${n}`)
      // Toggle (selection mode or collapsed-caret mode): both plans are
      // in-bounds, pre edits strictly after the caret span, and the final
      // draft is already renumber-converged (the reaction — whose
      // insertText would move the caret — stays idle).
      const tp = P.togglePlan(text, lo, hi, kind, SETTINGS, rnd() < 0.5 ? undefined : caret)
      validPlan(text, tp.pre, `fuzz toggle pre #${n}`)
      validPlan(text, tp.plan, `fuzz toggle #${n}`)
      if (tp.pre !== null) ok(tp.pre.start >= tp.plan.end, `fuzz toggle pre-after-plan #${n}`)
      const toggled = tp.pre === null ? apply(text, tp.plan) : apply(apply(text, tp.pre), tp.plan)
      ok(P.renumberPlan(toggled, SETTINGS) === null, `fuzz toggle reaction-idle #${n}`)
      validPlan(text, P.indentPlan(text, lo, hi, dir, SETTINGS), `fuzz indent #${n}`)
      const cp = P.continuationPlan(text, caret, caret, SETTINGS)
      validPlan(text, cp.plan, `fuzz continue #${n}`)
      const bp = P.backspacePlan(text, caret, SETTINGS)
      validPlan(text, bp.plan, `fuzz backspace #${n}`)
      // Arrow hop: null or an in-bounds offset.
      const hop = P.arrowJump(text, caret, dir)
      ok(hop === null || (hop >= 0 && hop <= text.length), `fuzz arrowJump #${n}`)
      const hopBack = P.arrowJump(text, caret, -dir)
      ok(hopBack === null || (hopBack >= 0 && hopBack <= text.length), `fuzz arrowJump back #${n}`)
      // Caret-mode indent: plan bounds plus a caret that stays inside the
      // resulting text (insertText parks it at end-of-text).
      const cip = P.indentPlan(text, lo, hi, dir, SETTINGS, caret)
      validPlan(text, cip, `fuzz indent caret #${n}`)
      if (cip !== null) {
        const newText = apply(text, cip)
        ok(cip.start + cip.text.length <= newText.length, `fuzz indent caret in-range #${n}`)
      }
      ok(typeof P.onlyMarkerEdit(text, r0 === null ? text : apply(text, r0)) === 'boolean', `fuzz onlyMarkerEdit #${n}`)
      if (r0 !== null) ok(P.renumberPlan(apply(text, r0), SETTINGS) === null, `fuzz renumber idempotent #${n}`)
    } catch (error) {
      threw = error
    }
    ok(threw === null, `fuzz no throw #${n} (${JSON.stringify(text)})`)
  }
  console.log(`ok   fuzz ×${ROUNDS} rounds (planner bounds, idempotency, no-throw)`)
}

// --- seDecision: one Shift+Enter press (unit) ---
{
  const DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
  const d1 = P.seDecision('1. a', 4, 4, DOM, false, SETTINGS)
  eq(d1, { kind: 'insert', renum: true, exited: false, plan: { start: 4, end: 4, text: '\n2. ' } }, 'SE: continue on item line')
  const d2 = P.seDecision('1. a\n2. ', 8, 8, DOM, false, SETTINGS)
  eq(d2, { kind: 'insert', renum: true, exited: true, plan: { start: 4, end: 8, text: '\n\n' } }, 'SE: empty item exits blank-with-caret-below')
  const d3 = P.seDecision('1. a\n\n', 6, 6, DOM, true, SETTINGS)
  eq(d3, { kind: 'insert', renum: false, exited: false, plan: { start: 6, end: 6, text: '\n' } }, 'SE: empty line grows by exactly one')
  const d4 = P.seDecision('plain text', 5, 5, DOM, false, SETTINGS)
  eq(d4.kind, 'native', 'SE: non-empty plain line stays native')
  const d5 = P.seDecision('1. a\n', 5, 5, { anchorBlockEmpty: true, anchorTextAfterContent: false }, false, SETTINGS)
  eq(d5, { kind: 'insert', renum: false, exited: false, plan: { start: 5, end: 5, text: '\n' } }, 'SE: caret in empty block grows blank')
  // Gap reattribution: caret projected onto the empty line's start but
  // anchored past the list line's content → continue the list.
  const d6 = P.seDecision('1. a\n\n', 5, 5, { anchorBlockEmpty: false, anchorTextAfterContent: true }, false, SETTINGS)
  eq(d6.plan.text, '\n2. ', 'SE: reattributed caret continues list under a blank')
  // ...but not right after our own exit edit (exitPending).
  const d7 = P.seDecision('1. a\n\n', 5, 5, { anchorBlockEmpty: false, anchorTextAfterContent: true }, true, SETTINGS)
  eq(d7.kind === 'insert' && d7.renum, false, 'SE: exitPending suppresses reattribution')
}
// apply helper re-declared locally for the sequence harness below.
const applySE = (text, plan) => text.slice(0, plan.start) + plan.text + text.slice(plan.end)

// --- seDecision: full user-sequence regressions (one per reported bug) ---
{
  // Regression (reported flow): 1. a → SE (2.) → SE (exit: blank + caret
  // BELOW the blank) → SE ×3 (one blank per press, caret strictly down).
  const DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
  let st = { text: '1. a', caret: 4, exitPending: false }
  const press = () => {
    const d = P.seDecision(st.text, st.caret, st.caret, DOM, st.exitPending, SETTINGS)
    if (d.kind !== 'insert') throw new Error('expected insert, got ' + d.kind)
    st = {
      text: applySE(st.text, d.plan),
      caret: d.plan.start + d.plan.text.length, // insertion edits park the caret at the end
      exitPending: d.exited === true ? true : st.exitPending,
    }
    return d
  }
  press()
  eq(st, { text: '1. a\n2. ', caret: 8, exitPending: false }, 'seq: continue makes 2.')
  press()
  eq(st, { text: '1. a\n\n', caret: 6, exitPending: true }, 'seq: exit blanks one line, caret below it (never retreats)')
  press()
  eq(st, { text: '1. a\n\n\n', caret: 7, exitPending: true }, 'seq: second blank grows by exactly one (+1, not +2)')
  press()
  press()
  eq(st.text, '1. a\n\n\n\n\n', 'seq: blanks accumulate one per press')
  eq(st.caret, 9, 'seq: caret descends monotonically')
  // Old bug guards: none of the intermediate states ever equal the
  // retreat ("1. a" with caret 4 after the exit) or a +2 jump.
  eq(P.lineBounds('1. a\n\n', 6).start, 6, 'seq: caret line is the trailing empty line')
}
{
  // Regression: user CLICKS back to the list line's end under an existing
  // blank (exitPending cleared by pointerdown) → the list continues.
  const d = P.seDecision('1. a\n\n', 5, 5, { anchorBlockEmpty: false, anchorTextAfterContent: true }, false, SETTINGS)
  eq(applySE('1. a\n\n', d.plan), '1. a\n2. \n', 'seq: clicked list-end continues numbering under blank')
}
{
  // Regression: middle-of-list exit keeps the blank + caret line and the
  // rest of the list intact.
  const DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
  const d = P.seDecision('1. a\n2. \n3. b', 8, 8, DOM, false, SETTINGS)
  eq(applySE('1. a\n2. \n3. b', d.plan), '1. a\n\n\n3. b', 'seq: middle exit leaves blank + caret line, list tail intact')
}
{
  // Regression: caret genuinely ON the blank line (anchor in an empty
  // block) never reatributes to the list line above.
  const d = P.seDecision('1. a\n\n2. b', 5, 5, { anchorBlockEmpty: true, anchorTextAfterContent: false }, false, SETTINGS)
  eq(d.plan.text, '\n', 'seq: blank-line caret grows the blank, does not renumber')
}
{
  // Regression: bullet lists share the whole flow.
  const DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
  let text = '- a'
  let caret = 3
  const press = () => {
    const d = P.seDecision(text, caret, caret, DOM, false, SETTINGS)
    text = applySE(text, d.plan)
    caret = d.plan.start + d.plan.text.length
  }
  press()
  eq(text, '- a\n- ', 'seq: bullet continues')
  press()
  eq(text, '- a\n\n', 'seq: bullet exit blanks + caret below')
  press()
  eq(text, '- a\n\n\n', 'seq: bullet blanks accumulate')
}

{
  // Regression (reported round-2 flow): with OLD blanks still below, moving
  // the caret back to the list line's end and repeating the sequence must
  // land in the SAME state as a fresh round — the exit collapses the blank
  // run instead of stacking onto it.
  const DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
  let st = { text: '1. a\n\n\n', caret: 4, exitPending: false } // old blanks below
  const press = () => {
    const d = P.seDecision(st.text, st.caret, st.caret, DOM, st.exitPending, SETTINGS)
    if (d.kind !== 'insert') throw new Error('expected insert, got ' + d.kind)
    st = {
      text: applySE(st.text, d.plan),
      caret: d.plan.start + d.plan.text.length,
      exitPending: d.exited === true ? true : st.exitPending,
    }
  }
  press()
  eq(st.text, '1. a\n2. \n\n\n', 'seq2: list continues above old blanks')
  press()
  eq(st, { text: '1. a\n\n', caret: 6, exitPending: true }, 'seq2: exit collapses old blanks to the fresh-round state')
}

// --- adversarial-review fixes: first-line collapse, lone-tail renumber, clamps ---
eq(apply('1. \n\n\nfoo', P.continuationPlan('1. \n\n\nfoo', 3, 3, SETTINGS).plan), '\nfoo', 'first-line exit collapses its blank run too')
eq(apply('1. \n\n\n', P.continuationPlan('1. \n\n\n', 3, 3, SETTINGS).plan), '', 'first-line exit on all-blank draft clears it')
{
  const r = P.continuationPlan('1. a\n2. \n3. b', 5, 10, SETTINGS)
  eq(r.plan.end >= 10, true, 'exit replaces a selection extending past the blank run')
}
// --- the exit's lone tail restarts inside the Shift+Enter edit set ---
// (replaces the former exitTailFixPlan helper: the fix now rides the same
// caret-anchored renumber pass, so it can never leave a residual edit)
{
  const text = '1. a\n2. \n3. b'
  const plan = P.continuationPlan(text, 8, 8, SETTINGS).plan
  const after = apply(text, plan)
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS, P.exitLoneLine(after, plan.start + plan.text.length))
  eq(edits.right.length, 1, 'exit: the lone tail rides as a right edit')
  eq(edits.main, plan, 'exit: the caret edit is the exit itself')
  const out = apply(apply(text, edits.right[0]), edits.main)
  eq(out, '1. a\n\n\n1. b', 'exit: lone ordered tail restarts at 1.')
  eq(edits.main.start + edits.main.text.length, 6, 'exit: caret rests on the empty line')
  eq(P.renumberPlan(out, SETTINGS), null, 'exit: the reaction has nothing left')
}
{
  // Earlier AND later lines converge around the caret in ONE gesture (the
  // old either/or pick dropped one of them and the reaction dragged the
  // caret back onto an earlier line).
  const text = '1. a\n① f\n  1. \na. d'
  const plan = P.continuationPlan(text, 14, 14, SETTINGS).plan
  const after = apply(text, plan)
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS, P.exitLoneLine(after, plan.start + plan.text.length))
  const out = apply(apply(text, edits.right[0]), edits.main)
  eq(out, '1. a\n2. f\n\n\n1. d', 'exit: earlier and later lines converge')
  eq(edits.main.start + edits.main.text.length, 11, 'exit: caret stays on the empty line')
  ok(edits.right[0].start >= edits.main.end, 'exit: right edit never overlaps the caret edit')
}
{
  // An already-correct lone tail adds no edit.
  const text = '1. a\n2. \n1. b'
  const plan = P.continuationPlan(text, 8, 8, SETTINGS).plan
  const after = apply(text, plan)
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS, P.exitLoneLine(after, plan.start + plan.text.length))
  eq([edits.right.length, edits.main], [0, plan], 'exit: correct lone tail needs no edit')
  eq(apply(text, edits.main), '1. a\n\n\n1. b', 'exit: correct lone tail stays')
}

// --- caret-anchored edits: Shift+Enter on a hand-written style line ---
{
  const text = '- f\n1) m'
  const plan = P.continuationPlan(text, 8, 8, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  eq(edits.right.length, 0, 'SE: nothing trails the caret')
  eq(edits.main, { start: 4, end: 8, text: '1. m\n2. ' }, 'SE: the earlier line folds into the caret edit')
  eq(apply(text, edits.main), '- f\n1. m\n2. ', 'SE: hand-written "1)" converges')
  eq(edits.main.start + edits.main.text.length, 12, 'SE: caret lands on the NEW line, after its marker')
}
{
  // A lone letter-style item becomes 1./2. with ONE edit (was two, the
  // second one pulling the caret to the text end).
  const text = 'a. x'
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  eq([edits.right.length, edits.main], [0, { start: 0, end: 4, text: '1. x\n2. ' }], 'SE: lone letter item converges in the caret edit')
  eq(edits.main.start + edits.main.text.length, 8, 'SE: caret right after the new marker')
}
{
  // Later items shift through the right edit; the caret edit is the plan.
  const text = '1. a\n2. c'
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  eq(edits.right, [{ start: 4, end: 8, text: '\n3. ' }], 'SE: the later item shifts first')
  eq(edits.main, plan, 'SE: the plan itself is applied last')
  eq(apply(apply(text, edits.right[0]), edits.main), '1. a\n2. \n3. c', 'SE: mid-list continuation lands')
  eq(edits.main.start + edits.main.text.length, 8, 'SE: caret on the new line')
}

// --- toggle OFF: a stripped line may still read as an item ---
eq(apply('- - x', P.togglePlan('- - x', 0, 0, 'bullet', SETTINGS, 4).plan), '- x', 'toggle off: the inner marker is content, not duplicated')
eq(apply('- 1. a', P.togglePlan('- 1. a', 0, 0, 'bullet', SETTINGS, 5).plan), '1. a', 'toggle off: inner ordered marker kept once')
eq(apply('- 1. a', P.togglePlan('- 1. a', 0, 0, 'bullet', SETTINGS).plan), '1. a', 'toggle off (selection): inner ordered marker kept once')
eq(apply('- - x', P.togglePlan('- - x', 0, 0, 'bullet', SETTINGS).plan), '- x', 'toggle off (selection): not a dead key any more')
eq(apply('- 1. a', P.togglePlan('- 1. a', 0, 0, 'bullet', SETTINGS, 2).plan), '1. a', 'toggle off: caret right after the outer marker')
eq(apply('- 5. a', P.togglePlan('- 5. a', 0, 0, 'bullet', SETTINGS).plan), '5. a', 'toggle off: a lone hand number stays')
// Caret right after the OUTER marker of a doubly-marked line: the inner marker is
// rewritten and the content behind the caret survives (it used to be swallowed).
eq(apply('  * * b', P.togglePlan('  * * b', 0, 0, 'bullet', SETTINGS, 4).plan), '  * b', 'toggle off (caret after outer marker): content behind the caret survives')
eq(apply('- 1. b', P.togglePlan('- 1. b', 0, 0, 'bullet', SETTINGS, 2).plan), '1. b', 'toggle off (caret after outer marker): inner number kept')
eq(apply('- - x\n- - y', P.togglePlan('- - x\n- - y', 1, 1, 'bullet', SETTINGS, 9).plan), '- - x\n- y', 'toggle off (caret mid-block): one line only')
eq(apply('- 5. a\n- 6. b', P.togglePlan('- 5. a\n- 6. b', 0, 1, 'bullet', SETTINGS).plan), '1. a\n2. b', 'toggle off: inner numbers converge in the same edit')
{
  const text = '- 5. a\n- 6. b'
  const { pre, plan } = P.togglePlan(text, 1, 1, 'bullet', SETTINGS, 10)
  eq([pre, apply(text, plan)], [null, '- 5. a\n1. b'], 'toggle off (caret): inner marker converges under the caret')
  eq(plan.start + plan.text.length, 10, 'toggle off (caret): caret keeps its content offset')
}

// --- onlyMarkerEdit: whole-line changes are not hand marker edits ---
eq(P.onlyMarkerEdit('1. a\n2. c', '1. a\nb. x\n2. c'), false, 'pasting a whole item line is not a hand marker edit')
eq(P.onlyMarkerEdit('1. a\n2. c', '1. a\n5. x\n2. c'), false, 'pasting a numbered line is not a hand marker edit')
eq(P.onlyMarkerEdit('1. a\n2. b\n3. c', '1. a\n3. c'), false, 'deleting a whole line is not a hand marker edit')
eq(P.onlyMarkerEdit('1. a\n2. b', '1. a\n2. b\n3. c'), false, 'adding a trailing item line is not a hand marker edit')
eq(P.onlyMarkerEdit('1. a\n2. b', '1. a\n3. b'), true, 'hand digit edit is still suspended')

// --- Tab / promote: later siblings converge through `pre` ---
{
  const text = '1. a\n2. b\n3. c'
  const plan = P.indentPlan(text, 1, 1, 1, SETTINGS, 9)
  eq(apply(text, plan), '1. a\n  a. b\n3. c', 'caret Tab: the plan still ends at the caret')
  eq(plan.pre, { start: 10, end: 13, text: '2. ' }, 'caret Tab: the later sibling renumbers through pre')
  ok(plan.pre.start >= plan.end, 'caret Tab: pre never overlaps the caret edit')
  eq(apply(apply(text, plan.pre), plan), '1. a\n  a. b\n2. c', 'caret Tab: pre + plan')
  eq(P.renumberPlan(apply(apply(text, plan.pre), plan), SETTINGS), null, 'caret Tab: the reaction stays idle')
  const back = P.indentPlan('1. a\n  a. b\n2. c', 1, 1, -1, SETTINGS, 11)
  eq(apply(apply('1. a\n  a. b\n2. c', back.pre), back), '1. a\n2. b\n3. c', 'caret Shift+Tab: pre + plan')
  eq(back.pre, { start: 12, end: 15, text: '3. ' }, 'caret Shift+Tab: the later sibling shifts through pre')
  const last = P.indentPlan(text, 2, 2, 1, SETTINGS, 14)
  eq(last.pre, undefined, 'caret Tab on the last item needs no pre')
}
{
  // An off-line caret must never pull a neighbour line into the replacement.
  const plan = P.indentPlan('• w\n  1. l\n(99) deep', 0, 1, 1, SETTINGS, 16)
  eq(apply('• w\n  1. l\n(99) deep', plan), '  * w\n    ① l\n(99) deep', 'caret Tab: off-line caret is clamped to its line')
}
{
  const text = '1. a\n  b. x\n  c. y'
  const plan = P.promotePlan(text, 8, SETTINGS)
  eq(apply(text, plan), '1. a\n2. x\n  c. y', 'promote: the plan stops at the caret line')
  eq(plan.pre, { start: 12, end: 17, text: '  a. ' }, 'promote: the later sibling renumbers through pre')
  ok(plan.pre.start >= plan.end, 'promote: pre never overlaps the caret edit')
  eq(apply(apply(text, plan.pre), plan), '1. a\n2. x\n  a. y', 'promote: pre + plan')
  eq(P.renumberPlan(apply(apply(text, plan.pre), plan), SETTINGS), null, 'promote: the reaction stays idle')
  eq(P.promotePlan('1. a\n  b. ', 9, SETTINGS).pre, undefined, 'promote: no later sibling, no pre')
}

// --- reaction edits: the renumber keeps the caret on the user's line ---
{
  const text = '1. a\n3. c\n4. d'
  const plan = P.renumberPlan(text, SETTINGS)
  eq(P.reactionEdits(text, plan, SETTINGS, 4), [plan, { start: 5, end: 8, text: '2. ' }], 'reaction: caret on the line break before the range → renumber, then re-park after the FIRST marker')
  eq(P.reactionEdits(text, plan, SETTINGS, 5)[1].start + 3, 8, 'reaction: caret on the range start parks after the first marker')
  eq(P.reactionEdits(text, plan, SETTINGS, 2), [plan], 'reaction: a caret before the range does not re-park')
  const tail = '1. a\n3. c\n4. d\nplain'
  const plan2 = P.renumberPlan(tail, SETTINGS)
  const edits2 = P.reactionEdits(tail, plan2, SETTINGS, 19)
  eq(edits2.length, 1, 'reaction: a caret past the range lands in ONE edit')
  eq(apply(tail, edits2[0]), '1. a\n2. c\n3. d\nplain', 'reaction: text converges')
  eq(edits2[0].start + edits2[0].text.length, 19, 'reaction: the caret keeps its content offset')
}

// --- huge hand-written numbers never render scientific notation ---
eq(P.continuationPlan('9'.repeat(21) + '. x', 24, 24, SETTINGS).plan.text, '\n1. ', 'huge hand number continues from 1, not "1e+22."')
{
  // Out-of-range spans are clamped, never produce out-of-bounds plans.
  const r = P.seDecision('1. a', 999, 999, { anchorBlockEmpty: false, anchorTextAfterContent: false }, false, SETTINGS)
  eq(r.plan.start <= 4 && r.plan.end <= 4 + r.plan.text.length, true, 'clamped span stays in bounds')
}

// ====================================================================
// Edit-set properties: every gesture is a set of edits (right ones first,
// the caret edit last). With CJK content the typed characters are exactly
// the CJK run, so content conservation is checkable character by character:
//   - no gesture ever loses or duplicates a typed character;
//   - right edits are in bounds, follow the caret edit, never overlap it;
//   - the caret edit ends inside the resulting draft;
//   - the draft is converged afterwards (the reaction has nothing to do —
//     its own edit would have moved the caret).
// ====================================================================
{
  let seed = 20261123
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const PIECES = ['', ' ', '1. 甲', '2. 乙', '9. 丙', 'a. 丁', 'b. 戊', 'α. 己', '(3) 庚', '① 辛', '3) 壬',
    '- 癸', '* 子', '• 丑', 'plain 寅', '- - 卯', '1. 2. 辰', '- 1. 巳', '- - * 未', '- 1. 2. 午', '  - - 子', '- 5. 丑', '  1. 午', '    - 未', '\t1. 申', '5.', '- ']
  const content = text => (text.match(/[\u4e00-\u9fa5]/g) ?? []).join('')
  const inBounds = (text, plan) => plan !== null && plan !== undefined && Number.isInteger(plan.start)
    && Number.isInteger(plan.end) && plan.start >= 0 && plan.end <= text.length && plan.start <= plan.end
    && typeof plan.text === 'string'
  const applySet = (text, edits, label) => {
    if (edits.right === undefined || edits.main === undefined || edits.main === null) { ok(false, `${label} shape`); return null }
    let cursor = text
    let sane = true
    for (const right of edits.right) {
      if (!inBounds(cursor, right) || right.start < edits.main.end) sane = false
      else cursor = apply(cursor, right)
    }
    if (!sane || !inBounds(cursor, edits.main)) { ok(false, `${label} bounds/overlap ${JSON.stringify(edits)}`); return null }
    const out = apply(cursor, edits.main)
    if (edits.main.start + edits.main.text.length > out.length) { ok(false, `${label} caret past the end`); return null }
    return out
  }
  const preList = plan => (plan !== null && plan !== undefined && plan.pre !== undefined ? [plan.pre] : [])
  const ROUNDS = 600
  let gestures = 0
  for (let n = 0; n < ROUNDS; n += 1) {
    const lineCount = 1 + Math.floor(rnd() * 7)
    const lines = []
    for (let i = 0; i < lineCount; i += 1) lines.push(PIECES[Math.floor(rnd() * PIECES.length)])
    const text = lines.join('\n')
    const caret = Math.floor(rnd() * (text.length + 1))
    const before = content(text)
    let threw = null
    try {
      // Tab only touches its own block: an un-converged neighbour block (the
      // random input) stays as it was, so convergence is asserted for inputs
      // that were converged to begin with.
      const check = (out, label, blockOnly = false) => {
        if (out === null) return
        if (blockOnly && P.renumberPlan(text, SETTINGS) !== null) return
        gestures += 1
        ok(content(out) === before, `${label} keeps every typed character (${JSON.stringify(text)})`,
          `  before ${before} after ${content(out)} via ${JSON.stringify(out)}`)
        ok(P.renumberPlan(out, SETTINGS) === null, `${label} converged`, `  left ${JSON.stringify(P.renumberPlan(out, SETTINGS))} in ${JSON.stringify(out)}`)
      }
      const se = P.seDecision(text, caret, caret, { anchorBlockEmpty: false, anchorTextAfterContent: false }, false, SETTINGS)
      if (se.kind === 'insert' && se.renum) {
        const plan = se.plan
        const after = apply(text, plan)
        const lone = se.exited ? P.exitLoneLine(after, plan.start + plan.text.length) : undefined
        check(applySet(text, P.caretAnchoredEdits(text, plan, SETTINGS, lone), `set SE #${n}`), `set SE #${n}`)
      }
      const bs = P.backspacePlan(text, caret, SETTINGS)
      if (bs.consume) {
        // Like Tab, a promotion renumbers its own block only.
        const edits = bs.mode === 'promote'
          ? { main: bs.plan, right: preList(bs.plan) }
          : P.caretAnchoredEdits(text, bs.plan, SETTINGS)
        check(applySet(text, edits, `set BS #${n}`), `set BS #${n}`, bs.mode === 'promote')
      }
      const line = P.lineIndexOf(text, caret)
      const ip = P.indentPlan(text, line, line, rnd() < 0.5 ? 1 : -1, SETTINGS, caret)
      if (ip !== null) check(applySet(text, { main: ip, right: preList(ip) }, `set Tab #${n}`), `set Tab #${n}`, true)
      const lo = Math.floor(rnd() * lines.length)
      const hi = Math.floor(rnd() * lines.length)
      const tp = P.togglePlan(text, Math.min(lo, hi), Math.max(lo, hi), rnd() < 0.5 ? 'bullet' : 'ordered', SETTINGS,
        rnd() < 0.5 ? undefined : caret)
      check(applySet(text, { main: tp.plan, right: tp.pre === null ? [] : [tp.pre] }, `set toggle #${n}`), `set toggle #${n}`)
    } catch (error) {
      threw = error
    }
    ok(threw === null, `set no throw #${n} (${JSON.stringify(text)})`, String(threw && threw.stack))
  }
  console.log(`ok   edit-set properties ×${ROUNDS} drafts (${gestures} gestures: conservation, bounds, convergence)`)
}

// ====================================================================
// Fenced code blocks (v1.4.3): code is not list material
//
// A fenced code block (``` or ~~~, any indentation, paired the CommonMark
// way) is code from its opening fence to its closing fence inclusive — an
// unclosed fence runs to the end of the draft. Its lines are never list
// items: auto-renumbering leaves them byte for byte, and a gesture whose
// caret (or either end of its selection) rests on one of them is not taken
// over at all.
// ====================================================================
const FENCE_DOM = { anchorBlockEmpty: false, anchorTextAfterContent: false }
const fenced = lines => P.fenceMap(lines).map(width => width >= 0)
/** Offset right after the first occurrence of `needle` in `text`. */
const after = (text, needle) => text.indexOf(needle) + needle.length
/** The paste from the bug report: a code block between a paragraph and a list. */
const REPORTED = [
  '日志片段：',
  '',
  '```',
  '10. exact log ID',
  '20. exact log ID',
  '```',
  '',
  '处理步骤：',
  '1. 第一步',
  '2. 第二步',
].join('\n')

// --- fenceMap: which lines are code ---
eq(fenced(['```', '10. a', '20. b', '```']), [true, true, true, true], 'fence: a backtick block covers its content and both fence lines')
eq(fenced(['~~~', '10. a', '20. b', '~~~']), [true, true, true, true], 'fence: a tilde block')
eq(fenced(['  ```', '10. a', '  ```']), [true, true, true], 'fence: indented fences pair')
eq(fenced(['\t~~~', '10. a', '~~~']), [true, true, true], 'fence: the closing fence may sit at any indentation')
eq(fenced(['```', '10. a']), [true, true], 'fence: an unclosed fence runs to the end of the draft')
eq(fenced(['```', '10. a', '']), [true, true, true], 'fence: a trailing blank line of an unclosed block is code too')
eq(fenced(['``', '10. a', '``']), [false, false, false], 'fence: two characters are not a fence')
eq(fenced(['````', '```', '10. a', '`````']), [true, true, true, true], 'fence: a shorter fence line inside the block is code')
eq(fenced(['`````', '````', '10. a', '```']), [true, true, true, true], 'fence: three closers in a row still do not close five')
eq(fenced(['```', '~~~', '10. a', '```']), [true, true, true, true], 'fence: the other fence character does not close')
eq(fenced(['~~~', '```', '10. a', '~~~']), [true, true, true, true], 'fence: backticks do not close a tilde block')
eq(fenced(['```js', '10. a', '```']), [true, true, true], 'fence: an info string opens a block')
eq(fenced(['```', '10. a', '```js', '20. b', '```']), [true, true, true, true, true], 'fence: a line with an info string does not close')
eq(fenced(['```   ', '10. a']), [true, true], 'fence: whitespace after the marker is still an opening fence')
eq(fenced(['```', 'a', '``` \t']), [true, true, true], 'fence: spaces and tabs after a closing fence are fine')
eq(fenced(['```', 'a', '```\u00a0', '10. a']), [true, true, true, true], 'fence: only spaces and tabs may follow a closing fence — an NBSP does not close (CommonMark 4.5)')
eq(fenced(['~~~', 'a', '~~~\u00a0', '10. a']), [true, true, true, true], 'fence: ...for a tilde block as well')
eq(fenced(['``` foo` bar', '10. a']), [false, false], 'fence: a backtick in a backtick fence\'s info string is inline code, not a fence')
eq(fenced(['~~~ aaa ``` ~~', '10. a', '~~~']), [true, true, true], 'fence: a tilde fence\'s info string may hold backticks and tildes')
eq(fenced(['1. 第一步', '   ```', '   10. x', '   20. y', '   ```', '2. 第二步']), [false, true, true, true, true, false], 'fence: a block inside a list item')
eq(fenced(['text ``` inline ```', '10. a']), [false, false], 'fence: inline backticks are not a fence')
eq(fenced(['```', '```', '1. x']), [true, true, false], 'fence: an empty block closes on the next line')
eq(fenced(['1. a', '```', '2. b', '~~~', '3. c', '```', '4. d']), [false, true, true, true, true, true, false], 'fence: pairing walks the whole draft, line by line')
eq(P.fenceMap(['```', 'a', '```']), [0, 0, 0], 'fence: the lines of one block share its number')
eq(P.fenceMap(['```', 'a', '```', '```', 'b', '```']), [0, 0, 0, 1, 1, 1], 'fence: two blocks back to back get different numbers')
eq(P.fenceMap(['```', '```', '~~~', 'x', '~~~', '~~~ y', '```']), [0, 0, 1, 1, 1, 2, 2], 'fence: every new opening fence starts a new block, whatever its character')
eq(P.fenceMap(['```', '```', '```']), [0, 0, 1], 'fence: an empty block, then another one')
eq(P.fenceMap(['1. a', '   ```', 'x', '   ```', '```', 'y', '```', '2. b']), [-1, 0, 0, 0, 1, 1, 1, -1], 'fence: an indented block inside an item, then a top-level one')
eq([P.fenceColumn('```'), P.fenceColumn('   ```'), P.fenceColumn('\t```'), P.fenceColumn(' \t```'), P.fenceColumn('\t\t```'), P.fenceColumn('\t  ```')],
  [0, 3, 4, 4, 8, 6], 'fence column: spaces count one, a tab advances to the next 4-column stop')

// --- inFence: the caret / selection ends ---
eq([
  P.inFence(REPORTED, after(REPORTED, '10. exact log ID'), after(REPORTED, '10. exact log ID')),
  P.inFence(REPORTED, after(REPORTED, '20. exact log ID'), 30),
  P.inFence(REPORTED, 10, 10),
  P.inFence(REPORTED, 48, 48),
  P.inFence(REPORTED, after(REPORTED, '2. 第二步'), after(REPORTED, '2. 第二步')),
  P.inFence(REPORTED, 3, 8),
  P.inFence('1. a\n```\nc', 0, 4),
  P.inFence('1. a\n```\nc', 0, 6),
], [true, true, true, true, false, true, false, true], 'fence: inFence is true on a code line or a selection that reaches one')
{
  // A selection that ends right after a line break runs into the line below:
  // its replacement swallows that break, so the opening fence line counts as
  // reached even when not one character of it is selected.
  const text = '1. a\n```\n10. x\n```'
  eq([
    P.inFence(text, 3, 5), // ends at the very start of the opening fence line
    P.inFence(text, 5, 3), // ...backwards selection
    P.inFence(text, 0, 5),
    P.inFence(text, 4, 5), // the line break alone is selected
    P.inFence(text, 0, 4), // ends BEFORE the line break: the fence line is untouched
    P.inFence(text, 3, 3), // a collapsed caret on the list line
    P.inFence(text, 5, 5), // a collapsed caret on the fence line
    P.inFence('1. a\n2. b', 3, 5), // the line below is a plain list line: not code
    P.inFence('1. a\n2. b\n\n3. c', 3, 7), // ...or a blank one
    P.inFence('1. a\n', 0, 5), // ends at the end of the draft
    P.inFence('1. a\n```\n10. x\n```\nz', 15, 18), // the closing fence line itself is code
  ], [true, true, true, true, false, false, true, false, false, false, true], 'fence: a selection ending at the start of a code line reaches into the block; a plain line below does not')
}

// --- renumberPlan: code is left alone, the lists around it still renumber ---
eq(P.renumberPlan(REPORTED, SETTINGS), null, 'fence: the reported paste stays exactly as it is')
{
  const text = REPORTED.replace('1. 第一步\n2. 第二步', '5. 第一步\n7. 第二步')
  eq(apply(text, P.renumberPlan(text, SETTINGS)), REPORTED, 'fence: the list right after the closing fence renumbers as usual')
}
{
  const text = '5. a\n    9. x\n7. b\n```\n10. exact log ID\n20. exact log ID\n```\n5. c\n    3. y'
  eq(apply(text, P.renumberPlan(text, SETTINGS)),
    '1. a\n    ① x\n2. b\n```\n10. exact log ID\n20. exact log ID\n```\n1. c\n    ① y',
    'fence: multi-level lists on both sides renumber (each its own list), the code block between them does not')
}
{
  const text = '步骤：\n~~~\n10. run\n20. check\n~~~\n1. done'
  eq(P.renumberPlan(text, SETTINGS), null, 'fence: a tilde block is code as well')
}
{
  const text = '5. a\n7. b\n```\n3. c\n9. d'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n2. b\n```\n3. c\n9. d', 'fence: everything after an unclosed fence is code, the list above it still renumbers')
}
{
  const text = '- a\n  * b\n```\n10. x\n```\n- c'
  eq(P.renumberPlan(text, SETTINGS), null, 'fence: bullets around a code block are untouched')
}
{
  // `lone` names a code line here: nothing inside the block restarts at 1.
  const text = '5. a\n7. b\n```\n3. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS, 3)), '1. a\n2. b\n```\n3. c', 'fence: the exit\'s lone-line restart never reaches a code line')
}

// --- a block indented into the item above it belongs to that item ---
// (CommonMark 5.2): the list goes on below it and is numbered as ONE list.
{
  const text = '1. a\n   ```\n   10. x\n   20. y\n   ```\n3. b\n5. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n   ```\n   10. x\n   20. y\n   ```\n2. b\n3. c', 'fence: a block inside an item does not split its list')
}
{
  const text = '1. a\n   ```\n   10. x\n   20. y\n   ```\n2. b\n3. c'
  eq(P.renumberPlan(text, SETTINGS), null, 'fence: a list around an embedded code block is left alone')
}
{
  const text = '1. a\n   - x\n   ```\n   10. y\n   20. z\n   ```\n5. b\n7. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n   - x\n   ```\n   10. y\n   20. z\n   ```\n2. b\n3. c', 'fence: a block inside a nested item keeps the outer list going')
}
{
  // Under a 4-space unit the child sits at indent 4; a block at that same
  // indentation is not inside the child but still inside the outer item.
  const S4 = { ...SETTINGS, indentUnit: 4 }
  const text = '1. a\n    - x\n    ```\n    10. y\n    ```\n5. b\n7. c'
  eq(apply(text, P.renumberPlan(text, S4)), '1. a\n    - x\n    ```\n    10. y\n    ```\n2. b\n3. c', 'fence: the shallowest open item decides whether a block continues the list')
}
{
  // A block at the list's own level is a top-level block: like a blank line,
  // it ends the list and the one below restarts (unchanged behaviour).
  const text = '1. a\n2. b\n```\ncode\n```\n3. c\n4. d'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n2. b\n```\ncode\n```\n1. c\n2. d', 'fence: a top-level block ends the list, the one below restarts')
}
{
  // Indented less than the item's content column: not inside the item.
  const text = '1. a\n  ```\n  10. x\n  ```\n5. b\n7. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n  ```\n  10. x\n  ```\n1. b\n2. c', 'fence: a block indented too shallow is a top-level block')
}

// --- blocks back to back: each block's opening line is judged on its own ---
{
  // A second, unindented block below the one inside the item is a top-level
  // block: it ends the list, and the list below restarts.
  const text = '1. a\n   ```\nx\n   ```\n```\ny\n```\n4. b\n5. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n   ```\nx\n   ```\n```\ny\n```\n1. b\n2. c', 'fence: a second block at the top level, right below the first, ends the list')
}
{
  // Two blocks indented into the item, back to back: both lie inside it and
  // the list goes on below them.
  const text = '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n5. b\n7. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n2. b\n3. c', 'fence: two blocks inside the item, back to back, both continue the list')
}
{
  // ...and backwards: a gesture on the list below does not reach up over the
  // top-level block (promote: the block is the caret line's own list only).
  const text = '1. a\n   ```\nx\n   ```\n```\ny\n```\n  b. x\n  c. y'
  const plan = P.promotePlan(text, after(text, '  b. '), SETTINGS)
  eq(apply(apply(text, plan.pre), plan), '1. a\n   ```\nx\n   ```\n```\ny\n```\n1. x\n  a. y', 'fence: promoting under two back-to-back blocks numbers a NEW list')
  const inner = '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n  b. x\n  c. y'
  const up = P.promotePlan(inner, after(inner, '  b. '), SETTINGS)
  eq(apply(apply(inner, up.pre), up), '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n2. x\n  a. y', 'fence: promoting under two blocks inside the item continues THAT list')
}

// --- the content column: past the marker and EVERY space / tab behind it ---
{
  // "1.    a" — its text starts at column 6, so a block indented 3 is not
  // inside the item: the list below restarts (it used to continue as 2 / 3).
  const text = '1.    a\n   ```\nx\n   ```\n4. b\n5. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1.    a\n   ```\nx\n   ```\n1. b\n2. c', 'fence: four spaces after the marker put the content at column 6')
  // ...and one indented 6 belongs to it.
  const wide = '1.    a\n      ```\nx\n      ```\n4. b\n5. c'
  eq(apply(wide, P.renumberPlan(wide, SETTINGS)), '1.    a\n      ```\nx\n      ```\n2. b\n3. c', 'fence: a block indented to that column is inside the item')
}
{
  // A tab-indented fence sits at column 4 — inside "1. a" (content column 3).
  const text = '1. a\n\t```\nx\n\t```\n4. b\n5. c'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n\t```\nx\n\t```\n2. b\n3. c', 'fence: a tab-indented block counts as column 4 and belongs to the item')
  // A tab between marker and text puts the content at column 4: a block
  // indented 3 no longer reaches it.
  const tabbed = '1.\ta\n   ```\nx\n   ```\n4. b\n5. c'
  eq(apply(tabbed, P.renumberPlan(tabbed, SETTINGS)), '1.\ta\n   ```\nx\n   ```\n1. b\n2. c', 'fence: a tab after the marker puts the content at column 4')
}

// --- renumbering reaches a fixed point in ONE gesture --------------------
// A code block belongs to the item above it only when it is indented to that
// item's content column, and the column moves when a marker changes width.
{
  // "10. b" is too wide for the block, "3. b" is not: the block joins the
  // list in the same renumber, and the tail keeps ITS numbers.
  const text = '1. a\n10. b\n   ```\nx\n   ```\n3. c\n4. d'
  eq(apply(text, P.renumberPlan(text, SETTINGS)), '1. a\n2. b\n   ```\nx\n   ```\n3. c\n4. d', 'fence: a marker that narrows in the renumber lets the block join the list')
  const after = apply(text, P.renumberPlan(text, SETTINGS))
  eq(P.renumberPlan(after, SETTINGS), null, 'fence: ...in one step, nothing left for a second pass')
  // Three chained flips: each block joins one renumber later than the one above.
  const chain = '1. a\n10. b\n   ```\nx\n   ```\n11. c\n   ```\ny\n   ```\n12. d\n13. e'
  const settled = apply(chain, P.renumberPlan(chain, SETTINGS))
  eq(settled, '1. a\n2. b\n   ```\nx\n   ```\n3. c\n   ```\ny\n   ```\n4. d\n5. e', 'fence: three blocks joining one after another all settle in one renumber')
  eq(P.renumberPlan(settled, SETTINGS), null, 'fence: the chained case is settled too')
  // The gesture itself (Shift+Enter after "1. a"), switch or no switch:
  // the caret edit carries the whole convergence.
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  const out = apply(apply(text, edits.right[0]), edits.main)
  eq(out, '1. a\n2. \n3. b\n   ```\nx\n   ```\n4. c\n5. d', 'fence: the Shift+Enter gesture converges the list across the block it just joined')
  eq(edits.main.start + edits.main.text.length, 8, 'fence: the caret stays on the new item')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: the reaction has nothing left (no second edit, no caret jump)')
}

// --- Tab / promote move an item's content column too ----------------------
// The shift changes whether the code block below the item belongs to the
// list, so the block the gesture renumbers is read on the shifted lines as
// well: the tail may join the list, or leave it and become a list of its own.
{
  const wide = '1. a\n  - x\n   ```\ny\n   ```\n1. b\n2. c'
  const plan = P.indentPlan(wide, 1, 1, 1, SETTINGS, 10)
  const out = apply(apply(wide, plan.pre), plan)
  eq(out, '1. a\n    + x\n   ```\ny\n   ```\n2. b\n3. c', 'fence: a Tab that lets the block join the list renumbers the tail in the same gesture')
  eq(plan.start + plan.text.length, 12, 'fence: ...and leaves the caret on the tabbed line, on the same character')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: ...with nothing left for a second pass')
  const narrow = '1. a\n    - x\n   ```\ny\n   ```\n2. b\n3. c'
  const back = P.indentPlan(narrow, 1, 1, -1, SETTINGS, 12)
  const out2 = apply(apply(narrow, back.pre), back)
  eq(out2, '1. a\n  * x\n   ```\ny\n   ```\n1. b\n2. c', 'fence: a Shift+Tab that makes the block leave the list restarts the tail in the same gesture')
  eq(P.renumberPlan(out2, SETTINGS), null, 'fence: ...settled too')
}
{
  const text = '1. a\n  b. x\n   ```\ny\n   ```\n1. c\n2. d'
  const plan = P.promotePlan(text, after(text, '  b. '), SETTINGS)
  const out = apply(apply(text, plan.pre), plan)
  eq(out, '1. a\n2. x\n   ```\ny\n   ```\n3. c\n4. d', 'fence: a promotion that lets the block join the list renumbers the tail in the same gesture')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: ...settled')
}

// --- seDecision / continuationPlan: Shift+Enter inside a code block ------
{
  const at10 = after(REPORTED, '10. exact log ID')
  eq(P.seDecision(REPORTED, at10, at10, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: Shift+Enter at the end of a code line stays native')
  const at20 = after(REPORTED, '20. exact log ID')
  eq(P.seDecision(REPORTED, at20, at20, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: Shift+Enter at the end of the second code line stays native')
  const inLine = after(REPORTED, '10. ')
  eq(P.seDecision(REPORTED, inLine, inLine, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: Shift+Enter right after a code line\'s "10. " stays native')
  eq(P.seDecision(REPORTED, 10, 10, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: the opening fence line is code too')
  eq(P.seDecision(REPORTED, 48, 48, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: the closing fence line is code too')
  eq(P.continuationPlan(REPORTED, at10, at10, SETTINGS).consume, false, 'fence: no continuation is planned on a code line')
  // A blank line INSIDE a code block: the blank-growing branch must not fire.
  eq(P.seDecision('```\nfoo\n\nbar\n```', 8, 8, { anchorBlockEmpty: true, anchorTextAfterContent: false }, false, SETTINGS).kind, 'native', 'fence: Shift+Enter on a blank line inside a code block stays native')
  eq(P.seDecision('```\nfoo\n\nbar\n```', 8, 8, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: the same blank line without the DOM probe stays native')
  // A selection with one end inside the code block.
  eq(P.seDecision('1. a\n```\n10. b\n```', 3, 8, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: a selection reaching into the code block stays native')
  eq(P.seDecision('1. a\n```\n10. b\n```', 8, 13, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: a selection starting inside the code block stays native')
  eq(P.seDecision('1. a\n```\n10. b\n```', 8, 4, FENCE_DOM, false, SETTINGS).kind, 'native', 'fence: ...backwards selection as well')
  // The list line right after the closing fence still continues.
  eq(P.seDecision('1. a\n```\ncode\n```\n1. b', 22, 22, FENCE_DOM, false, SETTINGS),
    { kind: 'insert', renum: true, exited: false, plan: { start: 22, end: 22, text: '\n2. ' } },
    'fence: the list line right after the closing fence continues')
}

// --- backspacePlan: a "10. " inside a code block is not a marker ----------
{
  const r = P.backspacePlan(REPORTED, after(REPORTED, '10. '), SETTINGS)
  eq(r, { consume: false, plan: null, mode: 'none' }, 'fence: Backspace right after a code line\'s "10. " is not taken over')
  eq(P.backspacePlan('```\n  1. x\n```', 9, SETTINGS).consume, false, 'fence: an indented "1. " inside a code block does not promote')
  eq(P.backspacePlan('1. a\n   ```\n   10. x\n   ```\n2. b', after('1. a\n   ```\n   10. x\n   ```\n2. b', '   10. '), SETTINGS).consume, false, 'fence: a number inside an embedded block does not promote either')
  eq(P.backspacePlan('```\ncode\n```\n1. b', 16, SETTINGS).mode, 'delete', 'fence: Backspace after the marker of the first list line under the block still deletes it')
}

// --- indentPlan / togglePlan: not taken over from a code line -------------
eq(P.indentPlan('```\n10. a\n20. b\n```', 1, 2, 1, SETTINGS), null, 'fence: a selection inside a code block keeps the native Tab')
eq(P.indentPlan('```\n10. a\n20. b\n```', 1, 1, 1, SETTINGS, 9), null, 'fence: Tab on a code line is not taken over')
eq(P.indentPlan('```\n10. a\n20. b\n```', 1, 1, -1, SETTINGS, 9), null, 'fence: Shift+Tab on a code line is not taken over')
eq(P.indentPlan('1. a\n```\ncode\n```\n2. b', 0, 3, 1, SETTINGS), null, 'fence: a selection ending on the closing fence keeps the native Tab')
eq(P.indentPlan('1. a\n```\ncode\n```\n2. b', 1, 4, 1, SETTINGS), null, 'fence: a selection starting on the opening fence keeps the native Tab')
eq(P.togglePlan('```\n10. a\n```', 1, 1, 'bullet', SETTINGS, 8), null, 'fence: ⌘⇧8 on a code line is not taken over')
eq(P.togglePlan('```\n10. a\n20. b\n```', 1, 2, 'ordered', SETTINGS), null, 'fence: a selection inside a code block is not taken over')
eq(P.togglePlan('1. a\n```\n10. b\n```', 0, 2, 'bullet', SETTINGS), null, 'fence: a selection ending inside the code block is not taken over')
eq(P.togglePlan('1. a\n```\n10. b\n```', 2, 3, 'bullet', SETTINGS), null, 'fence: a selection starting inside the code block is not taken over')

// --- the list right under the block still works --------------------------
{
  const text = '```\ncode\n```\n1. b\n2. c'
  const plan = P.indentPlan(text, 3, 3, 1, SETTINGS, 17)
  eq(apply(apply(text, plan.pre), plan), '```\ncode\n```\n  a. b\n1. c', 'fence: Tab on the first list line under the block demotes it (the next line becomes the list\'s first item)')
  eq([plan.start, plan.pre], [13, { start: 18, end: 21, text: '1. ' }], 'fence: the Tab edit begins on the list line, below the block')
}
{
  // The caret at the VISUAL start of that line: a paragraph gap maps to the
  // end of the fence line above (a = 2, b = 3). The gesture belongs to the
  // list line, and the edit never reaches up into the code block.
  const text = '```\ncode\n```\n1. b'
  const plan = P.indentPlan(text, 2, 3, 1, SETTINGS, 12)
  eq([apply(text, plan), plan.start, plan.end, plan.text], ['```\ncode\n```\n  a. b', 13, 16, '  a. '], 'fence: Tab at the visual start of the list line under the block demotes that line only')
  eq(plan.start + plan.text.length, 18, 'fence: the caret lands after the new marker')
}
{
  const text = '```\ncode\n```\nx'
  const { pre, plan } = P.togglePlan(text, 2, 3, 'ordered', SETTINGS, 12)
  eq(pre, null, 'fence: toggle under a block needs no pre edit')
  eq(apply(text, plan), '```\ncode\n```\n1. x', 'fence: ⌘⇧7 at the visual start of the line under the block toggles that line')
  eq(plan, { start: 13, end: 13, text: '1. ' }, 'fence: the toggle edit begins on the list line, not on the fence line above')
  eq(plan.start + plan.text.length, 16, 'fence: the caret lands after the new marker')
}

// --- a selection SPANNING an embedded block (neither end on a code line) --
// The fence lines are transparent: not items, never rewritten.
{
  const text = '1. a\n   ```\n   code\n   ```\n2. b'
  const off = P.togglePlan(text, 0, 4, 'ordered', SETTINGS)
  eq(off.pre, null, 'fence: toggling off across an embedded block needs no pre edit')
  eq(apply(text, off.plan), 'a\n   ```\n   code\n   ```\nb', 'fence: ⌘⇧7 over a list with an embedded block strips the list lines, the code stays')
  eq(apply(text, P.togglePlan(text, 0, 4, 'bullet', SETTINGS).plan), '- a\n   ```\n   code\n   ```\n- b', 'fence: ⌘⇧8 over the same selection bullets the list lines, the code stays')
  eq(apply(text, P.indentPlan(text, 0, 4, 1, SETTINGS)), '  a. a\n   ```\n   code\n   ```\n  a. b', 'fence: Tab over the same selection indents the list lines, the code stays')
}

// --- gestures around an embedded block: the list is ONE list --------------
{
  const text = '1. a\n   ```\n   10. x\n   ```\n2. b\n3. c'
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  const out = apply(apply(text, edits.right[0]), edits.main)
  eq(out, '1. a\n2. \n   ```\n   10. x\n   ```\n3. b\n4. c', 'fence: a new item inserted above an embedded block shifts the rest of ITS list')
  eq(edits.main.start + edits.main.text.length, 8, 'fence: the caret rests on the new line')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: the reaction has nothing left')
}
{
  const text = '1. a\n   ```\n   code\n   ```\n  b. x\n  c. y'
  const plan = P.promotePlan(text, after(text, '  b. '), SETTINGS)
  eq(apply(apply(text, plan.pre), plan), '1. a\n   ```\n   code\n   ```\n2. x\n  a. y', 'fence: promoting an item under an embedded block continues the list above it')
  const sibling = text.indexOf('  c. y')
  eq(plan.pre, { start: sibling, end: sibling + 5, text: '  a. ' }, 'fence: the later sibling still converges through pre')
  ok(plan.pre.start >= plan.end, 'fence: pre never overlaps the caret edit')
}

// --- the chain of blocks: ONE pass settles it, however long the chain -----
// `1. a`, `10. b`, then `cs` items "11. c" …, each behind a code block of
// its own, the last one right above `99. d`: cs code blocks. An item's
// number is only final once the list is in order, and a block belongs to the
// item above it by that final number — so the whole chain has to be settled
// in one go, pass by pass would take as many rounds as there are blocks.
const CHAIN_B = '\n   ~~~\nx\n   ~~~\n'
const chainText = (cs) => {
  let text = '1. a\n10. b'
  for (let n = 0; n < cs; n += 1) text += CHAIN_B + `${11 + n}. c`
  return text + '\n99. d'
}
/**
 * What the rules demand of that chain, worked out from the rules — not from
 * the plugin. The items in order are a, b, c…, d (with a fresh one behind
 * "1. a" after a Shift+Enter: `lead` = 2). A block sits behind b and behind
 * every c. A number of one digit keeps the content column at 3, the block's,
 * so the list runs on; the item numbered 10 is the last of its list — the
 * block below it is too shallow — and the next item starts a new list.
 */
function chainDraft (cs, lead) {
  const names = lead === 1 ? ['a', 'b'] : ['a', 'new', 'b']
  for (let n = 0; n < cs; n += 1) names.push('c')
  names.push('d')
  const numbers = []
  let n = 0
  for (const name of names) {
    n += 1
    numbers.push(n)
    if ((name === 'b' || name === 'c') && n >= 10) n = 0 // its block is too shallow: the list ends here
  }
  const draft = ['1. a']
  if (lead === 2) draft.push('\n2. ')
  draft.push(`\n${numbers[lead === 1 ? 1 : 2]}. b`)
  for (let c = 0; c < cs; c += 1) draft.push(CHAIN_B, `${numbers[lead + 1 + c]}. c`)
  draft.push(`\n${numbers[lead + 1 + cs]}. d`)
  return draft.join('')
}
/**
 * The same chain one level down, where the markers are letters (a. … z.,
 * one character wide) and the blocks indented 5: nothing widens, so the
 * WHOLE chain joins — however long. `cs` code blocks; cs ≤ 24 keeps every
 * letter single.
 */
function letterChain (cs) {
  const B = '\n     ~~~\nx\n     ~~~\n'
  const letter = (k) => String.fromCharCode(98 + k)
  let text = '1. a\n  10. b'
  let settled = '1. a\n  a. b'
  let want = '1. a\n2. \n  a. b'
  for (let n = 0; n < cs; n += 1) {
    text += B + `  ${11 + n}. c`
    settled += B + `  ${letter(n)}. c`
    want += B + `  ${letter(n)}. c`
  }
  text += '\n  99. d'
  settled += `\n  ${letter(cs)}. d`
  want += `\n  ${letter(cs)}. d`
  return { text, settled, want }
}
for (const cs of [4, 10, 30]) {
  const text = chainText(cs)
  const settled = chainDraft(cs, 1)
  eq(apply(text, P.renumberPlan(text, SETTINGS)), settled, `fence: a chain of ${cs} code blocks settles in ONE pass — as far as the rules take it`)
  eq(P.renumberPlan(settled, SETTINGS), null, `fence: ...and that is a fixed point (${cs} blocks)`)
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const edits = P.caretAnchoredEdits(text, plan, SETTINGS)
  const out = edits.right.length > 0 ? apply(apply(text, edits.right[0]), edits.main) : apply(text, edits.main)
  eq(out, chainDraft(cs, 2), `fence: ...and the Shift+Enter gesture settles the same chain in one edit set (${cs} blocks)`)
  eq(edits.main.start + edits.main.text.length, 8, `fence: ...the caret stays on the new item (${cs} blocks)`)
  eq(P.renumberPlan(out, SETTINGS), null, `fence: ...nothing left for a second pass (${cs} blocks)`)
}
{
  // The review's chain, fence for fence: four blocks, the whole list joins.
  const text = chainText(4)
  eq((text.match(/~~~/g) || []).length, 8, 'fence: the four-block chain really holds four code blocks')
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const out = apply(apply(text, P.caretAnchoredEdits(text, plan, SETTINGS).right[0]), plan)
  eq(out.split('\n').slice(-2), ['7. c', '8. d'], 'fence: the review\'s chain of four blocks ends in "7. c / 8. d" after the Shift+Enter')
}
for (const cs of [10, 24]) {
  const { text, settled, want } = letterChain(cs)
  eq(apply(text, P.renumberPlan(text, SETTINGS)), settled, `fence: a letter-level chain of ${cs} code blocks joins WHOLE in one pass`)
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const out = apply(apply(text, P.caretAnchoredEdits(text, plan, SETTINGS).right[0]), plan)
  eq(out, want, `fence: ...and in the Shift+Enter gesture (${cs} blocks)`)
  eq(P.renumberPlan(out, SETTINGS), null, `fence: ...settled (${cs} blocks)`)
}
// --- the review's long chains: no ceiling, and linear time ------------------
// Five-space blocks and five-digit numbers: one pass has to carry the whole
// chain, however many blocks there are — a round per block would need 257.
{
  const F = '\n     ~~~\nx\n     ~~~\n'
  const chain = (n, head) => {
    let text = head
    for (let i = 0; i < n; i += 1) text += F + `${10001 + i}. c`
    return text + '\n99999. d'
  }
  const tail = (text) => text.split('\n').slice(-2)
  const text = chain(256, '1. a\n10000. b')
  const plan = P.continuationPlan(text, 4, 4, SETTINGS).plan
  const out = apply(apply(text, P.caretAnchoredEdits(text, plan, SETTINGS).right[0]), plan)
  eq(tail(out), ['259. c', '260. d'], 'fence: 256 code blocks in a chain settle in the Shift+Enter gesture — no ceiling at 256 rounds')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: ...and it is a fixed point')
  const wide = chain(200, '  10000. b')
  const pro = P.promotePlan(wide, 9, SETTINGS)
  const outPro = apply(apply(wide, pro.pre), pro)
  eq(tail(outPro), ['201. c', '202. d'], 'fence: promoting the head of a 200-block chain settles it in the gesture')
  eq(pro.start + pro.text.length, 3, 'fence: ...the caret stays right after the promoted marker')
  eq(P.renumberPlan(outPro, SETTINGS), null, 'fence: ...settled')
}
// --- the marker itself moves the column: Tab / promote must see it ---------
{
  // "  10. b" is too wide for the block below it; promoted to "10. b" and
  // normalized to "1. b" it is not — the block joins, and the tail follows.
  const text = '  10. b\n   ~~~\nx\n   ~~~\n3. c\n4. d'
  const tab = P.indentPlan(text, 0, 0, -1, SETTINGS, 6)
  const outTab = apply(apply(text, tab.pre), tab)
  eq(outTab, '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 'fence: Shift+Tab whose normalized marker lets the block join renumbers the tail in the same gesture')
  eq(tab.start + tab.text.length, 3, 'fence: ...the caret stays right after the new marker')
  eq(P.renumberPlan(outTab, SETTINGS), null, 'fence: ...nothing left for a second pass')
  const pro = P.promotePlan(text, 6, SETTINGS)
  const outPro = apply(apply(text, pro.pre), pro)
  eq(outPro, '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 'fence: the Backspace promotion does the same')
  eq(pro.start + pro.text.length, 3, 'fence: ...caret right after the promoted marker')
  eq(P.renumberPlan(outPro, SETTINGS), null, 'fence: ...nothing left')
}
{
  // Only an ITEM owns the code block below it. A selection that ends on a
  // plain line does not reach across the unrelated block under it.
  const text = '1. a\nplain\n~~~\nx\n~~~\n7. b\n8. c'
  const plan = P.indentPlan(text, 0, 1, 1, SETTINGS)
  eq(apply(text, plan), '  a. a\nplain\n~~~\nx\n~~~\n7. b\n8. c', 'fence: Tab over a selection ending on a plain line leaves the list below the code block alone')
  // ...and backwards: from a plain line right under a closed block the list
  // does not reach up over it either — the hand-written item above the block
  // stays as it is, and the edit begins on the selected lines.
  const up = '1) a\n   ```\nx\n   ```\nplain\n  b. x'
  const back = P.indentPlan(up, 4, 5, -1, SETTINGS)
  eq(apply(up, back), '1) a\n   ```\nx\n   ```\nplain\n1. x', 'fence: Shift+Tab on a selection starting at a plain line under a block leaves the item above the block alone')
  eq(back.start, up.indexOf('plain'), 'fence: ...and the edit begins on the selection, not above the block')
}

// --- an NBSP after the closing fence: the block never closed --------------
{
  const text = '~~~\ncode\n~~~\u00a0\n10. exact log ID\n20. exact log ID'
  eq(P.renumberPlan(text, SETTINGS), null, 'fence: an NBSP behind the closing fence leaves the block open — the "10." / "20." below are code')
}

// --- the column a code block is judged by is the one the WRITE RULE leaves --
// A rewritten marker gets exactly one space behind it. A tab written there
// ("2.\tb", content column 4) must not decide membership: the line becomes
// "3. b" (column 3), and the block belongs to THAT.
{
  const A = '1. a\n2.\tb\n   ~~~\nx\n   ~~~\n1. c\n2. d'
  eq(P.renumberPlan(A, SETTINGS), null, 'fence: a settled draft whose item carries a tab behind its marker')
  const se = P.seDecision(A, 4, 4, FENCE_DOM, false, SETTINGS)
  const edits = P.caretAnchoredEdits(A, se.plan, SETTINGS)
  const outSE = apply(apply(A, edits.right[0]), edits.main)
  eq(outSE, '1. a\n2. \n3. b\n   ~~~\nx\n   ~~~\n4. c\n5. d', 'fence: the review\'s repro — "2.\tb" becomes "3. b", the block belongs to that column, the tail follows in the same gesture')
  eq(edits.main.start + edits.main.text.length, 8, 'fence: ...the caret stays on the new item')
  eq(P.renumberPlan(outSE, SETTINGS), null, 'fence: ...settled after the one gesture')
  const bs = P.backspacePlan(A, 3, SETTINGS)
  const del = P.caretAnchoredEdits(A, bs.plan, SETTINGS)
  const outBS = apply(apply(A, del.right[0]), del.main)
  eq(outBS, 'a\n1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 'fence: deleting the first marker makes "2.\tb" the list\'s first item — rewritten to "1. b", the tail follows')
  eq(del.main.start + del.main.text.length, 0, 'fence: ...the caret at the start of the plain line')
  eq(P.renumberPlan(outBS, SETTINGS), null, 'fence: ...settled')
  const tab = P.indentPlan(A, 0, 0, 1, SETTINGS, 4)
  const outTab = apply(apply(A, tab.pre), tab)
  eq(outTab, '  a. a\n1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 'fence: demoting the first item starts a new list at "2.\tb" — rewritten to "1. b", the tail follows')
  eq(tab.start + tab.text.length, 6, 'fence: ...the caret stays after the demoted marker')
  eq(P.renumberPlan(outTab, SETTINGS), null, 'fence: ...settled')
}
{
  const B = '  a.\tb\n   ~~~\nx\n   ~~~\n1. c\n2. d'
  eq(P.renumberPlan(B, SETTINGS), null, 'fence: settled as it stands — the tab keeps the block from the item')
  const pro = P.promotePlan(B, 5, SETTINGS)
  const outPro = apply(apply(B, pro.pre), pro)
  eq(outPro, '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 'fence: the review\'s second repro — promoting "  a.\tb" writes "1. b" (column 3), the block belongs, the tail follows')
  eq(pro.start + pro.text.length, 3, 'fence: ...the caret stays right after the promoted marker')
  eq(P.renumberPlan(outPro, SETTINGS), null, 'fence: ...settled')
  const back = P.indentPlan(B, 0, 0, -1, SETTINGS, 5)
  eq([apply(apply(B, back.pre), back), back.start + back.text.length], ['1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 3], 'fence: Shift+Tab does the same')
  const se = P.seDecision(B, 5, 5, FENCE_DOM, false, SETTINGS)
  const edits = P.caretAnchoredEdits(B, se.plan, SETTINGS)
  eq(edits.right.length, 0, 'fence: nothing below needs renumbering — the one edit is the break itself')
  const outSE = apply(B, edits.main)
  eq(outSE, '  a.\t\n  b. b\n   ~~~\nx\n   ~~~\n1. c\n2. d', 'fence: a break right behind the marker moves the content to the new line; the tab item above is empty, the block is not its')
  eq(edits.main.start + edits.main.text.length, 11, 'fence: ...the caret after the new marker')
  eq(P.renumberPlan(outSE, SETTINGS), null, 'fence: ...settled')
}

// --- every plan that ends on a rewritten "aa." must measure it, not parse ---
// Two more consumers of the marker end, each once left with the parser.
{
  // A selection Tab: the plan's LAST line carries the 27th letter.
  const text = '1. x\n     ~~~\nx\n     ~~~\n' + Array.from({ length: 26 }, (_, i) => `${i + 2}. x`).join('\n')
  eq(P.renumberPlan(text, SETTINGS), null, 'fence: settled as it stands (1.–27.)')
  const plan = P.indentPlan(text, 0, text.split('\n').length - 1, 1, SETTINGS)
  const out = apply(text, plan)
  eq(out.split('\n').slice(-2), ['  z. x', '  aa. x'], 'fence: a selection Tab numbers the list to its 27th letter — "  aa. x" whole, never "  x"')
  eq(plan.start + plan.text.length, 208, 'fence: ...the caret lands after that marker')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: ...settled')
}
{
  // Pasted at offset 10 of `~~~⏎x⏎~~~⏎x⏎  z. y` — right before the code
  // block's last line. The pasted text ends in "  9. ", that last "x"
  // completes it, and the list runs to 28 letters. The caret rests between
  // the pasted marker and that "x": ON an "aa." in the MIDDLE of the
  // renumbered range (the "  z. y" below changes too), where a plan that
  // remembered only its first and last line fell back to the parser.
  // "a." … "z.", then "aa.", "ab." … — the renderer's letters past 26
  const letter = (n) => (n < 26 ? String.fromCharCode(97 + n) : 'a' + String.fromCharCode(97 + n - 26))
  const itemsText = (n) => Array.from({ length: n }, (_, i) => `  ${letter(i)}. x`).join('\n')
  // In the settled draft the caret's line follows the 26 single-letter
  // lines (at 10 + 26 × 7 = 192) and the eight-character ones before it.
  for (const [items, marker] of [[27, 'aa.'], [28, 'ab.']]) {
    const caretAt = 192 + 8 * (items - 27) + 6
    const text = '~~~\nx\n~~~\n' + '  9. x\n'.repeat(items) + '  z. y'
    const caret = 10 + '  9. x\n'.repeat(items - 1).length + 5 // the end of the pasted text
    const settled = '~~~\nx\n~~~\n' + itemsText(items) + `\n  ${letter(items)}. y`
    const plan = P.renumberPlan(text, SETTINGS)
    const line = P.lineIndexOf(text, caret)
    ok(plan.markerEnds !== undefined && line < text.split('\n').length - 1 && plan.markerEnds[line] === 2 + marker.length + 1,
      `fence: the plan remembers where the "${marker}" ends, though it is neither its first nor its last line (${items} pasted items)`)
    const edits = P.caretAnchoredEdits(text, { start: caret, end: caret, text: '' }, SETTINGS, undefined, plan)
    eq([edits.main.start + edits.main.text.length, text.slice(caret - 5, caret)], [caretAt, '  9. '], `fence: the caret lands after "${marker}" — measured, not parsed (${items} pasted items)`)
    const reaction = P.reactionEdits(text, plan, SETTINGS, caret)
    let after = text
    let parked = caret
    for (const edit of reaction) { after = apply(after, edit); parked = edit.start + edit.text.length }
    eq([after, parked, after.slice(parked - marker.length - 3, parked)], [settled, caretAt, `  ${marker} `], `fence: the reaction's edits settle the draft and park the caret right after "${marker}" (${items} pasted items)`)
  }
}

// --- the 27th letter ordinal: written whole, never cut off ------------------
// The renderer counts past "z." ("aa.", "ab." …); the parser knows single
// letters only, so such a line is plain text to it. A plan that measured the
// rewritten marker by parsing stopped short of it and cut it off.
{
  const generator = '  a. x\n     ~~~\nx\n     ~~~\n' + Array.from({ length: 25 }, (_, i) => `  ${String.fromCharCode(98 + i)}. x`).join('\n')
  eq(P.renumberPlan(generator, SETTINGS), null, 'fence: the generator is settled as it stands (26 letters, a. … z.)')
  const plan = P.continuationPlan(generator, 6, 6, SETTINGS).plan
  const edits = P.caretAnchoredEdits(generator, plan, SETTINGS)
  const out = apply(apply(generator, edits.right[0]), edits.main)
  eq(out.split('\n').slice(-2), ['  z. x', '  aa. x'], 'fence: the 27th letter ordinal is written in full — "  aa. x", never "  x"')
  eq(edits.main.start + edits.main.text.length, 12, 'fence: ...the caret stays on the new item')
  eq(P.renumberPlan(out, SETTINGS), null, 'fence: ...and it stays: "aa." is plain text to the parser, the list ends before it')
  // The same through a Tab, where the multi-letter marker ends the `pre` edit.
  const long = '  a. x\n       ~~~\nx\n       ~~~\n' + Array.from({ length: 27 }, () => '  b. x').join('\n')
  const arrived = apply(long, P.renumberPlan(long, SETTINGS))
  eq(arrived.split('\n').slice(-3), ['  z. x', '  aa. x', '  ab. x'], 'fence: 28 letters settle to a. … z., aa., ab. — every marker whole')
  eq(P.renumberPlan(arrived, SETTINGS), null, 'fence: ...a fixed point')
  const tab = P.indentPlan(long, 0, 0, 1, SETTINGS, 6)
  const outTab = apply(apply(long, tab.pre), tab)
  eq([outTab.split('\n')[0], outTab.split('\n').slice(-1)[0]], ['    ① x', '  aa. x'], 'fence: a Tab whose trailing edit ends on "  aa. x" keeps that marker whole')
  eq(P.renumberPlan(outTab, SETTINGS), null, 'fence: ...settled')
}
{
  // Without a code block the draft takes the old fast path untouched: 26
  // letters are in order, and a 27st item loses its marker exactly as in
  // v1.4.2 — the parser's known limit, left as it is.
  const letters = (n) => Array.from({ length: n }, (_, i) => `  ${String.fromCharCode(97 + (i % 26))}. x`).join('\n')
  eq(P.renumberPlan(letters(26), SETTINGS), null, 'letters: 26 letter items are in order (as in v1.4.2)')
  eq(apply(letters(27), P.renumberPlan(letters(27), SETTINGS)).split('\n').slice(-2), ['  z. x', '  x'], 'letters: without a code block the 27th item loses its marker, as it always did in v1.4.2')
}

// ====================================================================
// Fenced drafts: random property round. Whatever the gesture, every code
// line of the input is still there, in order, unchanged; renumbering leaves
// the code byte for byte and converges; a gesture whose caret rests on a
// code line is never taken over.
//
// "Which lines are code" is decided by `referenceCodeLines` — a second,
// plain implementation of the CommonMark rules written for this file — not
// by the plugin's own fenceMap, which is cross-checked against it.
// ====================================================================
/**
 * Reference classifier, written straight from the rules: strip the
 * indentation, a run of ≥3 backticks or tildes opens a block (a backtick
 * run whose info string holds a backtick does not), a run of the same
 * character at least as long with nothing but whitespace behind it closes
 * it, an unclosed block runs to the end.
 */
function referenceCodeLines (lines) {
  const isCode = []
  let waitingFor = null
  for (const raw of lines) {
    const body = raw.replace(/^\s+/, '')
    const mark = /^(`{3,}|~{3,})/.exec(body)
    const run = mark === null ? '' : mark[1]
    const rest = body.slice(run.length)
    if (waitingFor === null) {
      const opens = run.length >= 3 && (run.charAt(0) !== '`' || !rest.includes('`'))
      if (opens) waitingFor = run
      isCode.push(opens)
    } else {
      isCode.push(true)
      // Only spaces and tabs may follow a closing fence (never other whitespace).
      if (run.charAt(0) === waitingFor.charAt(0) && run.length >= waitingFor.length && /^[ \t]*$/.test(rest)) waitingFor = null
    }
  }
  return isCode
}
{
  // The table of hand-written cases above, re-checked against the reference.
  for (const lines of [
    ['```', '10. a', '20. b', '```'], ['~~~', '10. a', '20. b', '~~~'], ['  ```', '10. a', '  ```'], ['\t~~~', '10. a', '~~~'],
    ['```', '10. a'], ['```', '10. a', ''], ['``', '10. a', '``'], ['````', '```', '10. a', '`````'], ['`````', '````', '10. a', '```'],
    ['```', '~~~', '10. a', '```'], ['~~~', '```', '10. a', '~~~'], ['```js', '10. a', '```'], ['```', '10. a', '```js', '20. b', '```'],
    ['```   ', '10. a'], ['``` foo` bar', '10. a'], ['~~~ aaa ``` ~~', '10. a', '~~~'], ['1. 第一步', '   ```', '   10. x', '   20. y', '   ```', '2. 第二步'],
    ['text ``` inline ```', '10. a'], ['```', '```', '1. x'], ['1. a', '```', '2. b', '~~~', '3. c', '```', '4. d'],
    ['```', 'a', '```', '```', 'b', '```'], ['```', '```', '~~~', 'x', '~~~', '~~~ y', '```'], ['```', '```', '```'],
    ['1. a', '   ```', 'x', '   ```', '```', 'y', '```', '2. b'],
    ['```', 'a', '``` \t'], ['```', 'a', '```\u00a0', '10. a'], ['~~~', 'a', '~~~\u00a0', '10. a'],
  ]) {
    eq(P.fenceMap(lines).map(id => id >= 0), referenceCodeLines(lines), `fence: the map agrees with the reference on ${JSON.stringify(lines)}`)
    eq(P.fenceMap(lines), referenceBlockIds(lines), `fence: the block numbers agree with the reference on ${JSON.stringify(lines)}`)
  }
}
{
  let seed = 20261208
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const PIECES = ['', '1. 甲', '2. 乙', '9. 丙', '  - 丁', '- 戊', 'plain 己', '   10. 庚', '  20. 辛', 'code 壬',
    '```', '~~~', '   ```', '  ```', '````', '```js', '   ~~~', '  ~~~', '    ```', '```', '   ```', '``` ```', '\t```',
    '~~~\u00a0', '   ``` ', '10. k', '1.    l']
  const codeLines = (text) => {
    const lines = text.split('\n')
    const isCode = referenceCodeLines(lines)
    return lines.filter((_, k) => isCode[k])
  }
  /** Whether `later` holds every entry of `earlier`, in order. */
  const keeps = (earlier, later) => {
    let i = 0
    for (const line of later) if (i < earlier.length && line === earlier[i]) i += 1
    return i === earlier.length
  }
  const applySet = (text, edits) => {
    let cursor = text
    for (const right of edits.right) cursor = apply(cursor, right)
    return apply(cursor, edits.main)
  }
  const ROUNDS = 600
  let gestures = 0
  let unsettled = 0
  for (let n = 0; n < ROUNDS; n += 1) {
    const lines = []
    const count = 1 + Math.floor(rnd() * 8)
    for (let i = 0; i < count; i += 1) lines.push(PIECES[Math.floor(rnd() * PIECES.length)])
    const text = lines.join('\n')
    const code0 = JSON.stringify(codeLines(text))
    let threw = null
    try {
      const rp = P.renumberPlan(text, SETTINGS)
      const renumbered = rp === null ? text : apply(text, rp)
      ok(JSON.stringify(codeLines(renumbered)) === code0, `fence renumber keeps code #${n} (${JSON.stringify(text)})`, `  before ${code0} after ${JSON.stringify(codeLines(renumbered))}`)
      ok(P.renumberPlan(renumbered, SETTINGS) === null, `fence renumber converges #${n} (${JSON.stringify(text)})`, `  left ${JSON.stringify(P.renumberPlan(renumbered, SETTINGS))}`)
      // Every gesture below runs on the SETTLED draft: a list that was in
      // order must still be in order after ONE gesture, code blocks or not —
      // no second pass, so no reaction to drag the caret away afterwards.
      const base = renumbered
      const baseLines = base.split('\n')
      const isCode = referenceCodeLines(baseLines)
      eq(P.fenceMap(baseLines).map(id => id >= 0), isCode, `fence map agrees with the reference #${n} (${JSON.stringify(base)})`)
      const code = JSON.stringify(codeLines(base))
      const caret = Math.floor(rnd() * (base.length + 1))
      const caretLine = P.lineIndexOf(base, caret)
      const inCode = isCode[caretLine]
      const kept = (out, label) => {
        if (out === null) return
        gestures += 1
        ok(keeps(codeLines(base), codeLines(out)), `${label} keeps the code #${n} (${JSON.stringify(base)})`, `  before ${code} after ${JSON.stringify(codeLines(out))}`)
      }
      const settles = (out, label) => {
        if (out === null) return
        const left = P.renumberPlan(out, SETTINGS)
        if (left === null) return
        unsettled += 1
        ok(false, `${label} leaves the draft unsettled #${n} (${JSON.stringify(base)} @${caret})`, `  left ${JSON.stringify(left)} in ${JSON.stringify(out)}`)
      }
      // Shift+Enter
      const se = P.seDecision(base, caret, caret, FENCE_DOM, false, SETTINGS)
      if (inCode) ok(se.kind === 'native', `fence SE not taken over #${n} (${JSON.stringify(base)} @${caret})`, `  got ${JSON.stringify(se)}`)
      else if (se.kind === 'insert') {
        if (se.renum) {
          const afterSE = apply(base, se.plan)
          const out = applySet(base, P.caretAnchoredEdits(base, se.plan, SETTINGS, se.exited ? P.exitLoneLine(afterSE, se.plan.start + se.plan.text.length) : undefined))
          kept(out, `fence SE #${n}`)
          settles(out, `fence SE #${n}`)
        } else {
          // Blank growth carries no renumbering (as before this version).
          kept(apply(base, se.plan), `fence blank growth #${n}`)
        }
      }
      // Backspace
      const bs = P.backspacePlan(base, caret, SETTINGS)
      if (inCode) ok(bs.consume === false, `fence BS not taken over #${n} (${JSON.stringify(base)} @${caret})`)
      else if (bs.consume) {
        const out = applySet(base, bs.mode === 'promote' ? { main: bs.plan, right: bs.plan.pre === undefined ? [] : [bs.plan.pre] } : P.caretAnchoredEdits(base, bs.plan, SETTINGS))
        kept(out, `fence BS #${n}`)
        settles(out, `fence BS (${bs.mode}) #${n}`)
      }
      // Tab (caret)
      for (const dir of [1, -1]) {
        const ip = P.indentPlan(base, caretLine, caretLine, dir, SETTINGS, caret)
        if (inCode) ok(ip === null, `fence Tab not taken over #${n} (${JSON.stringify(base)} @${caret})`)
        else {
          const out = ip === null ? null : applySet(base, { main: ip, right: ip.pre === undefined ? [] : [ip.pre] })
          kept(out, `fence Tab #${n}`)
          settles(out, `fence Tab (${dir}) #${n}`)
        }
      }
      // ⌘⇧7 / ⌘⇧8 (caret)
      for (const kind of ['bullet', 'ordered']) {
        const tp = P.togglePlan(base, caretLine, caretLine, kind, SETTINGS, caret)
        if (inCode) ok(tp === null, `fence toggle not taken over #${n} (${JSON.stringify(base)} @${caret})`)
        else {
          const out = tp === null ? null : applySet(base, { main: tp.plan, right: tp.pre === null ? [] : [tp.pre] })
          kept(out, `fence toggle #${n}`)
          settles(out, `fence toggle (${kind}) #${n}`)
        }
      }
      // Selections: an end on a code line → not taken over; spanning a block → the code stays.
      const lo = Math.floor(rnd() * baseLines.length)
      const hi = Math.floor(rnd() * baseLines.length)
      const a = Math.min(lo, hi)
      const b = Math.max(lo, hi)
      const ends = isCode[a] === true || isCode[b] === true
      const st = P.togglePlan(base, a, b, rnd() < 0.5 ? 'bullet' : 'ordered', SETTINGS)
      if (ends) ok(st === null, `fence selection toggle not taken over #${n} (${JSON.stringify(base)} ${a}..${b})`)
      else {
        const out = st === null ? null : applySet(base, { main: st.plan, right: st.pre === null ? [] : [st.pre] })
        kept(out, `fence selection toggle #${n}`)
        settles(out, `fence selection toggle #${n}`)
      }
      const dir2 = rnd() < 0.5 ? 1 : -1
      const si = P.indentPlan(base, a, b, dir2, SETTINGS)
      if (ends) ok(si === null, `fence selection Tab not taken over #${n} (${JSON.stringify(base)} ${a}..${b})`)
      else {
        const out = si === null ? null : applySet(base, { main: si, right: si.pre === undefined ? [] : [si.pre] })
        kept(out, `fence selection Tab #${n}`)
        settles(out, `fence selection Tab (${dir2}) #${n}`)
      }
      // A random selection [selA, selB): it reaches into the code when a code
      // line lies in it — or when it ends right after a line break and the
      // line below is code. Then Shift+Enter is not taken over.
      const selA = Math.floor(rnd() * (base.length + 1))
      const selB = Math.floor(rnd() * (base.length + 1))
      const lo2 = Math.min(selA, selB)
      const hi2 = Math.max(selA, selB)
      const from = P.lineIndexOf(base, lo2)
      const to = P.lineIndexOf(base, Math.max(lo2, hi2 - 1))
      const reaches = isCode.slice(from, to + 1).some(Boolean)
        || (hi2 > lo2 && hi2 < base.length && base.charAt(hi2 - 1) === '\n' && isCode[P.lineIndexOf(base, hi2)] === true)
      eq(P.inFence(base, selA, selB), reaches, `fence inFence follows the rule #${n} (${JSON.stringify(base)} ${selA}..${selB})`)
      if (reaches) ok(P.seDecision(base, selA, selB, FENCE_DOM, false, SETTINGS).kind === 'native', `fence selection SE not taken over #${n} (${JSON.stringify(base)} ${selA}..${selB})`)
    } catch (error) {
      threw = error
    }
    ok(threw === null, `fence no throw #${n} (${JSON.stringify(text)})${threw === null ? '' : ` — ${threw && threw.stack}`}`)
  }
  console.log(`ok   fenced-code properties ×${ROUNDS} drafts (${gestures} gestures: code kept, one gesture settles, not taken over, no throw; ${unsettled} unsettled)`)
}


// ====================================================================
// Reference implementation. The settled draft is a rule, so it can be
// written down twice: this one shares nothing with the plugin but the
// marker grammar (parseItem) and the level styles (renderOrderedCore). Its
// verdicts are kept as explicit arrays of "open" content columns and its
// numbers by looking back inside the current list — a different construction
// from the plugin's running counters. On every random fenced draft the two
// must agree, line for line.
// ====================================================================
/** Per line the number of its code block, -1 outside every one: the classifier's walk again, counting its blocks. */
function referenceBlockIds (lines) {
  const ids = lines.map(() => -1)
  let waitingFor = null
  let block = -1
  for (let k = 0; k < lines.length; k += 1) {
    const body = lines[k].replace(/^\s+/, '')
    const run = (/^(`{3,}|~{3,})/.exec(body) || [''])[0]
    const rest = body.slice(run.length)
    if (waitingFor === null) {
      if (run.length >= 3 && (run.charAt(0) !== '`' || !rest.includes('`'))) { waitingFor = run; block += 1; ids[k] = block }
    } else {
      ids[k] = block
      if (run.charAt(0) === waitingFor.charAt(0) && run.length >= waitingFor.length && /^[ \t]*\r?$/.test(rest)) waitingFor = null
    }
  }
  return ids
}
function referenceSettle (text, settings, lone) {
  const lines = text.split('\n')
  const ids = referenceBlockIds(lines)
  const code = ids.map((id) => id >= 0)
  const col = (str) => {
    let c = 0
    for (const ch of str) c += ch === '\t' ? 4 - c % 4 : 1
    return c
  }
  const lead = (str) => (/^[ \t]*/.exec(str))[0]
  const style = (d) => settings.orderedStyles[Math.max(0, Math.min(settings.orderedStyles.length - 1, Math.floor(d / Math.max(2, settings.indentUnit))))]
  const bullet = (d) => settings.bulletStyles[Math.max(0, Math.min(settings.bulletStyles.length - 1, Math.floor(d / Math.max(2, settings.indentUnit))))]
  const items = lines.map(P.parseItem)
  const marks = lines.map(() => null)
  const lists = []
  let list = null
  let open = [] // normalized content columns of the items still open
  let openWritten = [] // the same by the columns the markers were written at
  const end = () => { list = null; open = []; openWritten = [] }
  /** Would the list have run on past the code starting at `from` to an item, by a column limit of `limit`? */
  const reaches = (from, limit) => {
    let q = from
    while (q < lines.length && code[q]) {
      if (ids[q] !== ids[q - 1] && col(lead(lines[q])) < limit) return false // a block's opening line
      q += 1
    }
    return q < lines.length && items[q] !== null
  }
  for (let k = 0; k < lines.length; k += 1) {
    if (code[k]) {
      if (ids[k] !== ids[k - 1] && list !== null && col(lead(lines[k])) < Math.min(...open)) {
        if (reaches(k, Math.min(...openWritten))) marks[list[list.length - 1]].leftAlone = true
        end()
      }
      continue
    }
    const it = items[k]
    if (it === null) { end(); continue }
    if (list === null) { list = []; lists.push(list) }
    let ordinal = null
    if (it.ordered) {
      // the ordered items at this indent since the last shallower one in this list
      let at = list.length
      while (at > 0 && items[list[at - 1]].indentLen >= it.indentLen) at -= 1
      ordinal = 1 + list.slice(at).filter((m) => items[m].ordered && items[m].indentLen === it.indentLen).length
    }
    const indentCol = col(it.indent)
    open = open.filter((c) => c <= indentCol)
    openWritten = openWritten.filter((c) => c <= indentCol)
    // The line's content column as it will stand after the write: a marker
    // the write rule replaces yields exactly the line that rule writes (its
    // first space becomes one space, the rest stay), a marker that stays (an
    // ordered one already right, any bullet) keeps the line as written.
    let w = it.coreLen // past the marker and every space / tab behind it
    while (w < lines[k].length && (lines[k].charAt(w) === ' ' || lines[k].charAt(w) === '\t')) w += 1
    const asWritten = col(lines[k].slice(0, w))
    const core = it.ordered ? P.renderOrderedCore(style(it.indentLen), ordinal) : bullet(it.indentLen)
    const spacing = (/^[ \t]*/.exec(it.rest.slice(1)) || [''])[0] // what the write rule leaves of the spacing
    const asRewritten = col(it.indent + core + ' ' + spacing)
    open.push(it.ordered && core !== lines[k].slice(it.indentLen, it.coreLen) ? asRewritten : asWritten)
    openWritten.push(asWritten)
    list.push(k)
    marks[k] = { ordinal, leftAlone: false }
  }
  const out = lines.slice()
  for (const l of lists) {
    for (const k of l) {
      const it = items[k]
      // Two items or more: in order. One: as written — unless an exit is being
      // applied (`lone` is defined: every single ordered item normalizes) or a code block left it.
      if (l.length === 1 && !(lone !== undefined && it.ordered) && !marks[k].leftAlone) continue
      if (!it.ordered) continue // bullets are never restyled by the renumber
      const core = P.renderOrderedCore(style(it.indentLen), marks[k].ordinal)
      if (core === lines[k].slice(it.indentLen, it.coreLen)) continue // the marker is already the one wanted: the line stays as written, spacing included
      out[k] = it.indent + core + ' ' + it.rest.replace(/^[ \t]/, '')
    }
  }
  return out.join('\n')
}
{
  let seed = 20261210
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const PIECES = ['', '1. 甲', '2. 乙', '9. 丙', '10. 丁', '- 戊', '  - 己', 'plain 庚', '   12. 辛', '  20. 壬',
    '① 癸', '(3) 子', 'a) 丑', '100. 寅', '1.    卯', '1)\t辰', '1.\t巳', '  a. 午', '    (7) 未',
    '```', '~~~', '   ```', '  ```', '  ~~~', '   ~~~', '    ```', '\t```', '```', '~~~\u00a0', '   ``` ', '~~~ js', 'code']
  const shuffled = (xs) => {
    const ys = xs.slice()
    for (let i = ys.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1))
      const t = ys[i]; ys[i] = ys[j]; ys[j] = t
    }
    return ys
  }
  const ROUNDS = 600
  let compared = 0
  let agreed = 0
  for (let n = 0; n < ROUNDS; n += 1) {
    const lines = []
    const count = 1 + Math.floor(rnd() * 10)
    for (let i = 0; i < count; i += 1) lines.push(PIECES[Math.floor(rnd() * PIECES.length)])
    const text = lines.join('\n')
    for (let v = 0; v < 3; v += 1) {
      // Styles shuffled per level: the normalized marker may be wider or narrower than the written one.
      const settings = {
        indentUnit: [2, 4, 8][Math.floor(rnd() * 3)],
        autoRenumber: true,
        orderedStyles: shuffled(['arabic', 'letter', 'circle', 'paren', 'greek', 'arabic']),
        bulletStyles: ['-', '*', '+', '•', '○', '▪'],
      }
      const lone = rnd() < 0.3 ? Math.floor(rnd() * lines.length) : undefined
      let threw = null
      let got = null
      let want = null
      try {
        const plan = P.renumberPlan(text, settings, lone)
        got = plan === null ? text : apply(text, plan)
        want = referenceSettle(text, settings, lone)
      } catch (error) {
        threw = error
      }
      ok(threw === null, `reference no throw #${n}.${v} (${JSON.stringify(text)})`, String(threw && threw.stack))
      if (threw !== null) continue
      compared += 1
      if (got === want) agreed += 1
      ok(got === want, `reference agrees #${n}.${v} (${JSON.stringify(text)}, unit ${settings.indentUnit}, styles ${settings.orderedStyles.join(' ')}, lone ${lone})`,
        `  plugin   ${JSON.stringify(got)}\n  reference ${JSON.stringify(want)}`)
    }
  }
  console.log(`ok   reference implementation ×${compared} settled drafts (${agreed} agree with the plugin)`)
}

// ====================================================================
// At scale, with tabs behind markers and every level style. Three questions
// per draft — is the settled draft what the reference writes, is ONE pass a
// fixed point, and does every gesture on a settled draft leave a settled
// draft — none of them answered by the plugin's own word.
// ====================================================================
{
  let seed = 20261211
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const PIECES = ['', '1. 甲', '2.\t乙', '9. 丙', '10.\t丁', '- 戊', '  - 己', 'plain 庚', '   12. 辛', '  20.\t壬',
    '① 癸', '(3)\t子', 'a)\t丑', '100. 寅', '1.    卯', '1)\t辰', '1.\t巳', '  a.\t午', '    (7) 未', '- \t申',
    '```', '~~~', '   ```', '  ```', '  ~~~', '   ~~~', '    ```', '\t```', '\t~~~', '```', '~~~\u00a0', '   ``` ', '~~~ js', 'code']
  const shuffled = (xs) => {
    const ys = xs.slice()
    for (let i = ys.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rnd() * (i + 1))
      const t = ys[i]; ys[i] = ys[j]; ys[j] = t
    }
    return ys
  }
  const applySet = (text, edits) => {
    let cursor = text
    for (const right of edits.right) cursor = apply(cursor, right)
    return apply(cursor, edits.main)
  }
  const DRAFTS = 10000
  let draftsCompared = 0
  let agreed = 0
  let unsettled = 0
  let gestures = 0
  let unsettledGestures = 0
  for (let n = 0; n < DRAFTS; n += 1) {
    const lines = []
    const count = 1 + Math.floor(rnd() * 12)
    for (let i = 0; i < count; i += 1) lines.push(PIECES[Math.floor(rnd() * PIECES.length)])
    const text = lines.join('\n')
    const settings = {
      indentUnit: [2, 4, 8][Math.floor(rnd() * 3)],
      autoRenumber: true,
      orderedStyles: shuffled(['arabic', 'letter', 'circle', 'paren', 'greek', 'arabic']),
      bulletStyles: ['-', '*', '+', '•', '○', '▪'],
    }
    const lone = rnd() < 0.3 ? Math.floor(rnd() * lines.length) : undefined
    let threw = null
    try {
      const plan = P.renumberPlan(text, settings, lone)
      const settled = plan === null ? text : apply(text, plan)
      draftsCompared += 1
      const want = referenceSettle(text, settings, lone)
      if (settled === want) agreed += 1
      ok(settled === want, `sweep reference agrees #${n} (${JSON.stringify(text)}, unit ${settings.indentUnit}, styles ${settings.orderedStyles.join(' ')}, lone ${lone})`,
        `  plugin   ${JSON.stringify(settled)}\n  reference ${JSON.stringify(want)}`)
      const left = P.renumberPlan(settled, settings)
      if (left !== null) unsettled += 1
      ok(left === null, `sweep one pass settles #${n} (${JSON.stringify(text)})`, `  left ${JSON.stringify(left)} in ${JSON.stringify(settled)}`)
      // Gestures, from the settled draft, on item lines only.
      const sLines = settled.split('\n')
      const code = referenceBlockIds(sLines)
      const starts = []
      let at = 0
      for (const line of sLines) { starts.push(at); at += line.length + 1 }
      const settledAfter = (out, label) => {
        gestures += 1
        const again = P.renumberPlan(out, settings)
        if (again !== null) unsettledGestures += 1
        ok(again === null, `${label} leaves the draft settled #${n} (${JSON.stringify(settled)})`, `  after ${JSON.stringify(out)}\n  left  ${JSON.stringify(again)}`)
      }
      for (let g = 0; g < 3; g += 1) {
        const k = Math.floor(rnd() * sLines.length)
        if (code[k] >= 0) continue
        const caret = starts[k] + sLines[k].length
        const se = P.seDecision(settled, caret, caret, FENCE_DOM, false, settings)
        if (se.kind === 'insert' && se.renum) {
          const afterSE = apply(settled, se.plan)
          settledAfter(applySet(settled, P.caretAnchoredEdits(settled, se.plan, settings, se.exited ? P.exitLoneLine(afterSE, se.plan.start + se.plan.text.length) : undefined)), `sweep Shift+Enter @${k}`)
        }
        const bs = P.backspacePlan(settled, caret, settings)
        if (bs.consume) settledAfter(applySet(settled, bs.mode === 'promote' ? { main: bs.plan, right: bs.plan.pre === undefined ? [] : [bs.plan.pre] } : P.caretAnchoredEdits(settled, bs.plan, settings)), `sweep Backspace (${bs.mode}) @${k}`)
        for (const dir of [1, -1]) {
          const ip = P.indentPlan(settled, k, k, dir, settings, caret)
          if (ip !== null) settledAfter(applySet(settled, { main: ip, right: ip.pre === undefined ? [] : [ip.pre] }), `sweep Tab (${dir}) @${k}`)
        }
        for (const kind of ['bullet', 'ordered']) {
          const tp = P.togglePlan(settled, k, k, kind, settings, caret)
          if (tp !== null) settledAfter(applySet(settled, { main: tp.plan, right: tp.pre === null ? [] : [tp.pre] }), `sweep toggle (${kind}) @${k}`)
        }
      }
      // And one selection gesture across two random lines.
      const lo = Math.floor(rnd() * sLines.length)
      const hi = Math.floor(rnd() * sLines.length)
      const a = Math.min(lo, hi)
      const b = Math.max(lo, hi)
      if (code[a] < 0 && code[b] < 0) {
        const si = P.indentPlan(settled, a, b, rnd() < 0.5 ? 1 : -1, settings)
        if (si !== null) settledAfter(applySet(settled, { main: si, right: si.pre === undefined ? [] : [si.pre] }), `sweep selection Tab ${a}..${b}`)
        const st = P.togglePlan(settled, a, b, rnd() < 0.5 ? 'bullet' : 'ordered', settings)
        if (st !== null) settledAfter(applySet(settled, { main: st.plan, right: st.pre === null ? [] : [st.pre] }), `sweep selection toggle ${a}..${b}`)
      }
    } catch (error) {
      threw = error
    }
    ok(threw === null, `sweep no throw #${n} (${JSON.stringify(text)})`, String(threw && threw.stack))
  }
  console.log(`ok   tab/style sweep ×${DRAFTS} drafts: reference agrees on ${agreed} of ${draftsCompared}; unsettled after one pass: ${unsettled}; ${gestures} gestures on settled drafts, unsettled: ${unsettledGestures}`)
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`)
  process.exit(1)
}
console.log(`\nall ${passes} tests passed`)
