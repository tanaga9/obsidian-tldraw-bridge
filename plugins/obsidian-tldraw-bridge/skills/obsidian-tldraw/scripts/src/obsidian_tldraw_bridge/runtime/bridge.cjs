'use strict'

// A plain local script, not an Obsidian Plugin. No HTTP listener is created.
const apps = new WeakMap()
const crypto = require('node:crypto')
// Hashes detect edits; they do not establish semantic equivalence. Presentation
// changes still require inspection because position and color can convey meaning.
function languageCanonical(value) {
  if (Array.isArray(value)) return value.map(languageCanonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, languageCanonical(value[key])]))
  return value
}
function languageRecordOrder(a, b) {
  // Checkpoints cross machines/locales: use UTF-16 code-unit order, not collation.
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
function languageHashes(values, pageId) {
  if (!values.some(r => r.typeName === 'page' && r.id === pageId)) throw new Error(`Missing language page: ${pageId}`)
  const ids = new Set([pageId])
  let changed = true
  while (changed) {
    changed = false
    for (const r of values) if (r.typeName === 'shape' && ids.has(r.parentId) && !ids.has(r.id)) { ids.add(r.id); changed = true }
  }
  const records = values.filter(r => (r.typeName === 'shape' && ids.has(r.id)) || (r.typeName === 'binding' && ids.has(r.fromId)))
    .map(r => { const copy = JSON.parse(JSON.stringify(r)); delete copy.meta; delete copy.isLocked; return copy })
    .sort(languageRecordOrder)
  // Assets can change without changing their referencing shape.
  const assets = new Set(records.map(r => r.props?.assetId).filter(Boolean))
  const assetRecords = values.filter(r => r.typeName === 'asset' && assets.has(r.id))
    .map(r => { const copy = JSON.parse(JSON.stringify(r)); delete copy.meta; return copy })
    .sort(languageRecordOrder)
  const digest = v => crypto.createHash('sha256').update(JSON.stringify(languageCanonical(v))).digest('hex')
  const content = records.map(r => {
    const c = JSON.parse(JSON.stringify(r))
    delete c.x; delete c.y; delete c.rotation; delete c.index; delete c.opacity
    if (c.typeName === 'shape') {
      // Only known geometry is excluded. Unknown/custom props remain conservative.
      for (const key of ['w','h','growY','scale','font','size','align','verticalAlign','textAlign','autoSize']) delete c.props[key]
      if (c.type === 'arrow') for (const key of ['start','end','bend','elbowMidPoint','labelPosition']) delete c.props[key]
      if (c.type === 'frame') delete c.props.name
    } else if (c.typeName === 'binding') {
      for (const key of ['normalizedAnchor','isPrecise','isExact','snap']) delete c.props[key]
    }
    return c
  })
  return { full: digest({records, assets:assetRecords}), content: digest({records:content, assets:assetRecords}),
    // Legacy fingerprints retain their original collation and omit assets;
    // never use them to establish freshness for pages referencing assets.
    legacy: digest([...records].sort((a,b) => a.id.localeCompare(b.id))), hasAssets: assets.size > 0 }
}
function languageGroups(values) {
  const metadata = values.find(r => r.typeName === 'document')?.meta?.multilingualDiagrams ?? {}
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid multilingualDiagrams metadata')
  return metadata
}
function languageEntry(table, key) {
  return table && Object.hasOwn(table, key) ? table[key] : undefined
}
function validateLanguageGroup(values, diagramId, group) {
  const bad = message => { throw new Error(`${diagramId}: ${message}`) }
  if (!group || typeof group !== 'object' || !group.languages || typeof group.languages !== 'object' || Array.isArray(group.languages)) bad('Missing language map')
  const entries = Object.entries(group.languages)
  if (!entries.length || entries.some(([lang, pid]) => !lang.trim() || typeof pid !== 'string')) bad('Invalid language map')
  const ids = entries.map(([,pid]) => pid)
  if (new Set(ids).size !== ids.length || !ids.includes(group.editingSourcePageId)) bad('Duplicate pages or missing editing source')
  for (const [lang,pid] of entries) {
    const page = values.find(r => r.typeName === 'page' && r.id === pid)
    if (!page) bad(`Missing page ${pid}`)
    if (page.meta?.diagramId !== diagramId || page.meta?.language !== lang) bad(`Page metadata mismatch: ${pid}`)
  }
  const duplicates = values.filter(r => r.typeName === 'page' && r.meta?.diagramId === diagramId)
  if (duplicates.some(r => group.languages[r.meta.language] !== r.id)) bad('Unregistered or duplicate diagram/language page')
}
function reviewLanguages(values, diagramId) {
  const groups = languageGroups(values), results = [], errors = []
  if (diagramId && !Object.hasOwn(groups, diagramId)) errors.push({diagramId, message:'Unknown diagram ID'})
  const used = new Map()
  for (const [key,g] of Object.entries(groups)) {
    if (diagramId && diagramId !== key) continue
    try {
      validateLanguageGroup(values,key,g)
      for (const [lang,pid] of Object.entries(g.languages)) {
        if (used.has(pid)) throw new Error(`Page registered more than once: ${pid}`)
        used.set(pid,key)
        const hashes = languageHashes(values,pid)
        if (pid === g.editingSourcePageId) { results.push({diagramId:key,language:lang,pageId:pid,status:'editing-source',hashes}); continue }
        const base = languageEntry(g.checkpoints, lang)
        let status = 'untracked', sourceChanged = null, targetChanged = null, reviewReason
        if (base && base.sourcePageId === g.editingSourcePageId) {
          if (base.algorithm !== 'page-content-v2' || !base.source?.full || !base.source?.content || !base.target?.full || !base.target?.content) throw new Error(`Invalid checkpoint: ${lang}`)
          const source = languageHashes(values,base.sourcePageId)
          sourceChanged = source.full !== base.source.full; targetChanged = hashes.full !== base.target.full
          const sc = source.content !== base.source.content, tc = hashes.content !== base.target.content
          status = sc && tc ? 'diverged' : sc ? 'source-content-changed' : tc ? 'target-content-changed'
            : sourceChanged || targetChanged ? 'presentation-review' : 'current'
        } else if (base) status = 'source-changed'
        else {
          const old = languageEntry(g.translations, lang)
          if (old?.sourcePageId === g.editingSourcePageId && old.hashAlgorithm === 'sha256-page-records-v1') {
            const source = languageHashes(values,old.sourcePageId)
            sourceChanged = source.hasAssets ? null : source.legacy !== old.sourceHash
            targetChanged = hashes.hasAssets ? null : hashes.legacy !== old.targetHash
            const assetBaselineMissing = source.hasAssets || hashes.hasAssets
            if (assetBaselineMissing) reviewReason = 'legacy-baseline-excludes-assets'
            status = !assetBaselineMissing && !sourceChanged && !targetChanged ? 'current' : 'needs-review'
            const reviewed = g.layoutReview
            const sourceLang = Object.keys(g.languages).find(k => g.languages[k] === old.sourcePageId)
            if (!assetBaselineMissing && reviewed?.classification === 'layout-only' && reviewed.editingSourcePageId === g.editingSourcePageId
              && reviewed.pageHashes?.[lang] === hashes.legacy && reviewed.pageHashes?.[sourceLang] === source.legacy) status = 'reviewed-layout'
          }
        }
        results.push({diagramId:key,language:lang,pageId:pid,status,sourceChanged,targetChanged,hashes,
          ...(reviewReason ? {reviewReason} : {}),
          action: ['current','reviewed-layout'].includes(status) ? 'reuse' : 'inspect-both-pages; do-not-auto-translate'})
      }
    } catch (error) { errors.push({diagramId:key,message:errorMessage(error)}) }
  }
  // Tagged pages without a registered group must not silently pass commit review.
  for (const p of values.filter(r => r.typeName === 'page' && r.meta?.diagramId)) {
    if ((!diagramId || diagramId === p.meta.diagramId) && !Object.hasOwn(groups,p.meta.diagramId)) errors.push({diagramId:p.meta.diagramId,message:`Unregistered page: ${p.id}`})
  }
  return {diagrams:results,errors,requiresReview:errors.length > 0 || results.some(r => !['editing-source','current','reviewed-layout'].includes(r.status)),
    note:'Hashes detect record changes, not semantic equivalence. Inspect presentation changes; translate only on explicit request.'}
}
function checkpointLanguages(editor, input) {
  const {diagramId,editingSourcePageId,languages,targetLanguage,kind,reason,reviewed} = input
  if (reviewed !== true || !['translation','adopt','layout'].includes(kind) || typeof reason !== 'string' || !reason.trim()) throw new Error('Checkpoint requires kind, reviewed=true and a review reason')
  if (!diagramId || ['__proto__','constructor','prototype'].includes(diagramId) || !languages || typeof languages !== 'object' || Array.isArray(languages)) throw new Error('Invalid diagram registration')
  const values = editor.store.allRecords(), doc = values.find(r => r.typeName === 'document')
  const groups = languageGroups(values), previous = languageEntry(groups, diagramId)
  const group = {...previous, schemaVersion:2,editingSourcePageId,languages:{...languages}}
  if (!Object.hasOwn(languages,targetLanguage) || languages[targetLanguage] === editingSourcePageId) throw new Error('Specify a distinct target language')
  for (const [key,other] of Object.entries(groups)) if (key !== diagramId && Object.values(other.languages ?? {}).some(pid => Object.values(languages).includes(pid))) throw new Error('Page already belongs to another diagram')
  // Registration is additive. Removing language pages is a separate, reviewed edit.
  if (previous && Object.entries(previous.languages).some(([lang,pid]) => languages[lang] !== pid)) throw new Error('Checkpoint cannot remove or replace registered language pages')
  const pages = Object.entries(languages).map(([lang,pid]) => {
    if (['__proto__','constructor','prototype'].includes(lang)) throw new Error('Invalid language key')
    const page = values.find(r => r.typeName === 'page' && r.id === pid)
    if (!page || (page.meta?.diagramId && page.meta.diagramId !== diagramId) || (page.meta?.language && page.meta.language !== lang)) throw new Error('Missing page or conflicting page metadata')
    return {...page,meta:{...page.meta,diagramId,language:lang}}
  })
  validateLanguageGroup(values.map(r => pages.find(p => p.id === r.id) ?? r),diagramId,group)
  const source = languageHashes(values,editingSourcePageId), target = languageHashes(values,languages[targetLanguage])
  if (kind === 'layout') {
    const prior = languageEntry(previous?.checkpoints, targetLanguage)
    if (!prior || prior.sourcePageId !== editingSourcePageId || prior.algorithm !== 'page-content-v2'
      || prior.source.content !== source.content || prior.target.content !== target.content) throw new Error('Layout checkpoint cannot accept content changes; inspect both pages and use adopt or translation')
  }
  const baseline = {algorithm:'page-content-v2',sourcePageId:editingSourcePageId,source,target,kind,reason:reason.trim(),reviewedAt:new Date().toISOString()}
  group.checkpoints = {...group.checkpoints,[targetLanguage]:baseline}
  // No translations, shape clones, page creation, or file writes occur here.
  editor.store.put([...pages,{...doc,meta:{...doc.meta,multilingualDiagrams:{...groups,[diagramId]:group}}}])
  return {diagramId,targetLanguage,kind,checkpoint:baseline}
}

function sessionsFor(app) {
  if (!apps.has(app)) apps.set(app, new Map())
  return apps.get(app)
}
function sessionFor(app, path) {
  const map = sessionsFor(app)
  const session = path ? map.get(path) : map.size === 1 ? [...map.values()][0] : null
  if (!session) throw new Error('Specify an open document path')
  return session
}
// The same TFile can move, and a new TFile can reuse its original path.
function fileConflict(app, {path, file}) {
  const current = app.vault.getAbstractFileByPath(path)
  if (file.path === path && current === file) return null
  const moved = file.path !== path && app.vault.getAbstractFileByPath(file.path) === file
  return fault('DOCUMENT_PATH_CONFLICT', 'Document moved or was replaced or deleted: ' + path, 'not_applied', {
    path, reason: moved ? 'moved' : current ? 'replaced' : 'missing',
    currentPath: moved ? file.path : null,
    recovery: 'Check the file identity and request status. Preserve any session records with state before recovery.'
  })
}
function assertFileIdentity(app, target) {
  const conflict = fileConflict(app, target)
  if (conflict) throw conflict
}
async function readDocument(app, target) {
  assertFileIdentity(app, target)
  try { return await app.vault.read(target.file) }
  finally { assertFileIdentity(app, target) }
}
function revision(editor) {
  return crypto.createHash('sha256').update(JSON.stringify(records(editor))).digest('hex')
}
function documentRecords(editor, values) {
  const types = editor.store.scopedTypes.document
  return values.filter(record => types.has(record.typeName)).sort((a,b)=>a.id.localeCompare(b.id))
}
function records(editor) {
  return documentRecords(editor, editor.store.allRecords())
}
// Bound retained receipts without silently expiring an idempotency key.
const MAX_JOBS = 128
const INITIALIZATION_TIMEOUT_MS = 8000
const SCRIPT_RESULT_BYTES = 64 * 1024
const SCRIPT_RESULT_DEPTH = 32

// Encode only JSON data, without executing accessors/toJSON or silently losing
// unsupported values. Bound each token before retaining it, then detach the value
// from the script's mutable objects before leaving the rollback transaction.
function scriptResult(value) {
  if (value === undefined) return { hasValue: false }
  const chunks = [], ancestors = new Set()
  let bytes = 0
  const invalid = message => { throw fault('SCRIPT_RESULT_INVALID', message) }
  const tooLarge = () => { throw fault('SCRIPT_RESULT_TOO_LARGE', `Script result exceeds ${SCRIPT_RESULT_BYTES} UTF-8 bytes or depth ${SCRIPT_RESULT_DEPTH}`) }
  const append = token => {
    bytes += Buffer.byteLength(token, 'utf8')
    if (bytes > SCRIPT_RESULT_BYTES) tooLarge()
    chunks.push(token)
  }
  const string = text => {
    // JSON length is at least the UTF-16 length; bound stringify's allocation.
    if (text.length > SCRIPT_RESULT_BYTES - bytes) tooLarge()
    append(JSON.stringify(text))
  }
  const visit = (item, depth) => {
    if (item === null) return append('null')
    if (typeof item === 'string') return string(item)
    if (typeof item === 'boolean') return append(String(item))
    if (typeof item === 'number' && Number.isFinite(item)) return append(JSON.stringify(item))
    if (typeof item !== 'object') invalid('Script result must contain only JSON data and finite numbers')
    if (depth > SCRIPT_RESULT_DEPTH) tooLarge()
    if (require('node:util').types.isProxy(item)) invalid('Proxy script results are unsupported')
    if (ancestors.has(item)) invalid('Circular script result')
    const array = Array.isArray(item), proto = Object.getPrototypeOf(item)
    if (array && proto === null) invalid('Script results require ordinary arrays')
    if (array || proto !== null) {
      const constructor = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value
      if ((!array && Object.getPrototypeOf(proto) !== null) || typeof constructor !== 'function'
        || Function.prototype.toString.call(constructor) !== Function.prototype.toString.call(array ? Array : Object)) {
        invalid('Script results require plain objects and ordinary arrays')
      }
    }
    ancestors.add(item)
    if (array && item.length > SCRIPT_RESULT_BYTES - bytes) tooLarge()
    const keys = Reflect.ownKeys(item)
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (typeof key !== 'string' || !Object.hasOwn(descriptor, 'value')) invalid('Symbol keys and accessors are unsupported in script results')
      if (array ? key !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)
        : !descriptor.enumerable) invalid('Script result contains non-JSON properties')
    }
    append(array ? '[' : '{')
    const count = array ? item.length : keys.length
    for (let index = 0; index < count; index++) {
      if (index) append(',')
      const key = array ? String(index) : keys[index]
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (!descriptor) invalid('Sparse arrays are unsupported in script results')
      if (!array) { string(key); append(':') }
      visit(descriptor.value, depth + 1)
    }
    append(array ? ']' : '}')
    ancestors.delete(item)
  }
  visit(value, 1)
  return { hasValue: true, value: JSON.parse(chunks.join('')) }
}

