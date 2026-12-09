// Runtime integration tests: drive the REAL Runtime component (key handler +
// auto-renumber reaction) the way the DSH composer would.
//
// client.js keeps `onKey` and the renumber effect inside a React component, so
// test-pure.cjs (pure planners) cannot reach them. This harness mounts the
// component through `ctx.slots.register` with:
//   - a minimal React runtime (hook slots keyed by call order; effects run
//     after each render when their deps changed, exactly like React);
//   - a fake DOM good enough for the plugin's probes (blockText walk,
//     selection anchors, block indexes, listeners, rAF);
//   - a fake composer whose behaviour is copied from the running DSH source
//     (dsh-client-ui-conversation: facade.ts, editor/runtime.ts,
//     editor/span-map.ts, editor/projection.ts):
//       * insertText(text, span): revision CAS, then "select [start,end) and
//         insert" — the caret ALWAYS lands at start + text.length, and every
//         successful call is its own undo entry (tag = paste);
//       * setDraft(text): whole-draft replace, one paragraph per line, caret
//         at the end, merged into the undo history (no new entry);
//       * draftRev advances only when the draft TEXT changes;
//       * native typing merges into the open undo entry;
//       * effects (the renumber reaction) run once after the whole key event.
//
// Every scenario below encodes user-visible behaviour promised by README.md:
// draft text, caret position, and "the reaction never drags the caret away
// from the line being edited, and never fights Cmd+Z".

const path = require('path')

let definition = null
global.window = { __ModuleLoader__: { load (def) { definition = def } } }
require(path.join(__dirname, 'client.js'))
if (definition === null) throw new Error('client.js did not register with __ModuleLoader__')

// ---------------------------------------------------------------------------
// Fake DOM
// ---------------------------------------------------------------------------

class FakeNode {
  constructor () { this.parentNode = null }
  get isConnected () {
    let node = this
    while (node.parentNode !== null) node = node.parentNode
    return node === documentRoot
  }
  get previousSibling () {
    const parent = this.parentNode
    if (parent === null) return null
    const index = parent.childNodes.indexOf(this)
    return index > 0 ? parent.childNodes[index - 1] : null
  }
  remove () {
    const parent = this.parentNode
    if (parent === null) return
    const index = parent.childNodes.indexOf(this)
    if (index >= 0) parent.childNodes.splice(index, 1)
    this.parentNode = null
  }
}
FakeNode.TEXT_NODE = 3
FakeNode.ELEMENT_NODE = 1

class FakeText extends FakeNode {
  constructor (data) { super(); this.nodeType = 3; this.nodeName = '#text'; this.data = data }
  get textContent () { return this.data }
}

/** Minimal selector support: tag, .class, [a="v"], [a^="v"] (one compound). */
/** A selector list ("a, b") matches when ANY of its compounds matches. */
function parseSelector (selector) {
  return String(selector).split(',').map(part => parseCompound(part.trim()))
}

function parseCompound (selector) {
  const compound = { tag: null, classes: [], attrs: [] }
  let rest = selector
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)
  if (tag !== null) { compound.tag = tag[0].toUpperCase(); rest = rest.slice(tag[0].length) }
  while (rest.length > 0) {
    const cls = /^\.([\w-]+)/.exec(rest)
    if (cls !== null) { compound.classes.push(cls[1]); rest = rest.slice(cls[0].length); continue }
    const attr = /^\[([\w-]+)(?:(\^?=)"?([^"\]]*)"?)?\]/.exec(rest)
    if (attr !== null) { compound.attrs.push({ name: attr[1], op: attr[2], value: attr[3] }); rest = rest.slice(attr[0].length); continue }
    throw new Error('unsupported selector: ' + selector)
  }
  return compound
}

function matchesCompound (element, compound) {
  if (compound.tag !== null && element.nodeName !== compound.tag) return false
  const classes = String(element.attrs.class ?? '').split(/\s+/).filter(c => c !== '')
  for (const cls of compound.classes) if (!classes.includes(cls)) return false
  for (const attr of compound.attrs) {
    const actual = element.attrs[attr.name]
    if (actual === undefined) return false
    if (attr.op === '=' && actual !== attr.value) return false
    if (attr.op === '^=' && !actual.startsWith(attr.value)) return false
  }
  return true
}

class FakeElement extends FakeNode {
  constructor (name, attrs = {}) {
    super()
    this.nodeType = 1
    this.nodeName = name.toUpperCase()
    this.attrs = { ...attrs }
    this.childNodes = []
  }
  get children () { return this.childNodes.filter(node => node.nodeType === 1) }
  get textContent () { return this.childNodes.map(node => node.textContent).join('') }
  getAttribute (name) { return name in this.attrs ? this.attrs[name] : null }
  setAttribute (name, value) { this.attrs[name] = String(value) }
  get classList () {
    const self = this
    const list = () => String(self.attrs.class ?? '').split(/\s+/).filter(c => c !== '')
    return {
      add (cls) { const set = new Set(list()); set.add(cls); self.attrs.class = [...set].join(' ') },
      remove (cls) { const set = new Set(list()); set.delete(cls); self.attrs.class = [...set].join(' ') },
    }
  }
  append (...nodes) { for (const node of nodes) { node.remove(); node.parentNode = this; this.childNodes.push(node) } }
  insertAt (index, ...nodes) {
    const at = Math.max(0, Math.min(index, this.childNodes.length))
    for (const node of nodes) { node.remove(); node.parentNode = this }
    this.childNodes.splice(at, 0, ...nodes)
  }
  querySelectorAll (selector) {
    const compounds = parseSelector(selector)
    const out = []
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (compounds.some(compound => matchesCompound(child, compound))) out.push(child)
          walk(child)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector (selector) { return this.querySelectorAll(selector)[0] ?? null }
  contains (node) {
    for (let at = node; at !== null && at !== undefined; at = at.parentNode) if (at === this) return true
    return false
  }
  closest (selector) {
    const compounds = parseSelector(selector)
    for (let at = this; at !== null; at = at.parentNode) {
      if (at.nodeType === 1 && compounds.some(compound => matchesCompound(at, compound))) return at
    }
    return null
  }
  getBoundingClientRect () { return { left: 400, top: 500, width: 26, height: 26 } }
}

const documentRoot = new FakeElement('#document')
const documentListeners = []
const rafQueue = new Map()
let rafSeq = 0

class FakeRange {
  constructor () { this.start = null; this.end = null }
  selectNodeContents (node) { this.start = { node, offset: 0 }; this.end = { node, offset: node.childNodes.length } }
  collapse () { this.end = this.start }
  setStartAfter (node) {
    const parent = node.parentNode
    const point = { node: parent, offset: parent.childNodes.indexOf(node) + 1 }
    this.start = point
    this.end = point
  }
  compareBoundaryPoints (_type, other) {
    const sign = offsetOfPoint(this.end) - offsetOfPoint(other.start)
    return sign < 0 ? -1 : sign > 0 ? 1 : 0
  }
}

global.Range = { END_TO_START: 2 }
global.requestAnimationFrame = (fn) => { rafSeq += 1; rafQueue.set(rafSeq, fn); return rafSeq }
global.cancelAnimationFrame = (id) => { rafQueue.delete(id) }

const document = {
  nodeType: 9,
  hidden: false,
  body: new FakeElement('body'),
  addEventListener (type, fn, capture) { documentListeners.push({ type, fn, capture: capture === true }) },
  removeEventListener (type, fn, capture) {
    const at = documentListeners.findIndex(entry => entry.type === type && entry.fn === fn && entry.capture === (capture === true))
    if (at >= 0) documentListeners.splice(at, 1)
  },
  dispatch (type, event) { for (const entry of [...documentListeners]) if (entry.type === type) entry.fn(event) },
  listenerCount (type) { return documentListeners.filter(entry => entry.type === type).length },
  querySelector (selector) { return document.body.querySelector(selector) },
  createRange () { return new FakeRange() },
}
global.document = document
documentRoot.append(document.body)
global.Node = FakeNode

/** Browser selection: anchor/focus are DOM points inside a composer. */
let selection = null
global.window.getSelection = () => ({
  get isCollapsed () { return selection !== null && selection.anchorNode === selection.focusNode && selection.anchorOffset === selection.focusOffset },
  get rangeCount () { return selection === null ? 0 : 1 },
  get anchorNode () { return selection === null ? null : selection.anchorNode },
  get anchorOffset () { return selection === null ? 0 : selection.anchorOffset },
  get focusNode () { return selection === null ? null : selection.focusNode },
  get focusOffset () { return selection === null ? 0 : selection.focusOffset },
  getRangeAt () {
    const range = new FakeRange()
    range.start = { node: selection.anchorNode, offset: selection.anchorOffset }
    range.end = { node: selection.focusNode, offset: selection.focusOffset }
    return range
  },
  removeAllRanges () { selection = null },
  addRange (range) { selection = { anchorNode: range.start.node, anchorOffset: range.start.offset, focusNode: range.end.node, focusOffset: range.end.offset } },
  modify (_alter, direction) {
    const hosts_ = liveHosts()
    const current = offsetOfPoint({ node: selection.anchorNode, offset: selection.anchorOffset })
    placeCaret(hosts_[0], current + (direction === 'backward' ? -1 : 1))
  },
})

const storage = new Map()
global.window.localStorage = {
  getItem: key => storage.has(key) ? storage.get(key) : null,
  setItem: (key, value) => { storage.set(key, String(value)) },
}

// ---------------------------------------------------------------------------
// Composer projection: detect text, DOM points, detect offsets
// ---------------------------------------------------------------------------

function detectLen (node) {
  if (node.nodeType === 3) return node.data.length
  if (node.nodeName === 'BR') return node.getAttribute('data-placeholder') !== null ? 0 : 1
  return node.childNodes.reduce((sum, child) => sum + detectLen(child), 0)
}

/** Walk the composer like the host's $composerLayout: text, <br>, block gaps. */
function layout (editable) {
  const blocks = []
  let pos = 0
  editable.children.forEach((block, index) => {
    if (index > 0) pos += 1
    const start = pos
    const leaves = []
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          leaves.push({ node: child, start: pos, len: child.data.length })
          pos += child.data.length
        } else if (child.nodeName === 'BR') {
          if (child.getAttribute('data-placeholder') === null) {
            leaves.push({ node: child, start: pos, len: 1, br: true })
            pos += 1
          }
        } else walk(child)
      }
    }
    walk(block)
    blocks.push({ node: block, start, end: pos, leaves })
  })
  const text = blocks
    .map(block => block.leaves.map(leaf => leaf.br === true ? '\n' : leaf.node.data).join(''))
    .join('\n')
  return { blocks, text, length: text.length }
}

function composerOf (node) {
  for (let at = node; at !== null && at !== undefined; at = at.parentNode) {
    if (at.nodeType === 1 && at.getAttribute('data-composer-input') !== null) return at
  }
  return null
}

/** Detect offset of one DOM point (text node offset or element child index). */
function offsetOfPoint (point) {
  const editable = composerOf(point.node)
  if (editable === null) return 0
  const { blocks } = layout(editable)
  if (point.node.nodeType === 3) {
    for (const block of blocks) {
      const leaf = block.leaves.find(entry => entry.node === point.node)
      if (leaf !== undefined) return leaf.start + Math.min(point.offset, leaf.len)
    }
    return 0
  }
  const block = blocks.find(entry => entry.node === point.node)
  if (block === undefined) return 0
  let offset = block.start
  for (let i = 0; i < point.offset && i < point.node.childNodes.length; i += 1) offset += detectLen(point.node.childNodes[i])
  return offset
}

/**
 * DOM point resolving one detect offset the way the host's resolvePoint does:
 * inside a text segment → text point; a <br>'s own offset → the element point
 * on its leading side; a paragraph gap → the end of the block before it; the
 * document end → the end of the last block.
 */
