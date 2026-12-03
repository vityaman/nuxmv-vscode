import type { NuXmvParser, ProgramContext } from '../generated/NuXmvParser.js'
import type { Diagnostic } from 'vscode-languageserver/node'
import { parseNuXmvDocument } from './parseNuXmv.js'
import { type NuXmvIndex, buildNuXmvIndex } from './variable.js'

const EMPTY_INDEX: NuXmvIndex = {
  modules: [],
  moduleByName: new Map(),
  occurrences: [],
  variables: [],
  caseRanges: [],
}

export class NuXmvUnit {
  private _text = ''
  private _tree: ProgramContext | undefined
  private _parser: NuXmvParser | undefined
  private _diagnostics: Diagnostic[] = []
  private _index: NuXmvIndex | undefined

  get text(): string {
    return this._text
  }

  get tree(): ProgramContext | undefined {
    return this._tree
  }

  get diagnostics(): readonly Diagnostic[] {
    return this._diagnostics
  }

  get index(): NuXmvIndex {
    if (!this._tree) {
      return EMPTY_INDEX
    }
    this._index ??= buildNuXmvIndex(this._tree)
    return this._index
  }

  setText(content: string): void {
    const { tree, diagnostics, parser } = parseNuXmvDocument(content)

    this._text = content
    this._tree = tree
    this._parser = parser
    this._diagnostics = diagnostics
    this._index = undefined
  }

  formatParseTree(): string | undefined {
    if (!this._tree || !this._parser) {
      return undefined
    }

    return this._tree.toStringTree(this._parser)
  }
}