function errorMessage(error) {
  // JavaScript can throw any value, including objects with throwing getters.
  try {
    const message = error?.message
    if (typeof message === 'string' && message) return message
  } catch (_) {}
  try {
    return String(error) || 'Unknown error'
  } catch (_) {
    return 'Unknown error (unprintable thrown value)'
  }
}

function runWithRollback(editor, label, callback) {
  const before = JSON.parse(JSON.stringify(editor.store.getStoreSnapshot('all').store))
  const mark = editor.markHistoryStoppingPoint(label)
  let failed = false
  let failure
  // Catch inside the SDK transaction. Letting it abort can restore reactive
  // records without undoing queued Store notifications sent to other Editors.
  editor.run(() => {
    try {
      callback()
    } catch (error) {
      failed = true
      failure = error
      try {
        // Remove failed history entries, then restore history-ignored records.
        // Forward and restoring changes commit in the same transaction.
        try { editor.bailToMark(mark) } finally {
          const current = Object.fromEntries(editor.store.allRecords().map(record => [record.id, record]))
          const diff = { added: {}, updated: {}, removed: {} }
          for (const [id, record] of Object.entries(before)) {
            if (!current[id]) diff.added[id] = record
            else if (JSON.stringify(current[id]) !== JSON.stringify(record)) diff.updated[id] = [current[id], record]
          }
          for (const [id, record] of Object.entries(current)) {
            if (!before[id]) diff.removed[id] = record
          }
          editor.run(() => editor.store.applyDiff(diff, { runCallbacks: false }), { history: 'ignore' })
        }
      } catch (rollbackError) {
        failure = fault('ROLLBACK_FAILED', `${errorMessage(error)}; record restoration failed: ${errorMessage(rollbackError)}`, 'unknown')
      }
    }
  })
  // Report failure only after the Store has committed its restoring changes.
  if (failed) throw failure
}

const jobs = new WeakMap()
let sequence = 0