function resolveOffset (editable, offset) {
  const { blocks, length } = layout(editable)
  if (offset < 0 || offset > length) return null
  if (blocks.length === 0) return { node: editable, offset: 0 }
  for (const block of blocks) {
    for (const leaf of block.leaves) {
      if (offset < leaf.start + leaf.len) {
        if (leaf.br === true) return { node: block.node, offset: block.node.childNodes.indexOf(leaf.node) }
        return { node: leaf.node, offset: offset - leaf.start }
      }
    }
    if (offset <= block.end) {
      if (block.leaves.length === 0) return { node: block.node, offset: 0 }
      return { node: block.node, offset: block.node.childNodes.length }
    }
  }
  return null
}

/**
 * Where the browser puts the caret for one detect offset. `atBlockStart`
 * settles the paragraph-gap ambiguity (the end of the block above vs the
 * start of the block below).
 */
function caretPoint (editable, offset, { atBlockStart = false } = {}) {
  const { blocks, length } = layout(editable)
  const at = Math.max(0, Math.min(offset, length))
  if (blocks.length === 0) return { node: editable, offset: 0 }
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (atBlockStart && at === block.end && index + 1 < blocks.length) continue
    if (at === block.start) {
      const first = block.leaves[0]
      if (first === undefined) return { node: block.node, offset: 0 } // caret inside an empty paragraph
      if (first.br === true) return { node: block.node, offset: block.node.childNodes.indexOf(first.node) }
      return { node: first.node, offset: 0 }
    }
    if (at <= block.end) {
      if (block.leaves.length === 0) return { node: block.node, offset: 0 } // the only place to be in an empty paragraph
      // The end of a text leaf wins: a caret right before a <br> sits there.
      const textLeaf = block.leaves.find(leaf => leaf.br !== true && at >= leaf.start && at <= leaf.start + leaf.len)
      if (textLeaf !== undefined) return { node: textLeaf.node, offset: at - textLeaf.start }
      const br = block.leaves.find(leaf => leaf.br === true && at === leaf.start)
      if (br !== undefined) return { node: block.node, offset: block.node.childNodes.indexOf(br.node) }
      const last = block.leaves[block.leaves.length - 1]
      return { node: block.node, offset: block.node.childNodes.indexOf(last.node) + 1 }
    }
  }
  const lastBlock = blocks[blocks.length - 1]
  return { node: lastBlock.node, offset: lastBlock.node.childNodes.length }
}

/** Where the caret rests right after `text` was inserted at `start`. */
function caretAfterInsert (editable, start, text) {
  const at = start + text.length
  const { blocks } = layout(editable)
  if (text !== '' && !text.endsWith('\n')) {
    for (const block of blocks) {
      const leaf = block.leaves.find(entry => entry.br !== true && at > entry.start && at <= entry.start + entry.len)
      if (leaf !== undefined) return { node: leaf.node, offset: at - leaf.start }
    }
  }
  // Right after a <br>: the next text leaf at 0, else the element point.
  for (const block of blocks) {
    const leaf = block.leaves.find(entry => entry.br !== true && entry.start === at)
    if (leaf !== undefined) return { node: leaf.node, offset: 0 }
  }
  return caretPoint(editable, at)
}

// ---------------------------------------------------------------------------
// Fake composer (host semantics copied from the running DSH source)
// ---------------------------------------------------------------------------

const liveHosts = () => hosts.filter(host => host.editable.isConnected)
const hosts = []

function spanOf (text) {
  const span = new FakeElement('span', { 'data-lexical-text': 'true' })
  span.append(new FakeText(text))
  return span
}

const placeholderBr = () => new FakeElement('br', { 'data-placeholder': '' })

function serializeNode (node) {
  if (node.nodeType === 3) return { kind: 'text', data: node.data }
  if (node.nodeName === 'BR') return { kind: 'br', placeholder: node.getAttribute('data-placeholder') !== null }
  return { kind: node.nodeName, attrs: { ...node.attrs }, children: node.childNodes.map(serializeNode) }
}

function deserializeNode (node) {
  if (node.kind === 'text') return new FakeText(node.data)
  return new FakeElement(node.kind, node.attrs ?? {})
}

function buildNode (spec) {
  const node = deserializeNode(spec)
  for (const child of spec.children ?? []) node.append(buildNode(child))
  return node
}

function describePoint (editable, point) {
  const path = []
  let node = point.node
  while (node !== editable && node !== null) {
    const parent = node.parentNode
    path.unshift(parent.childNodes.indexOf(node))
    node = parent
  }
  return { path, offset: point.offset }
}

function pointFromDescription (editable, described) {
  let node = editable
  for (const index of described.path) node = node.childNodes[index]
  return { node, offset: described.offset }
}

class ComposerHost {
  /**
   * @param form 'paragraphs' — one <p> per line (setDraft / restored draft);
   *   'single' — ONE <p> whose line breaks are <br> (typed / plugin-inserted).
   */
  constructor ({ text = '', form = 'paragraphs' } = {}) {
    this.card = new FakeElement('div', { 'data-composer-card': '' })
    this.tools = new FakeElement('div', { class: 'tools' })
    this.editable = new FakeElement('div', {
      contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'data-composer-input': '',
    })
    this.card.append(this.editable, this.tools)
    document.body.append(this.card)
    this.rev = 0
    this.phase = 'plain'
    this.occurrences = []
    this.undoStack = []
    this.redoStack = []
    this.typingOpen = false // the previous entry was native typing (merge window)
    this.edits = [] // every inputActions.insertText call, in order
    this.subscribers = new Set()
    this.fill(text)
    hosts.push(this)
    this.actions = {
      captureInsertion: () => {
        const span = this.span()
        return { start: span.start, end: span.end, draftRev: this.rev }
      },
      insertText: (text, span) => {
        const ok = this.insertText(text, span)
        this.edits.push({ text, start: span.start, end: span.end, ok })
        return ok
      },
      setDraft: (text) => { this.setDraft(text) },
    }
  }

  /** Rebuild the whole document: one paragraph per line, caret at the end. */
  fill (text) {
    for (const block of [...this.editable.children]) block.remove()
    const lines = String(text).split('\n')
    for (const line of lines) {
      const paragraph = new FakeElement('p')
      if (line === '') paragraph.append(placeholderBr())
      else paragraph.append(spanOf(line))
      this.editable.append(paragraph)
    }
    if (lines.length === 1 && lines[0] === '') this.fill_singleEmpty = true
    const point = caretPoint(this.editable, this.text().length)
    this.select(point)
  }

  select (point) {
    selection = { anchorNode: point.node, anchorOffset: point.offset, focusNode: point.node, focusOffset: point.offset }
  }

  text () { return layout(this.editable).text }

  state () {
    return { draft: this.text(), draftRev: this.rev, phase: this.phase, occurrences: this.occurrences }
  }

  /** Ordered detect span of the browser selection; absent → document end. */
  span () {
    if (selection === null || composerOf(selection.anchorNode) !== this.editable) {
      const at = this.text().length
      return { start: at, end: at }
    }
    const anchor = offsetOfPoint({ node: selection.anchorNode, offset: selection.anchorOffset })
    const focus = offsetOfPoint({ node: selection.focusNode, offset: selection.focusOffset })
    return { start: Math.min(anchor, focus), end: Math.max(anchor, focus) }
  }

  caret () { return this.span().start }

  frozen () { return this.phase !== 'plain' && this.phase !== 'claimed' }

  snapshot () {
    const own = selection !== null && composerOf(selection.anchorNode) === this.editable
    return {
      blocks: this.editable.children.map(block => serializeNode(block)),
      sel: own
        ? { anchor: describePoint(this.editable, { node: selection.anchorNode, offset: selection.anchorOffset }), focus: describePoint(this.editable, { node: selection.focusNode, offset: selection.focusOffset }) }
        : null,
    }
  }

  restore (snapshot) {
    for (const block of [...this.editable.children]) block.remove()
    for (const spec of snapshot.blocks) this.editable.append(buildNode(spec))
    if (snapshot.sel !== null) {
      const anchor = pointFromDescription(this.editable, snapshot.sel.anchor)
      const focus = pointFromDescription(this.editable, snapshot.sel.focus)
      selection = { anchorNode: anchor.node, anchorOffset: anchor.offset, focusNode: focus.node, focusOffset: focus.offset }
    }
  }

  /** One editor update: apply, then revision / history bookkeeping. */
  commit (mutate, { tag }) {
    const beforeText = this.text()
    const before = this.snapshot()
    mutate()
    if (this.text() === beforeText) return false
    this.rev += 1
    if (tag === 'historic') {
      // handled by undo()/redo()
    } else if (tag === 'history-merge' || (tag === 'type' && this.typingOpen)) {
      // merged into the open entry: nothing to push
    } else {
      this.undoStack.push(before)
      this.redoStack = []
    }
    this.typingOpen = tag === 'type'
    for (const subscriber of this.subscribers) subscriber()
    return true
  }

  /** The host's $replaceDetectSpanWithText: select [start,end), insert. */
  applyRange (start, end, text, { tag = 'paste' } = {}) {
    const length = this.text().length
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > length) return false
    this.commit(() => {
      const point = replaceDetectRange(this.editable, start, end, text)
      if (point !== null) this.select(point)
    }, { tag })
    // The host reports "the range mapped and the edit applied" even when the
    // text is unchanged (a marker rewritten with itself only moves the caret).
    return true
  }

  insertText (text, span) {
    if (this.frozen()) return false
    if (span.draftRev !== this.rev) return false
    return this.applyRange(span.start, span.end, text.replace(/[\uE100-\uE11D\uFFFC]/gu, ''))
  }

  /** Native typing over the current selection. */
  type (text) {
    const span = this.span()
    return this.applyRange(span.start, span.end, text, { tag: 'type' })
  }

  /** Replace the draft exactly the way the host's setDraft does. */
  setDraft (text) {
    const clean = String(text).replace(/[\uE100-\uE11D\uFFFC]/gu, '')
    if (clean === this.text()) return
    this.commit(() => { this.fill(clean) }, { tag: 'history-merge' })
  }

  undo () {
    if (this.undoStack.length === 0) return false
    const target = this.undoStack.pop()
    this.redoStack.push(this.snapshot())
    this.commit(() => { this.restore(target) }, { tag: 'historic' })
    this.typingOpen = false
    return true
  }

  redo () {
    if (this.redoStack.length === 0) return false
    const target = this.redoStack.pop()
    this.undoStack.push(this.snapshot())
    this.commit(() => { this.restore(target) }, { tag: 'historic' })
    this.typingOpen = false
    return true
  }

  dispose () {
    this.card.remove()
    const at = hosts.indexOf(this)
    if (at >= 0) hosts.splice(at, 1)
  }
}

function placeCaret (host, offset, options) {
  host.select(caretPoint(host.editable, offset, options))
}

/** Select the detect range [from, to) of the composer, anchor at `from`. */
function selectRange (host, from, to) {
  const anchor = caretPoint(host.editable, from)
  const focus = caretPoint(host.editable, to)
  selection = { anchorNode: anchor.node, anchorOffset: anchor.offset, focusNode: focus.node, focusOffset: focus.offset }
}

/**
 * Replace the detect range [start,end) with `text` inside the composer DOM.
 * Returns the DOM point where the caret rests after the insertion.
 */
