import {
  CompletionItem,
  CompletionItemKind,
  type Diagnostic,
  type DocumentSymbol,
  type DocumentUri,
  FoldingRange,
  type Hover,
  Location,
  MarkupKind,
  type Position,
  Range,
  SymbolKind,
  TextEdit,
  WorkspaceEdit,
} from 'vscode-languageserver/node'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { formatNuXmvText } from './formatNuXmv.js'
import { positionInRange, sortTextEdits } from './lsp.js'
import { NU_XMV_BUILTIN_FUNCTIONS, NU_XMV_KEYWORDS } from './name.js'
import { NuXmvUnit } from './unit.js'
import type { IdentifierOccurrence, NuXmvIndex } from './variable.js'

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9$#_-]*$/
const KEYWORDS_SET = new Set(NU_XMV_KEYWORDS)

function variableKind(label: string): CompletionItemKind {
  const isUppercaseName = /[A-Z]/.test(label) && !/[a-z]/.test(label)
  return isUppercaseName ? CompletionItemKind.Constant : CompletionItemKind.Variable
}

export class NuXmvLSPService {
  private readonly units = new Map<DocumentUri, NuXmvUnit>()

  setText(uri: DocumentUri, text: string): void {
    let unit = this.units.get(uri)
    if (!unit) {
      unit = new NuXmvUnit()
      this.units.set(uri, unit)
    }
    unit.setText(text)
  }

  close(uri: DocumentUri): void {
    this.units.delete(uri)
  }

  analyze(uri: DocumentUri): Diagnostic[] {
    const unit = this.units.get(uri)
    return unit ? [...unit.diagnostics] : []
  }

  formatDocument(uri: DocumentUri, tabSize?: number): TextEdit[] | null {
    const unit = this.units.get(uri)
    if (!unit) {
      return null
    }

    const text = unit.text
    const formatted = formatNuXmvText(text, { strict: false, tabSize })
    if (formatted === null) {
      return null
    }
    if (formatted === text) {
      return []
    }

    const doc = TextDocument.create(uri, 'nuxmv', 0, text)
    const end = doc.positionAt(text.length)
    return [TextEdit.replace(Range.create(0, 0, end.line, end.character), formatted)]
  }

  documentSymbols(uri: DocumentUri): DocumentSymbol[] {
    const unit = this.units.get(uri)
    if (!unit) {
      return []
    }
    return unit.index.modules.map(m => ({
      name: m.name,
      kind: SymbolKind.Module,
      range: m.range,
      selectionRange: m.nameRange,
      children: [...m.children],
    }))
  }

  foldingRanges(uri: DocumentUri): FoldingRange[] {
    const unit = this.units.get(uri)
    if (!unit) {
      return []
    }
    const ranges: FoldingRange[] = []
    for (const m of unit.index.modules) {
      if (m.range.end.line > m.range.start.line) {
        ranges.push(FoldingRange.create(m.range.start.line, m.range.end.line))
      }
    }
    for (const c of unit.index.caseRanges) {
      ranges.push(FoldingRange.create(c.startLine, c.endLine))
    }
    return ranges
  }

  completion(uri: DocumentUri, position?: Position): CompletionItem[] {
    const unit = this.units.get(uri)
    const items: CompletionItem[] = []

    for (const label of NU_XMV_KEYWORDS) {
      items.push({ label, kind: CompletionItemKind.Keyword })
    }
    for (const label of NU_XMV_BUILTIN_FUNCTIONS) {
      items.push({ label, kind: CompletionItemKind.Function })
    }
    if (unit) {
      const idx = unit.index
      const mod = position
        ? idx.modules.find(m => positionInRange(position, m.range))
        : undefined
      const names = mod ? [...mod.declarations.keys()] : idx.variables
      for (const label of names) {
        items.push({ label, kind: variableKind(label) })
      }
      for (const m of idx.modules) {
        items.push({ label: m.name, kind: CompletionItemKind.Module })
      }
    }

    return items
  }

  definition(uri: DocumentUri, position: Position): Location | null {
    const hit = this.findOccurrence(uri, position)
    if (!hit) {
      return null
    }
    const { index, at } = hit
    const mod = at.moduleIndex >= 0 ? index.modules[at.moduleIndex] : undefined
    const local = mod?.declarations.get(at.name)
    if (local) {
      return Location.create(uri, local.selectionRange)
    }
    const targetMod = index.moduleByName.get(at.name)
    if (targetMod) {
      return Location.create(uri, targetMod.nameRange)
    }
    return null
  }

  hover(uri: DocumentUri, position: Position): Hover | null {
    const hit = this.findOccurrence(uri, position)
    if (!hit) {
      return null
    }
    const { index, at } = hit
    const mod = at.moduleIndex >= 0 ? index.modules[at.moduleIndex] : undefined
    const local = mod?.declarations.get(at.name)
    if (local) {
      return {
        contents: { kind: MarkupKind.Markdown, value: `\`\`\`nuxmv\n${local.detail}\n\`\`\`` },
        range: at.range,
      }
    }
    const targetMod = index.moduleByName.get(at.name)
    if (targetMod) {
      return {
        contents: { kind: MarkupKind.Markdown, value: `\`\`\`nuxmv\nMODULE ${targetMod.name}\n\`\`\`` },
        range: at.range,
      }
    }
    return null
  }

  references(uri: DocumentUri, position: Position): Location[] | null {
    const hit = this.findOccurrence(uri, position)
    if (!hit) {
      return null
    }
    return this.matchingOccurrences(hit.index, hit.at).map(o => Location.create(uri, o.range))
  }

  prepareRename(
    uri: DocumentUri,
    position: Position,
  ): { range: Range, placeholder: string } | null {
    const hit = this.findOccurrence(uri, position)
    if (!hit) {
      return null
    }
    return { range: hit.at.range, placeholder: hit.at.name }
  }

  rename(uri: DocumentUri, position: Position, newName: string): WorkspaceEdit | null {
    if (!IDENT_RE.test(newName) || KEYWORDS_SET.has(newName)) {
      return null
    }
    const hit = this.findOccurrence(uri, position)
    if (!hit) {
      return null
    }
    const edits = sortTextEdits(
      this.matchingOccurrences(hit.index, hit.at).map(o => TextEdit.replace(o.range, newName)),
    )
    return { changes: { [uri]: edits } }
  }

  private findOccurrence(
    uri: DocumentUri,
    position: Position,
  ): { index: NuXmvIndex, at: IdentifierOccurrence } | null {
    const unit = this.units.get(uri)
    if (!unit) {
      return null
    }
    const index = unit.index
    const at = index.occurrences.find(o => positionInRange(position, o.range))
    return at ? { index, at } : null
  }

  private matchingOccurrences(
    index: NuXmvIndex,
    at: IdentifierOccurrence,
  ): IdentifierOccurrence[] {
    const mod = at.moduleIndex >= 0 ? index.modules[at.moduleIndex] : undefined
    const isLocalDecl = mod?.declarations.has(at.name) ?? false
    const isModuleName = index.moduleByName.has(at.name) && !isLocalDecl
    if (isModuleName) {
      return index.occurrences.filter(o => o.name === at.name)
    }
    return index.occurrences.filter(
      o => o.moduleIndex === at.moduleIndex && o.name === at.name,
    )
  }
}