// The AI-facing contract is independent of CLI parsing and transport.
const operationFields = {
  createShapes: { shapes: 'array' }, updateShapes: { shapes: 'array' }, deleteShapes: { ids: 'array' },
  createBindings: { bindings: 'array' }, deleteBindings: { ids: 'array' },
  alignShapes: { ids: 'array', alignment: ['left', 'center-horizontal', 'right', 'top', 'center-vertical', 'bottom'] },
  distributeShapes: { ids: 'array', axis: ['horizontal', 'vertical'] },
  setCurrentPage: { pageId: 'string' }, undo: {}, redo: {},
  formatText: { id: 'string', text: 'string', marks: 'object', occurrence: 'optional-positive-integer' },
  setTextList: { id: 'string', list: ['bullet', 'none'] },
  separateArrowLabel: { id: 'string', labelId: 'string', x: 'number', y: 'number', width: 'positive-number' },
}
const textOperations = new Set(['formatText', 'setTextList', 'separateArrowLabel'])
function richTextShape(editor, id) {
  const shape = editor.getShape(id)
  if (!shape || shape.isLocked || !shape.props?.richText || shape.props.richText.type !== 'doc') {
    throw fault('INVALID_INPUT', 'Text operation requires an unlocked shape with richText')
  }
  return shape
}
function formatText(editor, op) {
  const shape = richTextShape(editor, op.id), richText = JSON.parse(JSON.stringify(shape.props.richText))
  let plain = '', blocks = 0
  const spans = []
  function collect(node) {
    if (node.type === 'paragraph' || node.type === 'heading') {
      if (blocks++) plain += '\n'
    }
    if (node.type === 'text') {
      spans.push({ node, start: plain.length, end: plain.length + node.text.length })
      plain += node.text
    } else if (node.type === 'hardBreak') plain += '\n'
    else if (Array.isArray(node.content)) node.content.forEach(collect)
    else if (node.type !== 'paragraph' && node.type !== 'heading') plain += '\ufffc'
  }
  collect(richText)
  const matches = []
  for (let at = plain.indexOf(op.text); at !== -1; at = plain.indexOf(op.text, at + 1)) matches.push(at)
  if (!matches.length || (op.occurrence === undefined && matches.length !== 1) || (op.occurrence ?? 1) > matches.length) {
    throw fault('TEXT_MATCH_FAILED', 'Text must match uniquely, or specify a valid 1-based occurrence', 'not_applied', { matches: matches.length })
  }
  const start = matches[(op.occurrence ?? 1) - 1], end = start + op.text.length, replacements = new Map()
  for (const span of spans) {
    const a = Math.max(start, span.start) - span.start, b = Math.min(end, span.end) - span.start
    if (a >= b) continue
    const node = span.node, pieces = []
    if (a) pieces.push({ ...node, text: node.text.slice(0, a) })
    const selected = { ...node, text: node.text.slice(a, b) }
    let marks = [...(node.marks ?? [])]
    for (const [type, enabled] of Object.entries(op.marks)) {
      const existing = marks.find(mark => mark.type === type)
      marks = marks.filter(mark => mark.type !== type)
      if (enabled) marks.push(existing ?? { type })
    }
    if (marks.length) selected.marks = marks
    else delete selected.marks
    pieces.push(selected)
    if (b < node.text.length) pieces.push({ ...node, text: node.text.slice(b) })
    replacements.set(node, pieces)
  }
  if (!replacements.size) throw fault('TEXT_MATCH_FAILED', 'Selection contains no text characters')
  function replace(node) {
    if (node.content) node.content = node.content.flatMap(child => replacements.get(child) ?? [replace(child)])
    return node
  }
  editor.updateShapes([{ id: shape.id, type: shape.type, props: { richText: replace(richText) } }])
}
function setTextList(editor, op) {
  const shape = richTextShape(editor, op.id), richText = JSON.parse(JSON.stringify(shape.props.richText))
  const paragraphs = []
  for (const block of richText.content ?? []) {
    if (block.type === 'paragraph') paragraphs.push(block)
    else if (block.type === 'bulletList' && Array.isArray(block.content) && block.content.every(item =>
      item.type === 'listItem' && item.content?.length === 1 && item.content[0].type === 'paragraph')) {
      paragraphs.push(...block.content.map(item => item.content[0]))
    } else throw fault('INVALID_INPUT', 'List conversion supports paragraphs and simple bullet lists only; preserve complex structures with richText')
  }
  if (!paragraphs.length) throw fault('INVALID_INPUT', 'List conversion requires at least one paragraph')
  richText.content = op.list === 'none' ? paragraphs : [{ type: 'bulletList', content:
    paragraphs.map(paragraph => ({ type: 'listItem', content: [paragraph] })) }]
  editor.updateShapes([{ id: shape.id, type: shape.type, props: { richText } }])
}
function separateArrowLabel(editor, op) {
  const shape = richTextShape(editor, op.id)
  if (shape.type !== 'arrow' || editor.getShape(op.labelId)) throw fault('INVALID_INPUT', 'Expected an arrow and an unused labelId')
  requireFunctions(editor, ['createShapes', 'getShapeUtil', 'getCurrentTheme', 'getColorMode'], 'editor')
  const scale = shape.props.scale ?? 1
  editor.createShapes([{ id: op.labelId, type: 'text', parentId: shape.parentId,
    x: op.x, y: op.y, rotation: shape.rotation, opacity: shape.opacity,
    props: {
      richText: shape.props.richText, font: shape.props.font, size: shape.props.size,
      color: shape.props.labelColor, scale, w: op.width / scale, autoSize: false, textAlign: 'start',
    } }])
  // Size enums have different pixel sizes for arrow labels and text shapes.
  const display = value => {
    const util = editor.getShapeUtil(value)
    requireFunctions(util, ['options.getDefaultDisplayValues', 'options.getCustomDisplayValues'], 'shapeUtil')
    const args = [editor, value, editor.getCurrentTheme(), editor.getColorMode()]
    return { ...util.options.getDefaultDisplayValues(...args), ...util.options.getCustomDisplayValues(...args) }
  }
  const arrowFontSize = display(shape).labelFontSize, textFontSize = display(editor.getShape(op.labelId)).fontSize
  if (![arrowFontSize, textFontSize].every(value => Number.isFinite(value) && value > 0)) {
    throw fault('TLDRAW_UNSUPPORTED', 'Cannot determine effective arrow/text font sizes')
  }
  const textScale = scale * arrowFontSize / textFontSize
  editor.updateShapes([{ id: op.labelId, type: 'text', props: { scale: textScale, w: op.width / textScale } },
    { id: shape.id, type: 'arrow',
    props: { richText: { type: 'doc', content: [{ type: 'paragraph' }] } } }])
}
function fault(code, message, outcome = 'not_applied', details) {
  return Object.assign(new Error(message), { code, outcome, details })
}
function failureInfo(error, fallback = 'not_applied') {
  try {
    return { code: typeof error?.code === 'string' ? error.code : 'OPERATION_FAILED',
      message: errorMessage(error), outcome: error?.outcome || fallback,
      ...(error?.details ? { details: error.details } : {}) }
  } catch (_) { return { code: 'OPERATION_FAILED', message: errorMessage(error), outcome: 'unknown' } }
}
const testedPluginVersions = ['1.31.0', '1.32.0', '1.35.1']
// Maintainer-confirmed stable release, independent of live-tested versions.
const latestKnownPluginVersion = '1.35.1'
function pluginUpdate(pluginVersion) {
  const parts = typeof pluginVersion === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pluginVersion)
    ? pluginVersion.split('.').map(Number) : null
  const latest = latestKnownPluginVersion.split('.').map(Number)
  const difference = parts?.every(Number.isSafeInteger)
    ? parts.findIndex((value, index) => value !== latest[index]) : null
  return { latestKnownVersion: latestKnownPluginVersion,
    available: difference === null ? null : difference !== -1 && parts[difference] < latest[difference] }
}
const pluginFunctions = ['getFontOverrides', 'tlDataDocumentStoreManager.register',
  'tlDataDocumentStoreManager.storesManager.storeGroupMap.get']