function replaceDetectRange (editable, start, end, text) {
  const a = resolveOffset(editable, start)
  const b = resolveOffset(editable, end)
  if (a === null || b === null) return null
  const locate = (point) => {
    if (point.node.nodeType === 3) {
      const span = point.node.parentNode
      return { block: span.parentNode, index: span.parentNode.childNodes.indexOf(span), node: point.node, offset: point.offset }
    }
    return { block: point.node, index: point.offset, node: null, offset: 0 }
  }
  const pa = locate(a)
  const pb = locate(b)
  const drop = (node) => node.remove()
  const blockA = pa.block
  if (blockA === pb.block) {
    if (pa.node !== null && pb.node !== null && pa.node === pb.node) {
      pa.node.data = pa.node.data.slice(0, pa.offset) + pb.node.data.slice(pb.offset)
    } else {
      if (pa.node !== null) pa.node.data = pa.node.data.slice(0, pa.offset)
      if (pb.node !== null) pb.node.data = pb.node.data.slice(pb.offset)
      const from = pa.node !== null ? pa.index + 1 : pa.index
      const to = pb.node !== null ? pb.index : pb.index
      for (let i = to - 1; i >= from; i -= 1) drop(blockA.childNodes[i])
    }
  } else {
    // Across paragraphs: keep A's head and B's tail, merge B into A.
    if (pa.node !== null) {
      pa.node.data = pa.node.data.slice(0, pa.offset)
      for (let i = blockA.childNodes.length - 1; i > pa.index; i -= 1) drop(blockA.childNodes[i])
    } else {
      for (let i = blockA.childNodes.length - 1; i >= pa.index; i -= 1) drop(blockA.childNodes[i])
    }
    const blocks = editable.children
    const ia = blocks.indexOf(blockA)
    const ib = blocks.indexOf(pb.block)
    for (let i = ib - 1; i > ia; i -= 1) drop(blocks[i])
    if (pb.node !== null) pb.node.data = pb.node.data.slice(pb.offset)
    for (let i = pb.index - 1; i >= 0; i -= 1) drop(pb.block.childNodes[i])
    for (const child of [...pb.block.childNodes]) blockA.append(child)
    pb.block.remove()
  }
  // Insert `text` where the range began.
  const insertIndex = pa.node !== null ? pa.index + 1 : pa.index
  const pieces = []
  text.split('\n').forEach((piece, i) => {
    if (i > 0) pieces.push(new FakeElement('br'))
    if (piece !== '') pieces.push(spanOf(piece))
  })
  const placeholder = blockA.childNodes.length === 1 && blockA.childNodes[0].nodeName === 'BR' && blockA.childNodes[0].getAttribute('data-placeholder') !== null
  if (placeholder) drop(blockA.childNodes[0])
  if (pa.node !== null) {
    const remainder = pa.node.data.slice(pa.offset)
    pa.node.data = pa.node.data.slice(0, pa.offset)
    if (text.indexOf('\n') === -1) {
      // Plain text joins the text node it landed in (one Lexical text node).
      pa.node.data = pa.node.data + text + remainder
    } else {
      const tail = remainder === '' ? [] : [spanOf(remainder)]
      blockA.insertAt(insertIndex, ...pieces, ...tail)
    }
  } else {
    const at = Math.min(insertIndex, blockA.childNodes.length)
    blockA.insertAt(at, ...pieces)
  }
  // Tidy: drop empty text spans; an emptied paragraph keeps a placeholder.
  for (const span of [...blockA.querySelectorAll('span')]) {
    if (span.textContent === '') span.remove()
  }
  if (blockA.childNodes.length === 0) blockA.append(placeholderBr())
  // A paragraph holding just one <br> IS the host's empty-paragraph form
  // (the plugin's blockText projects it as '' too): never model it as a
  // paragraph with a lone line break, which the projections would disagree on.
  if (blockA.childNodes.length === 1 && blockA.childNodes[0].nodeName === 'BR') {
    blockA.childNodes[0].remove()
    blockA.append(placeholderBr())
  }
  return caretAfterInsert(editable, start, text)
}

// ---------------------------------------------------------------------------
// Minimal React (hook slots keyed by call order; effects flush after render)
// ---------------------------------------------------------------------------

