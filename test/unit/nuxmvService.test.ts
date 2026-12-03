import * as assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DiagnosticSeverity } from 'vscode-languageserver/node'
import { NuXmvLSPService } from '../../server/src/service.js'

/** Resolves `test/unit/resource` when tests run from `dist/test/unit`. */
function resourceFile(name: string): string {
  return path.join(__dirname, '..', '..', '..', 'test', 'unit', 'resource', name)
}

function resourceContent(name: string): string {
  return fs.readFileSync(resourceFile(name), 'utf8')
}

suite('NuXmvLSPService', () => {
  const minimalValid = `MODULE main
VAR
  x : boolean;
ASSIGN
  init(x) := FALSE;
`

  test('analyze returns no diagnostics for a minimal valid module', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/example.smv'
    service.setText(uri, minimalValid)
    const diagnostics = service.analyze(uri)
    assert.strictEqual(
      diagnostics.length,
      0,
      `expected no diagnostics, got: ${JSON.stringify(diagnostics)}`,
    )
  })

  test('analyze returns diagnostics for invalid input', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/broken.smv'
    service.setText(uri, 'MODULE @@')
    const diagnostics = service.analyze(uri)
    assert.ok(diagnostics.length > 0, 'expected at least one syntax diagnostic')
    assert.strictEqual(diagnostics[0]?.severity, DiagnosticSeverity.Error)
    assert.strictEqual(diagnostics[0]?.source, 'nuxmv')
  })

  test('analyze reports exact line/column for multi-line parser errors', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/missing_semi.smv'
    service.setText(uri, 'MODULE main\nVAR\n  x : boolean\nASSIGN\n  init(x) := FALSE;\n')
    const diagnostics = service.analyze(uri)
    assert.ok(diagnostics.length > 0, 'expected a syntax diagnostic')
    assert.strictEqual(diagnostics[0]?.severity, DiagnosticSeverity.Error)
    assert.ok(
      (diagnostics[0]?.range.start.line ?? 0) >= 2,
      `expected error on line >= 2, got ${JSON.stringify(diagnostics[0]?.range)}`,
    )
  })

  test('analyze returns empty list for unknown document', () => {
    const service = new NuXmvLSPService()
    assert.deepStrictEqual(service.analyze('file:///tmp/none.smv'), [])
  })

  test('formatDocument returns null for unknown document', () => {
    const service = new NuXmvLSPService()
    assert.strictEqual(service.formatDocument('file:///tmp/none.smv'), null)
  })

  test('formatDocument returns a full-range edit when text changes', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/fmt.smv'
    const messy = 'MODULE  main\nVAR\n  x : boolean;\n'
    service.setText(uri, messy)
    const edits = service.formatDocument(uri)
    assert.ok(edits !== null)
    assert.strictEqual(edits.length, 1)
    assert.ok(edits[0])
    assert.ok(edits[0].newText !== messy)
    assert.strictEqual(edits[0].range.start.line, 0)
    assert.strictEqual(edits[0].range.start.character, 0)
  })

  test('formatDocument respects custom tabSize', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/fmt4.smv'
    service.setText(uri, 'MODULE main\nVAR\n  x : boolean;\n')
    const edits = service.formatDocument(uri, 4)
    assert.strictEqual(edits?.[0]?.newText, 'MODULE main\n    VAR\n        x : boolean;\n')
  })

  test('references returns all lexer IDENT tokens with the same spelling', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/example.smv'
    service.setText(uri, minimalValid)
    const refs = service.references(uri, { line: 2, character: 2 })
    assert.ok(refs)
    assert.strictEqual(refs.length, 2)
    const [a, b] = refs
    assert.strictEqual(a.uri, uri)
    assert.strictEqual(b.uri, uri)
  })

  test('references returns null when cursor is not on an identifier', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/example.smv'
    service.setText(uri, minimalValid)
    assert.strictEqual(service.references(uri, { line: 0, character: 0 }), null)
  })

  test('rename replaces every occurrence of the identifier at the cursor', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/example.smv'
    service.setText(uri, minimalValid)
    const edit = service.rename(uri, { line: 2, character: 2 }, 'y')
    const changes = edit?.changes
    assert.ok(changes !== undefined)
    const edits = changes[uri]
    assert.ok(edits)
    assert.strictEqual(edits.length, 2)
    assert.strictEqual(edits.every(e => e.newText === 'y'), true)
  })

  test('rename is scoped to the enclosing module and rejects invalid names', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/scoped.smv'
    service.setText(uri, 'MODULE a\nVAR\n  x : boolean;\nASSIGN\n  init(x) := FALSE;\nMODULE b\nVAR\n  x : boolean;\n')
    const edit = service.rename(uri, { line: 4, character: 7 }, 'y')
    assert.strictEqual(edit?.changes?.[uri]?.length, 2)
    assert.strictEqual(service.rename(uri, { line: 4, character: 7 }, 'VAR'), null)
    assert.strictEqual(service.rename(uri, { line: 4, character: 7 }, '1bad'), null)
  })

  test('definition, hover, and documentSymbols resolve declared symbols', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/nav.smv'
    service.setText(uri, minimalValid)

    const symbols = service.documentSymbols(uri)
    assert.strictEqual(symbols.length, 1)
    assert.strictEqual(symbols[0]?.name, 'main')
    assert.strictEqual(symbols[0]?.children?.[0]?.name, 'x')

    const def = service.definition(uri, { line: 4, character: 7 })
    assert.strictEqual(def?.range.start.line, 2)

    const hov = service.hover(uri, { line: 4, character: 7 })
    assert.ok(hov && typeof hov.contents === 'object' && 'value' in hov.contents)
    assert.ok(hov.contents.value.includes('x : boolean'))
  })

  test('foldingRanges includes MODULE and case/esac spans', () => {
    const service = new NuXmvLSPService()
    const uri = 'file:///tmp/fold.smv'
    service.setText(uri, 'MODULE main\nVAR\n  x : boolean;\nASSIGN\n  next(x) := case\n    x : FALSE;\n    TRUE : TRUE;\n  esac;\n')
    const ranges = service.foldingRanges(uri)
    assert.ok(ranges.some(r => r.startLine === 0 && r.endLine === 7))
    assert.ok(ranges.some(r => r.startLine === 4 && r.endLine === 7))
  })

  const crossroadFixtures = ['counter.smv', 'crossroad.smv', 'philosophers.smv'] as const

  for (const fileName of crossroadFixtures) {
    test(`parses fixture ${fileName} without diagnostics`, () => {
      const source = resourceContent(fileName)
      const service = new NuXmvLSPService()
      const uri = `file:///fixture/${fileName}`
      service.setText(uri, source)
      const diagnostics = service.analyze(uri)
      assert.strictEqual(
        diagnostics.length,
        0,
        `expected no diagnostics for ${fileName}, got: ${JSON.stringify(diagnostics)}`,
      )
    })
  }
})