function missingFunctions(object, paths, prefix) {
  return paths.filter(path => typeof path.split('.').reduce((value, key) => value?.[key], object) !== 'function')
    .map(path => `${prefix}.${path}`)
}
function requireFunctions(object, paths, prefix) {
  const missingCapabilities = missingFunctions(object, paths, prefix)
  if (missingCapabilities.length) throw fault('TLDRAW_UNSUPPORTED',
    `Required tldraw APIs are unavailable: ${missingCapabilities.join(', ')}`, 'not_applied', { missingCapabilities })
}
function pluginSupport(plugin) {
  const pluginVersion = plugin?.manifest?.version ?? null
  const missingCapabilities = missingFunctions(plugin, pluginFunctions, 'plugin')
  return { pluginVersion, supported: !!plugin && missingCapabilities.length === 0,
    testedPluginVersions, versionTested: testedPluginVersions.includes(pluginVersion),
    pluginUpdate: pluginUpdate(pluginVersion), missingCapabilities }
}
function requirePlugin(app) {
  const plugin = app.plugins.getPlugin('tldraw')
  if (!plugin) throw fault('TLDRAW_UNAVAILABLE', 'Install and enable the tldraw community plugin')
  requireFunctions(plugin, pluginFunctions, 'plugin')
  return plugin
}
function requireEditor(editor) {
  requireFunctions(editor, ['getCurrentPageId', 'dispose',
    'store.allRecords', 'store.listen', 'store.scopedTypes.document.has'], 'editor')
}
function requireEditing(editor) {
  requireFunctions(editor, ['run', 'markHistoryStoppingPoint', 'bailToMark',
    'store.getStoreSnapshot', 'store.applyDiff'], 'editor')
}
function capabilities(app) {
  const plugin = app.plugins.getPlugin('tldraw')
  return { apiVersion: 1, ...pluginSupport(plugin),
    actions: ['doctor','capabilities','markdown-body','markdown-body-update','style-spec','language-status','language-checkpoint','create','open','reveal','observe','state','apply','batch','script','image-info','insert-image','saved','preview','preview-many','close'],
    imageInsertion: { formats: ['png', 'webp', 'jpeg'], storage: 'inline-data-url', coordinates: 'parent-local',
      optionalProcessing: ['maxDimension', 'format', 'quality', 'maxBytes'] },
    preview: { formats: ['png', 'webp'], defaultFormat: 'webp', webpQuality: 0.9, afterApply: true, pageSelection: true, multiple: true },
    state: { filter: 'recordType', discriminator: 'typeName' },
    observationOptions: ['summary', 'includeRichText'],
    textFormatting: { marks: ['bold', 'italic', 'code', 'highlight'], match: 'exact-unique-or-1-based-occurrence',
      lists: ['bullet', 'none'], observationOption: 'includeRichText', separateArrowLabel: true },
    operations: operationFields, coordinates: { observeBounds: 'page', shapePosition: 'parent-local' }, observation: 'dedicated-editor-current-page',
    limits: { operations: 1000, observeShapes: 500, observeBindings: 500, retainedRequests: 128, previewScale: 4, previewOutputs: 32,
      scriptResultBytes: SCRIPT_RESULT_BYTES, scriptResultDepth: SCRIPT_RESULT_DEPTH },
    guarantees: { revisionRequiredForEdits: true, persistenceChecked: true, synchronousStoreRollback: true,
      humanEditLock: false, arbitraryScriptCancellation: false, receiptsSurviveRestart: false },
    shapeTypes: [...sessionsFor(app).values()][0]?.editor.shapeUtils
      ? Object.keys([...sessionsFor(app).values()][0].editor.shapeUtils).sort() : null,
    shapeTypesNote: 'Open a document to discover registered types; shape props follow its installed SDK.',
  }
}
function styleSpec(app, args) {
  if (typeof args.path !== 'string' || !args.path || typeof args.shapeType !== 'string' || !args.shapeType.trim()) {
    throw fault('INVALID_INPUT', 'Style specification requires path and shapeType')
  }
  const session = sessionsFor(app).get(args.path)
  if (!session?.editor) throw fault('EDITOR_UNAVAILABLE', 'Open the document before requesting style-spec')
  assertFileIdentity(app, session)
  const editor = session.editor
  if (!editor.shapeUtils) throw fault('TLDRAW_UNSUPPORTED', 'Required editor.shapeUtils is unavailable')
  if (!Object.hasOwn(editor.shapeUtils, args.shapeType)) {
    throw fault('INVALID_INPUT', `Unknown shape type: ${args.shapeType}`)
  }
  const available = (source, value) => ({ status: 'available', source, value })
  const unavailable = (source, reason, status = 'unavailable') => ({ status, source, reason })
  const read = (source, callback, missingStatus = 'unavailable') => {
    try {
      const value = callback()
      if (value === undefined) return unavailable(source,
        missingStatus === 'unsupported' ? 'Style is not enumerable' : 'No value returned', missingStatus)
      return available(source, scriptResult(value).value)
    } catch (error) { return unavailable(source, errorMessage(error)) }
  }
  const source = 'editor.styleProps[shapeType]'
  const result = { path: args.path, shapeType: args.shapeType,
    pluginVersion: app.plugins.getPlugin('tldraw')?.manifest?.version ?? null }
  try {
    const styles = editor.styleProps?.[args.shapeType]
    if (!styles || typeof styles.entries !== 'function') {
      return { ...result, properties: unavailable(source, 'Style property mapping is unavailable') }
    }
    const util = editor.shapeUtils[args.shapeType]
    let defaults, defaultsError
    try { defaults = util.getDefaultProps() }
    catch (error) { defaultsError = errorMessage(error) }
    const properties = Object.create(null)
    for (const [style, key] of styles.entries()) {
      if (typeof key !== 'string' || !style) throw new Error('Unsupported style property mapping')
      properties[key] = {
        styleId: read('StyleProp.id', () => style.id),
        values: read('StyleProp.values', () => {
          const values = style.values
          if (values !== undefined && !Array.isArray(values)) throw new Error('Enum values must be an array')
          return values
        }, 'unsupported'),
        styleDefault: read('StyleProp.defaultValue', () => style.defaultValue),
        shapeDefault: defaultsError ? unavailable('ShapeUtil.getDefaultProps()', defaultsError)
          : read('ShapeUtil.getDefaultProps()[property]', () => defaults && Object.hasOwn(defaults, key) ? defaults[key] : undefined),
        nextShapeStyle: read('editor.getStyleForNextShape(style)', () => editor.getStyleForNextShape(style)),
      }
    }
    return { ...result, properties: available(source, properties) }
  } catch (error) { return { ...result, properties: unavailable(source, errorMessage(error)) } }
}
function namedOperations(operations) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 1000) {
    throw fault('INVALID_INPUT', 'Apply must contain 1-1000 operations')
  }
  return operations.map((op, index) => {
    const fields = op && typeof op.op === 'string' && Object.hasOwn(operationFields, op.op) ? operationFields[op.op] : null
    if (!fields || Object.keys(op).some(key => key !== 'op' && !Object.hasOwn(fields, key))) {
      throw fault('INVALID_INPUT', 'Unknown operation or argument', 'not_applied', { operationIndex: index })
    }
    const args = Object.entries(fields).map(([key, type]) => {
      const value = op[key]
      const valid = Array.isArray(type) ? type.includes(value) : type === 'array'
        ? Array.isArray(value) && value.length > 0 : type === 'object'
        ? value && typeof value === 'object' && !Array.isArray(value) : type === 'optional-positive-integer'
        ? value === undefined || Number.isSafeInteger(value) && value > 0 : type === 'number' || type === 'positive-number'
        ? Number.isFinite(value) && (type === 'number' || value > 0) : typeof value === 'string' && value.length > 0
      if (!valid) throw fault('INVALID_INPUT', `Invalid ${key} for ${op.op}`, 'not_applied', { operationIndex: index })
      return value
    })
    const prefix = op.op === 'deleteBindings' ? 'binding:' : 'shape:'
    if (op.ids && op.ids.some(id => typeof id !== 'string' || !id.startsWith(prefix))) {
      throw fault('INVALID_INPUT', `Expected ${prefix} IDs`, 'not_applied', { operationIndex: index })
    }
    if (textOperations.has(op.op)) {
      if (!op.id.startsWith('shape:') || (op.labelId !== undefined && !op.labelId.startsWith('shape:'))) {
        throw fault('INVALID_INPUT', 'Text operations require shape: IDs')
      }
      if (op.op === 'formatText' && (!Object.keys(op.marks).length || Object.entries(op.marks).some(([key, value]) =>
        !['bold', 'italic', 'code', 'highlight'].includes(key) || typeof value !== 'boolean'))) {
        throw fault('INVALID_INPUT', 'marks must contain boolean bold, italic, code, or highlight values')
      }
      return { method: op.op, args: [op] }
    }
    return { method: op.op, args }
  })
}
function observe(app, args) {
  const session = sessionFor(app, args.path), editor = session.editor
  flushPendingChanges(app, session)
  for (const key of ['summary', 'includeRichText']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') throw fault('INVALID_INPUT', key + ' must be a boolean')
  }
  if (args.summary && args.includeRichText) throw fault('INVALID_INPUT', 'Choose summary or includeRichText')
  if (args.revision) assertRevision(app, session, args.revision)
  const limit = args.limit ?? 100, offset = args.offset ?? 0
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0 || (offset && (!args.revision || !args.pageId))) {
    throw fault('INVALID_INPUT', 'Observe requires limit 1-500, offset >= 0, and revision/pageId for subsequent pages')
  }
  if (args.ids !== undefined && args.bounds !== undefined) throw fault('INVALID_INPUT', 'Choose ids or bounds')
  if (args.pageId !== undefined && args.pageId !== editor.getCurrentPageId()) {
    throw fault('PAGE_CONFLICT', 'Current page changed; observe again before continuing')
  }
  const pageIds = [...editor.getCurrentPageShapeIds()].sort()
  if (args.ids !== undefined && (!Array.isArray(args.ids) || !args.ids.length || args.ids.some(id => !pageIds.includes(id)))) {
    throw fault('INVALID_INPUT', 'Observe IDs must exist on the current page')
  }
  const b = args.bounds
  if (b !== undefined && (!b || !['x','y','w','h'].every(k => Number.isFinite(b[k])) || b.w <= 0 || b.h <= 0)) {
    throw fault('INVALID_INPUT', 'Bounds must be finite with positive width and height')
  }
  const shapeBounds = id => {
    const box = editor.getShapePageBounds(id)
    return box ? { x: box.x, y: box.y, w: box.w, h: box.h } : null
  }
  let ids = args.ids ?? pageIds
  if (b) ids = ids.filter(id => {
    const box = shapeBounds(id)
    return box && box.x <= b.x+b.w && box.x+box.w >= b.x && box.y <= b.y+b.h && box.y+box.h >= b.y
  })
  const total = ids.length, selected = ids.slice(offset, offset + limit), selectedSet = new Set(selected)
  const all = records(editor)
  const bindings = all.filter(r => r.typeName === 'binding' && (selectedSet.has(r.fromId) || selectedSet.has(r.toId)))
  return { path: session.path, revision: revision(editor), currentPageId: editor.getCurrentPageId(),
    coordinateSpace: 'page', source: 'dedicated-editor',
    pages: all.filter(r => r.typeName === 'page').map(r => ({ id: r.id, name: r.name })),
    shapes: selected.map(id => {
      const shape = editor.getShape(id)
      const text = editor.getShapeUtil(shape).getText?.(shape)
      const label = typeof text === 'string' ? { text: text.slice(0,2000), textTruncated: text.length > 2000 } : {}
      const bounds = shapeBounds(id)
      if (args.summary) return { id, type: shape.type, bounds, ...label }
      return { id, type: shape.type, parentId: shape.parentId, bounds,
        localPosition: { x: shape.x, y: shape.y },
        localRotation: shape.rotation, opacity: shape.opacity, index: shape.index, isLocked: shape.isLocked,
        props: Object.fromEntries(['geo','color','fill','dash','size','font','align','verticalAlign'].filter(k => shape.props?.[k] !== undefined).map(k => [k,shape.props[k]])),
        ...label,
        ...(args.includeRichText && shape.props?.richText ? { richText: shape.props.richText } : {}) }
    }),
    bindings: bindings.slice(0,500).map(r => ({ id: r.id, type: r.type, fromId: r.fromId, toId: r.toId, props: r.props })),
    total, offset, nextOffset: offset + selected.length < total ? offset + selected.length : null,
    bindingsTruncated: bindings.length > 500,
  }
}

function state(app, path, {reconcile = true, allowRecovery = false, includeRecords = true} = {}) {
  const session = sessionFor(app, path)
  if (!session || session.editor.isDisposed) throw new Error('No CLI Editor session')
  // A stale session may be the only copy. Avoid flushing into another file's store.
  const conflict = allowRecovery && fileConflict(app, session)
  if (reconcile && !conflict) flushPendingChanges(app, session)
  const current = app.plugins.getPlugin('tldraw')?.currTldrawEditor
  return {
    path: session.path,
    ...(conflict ? { fileConflict: failureInfo(conflict) } : {}),
    revision: revision(session.editor),
    currentPageId: session.editor.getCurrentPageId(),
    pluginVersion: app.plugins.getPlugin('tldraw').manifest.version,
    bootstrap: session.bootstrap,
    vault: app.vault.getName(),
    dedicatedEditor: session.editor !== session.seed,
    separateStore: session.editor.store !== session.seed.store,
    guiEditorDisposed: session.seed.isDisposed,
    currentEditorIsLive: !!current && !current.isDisposed,
    activeFile: app.workspace.getActiveFile()?.path,
    guiViews: app.workspace.getLeavesOfType('tldraw-view')
      .filter(leaf => leaf.view.file?.path === session.path).length,
    ...(includeRecords ? {records: records(session.editor)} : {}),
  }
}

function captureSeed(app, seed, bootstrap) {
  // Capture SDK construction data synchronously. The user may close the seed
  // tab during the next await; construction must not depend on its mutable data afterward.
  requireFunctions(seed, ['getContainer'], 'editor')
  return { seed, bootstrap, Editor: seed.constructor,
    ownerDocument: app.workspace.containerEl?.ownerDocument ?? seed.getContainer()?.ownerDocument,
    shapeUtils: Object.values(seed.shapeUtils).filter(u => u && u.constructor.type !== 'group').map(u => u.constructor),
    bindingUtils: Object.values(seed.bindingUtils).filter(Boolean).map(u => u.constructor),
    assetUtils: Object.values(seed.assetUtils).filter(Boolean).map(u => u.constructor),
    tools: Object.values(seed.root.children).map(tool => tool.constructor),
    text: seed.getTextOptions?.() ?? seed.options?.text,
  }
}