function createReact () {
  const hooks = []
  let cursor = 0
  let dirty = false
  let pendingEffects = []
  const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const slot = () => {
    const index = cursor
    cursor += 1
    if (hooks[index] === undefined) hooks[index] = {}
    return [index, hooks[index]]
  }
  return {
    dirty: () => dirty,
    markDirty: () => { dirty = true },
    createElement (type, props, ...children) { return { type, props: props ?? {}, children } },
    useState (initial) {
      const [, hook] = slot()
      if (!('value' in hook)) hook.value = typeof initial === 'function' ? initial() : initial
      return [hook.value, (next) => { hook.value = typeof next === 'function' ? next(hook.value) : next; dirty = true }]
    },
    useRef (initial) {
      const [, hook] = slot()
      if (!('current' in hook)) hook.current = initial
      return hook
    },
    useEffect (effect, deps) {
      const [index, hook] = slot()
      if (hook.mounted === true && sameDeps(hook.deps, deps)) return
      pendingEffects.push(() => {
        if (hooks[index]?.cleanup !== undefined) hooks[index].cleanup()
        const cleanup = effect()
        hooks[index] = { mounted: true, deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
      })
    },
    useCallback (callback, deps) {
      const [, hook] = slot()
      if (!('callback' in hook) || !sameDeps(hook.deps, deps)) { hook.callback = callback; hook.deps = deps }
      return hook.callback
    },
    render (component, props, onTree) {
      let guard = 0
      do {
        cursor = 0
        pendingEffects = []
        dirty = false
        this.tree = component(props)
        if (onTree !== undefined) onTree(this.tree) // refs attach before effects, as in React
        const effects = pendingEffects
        for (const effect of effects) effect()
        guard += 1
      } while (dirty && guard < 50)
      return this.tree
    },
    unmount () {
      for (const hook of hooks) { if (hook.cleanup !== undefined) hook.cleanup(); hook.cleanup = undefined; hook.mounted = false }
      pendingEffects = []
    },
  }
}

/** Every element of a rendered tree that passes `test`, in document order. */
function collect (element, test, out = []) {
  if (element === null || typeof element !== 'object') return out
  if (test(element)) out.push(element)
  for (const child of element.children ?? []) {
    if (Array.isArray(child)) child.forEach(entry => collect(entry, test, out))
    else collect(child, test, out)
  }
  return out
}

/** Materialize the plugin's buttons (and their root) into the fake DOM. */
function attach (element, parent) {
  if (element === null || typeof element !== 'object') return
  const children = element.children ?? []
  if (typeof element.type === 'function') { children.forEach(child => attach(child, parent)); return }
  if (typeof element.type !== 'string' || !/^(div|button)$/.test(element.type)) return
  const node = new FakeElement(String(element.type), { ...(element.props.class !== undefined ? { class: element.props.class } : {}) })
  if (element.props.ref !== undefined && element.props.ref !== null) element.props.ref.current = node
  parent.append(node)
  for (const child of children) {
    if (Array.isArray(child)) child.forEach(entry => attach(entry, node))
    else attach(child, node)
  }
}

// ---------------------------------------------------------------------------
// Mount: Runtime + composer, with key/type/caret/undo drivers
// ---------------------------------------------------------------------------

const mounted = []

function mount ({ text = '', form = 'paragraphs', settings = {}, host: sharedHost = null } = {}) {
  storage.set('dsh.composerLists.settings', JSON.stringify({
    v: 2, indentUnit: 2, autoRenumber: true, showOptimize: true,
    orderedStyles: ['arabic', 'letter', 'circle', 'paren', 'greek', 'arabic'],
    bulletStyles: ['-', '*', '+', '•', '○', '▪'], ...settings,
  }))
  const react = createReact()
  const mod = definition.factory((id) => {
    if (id === 'react') return react
    if (id === 'react-dom') return { createPortal: element => element }
    throw new Error('unexpected require: ' + id)
  })
  let renderSlot = null
  const t = key => key
  const dicts = {} // every dictionary the plugin registers, by locale (v1.4.2: the settings footer's texts are asserted from them)
  mod.apply({
    locale: { register: (_namespace, locale, dict) => { dicts[locale] = dict; return () => {} }, bind: () => t },
    slots: {
      inject: (_name, fn) => fn(),
      register: (_def, render) => { renderSlot = render; return () => {} },
    },
    effect: fn => fn(),
  })
  if (renderSlot === null) throw new Error('plugin did not register its composer slot')
  const host = sharedHost ?? new ComposerHost({ text, form })
  if (sharedHost === null && form === 'single') host.toSingleParagraph()
  host.subscribers.add(() => react.markDirty())
  const props = { useInput: selector => selector(host.state()), inputActions: host.actions, t }
  let rootMounted = false
  const rerender = () => {
    const element = renderSlot(props)
    react.render(element.type, element.props, tree => {
      if (rootMounted === true) return // the root element persists across renders
      rootMounted = true
      attach(tree, host.tools)
    })
  }
  rerender()
  const session = {
    host, react, dicts, edits: () => host.edits,
    /**
     * Dispatch one keydown through the document capture listener, then flush.
     * `prevented` hands the listener an event another handler already called
     * preventDefault() on (v1.4.3); the returned event counts how often the
     * plugin itself called preventDefault / stopPropagation.
     */
    key (key, { shift = false, ctrl = false, meta = false, alt = false, code = '', target = null, flush = true, prevented = false } = {}) {
      const event = {
        key, shiftKey: shift, ctrlKey: ctrl, metaKey: meta, altKey: alt, code,
        repeat: false, isComposing: false, keyCode: 0, defaultPrevented: prevented,
        preventCalls: 0, stopCalls: 0,
        target: target ?? host.editable,
        preventDefault () { this.preventCalls += 1; this.defaultPrevented = true },
        stopPropagation () { this.stopCalls += 1 },
      }
      document.dispatch('keydown', event)
      if (flush === true) rerender()
      return event
    },
    type (chars) { host.type(chars); rerender() },
    caret (offset, options) { if (offset !== undefined) placeCaret(host, offset, options); return host.caret() },
    draft: () => host.text(),
    /**
     * One history step. `signal` is how the user triggered it: 'key'
     * (Cmd+Z / Cmd+Shift+Z, seen by the capture listener first), 'menu'
     * (Edit menu → a beforeinput history* event), or 'none'.
     */
    undo ({ signal = 'key' } = {}) {
      // As in the browser: the capture listener sees the chord, Lexical undoes
      // in the same event, and only then does React render.
      if (signal === 'key') session.key('z', { meta: true, flush: false })
      if (signal === 'menu') document.dispatch('beforeinput', { inputType: 'historyUndo', target: host.editable })
      host.undo()
      rerender()
    },
    redo ({ signal = 'key' } = {}) {
      if (signal === 'key') session.key('z', { meta: true, shift: true, flush: false })
      if (signal === 'menu') document.dispatch('beforeinput', { inputType: 'historyRedo', target: host.editable })
      host.redo()
      rerender()
    },
    beforeInput (inputType) {
      document.dispatch('beforeinput', { inputType, target: host.editable, preventDefault () { this.defaultPrevented = true }, defaultPrevented: false })
      rerender()
    },
    flush: rerender,
    /** The plugin's rendered buttons, in document order (optimize, gear). */
    buttons: () => collect(react.tree, element => element.type === 'button'),
    replace (start, end, text) { host.applyRange(start, end, text, { tag: 'type' }); rerender() },
    unmount () { react.unmount(); if (sharedHost === null) host.dispose() },
  }
  mounted.push(session)
  return session
}

/** Rebuild the draft as ONE paragraph whose line breaks are <br> nodes. */
ComposerHost.prototype.toSingleParagraph = function () {
  const lines = this.text().split('\n')
  for (const block of [...this.editable.children]) block.remove()
  const paragraph = new FakeElement('p')
  lines.forEach((line, index) => {
    if (index > 0) paragraph.append(new FakeElement('br'))
    if (line !== '') paragraph.append(spanOf(line))
  })
  this.editable.append(paragraph)
  this.select(caretPoint(this.editable, this.text().length))
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

module.exports = { mount, mounted, placeCaret, selectRange, ComposerHost, layout, caretPoint, offsetOfPoint, resolveOffset, FakeElement, spanOf, collect }

if (require.main !== module) {
  // Imported as a harness library (property tests live in test-properties.cjs).
} else {
// ---------------------------------------------------------------------------
// Scenarios. Every expectation is user-visible behaviour README.md promises:
// draft text, caret offset, and how many editor edits one key costs.
// ---------------------------------------------------------------------------

let failures = 0
let passes = 0
const fail = (label, detail) => { failures += 1; console.error(`FAIL ${label}\n${detail}`) }
const pass = (label) => { passes += 1; console.log(`ok   ${label}`) }
const show = value => JSON.stringify(value)

function eq (actual, expected, label) {
  const a = show(actual)
  const b = show(expected)
  if (a !== b) fail(label, `  actual   ${a}\n  expected ${b}`)
  else pass(label)
}
const ok = (cond, label, detail = '') => { if (cond !== true) fail(label, detail ? '  ' + detail : ''); else pass(label) }

/** One key press, then the draft / caret / edit-count expectations. */
function press (session, label, key, modifiers, expected) {
  const before = session.edits().length
  const event = session.key(key, modifiers)
  const edits = session.edits().slice(before)
  const actual = { draft: session.draft(), caret: session.caret(), edits: edits.length }
  const want = { draft: expected.draft, caret: expected.caret, edits: expected.edits ?? 1 }
  const a = show(actual)
  const b = show(want)
  if (a !== b) {
    fail(label, `  actual   ${a}\n  expected ${b}\n  edit log ${show(edits.map(e => [e.text, e.start, e.end, e.ok]))}`)
  } else pass(label)
  return event
}

const cleanup = () => { for (const session of [...mounted]) session.unmount(); mounted.length = 0 }

// --- A. README core flows in both DOM forms ------------------------------
for (const form of ['paragraphs', 'single']) {
  const s = mount({ text: '1. a', form })
  press(s, `A1 continue [${form}]`, 'Enter', { shift: true }, { draft: '1. a\n2. ', caret: 8 })
  press(s, `A2 empty item exits [${form}]`, 'Enter', { shift: true }, { draft: '1. a\n\n', caret: 6 })
  press(s, `A3 blank grows by one [${form}]`, 'Enter', { shift: true }, { draft: '1. a\n\n\n', caret: 7 })
  s.unmount()
}
{
  const s = mount({ text: 'plain text', form: 'single' })
  const event = s.key('Enter', { shift: true })
  ok(event.defaultPrevented === false, 'A4 Shift+Enter on a plain line stays native')
  eq(s.edits().length, 0, 'A4 plain line costs no edit')
  s.unmount()
}

// --- B. Shift+Enter with later siblings (the main list flow) --------------
for (const form of ['paragraphs', 'single']) {
  const s = mount({ text: '1. a\n2. c', form })
  s.caret(4)
  press(s, `B1 continue in the middle of a list [${form}]`, 'Enter', { shift: true }, { draft: '1. a\n2. \n3. c', caret: 8, edits: 2 })
  s.type('b')
  eq(s.draft(), '1. a\n2. b\n3. c', `B1 typed text lands on the new line [${form}]`)
  s.unmount()
}
{
  const s = mount({ text: '1. a\n2. b\n3. c' })
  s.caret(4)
  press(s, 'B2 three-item list shifts two later items', 'Enter', { shift: true }, { draft: '1. a\n2. \n3. b\n4. c', caret: 8, edits: 2 })
  s.unmount()
  const mid = mount({ text: '1. ab\n2. c' })
  mid.caret(4) // between a|b
  press(mid, 'B3 continue from inside the content', 'Enter', { shift: true }, { draft: '1. a\n2. b\n3. c', caret: 8, edits: 2 })
  mid.unmount()
  const last = mount({ text: '1. a\n2. b' })
  last.caret(9)
  press(last, 'B4 continue on the last item needs no renumber', 'Enter', { shift: true }, { draft: '1. a\n2. b\n3. ', caret: 13, edits: 1 })
  last.unmount()
  const bullet = mount({ text: '- a\n- c' })
  bullet.caret(3)
  press(bullet, 'B5 bullet lists share the flow', 'Enter', { shift: true }, { draft: '- a\n- \n- c', caret: 6, edits: 1 })
  bullet.unmount()
}

// --- C. Hand-written marker styles converge without moving the caret -------
{
  const s = mount({ text: '- f\n1) m' })
  s.caret(8)
  press(s, 'C1 continue on a hand-written "1)" line', 'Enter', { shift: true }, { draft: '- f\n1. m\n2. ', caret: 12, edits: 1 })
  s.unmount()
  const lone = mount({ text: 'a. x' })
  lone.caret(4)
  press(lone, 'C2 a lone letter-style item becomes 1./2. in one edit', 'Enter', { shift: true }, { draft: '1. x\n2. ', caret: 8, edits: 1 })
  lone.unmount()
}

// --- D. Exiting a list in the middle ------------------------------------
{
  const s = mount({ text: '1. a\n2. \n3. b' })
  s.caret(8)
  press(s, 'D1 middle exit leaves blank + caret line and restarts the tail', 'Enter', { shift: true }, { draft: '1. a\n\n\n1. b', caret: 6, edits: 2 })
  s.unmount()
  // A hand-edited number is the one un-converged state that persists.
  const nested = mount({ text: '1. a\n2. f\n  a. \n3. d' })
  nested.replace(5, 7, 'b.')
  eq(nested.draft(), '1. a\nb. f\n  a. \n3. d', 'D2 setup: a hand-written letter marker survives')
  nested.caret(14)
  press(nested, 'D2 exit converges earlier and later lines in the same gesture', 'Enter', { shift: true }, { draft: '1. a\n2. f\n\n\n1. d', caret: 11, edits: 2 })
  eq(nested.edits().length, 2, 'D2 the reaction stays idle afterwards')
  nested.unmount()
  const blanks = mount({ text: '1. a\n2. \n\n\nX' })
  blanks.caret(8)
  press(blanks, 'D3 exit swallows old blank lines', 'Enter', { shift: true }, { draft: '1. a\n\n\nX', caret: 6, edits: 1 })
  blanks.unmount()
}

// --- E. Tab / Shift+Tab keep the caret on the tabbed line ----------------
{
  const s = mount({ text: '1. a\n2. b\n3. c' })
  s.caret(9)
  press(s, 'E1 Tab in the middle of a list', 'Tab', {}, { draft: '1. a\n  a. b\n2. c', caret: 11, edits: 2 })
  press(s, 'E2 Shift+Tab promotes back', 'Tab', { shift: true }, { draft: '1. a\n2. b\n3. c', caret: 9, edits: 2 })
  s.caret(14)
  press(s, 'E3 Tab on the last item', 'Tab', {}, { draft: '1. a\n2. b\n  a. c', caret: 16, edits: 1 })
  s.unmount()
}

// --- F. Backspace: promote / delete --------------------------------------
{
  const s = mount({ text: '1. a\n  b. x\n  c. y' })
  s.caret(9)
  press(s, 'F1 promote keeps the caret after the new marker', 'Backspace', {}, { draft: '1. a\n2. x\n  a. y', caret: 8, edits: 2 })
  s.unmount()
  const empty = mount({ text: '1. a\n  b. ' })
  empty.caret(9)
  press(empty, 'F2 empty second-level item promotes', 'Backspace', {}, { draft: '1. a\n2. ', caret: 8, edits: 1 })
  empty.unmount()
  const lone = mount({ text: '1. a\n2. b\n3. c' })
  lone.caret(7)
  press(lone, 'F3 deleting a middle marker leaves a lone numbered line alone', 'Backspace', {}, { draft: '1. a\nb\n3. c', caret: 5, edits: 1 })
  lone.unmount()
  const tail = mount({ text: '1. a\n2. b\n3. c\n4. d' })
  tail.caret(7)
  press(tail, 'F4 deleting a middle marker renumbers the multi-item tail', 'Backspace', {}, { draft: '1. a\nb\n1. c\n2. d', caret: 5, edits: 2 })
  tail.unmount()
}

// --- G. Cmd+Z / redo against the auto-renumber reaction ------------------
{
  const s = mount({ text: '1. a\n2. b\n3. c\n4. d' })
  s.replace(4, 9, '') // the user selects item 2 with its line break and deletes it
  eq(s.draft(), '1. a\n2. c\n3. d', 'G1 deleting a middle item renumbers the tail')
  eq(s.caret(), 8, 'G1 the renumber leaves the caret on the line after the deletion')
  const before = s.edits().length
  s.undo()
  eq(s.draft(), '1. a\n3. c\n4. d', 'G2 Cmd+Z #1 reverts the renumber (and is not redone)')
  eq(s.edits().length, before, 'G2 undo triggers no reaction edit')
  s.undo()
  eq(s.draft(), '1. a\n2. b\n3. c\n4. d', 'G3 Cmd+Z #2 restores the deleted item')
  eq(s.edits().length, before, 'G3 still no reaction edit')
  s.redo()
  eq(s.draft(), '1. a\n2. c\n3. d', 'G4 redo re-applies the deletion and re-converges')
  s.unmount()
}
{
  const s = mount({ text: '1. a\n2. b\n3. c\n4. d' })
  s.replace(4, 9, '')
  const before = s.edits().length
  s.undo({ signal: 'menu' }) // Edit ▸ Undo arrives as beforeinput historyUndo
  eq(s.draft(), '1. a\n3. c\n4. d', 'G5 menu undo also suspends the reaction')
  eq(s.edits().length, before, 'G5 menu undo triggers no reaction edit')
  s.caret(s.draft().length)
  s.type('x')
  eq(s.draft(), '1. a\n2. c\n3. dx', 'G6 the next real edit renumbers again')
  s.unmount()
}
{
  const s = mount({ text: '1. a\n2. \n3. b' })
  s.caret(8)
  press(s, 'G7 exit with tail fix', 'Enter', { shift: true }, { draft: '1. a\n\n\n1. b', caret: 6, edits: 2 })
  const before = s.edits().length
  s.undo()
  eq(s.draft(), '1. a\n2. \n1. b', 'G7 undo #1 reverts the exit only')
  eq(s.edits().length, before, 'G7 undo #1 triggers no reaction edit')
  s.undo()
  eq(s.draft(), '1. a\n2. \n3. b', 'G7 undo #2 reverts the tail fix')
  eq(s.edits().length, before, 'G7 undo #2 triggers no reaction edit')
  s.unmount()
}
{
  // A hand-edited number is still suspended both ways.
  const s = mount({ text: '1. a\n2. b' })
  s.replace(5, 6, '7')
  eq(s.draft(), '1. a\n7. b', 'G8 hand-numbering is left alone')
  s.caret(s.draft().length)
  s.type('x')
  eq(s.draft(), '1. a\n2. bx', 'G8 the next content edit renumbers')
  // Pasting a whole item line is not a hand marker edit: it renumbers.
  const paste = mount({ text: '1. a\n2. c' })
  paste.replace(5, 5, 'b. x\n')
  eq(paste.draft(), '1. a\n2. x\n3. c', 'G9 a pasted item line joins the numbering')
  paste.unmount()
  s.unmount()
}

// --- H. Only OUR composer is driven --------------------------------------
{
  const a = mount({ text: 'x' })
  const b = mount({ text: '1. a' })
  b.key('Enter', { shift: true })
  eq(a.draft(), 'x', 'H1 a second composer is left untouched')
  eq(a.edits().length, 0, 'H1 the foreign composer makes no edit')
  eq(b.draft(), '1. a\n2. ', 'H1 the composer that received the key continues its list')
  a.unmount()
  b.unmount()
}
{
  const s = mount({ text: 'x' })
  const alien = new FakeElement('div', { contenteditable: 'true' })
  alien.append(spanOf('1. item'))
  document.body.insertAt(0, alien) // BEFORE the composer in document order
  placeCaret(s.host, 1)
  const backspace = s.key('Backspace', { target: alien })
  eq(s.draft(), 'x', 'H2 Shift/Backspace in ANOTHER editor never edits the composer draft')
  ok(backspace.defaultPrevented === false, 'H2 the other editor keeps its native key')
  const enter = s.key('Enter', { shift: true, target: alien })
  eq(s.draft(), 'x', 'H2 Shift+Enter in another editor never edits the composer draft')
  ok(enter.defaultPrevented === false, 'H2 Shift+Enter stays native in the other editor')
  s.replace(0, 1, '1. a\n2. b\n3. c')
  s.replace(4, 9, '')
  eq(s.draft(), '1. a\n2. c', 'H3 auto-renumber still finds its composer behind another editor')
  alien.remove()
  s.unmount()
}
{
  const s = mount({ text: '1. a' })
  const twin = mount({ text: '', host: s.host }) // the same slot registered twice
  s.caret(4)
  press(s, 'H4 a duplicate registration stays inert', 'Enter', { shift: true }, { draft: '1. a\n2. ', caret: 8, edits: 1 })
  eq(document.listenerCount('keydown'), 1, 'H4 exactly one keydown listener drives the composer')
  twin.unmount()
  s.unmount()
}

// --- K. Toggle off a doubly-marked line keeps the content behind the caret --
{
  const s = mount({ text: '  * * b' })
  s.caret(4)
  press(s, 'K1 toggle off: the inner marker goes, the content stays', '*', { shift: true, meta: true, code: 'Digit8' }, { draft: '  * b', caret: 4, edits: 1 })
  press(s, 'K2 toggle off again removes the last marker', '*', { shift: true, meta: true, code: 'Digit8' }, { draft: '  b', caret: 2, edits: 1 })
  s.unmount()
  const sel = mount({ text: '- 1. a' })
  sel.caret(1)
  sel.key('a', { meta: true })
  sel.replace(0, 6, '- 1. a') // (selection toggles are covered by the pure suite)
  sel.unmount()
}

// --- I. Prompt optimize: abort, unlock, single flight --------------------
function stubFetch ( behaviour ) {
  const state = { calls: 0, signal: null }
  global.fetch = (url, options) => {
    state.calls += 1
    state.signal = options.signal
    return behaviour(options)
  }
  return state
}
const pendingForever = options => new Promise((_, reject) => {
  options.signal.addEventListener('abort', () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error) })
})

async function optimizeScenarios () {
  {
    const s = mount({ text: '写一份周报，包含本周进展和下周计划' })
    const net = stubFetch(pendingForever)
    const [optimizeButton] = s.buttons()
    eq(s.host.editable.getAttribute('contenteditable'), 'true', 'I0 composer editable before optimize')
    const flight = optimizeButton.props.onClick()
    eq(net.calls, 1, 'I1 one request per click')
    eq(s.host.editable.getAttribute('contenteditable'), 'false', 'I1 composer locked while optimizing')
    s.key('Escape')
    eq(net.signal.aborted, true, 'I2 Escape aborts the in-flight request')
    await flight
    eq(s.host.editable.getAttribute('contenteditable'), 'true', 'I3 composer unlocked after the abort')
    eq(s.draft(), '写一份周报，包含本周进展和下周计划', 'I3 the draft survives an aborted optimize')
    s.unmount()
  }
  {
    // The browser moves focus to <body> when the locked surface stops being focusable.
    const s = mount({ text: '写一份周报，包含本周进展和下周计划' })
    const net = stubFetch(pendingForever)
    const [optimizeButton] = s.buttons()
    const flight = optimizeButton.props.onClick()
    s.key('Escape', { target: document.body })
    eq(net.signal.aborted, true, 'I4 Escape still aborts when focus fell to the page')
    await flight
    eq(s.host.editable.getAttribute('contenteditable'), 'true', 'I4 composer unlocked')
    s.unmount()
  }
  {
    const s = mount({ text: '写一份周报，包含本周进展和下周计划' })
    const net = stubFetch(pendingForever)
    const [optimizeButton] = s.buttons()
    const first = optimizeButton.props.onClick()
    const second = optimizeButton.props.onClick() // same closure, before React re-rendered
    eq(net.calls, 1, 'I5 a second click never starts a second request')
    s.key('Escape')
    await Promise.all([first, second])
    s.unmount()
  }
  {
    const s = mount({ text: '写一份周报，包含本周进展和下周计划' })
    const net = stubFetch(pendingForever)
    const [optimizeButton] = s.buttons()
    const flight = optimizeButton.props.onClick()
    s.unmount() // the session switches (or the plugin is disabled) mid-flight
    eq(net.signal.aborted, true, 'I6 unmount aborts the orphan request')
    await flight
    eq(s.host.editable.isConnected, false, 'I6 (the disposed composer is gone)')
    delete global.fetch
  }
  {
    const reply = { ok: true, text: '1. 写周报\n- 包含本周进展' }
    const s = mount({ text: '写一份周报，包含本周进展' })
    stubFetch(async () => ({ ok: true, json: async () => reply }))
    const [optimizeButton] = s.buttons()
    await optimizeButton.props.onClick()
    s.flush()
    eq(s.draft(), reply.text, 'I7 the optimized text replaces the draft')
    eq(s.host.editable.getAttribute('contenteditable'), 'true', 'I7 composer unlocked')
    const [restoreButton] = s.buttons()
    await restoreButton.props.onClick()
    s.flush()
    eq(s.draft(), '写一份周报，包含本周进展', 'I7 the restore button brings the original back')
    delete global.fetch
    s.unmount()
  }
  {
    const s = mount({ text: '写一份周报，包含本周进展和下周计划' })
    stubFetch(async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }))
    let first = s.buttons()[0]
    const realError = console.error
    console.error = () => {} // the failure is expected here; its log is noise
    await first.props.onClick()
    console.error = realError
    s.flush()
    eq(s.draft(), '写一份周报，包含本周进展和下周计划', 'I8 a failed optimize keeps the draft')
    eq(s.host.editable.getAttribute('contenteditable'), 'true', 'I8 composer unlocked after a failure')
    first = s.buttons()[0]
    ok(String(first.props.class).includes('clp-error'), 'I8 the failure shows on the button')
    delete global.fetch
    s.unmount()
  }
}