async function acquireSeed(app, plugin, file) {
  const candidate = plugin.currTldrawEditor
  if (candidate && !candidate.isDisposed) return captureSeed(app, candidate, 'live-existing-editor')
  requireFunctions(plugin, ['openTldrFile'], 'plugin')
  const leaf = await plugin.openTldrFile(file, 'new-tab', 'tldraw-view')
  const deadline = Date.now() + INITIALIZATION_TIMEOUT_MS
  while (Date.now() < deadline) {
    const seed = plugin.currTldrawEditor
    if (seed && !seed.isDisposed && Object.keys(seed.shapeUtils ?? {}).length) {
      return captureSeed(app, seed, 'opened-existing-view')
    }
    if (leaf && !app.workspace.getLeavesOfType('tldraw-view').includes(leaf)) {
      throw fault('EDITOR_UNAVAILABLE', 'The initialization tab was closed before its Editor became available; retry open when ready')
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Opened tldraw view, but no live Editor reference became available')
}

async function reveal(app, args) {
  const { path, shapeId } = args
  if (typeof path !== 'string' || !path.endsWith('.md') ||
      typeof shapeId !== 'string' || !shapeId.startsWith('shape:') || shapeId.length === 6) {
    throw fault('INVALID_INPUT', 'Specify a Markdown path and a shape ID')
  }
  const session = sessionFor(app, path)
  const plugin = requirePlugin(app)
  flushPendingChanges(app, session)
  if (!session.editor.getShape(shapeId)) throw fault('SHAPE_NOT_FOUND', `Shape does not exist: ${shapeId}`)
  const file = session.file

  const workspace = app.workspace
  const leaves = () => workspace.getLeavesOfType('tldraw-view')
  let leaf = leaves().find(candidate => candidate === workspace.activeLeaf && candidate.view.file === file)
    ?? leaves().find(candidate => candidate.view.file === file)
  requireFunctions(workspace, ['revealLeaf', 'setActiveLeaf'], 'workspace')
  const progress = { path, shapeId, stage: null }
  try {
    if (!leaf) {
      requireFunctions(plugin, ['openTldrFile'], 'plugin')
      progress.stage = 'opening_tab'
      leaf = await plugin.openTldrFile(file, 'new-tab', 'tldraw-view')
    }
    assertFileIdentity(app, session)
    if (!leaf || leaf.view.file !== file || !leaves().includes(leaf)) {
      throw fault('EDITOR_UNAVAILABLE', 'The requested diagram tab is unavailable')
    }
    progress.stage = 'activating_tab'
    await workspace.revealLeaf(leaf)
    assertFileIdentity(app, session)
    if (leaf.view.file === file && leaves().includes(leaf)) workspace.setActiveLeaf(leaf, { focus: true })
    const deadline = Date.now() + INITIALIZATION_TIMEOUT_MS
    while (Date.now() < deadline && workspace.activeLeaf === leaf && leaf.view.file === file && leaves().includes(leaf)) {
      assertFileIdentity(app, session)
      const editor = plugin.currTldrawEditor
      if (editor && !editor.isDisposed && leaf.view.containerEl?.contains(editor.getContainer?.())) {
        progress.stage = 'tab_active'
        requireFunctions(editor, ['getAncestorPageId', 'getShapeMaskedPageBounds', 'getCameraOptions',
          'getCurrentPageId', 'setCurrentPage', 'zoomToBounds', 'getViewportPageBounds', 'run'], 'GUI editor')
        const pageId = editor.getAncestorPageId(shapeId)
        if (!pageId) throw fault('SHAPE_NOT_FOUND', `Shape does not exist in the visible editor: ${shapeId}`)
        const bounds = editor.getShapeMaskedPageBounds(shapeId)
        if (!bounds) throw fault('SHAPE_NOT_VISIBLE', `Shape has no visible bounds: ${shapeId}`)
        if (editor.getCameraOptions().isLocked) throw fault('CAMERA_LOCKED', 'Unlock zoom in the diagram before revealing a shape')
        progress.stage = 'positioning_camera'
        editor.run(() => {
          if (editor.getCurrentPageId() !== pageId) editor.setCurrentPage(pageId)
          editor.zoomToBounds(bounds, { immediate: true })
        }, { history: 'ignore' })
        return { path, shapeId, pageId, visibleBoundsInView: editor.getViewportPageBounds().contains(bounds) }
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw fault('EDITOR_UNAVAILABLE', 'The requested diagram did not have a focused live Editor')
  } catch (error) {
    if (!progress.stage) throw error
    const failure = failureInfo(error)
    throw fault(failure.code, failure.message, 'unknown', { ...failure.details, revealProgress: progress })
  }
}

async function create(app, path, body) {
  if (body !== undefined) validateBody(body)
  if (typeof path !== 'string' || !path.endsWith('.md') || path.includes('\\') || /[\x00-\x1f]/.test(path)
    || path.split('/').some(part => !part || part === '.' || part === '..') || path.split('/').at(-1) === '.md') {
    throw new Error('Use a vault-relative Markdown path without traversal')
  }
  const plugin = requirePlugin(app)
  requireFunctions(plugin, ['createTldrFile'], 'plugin')
  if (app.vault.getAbstractFileByPath(path)) throw new Error(`File or folder already exists: ${path}`)
  if (sessionsFor(app).has(path)) throw new Error(`Close the existing session before creating: ${path}`)
  const parts = path.split('/')
  const filename = parts.pop()
  const file = await plugin.createTldrFile(filename, { foldername: parts.join('/'), inMarkdown: true })
  try {
    if (sessionsFor(app).has(file.path)) throw new Error('A session already exists for the created path')
    let bodyPersistence
    if (body !== undefined) {
      const initial = await markdownBody(app, {path: file.path}, false, file)
      if (initial.body.trim()) throw fault('BODY_CONFLICT', 'New note already contains prose; inspect it before replacing')
      bodyPersistence = await markdownBody(app, {path: initial.path, body, fileHash: initial.fileHash}, true, file)
    }
    const result = await open(app, file.path, {createdFile: file, full: true})
    return { ...result, created: true, requestedPath: path, persistence: await saved(app, result.path),
      ...(bodyPersistence ? {bodyPersistence} : {}) }
  } catch (error) {
    // Keep the created note: GUI edits or a delayed save may already exist.
    const session = [...sessionsFor(app).values()].find(item => item.file === file)
    const current = app.vault.getAbstractFileByPath(file.path) === file
    let recovery
    if (session) {
      recovery = `Use state at the original session path "${session.path}" to preserve records. Check file identity before verifying persistence.`
    } else if (current && !sessionsFor(app).has(file.path)) {
      recovery = `Use open and saved at "${file.path}" after checking the retained note.`
    } else {
      recovery = 'Locate the created note and verify its identity before opening any file.'
    }
    recovery += ' Inspect request status and do not repeat create blindly.'
    throw fault('CREATE_INCOMPLETE', `Created ${file.path}, but initialization failed: ${errorMessage(error)}. ${recovery}`,
      'unknown', {path: file.path, ...(session ? {sessionPath: session.path} : {}), cause: failureInfo(error), recovery})
  }
}

async function open(app, path, {currentPageId, createdFile, full = false}) {
  if (typeof full !== 'boolean') throw fault('INVALID_INPUT', 'full must be a boolean')
  if (sessionsFor(app).has(path)) return state(app, path, {includeRecords: full})
  const plugin = requirePlugin(app)
  const file = app.vault.getAbstractFileByPath(path)
  if (!file || file.extension !== 'md') throw new Error('Markdown document required')
  const target = {path, file: createdFile ?? file}
  for (const existing of sessionsFor(app).values()) {
    if (existing.file === file) assertFileIdentity(app, existing)
  }
  async function readForOpen() {
    const deadline = Date.now() + INITIALIZATION_TIMEOUT_MS
    for (;;) {
      const text = await readDocument(app, target)
      parseMarkdown(text)
      // Creation and a subsequent body write can each invalidate the metadata
      // used by the plugin to open a view or register its store. Read fresh
      // Markdown on each retry so a later edit survives the wait.
      if (!createdFile || typeof plugin.isTldrawFile !== 'function' || plugin.isTldrawFile(file)) return text
      if (Date.now() >= deadline) throw new Error('Timed out waiting for Obsidian to recognize the new tldraw note')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  await readForOpen()
  assertFileIdentity(app, target)
  const captured = await acquireSeed(app, plugin, file)
  const { seed, bootstrap, ownerDocument, Editor } = captured
  // A GUI opened for initialization may have edited and saved this note while
  // we waited. Register from fresh Markdown if its GUI store was then closed.
  const text = await readForOpen()
  assertFileIdentity(app, target)
  if (ownerDocument?.defaultView?.closed) throw fault('EDITOR_UNAVAILABLE', 'The initialization window was closed; retry open when ready')
  requireFunctions(ownerDocument, ['createElement', 'body.appendChild'], 'editor.container.ownerDocument')
  const session = { path, seed, file, bootstrap, editor: null, registration: null }
  session.container = ownerDocument.createElement('div')
  session.container.className = 'tl-container codex-cli-session-probe'
  session.container.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;pointer-events:none;'
  session.container.ownerDocument.body.appendChild(session.container)
  sessionsFor(app).set(path, session)
  try {
    session.registration = plugin.tlDataDocumentStoreManager.register(
      file, () => text, data => { session.serialized = data }, true
    )
    requireFunctions(session.registration, ['syncToMain', 'unregister'], 'registration')
    session.editor = new Editor({
      store: session.registration.documentStore.store,
      shapeUtils: captured.shapeUtils,
      bindingUtils: captured.bindingUtils,
      assetUtils: captured.assetUtils,
      tools: captured.tools,
      initialState: 'select',
      autoFocus: false,
      options: { text: captured.text },
      getContainer: () => session.container,
      fontAssetUrls: plugin.getFontOverrides(),
    })
    requireEditor(session.editor)
    if (currentPageId) {
      requireFunctions(session.editor, ['getPage', 'setCurrentPage'], 'editor')
      if (!session.editor.getPage(currentPageId)) throw new Error(`Previous page no longer exists: ${currentPageId}`)
      session.editor.setCurrentPage(currentPageId)
    }
    return state(app, path, {includeRecords: full})
  } catch (error) {
    // Initialization can fail because a new plugin lacks a cleanup API too.
    // Still release every resource whose API is available.
    const cleanupErrors = []
    for (const [target, method, args] of [[session.registration, 'syncToMain', [false]],
      [session.editor, 'dispose', []], [session.registration, 'unregister', []], [session.container, 'remove', []]]) {
      try { if (typeof target?.[method] === 'function') target[method](...args) }
      catch (cleanupError) { cleanupErrors.push(errorMessage(cleanupError)) }
    }
    sessionsFor(app).delete(path)
    if (cleanupErrors.length) throw fault(error?.code || 'OPERATION_FAILED', errorMessage(error), 'unknown',
      { ...error?.details, cleanupErrors })
    throw error
  }
}

function close(app, path) {
  const session = sessionFor(app, path)
  assertFileIdentity(app, session)
  return disposeSession(app, session)
}

function disposeSession(app, session) {
  session.registration.syncToMain(false)
  if (session.editor && !session.editor.isDisposed) session.editor.dispose()
  session.registration.unregister()
  session.container.remove()
  sessionsFor(app).delete(session.path)
  return { closed: true }
}

const methods = new Set(['createShapes', 'updateShapes', 'deleteShapes', 'createBindings',
  'deleteBindings', 'groupShapes', 'ungroupShapes', 'alignShapes', 'distributeShapes', 'rotateShapesBy', 'resizeShape', 'reparentShapes', 'createPage', 'updatePage', 'deletePage', 'setCurrentPage', 'undo', 'redo'])

function assertRevision(app, session, expected) {
  flushPendingChanges(app, session)
  if (!expected || revision(session.editor) !== expected) throw fault('REVISION_CONFLICT', 'Revision conflict: read state and re-plan before editing', 'not_applied', { expectedRevision: expected ?? null, actualRevision: revision(session.editor) })
}
function editResult(app, path, before, full) {
  const result = state(app, path, {reconcile: false})
  const previous = new Map(before.map(record => [record.id, record]))
  const changes = { added: 0, updated: 0, removed: 0 }
  for (const record of result.records) {
    const old = previous.get(record.id)
    if (!old) changes.added++
    else if (JSON.stringify(old) !== JSON.stringify(record)) changes.updated++
    previous.delete(record.id)
  }
  changes.removed = previous.size
  if (full) return { ...result, changes }
  return { path: result.path, revision: result.revision, currentPageId: result.currentPageId, changes }
}

function batch(app, path, operations, expected, full = false) {
  return editOperations(app, path, operations, expected, full, false)
}
function editOperations(app, path, operations, expected, full = false, named = true) {
  const session = sessionFor(app, path)
  assertRevision(app, session, expected)
  if (!Array.isArray(operations) || !operations.length || operations.length > 1000) throw new Error('Batch must contain 1-1000 operations')
  for (const op of operations) {
    const text = named && textOperations.has(op?.method)
    if (!op || (!text && !methods.has(op.method)) || !Array.isArray(op.args)) throw new Error('Unsupported operation')
    requireFunctions(session.editor, text ? ['getShape', 'updateShapes'] : [op.method], 'editor')
  }
  const editor = session.editor
  requireEditing(editor)
  const before = JSON.parse(JSON.stringify(records(editor)))
  const history = operations.some(op => ['undo','redo'].includes(op.method))
  if (history && operations.length !== 1) throw new Error('Undo/redo must be a separate batch')
  const apply = () => { for (const op of operations) {
    if (named && textOperations.has(op.method)) {
      if (op.method === 'formatText') formatText(editor, op.args[0])
      else if (op.method === 'setTextList') setTextList(editor, op.args[0])
      else separateArrowLabel(editor, op.args[0])
    } else editor[op.method](...op.args)
  } }
  if (history) editor.run(apply)
  else runWithRollback(editor, 'Obsidian tldraw bridge', apply)
  return editResult(app, path, before, full)
}
function script(app, path, code, expected, full = false, handler) {
  const session = sessionFor(app, path)
  assertRevision(app, session, expected)
  if (typeof code !== 'string' || !code.trim()) throw new Error('Script is empty')
  const editor = session.editor
  requireEditing(editor)
  // Trusted synchronous code, not a sandbox. A returned Promise is detected only
  // after execution: this check cannot cancel already scheduled work.
  const before = JSON.parse(JSON.stringify(records(editor)))
  const fn = handler || new Function('editor', 'app', 'plugin', 'require', code)
  let returned
  try { runWithRollback(editor, 'Obsidian tldraw bridge script', () => {
    const result = fn(editor, app, app.plugins.getPlugin('tldraw'), require)
    if (require('node:util').types.isPromise(result)) {
      Promise.prototype.then.call(result, undefined, () => {})
      throw new Error('Scripts must be synchronous; scheduled work cannot be cancelled')
    }
    returned = scriptResult(result)
  })
  } catch (error) {
    let code = 'SCRIPT_FAILED'
    // Scripts may throw any value. Read metadata once, and do not let a
    // throwing getter/Proxy hide the original failure or its unknown outcome.
    try {
      const reportedCode = error?.code
      if (['SCRIPT_RESULT_INVALID', 'SCRIPT_RESULT_TOO_LARGE', 'ROLLBACK_FAILED'].includes(reportedCode)) code = reportedCode
    } catch (_) {}
    throw fault(code, errorMessage(error), 'unknown', { storeRevision: revision(editor),
      recovery: 'Inspect state; script side effects outside the Store cannot be restored.' })
  }
  return { ...editResult(app, path, before, full), scriptResult: returned }
}

function parseMarkdown(text) {
  const start = text.indexOf('```json !!!_START_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!')
  if (start < 0) throw new Error('Not a tldraw Markdown document')
  const bodyStart = text.indexOf('\n', start) + 1
  const endMarker = text.indexOf('!!!_END_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!', bodyStart)
  if (endMarker < bodyStart) throw new Error('Missing tldraw end marker')
  const data = JSON.parse(text.slice(bodyStart, endMarker).trim())
  if (!Array.isArray(data.raw?.records)) throw new Error('Unsupported tldraw document format')
  return data
}

const DRAWING_MARKER = '```json !!!_START_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!'
function bodyParts(text) {
  parseMarkdown(text)
  const end = text.indexOf(DRAWING_MARKER)
  let start = text.startsWith('\ufeff') ? 1 : 0
  const afterBom = text.slice(start)
  if (/^---\r?\n/.test(afterBom)) {
    const match = /^---\r?\n[\s\S]*?^---(?:\r?\n|$)/m.exec(afterBom)
    if (!match || start + match[0].length > end) throw fault('INVALID_INPUT', 'Invalid frontmatter before drawing')
    start += match[0].length
  }
  return {prefix: text.slice(0,start), body: text.slice(start,end), suffix: text.slice(end)}
}
function bodyHash(text) { return crypto.createHash('sha256').update(text, 'utf8').digest('hex') }
function markdownFile(app, path) {
  if (typeof path !== 'string' || !path.endsWith('.md') || path.includes('\\') ||
      path.split('/').some(part => !part || part === '.' || part === '..')) throw fault('INVALID_INPUT', 'Use a vault-relative Markdown path')
  const file = app.vault.getAbstractFileByPath(path)
  if (!file || file.extension !== 'md') throw fault('INVALID_INPUT', 'Markdown document required')
  return file
}
function assertBodyQuiescent(app, path) {
  const plugin = requirePlugin(app)
  const groups = plugin.tlDataDocumentStoreManager?.storesManager?.storeGroupMap
  if (!groups || typeof groups.has !== 'function' || typeof app.workspace.getLeavesOfType !== 'function')
    throw fault('BODY_CHECK_UNAVAILABLE', 'Cannot verify open editors; body update refused')
  const count = type => app.workspace.getLeavesOfType(type).filter(leaf => leaf.view?.file?.path === path).length
  const sessions = sessionsFor(app)
  const bridgeSession = sessions.has(path) || [...sessions.values()].some(session => session.file.path === path)
  const blockers = {bridgeSession, tldrawStore: groups.has(path),
    tldrawViews: count('tldraw-view'), markdownViews: count('markdown')}
  if (blockers.bridgeSession || blockers.tldrawStore || blockers.tldrawViews || blockers.markdownViews)
    throw fault('BODY_EDITOR_OPEN', 'Close all editors and bridge sessions for this note before updating its body', 'not_applied', {path, blockers})
}
function validateBody(body) {
  if (typeof body !== 'string' || (body && !body.endsWith('\n')) || body.includes('!!!_START_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!') ||
      body.includes('!!!_END_OF_TLDRAW_DATA__DO_NOT_CHANGE_THIS_PHRASE_!!!'))
    throw fault('INVALID_INPUT', 'Body must be text, end in a newline when nonempty, and contain no drawing markers')
}
async function markdownBody(app, args, update = false, file = markdownFile(app, args.path)) {
  const target = { path: args.path, file }
  if (!update) {
    const text = await readDocument(app, target)
    return {path: args.path, body: bodyParts(text).body, fileHash: bodyHash(text)}
  }
  validateBody(args.body)
  if (typeof args.fileHash !== 'string' || !/^[a-f0-9]{64}$/.test(args.fileHash))
    throw fault('INVALID_INPUT', 'A SHA-256 fileHash is required')
  if (typeof app.vault.process !== 'function') throw fault('BODY_CHECK_UNAVAILABLE', 'Atomic vault.process is unavailable')
  assertFileIdentity(app, target)
  assertBodyQuiescent(app, args.path)
  let expected
  try {
    await app.vault.process(file, text => {
      assertFileIdentity(app, target)
      assertBodyQuiescent(app, args.path)
      if (bodyHash(text) !== args.fileHash) throw fault('BODY_CONFLICT', 'The file changed; read its body again before editing')
      const parts = bodyParts(text)
      expected = parts.prefix + args.body + parts.suffix
      return expected
    })
  } catch (error) {
    if (expected !== undefined) throw fault('BODY_SAVE_UNCONFIRMED', 'Body update outcome is uncertain; inspect the file before retrying', 'unknown')
    throw error
  }
  let actual
  try { actual = await readDocument(app, target) }
  catch (error) { throw fault('BODY_SAVE_UNCONFIRMED', 'Cannot verify body update; inspect the file before retrying', 'unknown',
    { cause: failureInfo(error) }) }
  if (actual !== expected) throw fault('BODY_SAVE_UNCONFIRMED', 'Body update was superseded; inspect the file before retrying', 'unknown')
  return {path: args.path, fileHash: bodyHash(actual), saved: true}
}

async function prepareImage(document, args) {
  if (typeof args.name !== 'string' || !args.name || typeof args.src !== 'string') throw fault('INVALID_INPUT', 'Image name and data URL are required')
  for (const key of ['maxDimension', 'maxBytes']) {
    if (args[key] !== undefined && (!Number.isSafeInteger(args[key]) || args[key] <= 0)) throw fault('INVALID_INPUT', `Invalid image ${key}`)
  }
  if (!['original', 'webp'].includes(args.format ?? 'original')) throw fault('INVALID_INPUT', 'Image format must be original or webp')
  if (args.quality !== undefined && (typeof args.quality !== 'number' || !Number.isFinite(args.quality)
    || args.quality < 0 || args.quality > 1 || args.format !== 'webp')) throw fault('INVALID_INPUT', 'Quality requires format=webp and a value from 0 to 1')
  const match = /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(args.src)
  if (!match) throw fault('INVALID_INPUT', 'Supported image formats are PNG, WebP and JPEG')
  const bytes = Buffer.from(match[2], 'base64')
  let mime = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
    : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'image/webp'
    : bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png' : null
  if (mime !== match[1]) throw fault('INVALID_INPUT', 'Image bytes do not match the declared PNG, WebP or JPEG format')
  let isAnimated = mime === 'image/webp' && bytes.subarray(12, 16).toString() === 'VP8X' && !!(bytes[20] & 2)
  if (mime === 'image/png') {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      if (bytes.subarray(offset + 4, offset + 8).toString() === 'acTL') { isAnimated = true; break }
      offset += 12 + bytes.readUInt32BE(offset)
    }
  }
  const image = document.createElement('img')
  image.src = args.src
  try { await image.decode() }
  catch (_) { throw fault('INVALID_INPUT', 'The PNG, WebP or JPEG image could not be decoded') }
  let width = image.naturalWidth, height = image.naturalHeight, src = args.src
  if (!(width > 0 && height > 0)) throw fault('INVALID_INPUT', 'Image dimensions are invalid')
  const source = { mimeType: mime, width, height, bytes: bytes.length }
  const scale = Math.min(1, (args.maxDimension ?? Math.max(width, height)) / Math.max(width, height))
  const transformed = scale < 1 || args.format === 'webp'
  if (transformed) {
    if (isAnimated) throw fault('INVALID_INPUT', 'Animated images cannot be resized or converted; insert the original instead')
    const canvas = document.createElement('canvas')
    canvas.width = width = Math.max(1, Math.round(width * scale))
    canvas.height = height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw fault('IMAGE_PROCESSING_FAILED', 'Canvas image processing is unavailable')
    context.drawImage(image, 0, 0, width, height)
    const outputMime = args.format === 'webp' ? 'image/webp' : mime
    src = canvas.toDataURL(outputMime, args.format === 'webp' || outputMime === 'image/webp' ? args.quality ?? 0.85 : undefined)
    if (!src.startsWith(`data:${outputMime};base64,`)) throw fault('IMAGE_PROCESSING_FAILED', `The browser cannot encode ${outputMime}`)
    mime = outputMime
    isAnimated = false
  }
  const outputBytes = transformed ? Buffer.from(src.split(',')[1], 'base64').length : bytes.length
  const report = { source, output: { mimeType: mime, width, height, bytes: outputBytes, dataUrlBytes: Buffer.byteLength(src) }, transformed }
  if (args.maxBytes !== undefined && outputBytes > args.maxBytes) {
    throw fault('IMAGE_TOO_LARGE', `Image exceeds maxBytes (${outputBytes} > ${args.maxBytes})`, 'not_applied', report)
  }
  return { src, mime, width, height, isAnimated, report }
}

async function insertImage(app, args) {
  const session = sessionFor(app, args.path), editor = session.editor
  assertRevision(app, session, args.revision)
  requireEditing(editor)
  requireFunctions(editor, ['createAssets', 'createShapes', 'getContainer', 'getShape', 'getCurrentPageShapeIds'], 'editor')
  const pageId = editor.getCurrentPageId()
  if (args.pageId !== undefined && args.pageId !== pageId) throw fault('PAGE_CONFLICT', 'Current page changed; observe again')
  for (const key of ['x', 'y', 'width', 'height']) {
    if (args[key] !== undefined && (!Number.isFinite(args[key]) || (['width', 'height'].includes(key) && args[key] <= 0))) {
      throw fault('INVALID_INPUT', `Invalid image ${key}`)
    }
  }
  const image = await prepareImage(editor.getContainer().ownerDocument, args)
  const width = args.width ?? (args.height === undefined ? image.width : args.height * image.width / image.height)
  const height = args.height ?? (args.width === undefined ? image.height : args.width * image.height / image.width)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw fault('INVALID_INPUT', 'Image display dimensions are invalid')
  // Decoding yields to GUI edits and page switches. Check again before writing.
  assertRevision(app, session, args.revision)
  if (editor.getCurrentPageId() !== pageId) throw fault('PAGE_CONFLICT', 'Current page changed while decoding the image; observe again')
  if (args.parentId !== undefined && ![...editor.getCurrentPageShapeIds()].includes(args.parentId)) {
    throw fault('INVALID_INPUT', 'Image parent must exist on the current page')
  }
  const shapeId = args.shapeId ?? `shape:${crypto.randomUUID()}`
  if (typeof shapeId !== 'string' || !shapeId.startsWith('shape:')) throw fault('INVALID_INPUT', 'Expected a shape: ID')
  if (editor.getShape(shapeId)) throw fault('INVALID_INPUT', 'Image shape ID already exists')
  const assetId = `asset:${crypto.randomUUID()}`
  const assetName = args.format === 'webp' ? args.name.replace(/\.(?:png|jpe?g|webp)$/i, '') + '.webp' : args.name
  const before = JSON.parse(JSON.stringify(records(editor)))
  runWithRollback(editor, 'Insert image', () => {
    editor.createAssets([{ id: assetId, type: 'image', typeName: 'asset', meta: {},
      props: { name: assetName, src: image.src, w: image.width, h: image.height, mimeType: image.mime, isAnimated: image.isAnimated } }])
    editor.createShapes([{ id: shapeId, type: 'image', x: args.x ?? 0, y: args.y ?? 0, parentId: args.parentId ?? pageId,
      props: { assetId, w: width, h: height } }])
  })
  return { ...editResult(app, args.path, before, args.full), shapeId, assetId, width, height, mimeType: image.mime, image: image.report }
}

function flushPendingChanges(app, session) {
  assertFileIdentity(app, session)
  // Store.listen flushes pending notifications before attaching the listener.
  // Drain both hops without waiting for animation frames in background windows.
  const flush = store => {
    const stop = store.listen(() => {}, { scope: 'document' })
    stop()
  }
  const group = app.plugins.getPlugin('tldraw')?.tlDataDocumentStoreManager
    ?.storesManager.storeGroupMap.get(session.file.path)
  // A GUI source can have user changes queued until the next animation frame.
  // Publish those before inspecting the dedicated Editor or sending its changes.
  // Read-only/unsynchronized instances must not publish their private state.
  for (const instance of group?.instances ?? []) {
    if (instance.store !== session.editor.store && instance.isSynchronizingToMain()) flush(instance.store)
  }
  flush(session.editor.store)
  if (group?.main.store && group.main.store !== session.editor.store) flush(group.main.store)
}

async function saved(app, path, expectedRevision) {
  const session = sessionFor(app, path)
  if (!session) throw new Error('No session')
  const assertSavedRevision = () => {
    if (expectedRevision && revision(session.editor) !== expectedRevision) {
      throw fault('SAVE_CONFLICT', 'Document changed while saving; inspect the current state before continuing', 'applied',
        { path: session.path, revision: expectedRevision, actualRevision: revision(session.editor),
          recovery: 'Observe current state and check saved; do not reapply this edit.' })
    }
  }
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    flushPendingChanges(app, session)
    assertSavedRevision()
    const text = await readDocument(app, session)
    flushPendingChanges(app, session)
    assertSavedRevision()
    const document = parseMarkdown(text)
    const actual = JSON.stringify(documentRecords(session.editor, document.raw.records))
    const expected = JSON.stringify(records(session.editor))
    if (actual === expected) return { saved: true, path: session.path, revision: revision(session.editor), bytes: Buffer.byteLength(text) }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for Markdown persistence')
}

function validatePreview(args) {
  const format = args.format === undefined ? 'webp' : args.format
  if (!['png', 'webp'].includes(format)) throw fault('INVALID_INPUT', 'Preview format must be png or webp')
  if (args.quality !== undefined && (typeof args.quality !== 'number' || !Number.isFinite(args.quality)
    || args.quality < 0 || args.quality > 1 || format !== 'webp')) {
    throw fault('INVALID_INPUT', 'Preview quality must be between 0 and 1 and is only supported for WebP')
  }
  if ([args.ids, args.part, args.bounds].filter(value => value !== undefined).length > 1) throw fault('INVALID_INPUT', 'Choose ids, part, or bounds, not more than one')
  if (args.ids !== undefined && (!Array.isArray(args.ids) || !args.ids.length || args.ids.some(id => typeof id !== 'string'))) {
    throw fault('INVALID_INPUT', 'Preview ids must be a nonempty list of shape IDs')
  }
  if (args.part !== undefined && (typeof args.part !== 'string' || !args.part.trim())) throw fault('INVALID_INPUT', 'Part must be a nonempty string')
  const scale = args.scale ?? 1
  if (!Number.isFinite(scale) || scale <= 0 || scale > 4) throw fault('INVALID_INPUT', 'Preview scale must be greater than 0 and at most 4')
  if (args.bounds !== undefined) {
    const b = args.bounds
    if (!b || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(b[key])) || b.w <= 0 || b.h <= 0) {
      throw fault('INVALID_INPUT', 'Preview bounds must be finite with positive width and height')
    }
  }
  return { format, scale }
}

function validateEditPreview(app, args) {
  const preview = args.preview
  const allowed = ['output', 'ids', 'bounds', 'scale', 'format', 'quality']
  if (!preview || typeof preview !== 'object' || Array.isArray(preview) || Object.keys(preview).some(key => !allowed.includes(key))) {
    throw fault('INVALID_INPUT', 'Invalid edit preview options')
  }
  validatePreviewOutput(preview)
  requireFunctions(sessionFor(app, args.path).editor, ['toImage'], 'editor')
}

function validatePreviewOutput(args) {
  const { format } = validatePreview(args)
  if (args.pageId !== undefined && (typeof args.pageId !== 'string' || !args.pageId.startsWith('page:'))) {
    throw fault('INVALID_INPUT', 'pageId must be a page: ID')
  }
  const fs = require('node:fs'), path = require('node:path')
  if (typeof args.output !== 'string' || !path.isAbsolute(args.output)) throw fault('INVALID_INPUT', 'Preview requires an absolute output path')
  if (path.extname(args.output).toLowerCase() !== '.' + format || path.basename(args.output).includes(':')) {
    throw fault('INVALID_INPUT', 'Preview output must end in .' + format + ' for the selected format')
  }
  try {
    const directory = fs.statSync(path.dirname(args.output), {bigint:true})
    if (!directory.isDirectory()) throw new Error('Output directory required')
    previewTarget(args.output)
    // Match the Python check even for absent files and aliased parent directories.
    const name = path.basename(args.output).normalize('NFC').toLowerCase().toUpperCase()
    return `${directory.dev}:${directory.ino}:${name}`
  } catch (error) { throw fault('INVALID_INPUT', `Invalid preview output: ${errorMessage(error)}`) }
}

function previewTarget(output) {
  const fs = require('node:fs')
  const target = fs.lstatSync(output, { throwIfNoEntry: false })
  if (target && (!target.isFile() || target.nlink > 1)) {
    throw new Error('Preview output must be a regular file without symbolic or hard links')
  }
  // A writable directory alone permits rename over a read-only file on POSIX.
  if (target) {
    if (!(target.mode & 0o222)) throw new Error('Existing preview output must be writable')
    fs.accessSync(output, fs.constants.W_OK)
  }
  return target
}

// Never truncate the destination. A failed write or rename leaves its old bytes intact.
function writePreview(output, bytes) {
  const fs = require('node:fs'), path = require('node:path')
  const temporary = path.join(path.dirname(output), '.bridge-' + crypto.randomUUID() + '.tmp')
  const target = previewTarget(output)
  const fd = fs.openSync(temporary, 'wx', target ? target.mode & 0o777 : 0o666)
  try {
    try { fs.writeFileSync(fd, bytes) } finally { fs.closeSync(fd) }
    previewTarget(output)
    fs.renameSync(temporary, output)
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch { /* Preserve the original failure. */ }
    throw error
  }
}

// Page selection is Editor session state, outside the document revision. Always
// restore it, including SDK/encoder failures and concurrent document changes.
async function renderPreview(app, session, args, capturedRevision) {
  const editor = session.editor, originalPageId = editor.getCurrentPageId()
  const pageId = args.pageId ?? originalPageId
  const { format, scale } = validatePreview(args)
  if (!records(editor).some(record => record.typeName === 'page' && record.id === pageId)) {
    throw fault('INVALID_INPUT', 'Preview page does not exist')
  }
  try {
    if (pageId !== originalPageId) {
      requireFunctions(editor, ['setCurrentPage'], 'editor')
      editor.setCurrentPage(pageId)
    }
    const pageIds = [...editor.getCurrentPageShapeIds()]
    const ids = args.part !== undefined
      ? pageIds.filter(id => editor.getShape(id)?.meta?.bridgeFreehand?.part === args.part)
      : args.ids ?? pageIds
    if (!Array.isArray(ids) || !ids.length || ids.some(id => !pageIds.includes(id))) throw new Error('Preview selection must contain existing current-page shapes')
    let bounds
    if (args.bounds !== undefined) {
      const b = args.bounds
      // Keep the SDK Box prototype required by toImage; never mutate cached geometry.
      const sample = ids.map(id => editor.getShapePageBounds(id)).find(Boolean)
      if (!sample) throw new Error('No shape bounds available for preview')
      bounds = Object.assign(sample.clone(), { x: b.x, y: b.y, w: b.w, h: b.h })
    }
    const { blob, width, height } = await editor.toImage(ids, {
      format, scale, background: true,
      ...(format === 'webp' ? { quality: args.quality ?? 0.9 } : {}),
      ...(bounds ? { bounds, padding: 0 } : {}),
    })
    const bytes = Buffer.from(await blob.arrayBuffer())
    if (format === 'webp' && (blob.type !== 'image/webp' || bytes.toString('ascii', 0, 4) !== 'RIFF'
      || bytes.toString('ascii', 8, 12) !== 'WEBP')) {
      throw new Error('WebP export failed: the image encoder did not return WebP data')
    }
    flushPendingChanges(app, session)
    if (revision(editor) !== capturedRevision) throw fault('REVISION_CONFLICT', 'Revision conflict during preview: read state and export again')
    return { bytes, receipt: { path: args.output, pageId, width, height, format, revision: capturedRevision,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex') } }
  } finally {
    // A concurrent deletion of the old page cannot be undone by an export.
    if (editor.getCurrentPageId() !== originalPageId && records(editor).some(record => record.typeName === 'page' && record.id === originalPageId)) {
      editor.setCurrentPage(originalPageId)
    }
  }
}

async function execute(app, action, args) {
  if (action !== 'apply' && args.preview !== undefined) {
    throw fault('INVALID_INPUT', 'Edit preview is only supported by apply')
  }
  if (action === 'doctor') {
    const plugin = app.plugins.getPlugin('tldraw')
    return {vault: app.vault.getName(), ...pluginSupport(plugin),
      documents: [...sessionsFor(app).keys()]}
  }
  if (action === 'capabilities') return capabilities(app)
  if (action === 'markdown-body') return markdownBody(app, args)
  if (action === 'markdown-body-update') return markdownBody(app, args, true)
  if (action === 'style-spec') return styleSpec(app, args)
  if (action === 'image-info') return (await prepareImage(app.workspace.containerEl.ownerDocument, args)).report
  if (action === 'observe') return observe(app, args)
  if (action === 'create') return create(app, args.path, args.body)
  if (action === 'reveal') return reveal(app, args)
  if (action === 'open') return open(app, args.path, {currentPageId: args.currentPageId, full: args.full})
  if (action === 'state') {
    const result = state(app, args.path, {allowRecovery: true})
    if (args.recordType !== undefined) {
      if (typeof args.recordType !== 'string' || !sessionFor(app,args.path).editor.store.scopedTypes.document.has(args.recordType)) {
        throw fault('INVALID_INPUT', 'recordType must be a registered document record typeName')
      }
      result.records = result.records.filter(record => record.typeName === args.recordType)
      result.recordType = args.recordType
    }
    return result
  }
  if (action === 'language-status') {
    const snapshot = state(app, args.path)
    return {path:args.path,revision:snapshot.revision,...reviewLanguages(snapshot.records,args.diagramId)}
  }
  if (action === 'apply') {
    if (args.preview !== undefined) validateEditPreview(app, args)
    if (args.pageId !== undefined && args.pageId !== sessionFor(app,args.path).editor.getCurrentPageId()) {
      throw fault('PAGE_CONFLICT', 'Current page changed; observe again before editing')
    }
    args = { ...args, operations: namedOperations(args.operations) }
  }
  if (action === 'apply' || action === 'batch' || action === 'script' || action === 'insert-image' || action === 'language-checkpoint') {
    let result
    try {
      result = action === 'language-checkpoint' ? script(app,args.path,'checkpoint',args.revision,args.full,editor => checkpointLanguages(editor,args.checkpoint))
        : action === 'insert-image' ? await insertImage(app, args)
        : action === 'apply' ? editOperations(app,args.path,args.operations,args.revision,args.full)
        : action === 'batch' ? batch(app,args.path,args.operations,args.revision,args.full) : script(app,args.path,args.code,args.revision,args.full)
    } catch (error) {
      if (error?.code) throw error
      const unchanged = revision(sessionFor(app,args.path).editor) === args.revision
      throw fault('OPERATION_FAILED', errorMessage(error), unchanged ? 'not_applied' : 'unknown')
    }
    try {
      result = {...result, persistence: await saved(app,args.path,result.revision)}
    } catch (error) {
      const scriptDetails = result.scriptResult === undefined ? {} : { scriptResult: result.scriptResult }
      if (error?.code === 'DOCUMENT_PATH_CONFLICT') {
        throw fault(error.code, 'Edit applied but persistence is unconfirmed. ' + error.message, 'applied', {
          ...error.details, revision: result.revision, changes: result.changes, ...scriptDetails,
          recovery: 'Do not reapply. Inspect state at the original path and verify the note before continuing.'
        })
      }
      if (error?.code === 'SAVE_CONFLICT') {
        error.details = { ...error.details, changes: result.changes, ...scriptDetails }
        throw error
      }
      throw fault('SAVE_UNCONFIRMED', errorMessage(error), 'applied', { path: args.path, revision: result.revision,
        currentPageId: result.currentPageId, changes: result.changes, ...scriptDetails,
        recovery: 'Inspect state and saved; do not reapply the edit.' })
    }
    if (args.preview !== undefined) {
      try {
        if (sessionFor(app, args.path).editor.getCurrentPageId() !== result.currentPageId) {
          throw fault('PAGE_CONFLICT', 'Current page changed before edit preview')
        }
        const preview = await execute(app, 'preview', {...args.preview, path: args.path, revision: result.revision})
        return {...result, preview}
      } catch (error) {
        throw fault('EDIT_PREVIEW_FAILED', 'Edit was saved, but its preview failed: ' + errorMessage(error), 'applied', {
          result, cause: failureInfo(error),
          recovery: 'Do not reapply the edit. Inspect current state and export a preview separately; confirm its revision is saved.' })
      }
    }
    return result
  }
  if (action === 'saved') return saved(app, args.path)
  if (action === 'close') {
    await saved(app, args.path)
    return close(app, args.path)
  }
  if (action === 'preview' || action === 'preview-many') {
    const multiple = action === 'preview-many'
    const outputs = multiple ? args.outputs : [args]
    if (!Array.isArray(outputs) || !outputs.length || outputs.length > 32) throw fault('INVALID_INPUT', 'outputs must contain 1-32 preview specifications')
    const allowed = ['output','pageId','ids','part','bounds','scale','format','quality']
    const destinations = new Set()
    for (const output of outputs) {
      if (!output || typeof output !== 'object' || Array.isArray(output) ||
        (multiple && Object.keys(output).some(key => !allowed.includes(key)))) throw fault('INVALID_INPUT', 'Invalid preview specification')
      const key = validatePreviewOutput(output)
      if (destinations.has(key)) throw fault('INVALID_INPUT', 'Preview output names must be distinct ignoring case in each directory')
      destinations.add(key)
    }
    const session = sessionFor(app, args.path)
    flushPendingChanges(app, session)
    if (args.revision) assertRevision(app, session,args.revision)
    requireFunctions(session.editor, ['toImage'], 'editor')
    const capturedRevision = revision(session.editor), rendered = []
    for (const output of outputs) rendered.push(await renderPreview(app, session, output, capturedRevision))
    // Render everything before touching outputs. A batch also confirms that all
    // artifacts describe the same persisted document, rather than just memory.
    let persistence
    if (multiple) {
      try { persistence = await saved(app,args.path,capturedRevision) } catch (error) {
        if (error?.code === 'SAVE_CONFLICT') {
          throw fault('REVISION_CONFLICT', 'Document changed during preview save verification; read state and export again', 'not_applied',
            { revision: capturedRevision, actualRevision: revision(session.editor) })
        }
        throw error
      }
    }
    flushPendingChanges(app, session)
    if (revision(session.editor) !== capturedRevision) throw fault('REVISION_CONFLICT', 'Revision conflict during preview: read state and export again')
    const completed = []
    for (const {bytes, receipt} of rendered) {
      try { writePreview(receipt.path, bytes) } catch (error) {
        throw fault('PREVIEW_WRITE_FAILED', errorMessage(error), 'unknown', {
          previews: completed, failedPath: receipt.path,
          recovery: 'Earlier images may have been replaced. Inspect completed previews before exporting again.' })
      }
      completed.push(receipt)
    }
    return multiple ? { revision: capturedRevision, persistence, previews: completed } : completed[0]
  }
  throw new Error('Unknown action')
}

module.exports = { reviewLanguages, languageHashes, parseMarkdown,
  // Return synchronously: older Obsidian CLI does not await eval's Promise output.
  dispatch(app, action, args = {}, requestedId) {
    let queue = jobs.get(app)
    if (!queue) jobs.set(app, queue = new Map())
    const id = requestedId || `job-${++sequence}`
    const request = JSON.stringify([action,args])
    if (queue.has(id)) {
      if (queue.get(id).request !== request) throw fault('REQUEST_ID_REUSED', 'Job id already used for another request')
      return JSON.stringify(queue.get(id))
    }
    if ([...queue.values()].some(job => job.status === 'running')) throw fault('RUNTIME_BUSY', 'CLI job still running')
    if (queue.size >= MAX_JOBS) throw fault('RECEIPT_CAPACITY', 'Receipt capacity reached: use the CLI forget command to release completed request ids', 'not_applied', {
      capacity: MAX_JOBS, retained: queue.size,
      statusCounts: Object.fromEntries(['complete', 'failed', 'running'].map(status => [status, [...queue.values()].filter(job => job.status === status).length])),
      releasable: [...queue.values()].filter(job => job.status !== 'running').map(job => ({id: job.id, status: job.status})),
      recovery: 'Inspect completed or failed requests before forgetting. Forgotten IDs lose replay protection; never retry them.' })
    const job = { id, request, status: 'running' }
    queue.set(id, job)
    Promise.resolve().then(() => execute(app, action, args)).then(
      result => { job.result = result; job.status = 'complete' },
      error => { job.status = 'failed'; job.error = errorMessage(error); job.failure = failureInfo(error, action === 'create' ? 'unknown' : 'not_applied') }
    )
    return JSON.stringify(job)
  },
  poll(app, id) {
    const job = jobs.get(app)?.get(id)
    if (!job) throw fault('REQUEST_NOT_FOUND', 'Unknown CLI job', 'unknown')
    return JSON.stringify(job)
  },
  forget(app, id) {
    const job = jobs.get(app)?.get(id)
    if (job?.status === 'running') throw fault('RUNTIME_BUSY', 'CLI job still running')
    return JSON.stringify({ forgotten: jobs.get(app)?.delete(id) ?? false })
  },
}