// --- S (v1.4.2). The settings popover's footer: the repository address and the Star prompt ------
{
  const s = mount({ text: '', settings: { showOptimize: false } })
  const [gear] = s.buttons()
  gear.props.onClick() // openSettings reads the gear's rect; the popover mounts on the next render
  s.flush()
  const popover = collect(s.react.tree, element => typeof element.type === 'function' && element.props.position !== undefined)[0]
  ok(popover !== undefined, 'S1 the gear opens the settings popover')
  // This harness renders the root component only: the popover is rendered here by hand (its own two hooks take fresh slots).
  const card = popover === undefined ? { children: [] } : popover.type(popover.props)
  const foot = (card.children ?? []).find(child => child?.props?.class === 'clp-foot')
  const body = (card.children ?? []).find(child => child?.props?.class === 'clp-tab-body')
  const links = (foot?.children ?? []).filter(child => child?.type === 'a')
  const [address, star] = links
  const REPO = 'https://github.com/wangjianghu/dsh-composer-lists' // pinned: the links must lead to the project's repository
  ok(foot !== undefined && card.children.at(-1) === foot && !(body?.children ?? []).includes(foot), 'S2 the footer is the popover\'s last line, outside the scrolling tab body')
  ok(links.length === 2 && links.every(a => a.props.href === REPO && a.props.target === '_blank' && a.props.rel === 'noopener noreferrer'), 'S3 two plain links to the repository page, each a new tab without the opener and the referrer', show(links.map(a => [a.props.href, a.props.target, a.props.rel])))
  ok(address !== undefined && address.children.at(-1) === 'GitHub' && address.children[0]?.type === 'svg' && address.children[0]?.props['aria-hidden'] === true && address.props.class === 'clp-foot-repo' && address.props.title === `repoTip · ${REPO}`, 'S4 the left link is the GitHub link — the mark and its name, no address in its text — and its tooltip names the repository', show(links.map(a => a.children.map(child => (typeof child === 'string' ? child : child.type)))))
  // The mark is the official Octicon `mark-github-16`: its path is 571 characters long and starts and ends like the official one (compared byte for byte with the package on 2026-12-02).
  eq([address?.children[0]?.children[0]?.props.d?.length, address?.children[0]?.children[0]?.props.d?.startsWith('M8 0c4.42 0 8 3.58 8 8'), address?.children[0]?.children[0]?.props.d?.endsWith('8-8Z')], [571, true, true], 'S10 the GitHub mark is the official Octicon path')
  ok(star !== undefined && star.children.join('') === '★ starCta' && star.props.class === 'clp-foot-star' && star.props.title === 'starTip', 'S5 the right link is the Star prompt; its text and tooltip come from the dictionaries', show(star?.children))
  eq(Object.keys(s.dicts.zh).sort().join(), Object.keys(s.dicts.en).sort().join(), 'S6 zh and en name the same keys')
  eq([s.dicts.zh.starCta, s.dicts.en.starCta, s.dicts.zh.repoTip, s.dicts.en.repoTip, s.dicts.zh.starTip, s.dicts.en.starTip],
    ['觉得好用？点个 Star', 'Find it useful? Leave a star', '项目主页（GitHub，在浏览器中打开）', 'Project home on GitHub (opens in your browser)', '去 GitHub 点个 Star（在浏览器中打开）', 'Leave a star on GitHub (opens in your browser)'],
    'S7 the Star prompt and both tooltips exist in both languages')
  // The gear's fake rect: top 500 → the popover's bottom edge 492 → 484px of room above it, 8px kept above its top.
  eq(card.props.style.maxHeight, '484px', 'S8 the popover is never taller than the room above the gear (a short window scrolls the tab body instead of cutting off the title and the tabs)')
  // One line (a user's request): the footer carries no repository address — only the GitHub name and the Star prompt (key names in this harness).
  ok(links.every(a => a.children.every(child => typeof child !== 'string' || !/github\.com|\//.test(child))), 'S9 one line: no link text spells out the repository address', show(links.map(a => a.children.filter(child => typeof child === 'string'))))
  s.unmount()
}

// --- N (v1.4.3). Fenced code blocks: code is not list material ------------
// The paste from the bug report: a code block between a paragraph and a list.
const CODE_BLOCK = ['日志片段：', '', '```', '10. exact log ID', '20. exact log ID', '```', '', '处理步骤：', '1. 第一步', '2. 第二步'].join('\n')
const after = (text, needle) => text.indexOf(needle) + needle.length
{
  // 1. Auto-renumber on: the pasted code block stays verbatim.
  const s = mount({ text: '' })
  s.replace(0, 0, CODE_BLOCK)
  eq(s.draft(), CODE_BLOCK, 'N1 auto-renumber on: a code block pasted through insertText stays verbatim')
  eq(s.edits().length, 0, 'N1 the reaction makes no edit')
  s.unmount()
  const unrenumbered = CODE_BLOCK.replace('1. 第一步\n2. 第二步', '5. 第一步\n7. 第二步')
  const t = mount({ text: '' })
  t.replace(0, 0, unrenumbered)
  eq(t.draft(), CODE_BLOCK, 'N1 the list outside the block still renumbers after a paste')
  t.unmount()
  const d = mount({ text: '' })
  d.host.actions.setDraft(CODE_BLOCK)
  d.flush()
  eq(d.draft(), CODE_BLOCK, 'N1 auto-renumber on: a code block set through setDraft stays verbatim')
  eq(d.edits().length, 0, 'N1 the reaction makes no edit after setDraft')
  d.unmount()
}
// 2. Shift+Enter on a code line: nothing happens, whatever the switch says.
for (const form of ['paragraphs', 'single']) {
  for (const autoRenumber of [false, true]) {
    for (const line of ['10. exact log ID', '20. exact log ID']) {
      const s = mount({ text: CODE_BLOCK, form, settings: { autoRenumber } })
      s.caret(after(CODE_BLOCK, line))
      const event = s.key('Enter', { shift: true })
      eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], [CODE_BLOCK, 0, false, 0, 0],
        `N2 Shift+Enter at the end of "${line}" [${form}, auto-renumber ${autoRenumber ? 'on' : 'off'}]: no edit, the key stays native`)
      s.unmount()
    }
  }
}
// 3. Every other list gesture inside a code block is left to the host too,
//    switch on or off — and "not taken over" means no edit, no preventDefault
//    and no stopPropagation.
const UNTOUCHED = [CODE_BLOCK, 0, false, 0, 0] // draft, edits, defaultPrevented, preventDefault calls, stopPropagation calls
{
  const GESTURES = [
    ['Backspace right after "10. "', 'Backspace', {}, '10. '],
    ['Tab', 'Tab', {}, '10. exact log ID'],
    ['Shift+Tab', 'Tab', { shift: true }, '10. exact log ID'],
    ['⌘⇧7', '&', { shift: true, meta: true, code: 'Digit7' }, '20. exact log ID'],
    ['⌘⇧8', '*', { shift: true, meta: true, code: 'Digit8' }, '20. exact log ID'],
  ]
  const SWITCH = ['on', 'off']
  for (const switch_ of SWITCH) {
    for (const [label, key, mods, at] of GESTURES) {
      const s = mount({ text: CODE_BLOCK, settings: { autoRenumber: switch_ === 'on' } })
      s.caret(after(CODE_BLOCK, at))
      const event = s.key(key, mods)
      eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], UNTOUCHED,
        `N3 ${label} inside the code block is not taken over (auto-renumber ${switch_})`)
      s.unmount()
    }
  }
  for (const form of ['paragraphs', 'single']) {
    // A blank line INSIDE a code block: the blank-growing branch must not fire.
    const text = '```\nfoo\n\nbar\n```\n1. x'
    for (const switch_ of SWITCH) {
      const s = mount({ text, form, settings: { autoRenumber: switch_ === 'on' } })
      s.caret(8)
      const event = s.key('Enter', { shift: true })
      eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], [text, 0, false, 0, 0],
        `N3 Shift+Enter on a blank line inside a code block is not taken over [${form}, auto-renumber ${switch_}]`)
      s.unmount()
    }
  }
  for (const switch_ of SWITCH) {
    const text = '1. a\n   ```\n   10. x\n   ```\n2. b'
    const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
    s.caret(after(text, '   10. '))
    const event = s.key('Backspace')
    eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], [text, 0, false, 0, 0],
      `N3 Backspace after "10. " inside a block embedded in a list item is not taken over — no promotion (auto-renumber ${switch_})`)
    s.unmount()
  }
  const SELECTIONS = [
    ['ending inside the block', after(CODE_BLOCK, '20. exact log ID'), CODE_BLOCK.length],
    ['starting on the opening fence', CODE_BLOCK.indexOf('```'), after(CODE_BLOCK, '2. 第二步')],
  ]
  for (const switch_ of SWITCH) {
    for (const [label, key, mods] of [
      ['Tab', 'Tab', {}], ['Shift+Tab', 'Tab', { shift: true }],
      ['⌘⇧7', '&', { shift: true, meta: true, code: 'Digit7' }], ['⌘⇧8', '*', { shift: true, meta: true, code: 'Digit8' }],
    ]) {
      for (const [where, from, to] of SELECTIONS) {
        const s = mount({ text: CODE_BLOCK, settings: { autoRenumber: switch_ === 'on' } })
        selectRange(s.host, from, to)
        const event = s.key(key, mods)
        eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], UNTOUCHED,
          `N3 ${label} on a selection ${where} is not taken over (auto-renumber ${switch_})`)
        s.unmount()
      }
    }
  }
}
// 4. Pure caret moves are not list editing: they keep their behaviour in code.
{
  const s = mount({ text: CODE_BLOCK })
  s.caret(after(CODE_BLOCK, '10. '))
  const event = s.key('ArrowLeft')
  eq([s.draft(), s.caret(), event.defaultPrevented], [CODE_BLOCK, CODE_BLOCK.indexOf('10. exact log ID'), true], 'N4 inside a code block ← still hops over the "10. " prefix (a caret move, no edit)')
  s.unmount()
}
// 5. Regression: the list right under a code block works as before.
{
  const text = '```\n10. exact log ID\n```\n1. 第一步\n2. 第二步'
  const s = mount({ text })
  s.caret(after(text, '1. 第一步'))
  press(s, 'N5 Shift+Enter on the list line right under the closing fence', 'Enter', { shift: true },
    { draft: '```\n10. exact log ID\n```\n1. 第一步\n2. \n3. 第二步', caret: 35, edits: 2 })
  s.unmount()
  const base = '```\ncode\n```\n1. a\n2. b'
  for (const [label, offset, options, caret] of [
    ['at the end of the line', 17, {}, 19],
    ['at the visual start of the line', 12, { atBlockStart: true }, 18],
  ]) {
    const t = mount({ text: base })
    t.caret(offset, options)
    press(t, `N5 Tab on the first list line under a code block, ${label}`, 'Tab', {},
      { draft: '```\ncode\n```\n  a. a\n1. b', caret, edits: 2 })
    t.unmount()
  }
  const toggle = mount({ text: '```\ncode\n```\n1. a' })
  toggle.caret(17)
  press(toggle, 'N5 ⌘⇧7 on the list line right under the closing fence', '&', { shift: true, meta: true, code: 'Digit7' },
    { draft: '```\ncode\n```\na', caret: 14, edits: 1 })
  toggle.unmount()
}
// 6. A code block indented into a list item belongs to that item: the list
//    goes on below it and is numbered as ONE list.
{
  const text = '1. 安装：\n   ```\n   npm install\n   ```\n2. 启动\n3. 验证'
  const s = mount({ text })
  eq(s.draft(), text, 'N6 a numbered list with a code block inside its first item is left alone')
  s.caret(after(text, '1. 安装：'))
  press(s, 'N6 Shift+Enter above the embedded block inserts an item and renumbers the rest of ITS list', 'Enter', { shift: true },
    { draft: '1. 安装：\n2. \n   ```\n   npm install\n   ```\n3. 启动\n4. 验证', caret: 10, edits: 2 })
  s.unmount()
  const p = mount({ text: '' })
  p.replace(0, 0, text.replace('2. 启动\n3. 验证', '5. 启动\n7. 验证'))
  eq(p.draft(), text, 'N6 pasting such a list renumbers it as one list and leaves the code alone')
  p.unmount()
}

// 7. A selection whose END stops at the very start of the opening fence line
//    runs into the block: its replacement swallows the line break above it.
{
  const text = '1. a\n```\n10. x\n```'
  for (const form of ['paragraphs', 'single']) {
    for (const [label, key, mods] of [
      ['Shift+Enter', 'Enter', { shift: true }], ['Tab', 'Tab', {}], ['Shift+Tab', 'Tab', { shift: true }],
      ['⌘⇧7', '&', { shift: true, meta: true, code: 'Digit7' }], ['⌘⇧8', '*', { shift: true, meta: true, code: 'Digit8' }],
    ]) {
      const s = mount({ text, form })
      selectRange(s.host, 3, 5)
      const event = s.key(key, mods)
      eq([s.draft(), s.edits().length, event.defaultPrevented, event.preventCalls, event.stopCalls], [text, 0, false, 0, 0],
        `N7 ${label} on a selection ending at the start of the opening fence is not taken over [${form}]`)
      s.unmount()
    }
  }
  // Control: the same selection shape with a PLAIN list line below is an
  // ordinary list gesture, exactly as before — the swallowed line break
  // glues the line below to the new marker, which reads as its content.
  const s = mount({ text: '1. a\n2. b\n3. c' })
  selectRange(s.host, 3, 5)
  press(s, 'N7 (control) the same selection ending at the start of a plain list line is an ordinary list gesture', 'Enter', { shift: true },
    { draft: '1. \n2. 2. b\n3. c', caret: 7, edits: 1 })
  s.unmount()
}
// 8. A marker that narrows in the renumber ("10. b" → "3. b") lets the block
//    below join the list: the gesture converges in ONE step, switch or no switch.
{
  const start = '1. a\n10. b\n   ```\nx\n   ```\n3. c\n4. d'
  const want = '1. a\n2. \n3. b\n   ```\nx\n   ```\n4. c\n5. d'
  const off = mount({ text: start, settings: { autoRenumber: false } })
  off.caret(4)
  press(off, 'N8 Shift+Enter where the code block joins the list as its marker narrows (auto-renumber off)', 'Enter', { shift: true },
    { draft: want, caret: 8, edits: 2 })
  off.unmount()
  const on = mount({ text: start })
  eq(on.draft(), '1. a\n2. b\n   ```\nx\n   ```\n3. c\n4. d', 'N8 (auto-renumber on: the pasted draft converges when it arrives)')
  on.caret(4)
  press(on, 'N8 the same gesture with auto-renumber on: no second reaction, the caret stays', 'Enter', { shift: true },
    { draft: want, caret: 8, edits: 2 })
  on.unmount()
}
// 9. Blocks back to back: a second, unindented block is a top-level one.
{
  const p = mount({ text: '' })
  p.replace(0, 0, '1. a\n   ```\nx\n   ```\n```\ny\n```\n4. b\n5. c')
  eq(p.draft(), '1. a\n   ```\nx\n   ```\n```\ny\n```\n1. b\n2. c', 'N9 a second code block at the top level, right below the first, ends the list above it')
  p.unmount()
  const q = mount({ text: '' })
  q.replace(0, 0, '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n5. b\n7. c')
  eq(q.draft(), '1. a\n   ```\nx\n   ```\n   ```\ny\n   ```\n2. b\n3. c', 'N9 two blocks indented into the item, back to back, both stay inside it')
  q.unmount()
}
// 10. The content column lies past the marker and EVERY space / tab behind it.
{
  const wide = mount({ text: '' })
  wide.replace(0, 0, '1.    a\n   ```\nx\n   ```\n4. b\n5. c')
  eq(wide.draft(), '1.    a\n   ```\nx\n   ```\n1. b\n2. c', 'N10 four spaces after the marker: the content sits at column 6, a block indented 3 is a top-level one')
  wide.unmount()
  const tab = mount({ text: '' })
  tab.replace(0, 0, '1. a\n\t```\nx\n\t```\n4. b\n5. c')
  eq(tab.draft(), '1. a\n\t```\nx\n\t```\n2. b\n3. c', 'N10 a tab-indented block sits at column 4 and belongs to the item')
  tab.unmount()
}
// 11. Not list editing: Home and ⌘⇧B keep their behaviour inside a code block.
{
  const at = after(CODE_BLOCK, '10. exact log ID')
  const home = mount({ text: CODE_BLOCK })
  home.caret(at)
  const h = home.key('Home')
  eq([home.draft(), home.caret(), home.edits().length, h.defaultPrevented],
    [CODE_BLOCK, CODE_BLOCK.indexOf('10. exact log ID') + 4, 1, true],
    'N11 Home inside a code block still lands after the "10. " prefix (a content-neutral edit, as on any list line)')
  home.unmount()
  const bold = mount({ text: CODE_BLOCK })
  bold.caret(at)
  const b = bold.key('b', { shift: true, meta: true })
  eq([bold.draft(), bold.caret(), bold.edits().length, b.defaultPrevented],
    [CODE_BLOCK.replace('10. exact log ID', '10. exact log ID**boldText**'), at + '**boldText**'.length, 1, true],
    'N11 ⌘⇧B inside a code block still inserts the bold template')
  bold.unmount()
}
// 12. A selection that spans a whole code block (both ends outside): the list
//     lines change, the code stays — switch on or off.
{
  const text = '1. a\n   ```\n   code\n   ```\n2. b'
  for (const switch_ of ['on', 'off']) {
    for (const [label, key, mods, draft] of [
      ['⌘⇧7', '&', { shift: true, meta: true, code: 'Digit7' }, 'a\n   ```\n   code\n   ```\nb'],
      ['⌘⇧8', '*', { shift: true, meta: true, code: 'Digit8' }, '- a\n   ```\n   code\n   ```\n- b'],
      ['Tab', 'Tab', {}, '  a. a\n   ```\n   code\n   ```\n  a. b'],
    ]) {
      const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
      selectRange(s.host, 0, text.length)
      const event = s.key(key, mods)
      eq([s.draft(), event.defaultPrevented], [draft, true], `N12 ${label} over a selection spanning the code block changes the list lines only (auto-renumber ${switch_})`)
      s.unmount()
    }
  }
}
// 13. Tab / promote move an item's content column, and with it the decision
//     whether the code block below belongs to the list: one gesture settles.
{
  const wide = '1. a\n  - x\n   ```\ny\n   ```\n1. b\n2. c'
  const narrow = '1. a\n    - x\n   ```\ny\n   ```\n2. b\n3. c'
  const promote = '1. a\n  b. x\n   ```\ny\n   ```\n1. c\n2. d'
  for (const switch_ of ['on', 'off']) {
    const s = mount({ text: wide, settings: { autoRenumber: switch_ === 'on' } })
    s.caret(after(wide, '  - x'))
    press(s, `N13 Tab that lets the code block join the list renumbers the tail in the same gesture (auto-renumber ${switch_})`, 'Tab', {},
      { draft: '1. a\n    + x\n   ```\ny\n   ```\n2. b\n3. c', caret: 12, edits: 2 })
    s.unmount()
    const t = mount({ text: narrow, settings: { autoRenumber: switch_ === 'on' } })
    t.caret(after(narrow, '    - x'))
    press(t, `N13 Shift+Tab that makes the block leave the list restarts the tail in the same gesture (auto-renumber ${switch_})`, 'Tab', { shift: true },
      { draft: '1. a\n  * x\n   ```\ny\n   ```\n1. b\n2. c', caret: 10, edits: 2 })
    t.unmount()
    const b = mount({ text: promote, settings: { autoRenumber: switch_ === 'on' } })
    b.caret(after(promote, '  b. '))
    press(b, `N13 Backspace promotion that lets the block join the list renumbers the tail in the same gesture (auto-renumber ${switch_})`, 'Backspace', {},
      { draft: '1. a\n2. x\n   ```\ny\n   ```\n3. c\n4. d', caret: 8, edits: 2 })
    b.unmount()
  }
}

// 14. A chain of code blocks. Where a block belongs depends on the FINAL
//     number of the item above it, so the whole chain has to be settled in
//     one pass — however long it is, and with auto-renumber on or off alike.
{
  const B = '\n   ~~~\nx\n   ~~~\n'
  const chainText = (cs) => {
    let text = '1. a\n10. b'
    for (let n = 0; n < cs; n += 1) text += B + `${11 + n}. c`
    return text + '\n99. d'
  }
  // What the rules demand (worked out in test-pure.cjs): the list runs on
  // while the number above the block stays below 10, then a new list starts.
  const chainDraft = (cs, lead) => {
    const names = lead === 1 ? ['a', 'b'] : ['a', 'new', 'b']
    for (let n = 0; n < cs; n += 1) names.push('c')
    names.push('d')
    const numbers = []
    let n = 0
    for (const name of names) {
      n += 1
      numbers.push(n)
      if ((name === 'b' || name === 'c') && n >= 10) n = 0
    }
    const draft = lead === 1 ? ['1. a'] : ['1. a', '\n2. ']
    draft.push(`\n${numbers[lead === 1 ? 1 : 2]}. b`)
    for (let c = 0; c < cs; c += 1) draft.push(B, `${numbers[lead + 1 + c]}. c`)
    draft.push(`\n${numbers[lead + 1 + cs]}. d`)
    return draft.join('')
  }
  // One level down the markers are letters, one character wide: the WHOLE chain joins.
  const C = '\n     ~~~\nx\n     ~~~\n'
  const letter = (k) => String.fromCharCode(98 + k)
  let letterText = '1. a\n  10. b'
  let letterSettled = '1. a\n  a. b'
  for (let n = 0; n < 24; n += 1) {
    letterText += C + `  ${11 + n}. c`
    letterSettled += C + `  ${letter(n)}. c`
  }
  letterText += '\n  99. d'
  letterSettled += '\n  z. d'
  const letterWant = letterSettled.replace('1. a\n  a. b', '1. a\n2. \n  a. b')
  // The review's long chains: five-space blocks behind five-digit numbers.
  // Nothing widens below 1000, so every block joins: 256 of them in one gesture.
  const F = '\n     ~~~\nx\n     ~~~\n'
  const longAsWritten = (n, head) => {
    let text = head
    for (let i = 0; i < n; i += 1) text += F + `${10001 + i}. c`
    return text + '\n99999. d'
  }
  const longSettled = (n, head, first) => {
    let text = head
    for (let i = 0; i < n; i += 1) text += F + `${first + i}. c`
    return text + `\n${first + n}. d`
  }
  for (const [label, text, arrived, want, edits] of [
    ['4 code blocks', chainText(4), chainDraft(4, 1), chainDraft(4, 2), 2],
    ['10 code blocks', chainText(10), chainDraft(10, 1), chainDraft(10, 2), 2],
    ['30 code blocks', chainText(30), chainDraft(30, 1), chainDraft(30, 2), 2],
    // The new item sits at level 0 and the lettered items below restart under it
    // with the very letters they had: one edit once the draft has settled, two
    // while it is still as pasted (the gesture settles the chain itself).
    ['24 code blocks with letter markers', letterText, letterSettled, letterWant, [2, 1]],
    // The review's C(256): a round per block would have needed 257.
    ['256 code blocks', longAsWritten(256, '1. a\n10000. b'), longSettled(256, '1. a\n2. b', 3), longSettled(256, '1. a\n2. \n3. b', 4), 2],
  ]) {
    for (const switch_ of ['on', 'off']) {
      const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
      eq(s.draft(), switch_ === 'on' ? arrived : text, `N14 a chain of ${label} arrives ${switch_ === 'on' ? 'settled' : 'as pasted'} with auto-renumber ${switch_}`)
      s.caret(4)
      press(s, `N14 Shift+Enter at the head of a chain of ${label} (auto-renumber ${switch_})`, 'Enter', { shift: true },
        { draft: want, caret: 8, edits: Array.isArray(edits) ? edits[switch_ === 'on' ? 1 : 0] : edits })
      s.unmount()
    }
  }
  // The review's C(200): promoting the head of the chain settles it too —
  // and nothing is re-read per block, so it is as quick as a short one.
  {
    const text = longAsWritten(200, '  10000. b')
    const want = longSettled(200, '1. b', 2)
    const off = mount({ text, settings: { autoRenumber: false } })
    off.caret(9)
    press(off, 'N14 Backspace promotes the head of a 200-block chain and settles it in the gesture (auto-renumber off)', 'Backspace', {},
      { draft: want, caret: 3, edits: 2 })
    off.unmount()
    const on = mount({ text })
    // Two spaces in is level 2, whose marker is a letter.
    eq(on.draft(), longSettled(200, '  a. b', 1), 'N14 (auto-renumber on: the 200-block chain settles on arrival, under the item)')
    on.caret(after(on.draft(), '  a. '))
    press(on, 'N14 the same Backspace with auto-renumber on: the chain stays joined and shifts by one', 'Backspace', {},
      { draft: want, caret: 3, edits: 2 })
    on.unmount()
  }
}
// 15. The normalized marker moves the content column too: a Tab / promotion
//     whose marker narrows ("  10. b" → "1. b") lets the block join — the tail
//     follows in the same gesture, switch or no switch, caret unmoved.
{
  const text = '  10. b\n   ~~~\nx\n   ~~~\n3. c\n4. d'
  // With auto-renumber on, the tail had settled on arrival as a list of its own.
  const arrived = '  10. b\n   ~~~\nx\n   ~~~\n1. c\n2. d'
  const want = '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d'
  for (const switch_ of ['on', 'off']) {
    for (const [label, key, mods] of [['Shift+Tab', 'Tab', { shift: true }], ['Backspace', 'Backspace', {}]]) {
      const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
      eq(s.draft(), switch_ === 'on' ? arrived : text, `N15 the draft arrives ${switch_ === 'on' ? 'with its tail settled as a list of its own' : 'as pasted'} (${label}, auto-renumber ${switch_})`)
      s.caret(6)
      press(s, `N15 ${label} on "  10. b", whose normalized marker lets the block join (auto-renumber ${switch_})`, key, mods,
        { draft: want, caret: 3, edits: 2 })
      s.unmount()
    }
  }
}
// 16. Only an item owns the code block below it: a selection ending on a
//     plain line does not drag the list under the block into the gesture.
{
  const text = '1. a\nplain\n~~~\nx\n~~~\n7. b\n8. c'
  const off = mount({ text, settings: { autoRenumber: false } })
  selectRange(off.host, 0, 10)
  const event = off.key('Tab')
  eq([off.draft(), off.caret(), event.defaultPrevented, off.edits().length], ['  a. a\nplain\n~~~\nx\n~~~\n7. b\n8. c', 7, true, 1],
    'N16 Tab on a selection ending on a plain line indents the selected item only — the list below the code block keeps "7. b / 8. c" (auto-renumber off)')
  off.unmount()
  const on = mount({ text })
  eq(on.draft(), '1. a\nplain\n~~~\nx\n~~~\n1. b\n2. c', 'N16 (auto-renumber on: the list below the block had settled on arrival, on its own)')
  const before = on.edits().length
  selectRange(on.host, 0, 10)
  on.key('Tab')
  eq([on.draft(), on.caret(), on.edits().length - before], ['  a. a\nplain\n~~~\nx\n~~~\n1. b\n2. c', 7, 1],
    'N16 ...and the same Tab costs exactly one edit, for the selected item (auto-renumber on)')
  on.unmount()
}
// 17. Only spaces and tabs may follow a closing fence.
{
  const text = '~~~\ncode\n~~~\u00a0\n10. exact log ID\n20. exact log ID'
  const s = mount({ text: '' })
  s.replace(0, 0, text)
  eq([s.draft(), s.edits().length], [text, 0], 'N17 a closing fence followed by an NBSP does not close the block: it runs to the end, the "10." / "20." below stay')
  s.unmount()
}

// 18. The column a code block is judged by is the one the WRITE RULE leaves:
//     a tab behind a marker is one space once the marker is rewritten.
//     Three gestures on each of the review's two drafts, switch on or off.
{
  const A = '1. a\n2.\tb\n   ~~~\nx\n   ~~~\n1. c\n2. d'
  const B = '  a.\tb\n   ~~~\nx\n   ~~~\n1. c\n2. d'
  for (const switch_ of ['on', 'off']) {
    for (const [label, text, key, mods, caret, want, at, edits] of [
      ['Shift+Enter behind "1. a"', A, 'Enter', { shift: true }, 4, '1. a\n2. \n3. b\n   ~~~\nx\n   ~~~\n4. c\n5. d', 8, 2],
      ['Backspace on the marker of "1. a"', A, 'Backspace', {}, 3, 'a\n1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 0, 2],
      ['Tab on "1. a"', A, 'Tab', {}, 4, '  a. a\n1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 6, 2],
      ['Shift+Enter right behind "  a."', B, 'Enter', { shift: true }, 5, '  a.\t\n  b. b\n   ~~~\nx\n   ~~~\n1. c\n2. d', 11, 1],
      ['Backspace on "  a.\tb" (promotion)', B, 'Backspace', {}, 5, '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 3, 2],
      ['Shift+Tab on "  a.\tb"', B, 'Tab', { shift: true }, 5, '1. b\n   ~~~\nx\n   ~~~\n2. c\n3. d', 3, 2],
    ]) {
      const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
      eq([s.draft(), s.edits().length], [text, 0], `N18 ${label === 'Shift+Enter behind "1. a"' ? 'draft A' : 'draft B'} arrives settled, whatever the switch (${switch_})`)
      s.caret(caret)
      press(s, `N18 ${label}: the tail follows in the same gesture, the caret stays (auto-renumber ${switch_})`, key, mods, { draft: want, caret: at, edits })
      s.unmount()
    }
  }
}
// 19. The 27th letter ordinal is written whole: the parser does not know
//     "aa.", so a plan must measure a rewritten marker, not parse it.
{
  const text = '  a. x\n     ~~~\nx\n     ~~~\n' + Array.from({ length: 25 }, (_, i) => `  ${String.fromCharCode(98 + i)}. x`).join('\n')
  // Every item moves up one letter behind the new one; the last reaches "aa.".
  const want = '  a. x\n  b. \n     ~~~\nx\n     ~~~\n' + Array.from({ length: 24 }, (_, i) => `  ${String.fromCharCode(99 + i)}. x`).join('\n') + '\n  aa. x'
  for (const switch_ of ['on', 'off']) {
    const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
    eq(s.edits().length, 0, `N19 the generator is settled on arrival (auto-renumber ${switch_})`)
    s.caret(6)
    press(s, `N19 Shift+Enter behind "  a. x" numbers the list to its 27th item — "  aa. x", never "  x" (auto-renumber ${switch_})`, 'Enter', { shift: true },
      { draft: want, caret: 12, edits: 2 })
    eq(s.draft().split('\n').slice(-2), ['  z. x', '  aa. x'], `N19 the last two lines, letter for letter (auto-renumber ${switch_})`)
    s.unmount()
  }
}

// 20. A selection Tab whose plan ends on the 27th letter: the marker is
//     measured, not parsed — it stays "  aa. x", never "  x".
{
  // "a." … "z.", then "aa.", "ab." … — the renderer's letters past 26
  const letter = (n) => (n < 26 ? String.fromCharCode(97 + n) : 'a' + String.fromCharCode(97 + n - 26))
  const text = '1. x\n     ~~~\nx\n     ~~~\n' + Array.from({ length: 26 }, (_, i) => `${i + 2}. x`).join('\n')
  // The block's 26 items move up one letter behind the demoted first one; the last reaches "aa.".
  const want = '  a. x\n     ~~~\nx\n     ~~~\n' + Array.from({ length: 26 }, (_, i) => `  ${letter(i + 1)}. x`).join('\n')
  for (const switch_ of ['on', 'off']) {
    const s = mount({ text, settings: { autoRenumber: switch_ === 'on' } })
    eq([s.draft(), s.edits().length], [text, 0], `N21 the draft arrives settled, whatever the switch (${switch_})`)
    selectRange(s.host, 0, text.length)
    s.key('Tab')
    eq([s.draft(), s.caret(), s.edits().length], [want, 208, 1], `N21 select all, Tab: the list demotes to letters and ends in "  aa. x", the caret after that marker (auto-renumber ${switch_})`)
    eq(s.draft().split('\n').slice(-2), ['  z. x', '  aa. x'], `N21 the last two lines, letter for letter (auto-renumber ${switch_})`)
    s.unmount()
  }
}
// 21. Pasted right before a code block's last line: the pasted text ends in
//     "  9. ", that "x" completes it, the list runs to 28 letters, and the
//     caret rests on the "aa." in the MIDDLE of the renumbered range.
{
  // "a." … "z.", then "aa.", "ab." … — the renderer's letters past 26
  const letter = (n) => (n < 26 ? String.fromCharCode(97 + n) : 'a' + String.fromCharCode(97 + n - 26))
  const items = (n) => Array.from({ length: n }, (_, i) => `  ${letter(i)}. x`).join('\n')
  const s = mount({ text: '~~~\nx\n~~~\nx\n  z. y' })
  s.caret(10)
  s.replace(10, 10, '  9. x\n'.repeat(26) + '  9. ')
  eq([s.draft(), s.caret()], ['~~~\nx\n~~~\n' + items(27) + '\n  ab. y', 198], 'N20 the pasted items settle to a. … z., aa. and the line below to "ab." — the caret right after "  aa. ", not before it')
  s.unmount()
}

// --- P (v1.4.3). A key another handler already took over -------------------
// preventDefault means "this key is mine": the plugin neither edits nor
// calls preventDefault / stopPropagation again.
for (const [label, text, form, caret] of [
  ['a standalone paragraph', '1. a', 'paragraphs', 4],
  ['one paragraph, the list line behind a soft line break', 'x\n1. a', 'single', 7],
]) {
  const s = mount({ text, form })
  s.caret(caret)
  const event = s.key('Enter', { shift: true, prevented: true })
  eq([s.draft(), s.edits().length, event.preventCalls, event.stopCalls], [text, 0, 0, 0], `P1 an already-prevented Shift+Enter on "1. a" (${label}) is left alone`)
  s.unmount()
}
{
  for (const caret of [4, 8]) {
    const s = mount({ text: '1. a\n2. b' })
    s.caret(caret)
    const event = s.key('Enter', { shift: true, prevented: true })
    eq([s.draft(), s.edits().length, event.preventCalls, event.stopCalls], ['1. a\n2. b', 0, 0, 0], `P2 an already-prevented Shift+Enter in "1. a\\n2. b" (caret ${caret}) is left alone`)
    s.unmount()
  }
}
{
  // Every key onKey handles: each one IS taken over when the event is clean
  // (the control run), and does nothing when it arrives prevented. The draft
  // is converged to begin with, so no mount-time reaction adds an edit.
  const DRAFT = '1. ab\n  a. x'
  const GESTURES = [
    ['Shift+Enter', 'Enter', { shift: true }, 5],
    ['Backspace', 'Backspace', {}, 11],
    ['Tab', 'Tab', {}, 11],
    ['Shift+Tab', 'Tab', { shift: true }, 11],
    ['⌘⇧7', '&', { shift: true, meta: true, code: 'Digit7' }, 12],
    ['⌘⇧8', '*', { shift: true, meta: true, code: 'Digit8' }, 12],
    ['⌘⇧B', 'b', { shift: true, meta: true }, 12],
    ['←', 'ArrowLeft', {}, 11],
    ['→', 'ArrowRight', {}, 6],
    ['Home', 'Home', {}, 12],
    ['⌘←', 'ArrowLeft', { meta: true }, 12],
  ]
  let taken = 0
  for (const [label, key, mods, caret] of GESTURES) {
    const control = mount({ text: DRAFT })
    control.caret(caret)
    if (control.key(key, mods).defaultPrevented === true) taken += 1
    control.unmount()
    const s = mount({ text: DRAFT })
    s.caret(caret)
    const event = s.key(key, { ...mods, prevented: true })
    eq([s.draft(), s.edits().length, event.preventCalls, event.stopCalls, s.caret()], [DRAFT, 0, 0, 0, caret], `P3 an already-prevented ${label} is left alone`)
    s.unmount()
  }
  eq(taken, GESTURES.length, 'P3 (control: every one of these keys is taken over when the event is not prevented)')
}
{
  // A capture listener registered BEFORE the plugin's claims Shift+Enter
  // first; a probe registered between the two records what the plugin gets.
  let probe = null
  const earlier = (e) => { if (e.key === 'Enter') e.preventDefault() }
  const spy = (e) => { if (e.key === 'Enter') probe = e.defaultPrevented }
  document.addEventListener('keydown', earlier, true)
  document.addEventListener('keydown', spy, true)
  const s = mount({ text: '1. a' })
  s.caret(4)
  const event = s.key('Enter', { shift: true })
  document.removeEventListener('keydown', earlier, true)
  document.removeEventListener('keydown', spy, true)
  eq(probe, true, 'P4 the event reaches the plugin already prevented (an earlier capture listener called preventDefault)')
  eq([s.draft(), s.edits().length, event.preventCalls, event.stopCalls], ['1. a', 0, 1, 0], 'P4 the plugin stays out: no edit, no second preventDefault, no stopPropagation')
  s.unmount()
}

// --- J. Random key sequences never throw, never loop ----------------------
{
  let seed = 20261123
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  // Cmd+Shift+7/8 toggles arrive with the physical e.code (the key itself is '&' / '*').
  const KEYS = [
    ['Enter', { shift: true }], ['Backspace', {}], ['Tab', {}], ['Tab', { shift: true }],
    ['&', { shift: true, meta: true, code: 'Digit7' }], ['*', { shift: true, meta: true, code: 'Digit8' }],
    ['ArrowLeft', {}], ['ArrowRight', {}], ['Home', {}], ['b', { shift: true, meta: true }],
  ]
  const STARTS = ['1. a\n2. b\n3. c', '- a\n  - b', '1. a\n2. \n3. b', 'a. x\nplain', '  1. deep', '1. a\n\n2. b']
  let steps = 0
  let maxEdits = 0
  let problems = 0
  for (let round = 0; round < 60; round += 1) {
    const s = mount({ text: STARTS[Math.floor(rnd() * STARTS.length)], form: rnd() < 0.5 ? 'paragraphs' : 'single' })
    for (let n = 0; n < 12; n += 1) {
      if (rnd() < 0.25) s.caret(Math.floor(rnd() * (s.draft().length + 1)), { atBlockStart: rnd() < 0.5 })
      const before = s.edits().length
      const key = KEYS[Math.floor(rnd() * KEYS.length)]
      try { s.key(key[0], key[1]) } catch (error) { problems += 1; fail(`J random #${round}.${n} threw`, String(error && error.stack)) }
      const count = s.edits().length - before
      maxEdits = Math.max(maxEdits, count)
      if (s.draft().includes('\uFFFC')) { problems += 1; fail(`J random #${round}.${n} leaked U+FFFC`) }
      const caret = s.caret()
      if (caret === null || caret < 0 || caret > s.draft().length) { problems += 1; fail(`J random #${round}.${n} caret out of range`, show([caret, s.draft()])) }
      if (s.edits().some(edit => edit.ok === false)) { problems += 1; fail(`J random #${round}.${n} refused edit`, show(s.edits().slice(before))) }
      steps += 1
    }
    s.unmount()
  }
  eq(problems, 0, `J random sequences (${steps} key presses, at most ${maxEdits} edits per key)`)
}

optimizeScenarios().then(() => {
  cleanup()
  eq(document.listenerCount('keydown'), 0, 'Z every listener is removed on unmount')
  eq(document.listenerCount('beforeinput'), 0, 'Z beforeinput listener removed on unmount')
  eq(document.listenerCount('pointerdown'), 0, 'Z pointerdown listener removed on unmount')
  console.log(`\n${passes} passed, ${failures} failed`)
  process.exit(failures > 0 ? 1 : 0)
}).catch((error) => {
  console.error('runtime test harness crashed:', error)
  process.exit(1)
})
}
