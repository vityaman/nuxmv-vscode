import { AbstractParseTreeVisitor, ParserRuleContext, type TerminalNode, type Token } from 'antlr4ng'
import { type DocumentSymbol, Range, SymbolKind } from 'vscode-languageserver/node'
import {
  NuXmvParser,
  type ComputeSpecificationContext,
  type ConstantsDeclarationContext,
  type CtlSpecificationContext,
  type DefineDeclarationContext,
  type FrozenvarDeclarationContext,
  type FunctionDeclarationContext,
  type InvarSpecificationContext,
  type IvarDeclarationContext,
  type LtlSpecificationContext,
  type ModuleContext,
  type ProgramContext,
  type PslspecDeclarationContext,
  type RtctlSpecificationContext,
  type VarDeclarationContext,
} from '../generated/NuXmvParser.js'

export interface IdentifierOccurrence {
  readonly name: string
  readonly range: Range
  readonly moduleIndex: number
}

export interface SymbolDecl {
  readonly name: string
  readonly kind: SymbolKind
  readonly detail: string
  readonly range: Range
  readonly selectionRange: Range
}

export interface ModuleInfo {
  readonly name: string
  readonly nameRange: Range
  readonly range: Range
  readonly declarations: ReadonlyMap<string, SymbolDecl>
  readonly children: readonly DocumentSymbol[]
}

export interface LineSpan {
  readonly startLine: number
  readonly endLine: number
}

export interface NuXmvIndex {
  readonly modules: readonly ModuleInfo[]
  readonly moduleByName: ReadonlyMap<string, ModuleInfo>
  readonly occurrences: readonly IdentifierOccurrence[]
  readonly variables: readonly string[]
  readonly caseRanges: readonly LineSpan[]
}

function tokenRange(token: Token): Range {
  const line0 = Math.max(0, token.line - 1)
  const col0 = Math.max(0, token.column)
  const len = Math.max(1, token.text?.length ?? 1)
  return Range.create(line0, col0, line0, col0 + len)
}

function ctxRange(ctx: ParserRuleContext): Range {
  const start = ctx.start
  const stop = ctx.stop ?? start
  if (!start || !stop) {
    return Range.create(0, 0, 0, 0)
  }
  const s = tokenRange(start).start
  const e = tokenRange(stop).end
  return Range.create(s.line, s.character, e.line, e.character)
}

function ctxText(ctx: ParserRuleContext | null | undefined): string {
  if (!ctx?.start) {
    return ''
  }
  const stop = ctx.stop ?? ctx.start
  const input = ctx.start.inputStream
  if (input && ctx.start.start >= 0 && stop.stop >= ctx.start.start) {
    return input.getTextFromRange(ctx.start.start, stop.stop)
  }
  return ctx.getText()
}

function addDecl(
  decls: Map<string, SymbolDecl>,
  children: DocumentSymbol[],
  decl: SymbolDecl,
): void {
  if (!decls.has(decl.name)) {
    decls.set(decl.name, decl)
  }
  children.push({
    name: decl.name,
    detail: decl.detail,
    kind: decl.kind,
    range: decl.range,
    selectionRange: decl.selectionRange,
  })
}

function extractModuleInfo(mod: ModuleContext): ModuleInfo {
  const identNode = mod.IDENT() as TerminalNode | null
  const name = identNode ? identNode.getText() : '<anonymous>'
  const nameRange = identNode ? tokenRange(identNode.symbol) : ctxRange(mod)
  const range = ctxRange(mod)
  const decls = new Map<string, SymbolDecl>()
  const children: DocumentSymbol[] = []

  const params = mod.moduleParameters()
  if (params) {
    for (const p of params.IDENT()) {
      const pName = p.getText()
      const pRange = tokenRange(p.symbol)
      addDecl(decls, children, {
        name: pName,
        kind: SymbolKind.TypeParameter,
        detail: `parameter ${pName}`,
        range: pRange,
        selectionRange: pRange,
      })
    }
  }

  const elements = mod.moduleBody().moduleElement()

  for (const el of elements) {
    const child = el.children[0]
    if (!(child instanceof ParserRuleContext)) {
      continue
    }
    if (child.ruleIndex === NuXmvParser.RULE_varDeclaration) {
      const items = (child as VarDeclarationContext).varList().varItem()
      for (const item of items) {
        const id = item.complexIdentifier()
        const idRange = ctxRange(id)
        const typeStr = ctxText(item.typeSpecifier())
        addDecl(decls, children, {
          name: id.getText(),
          kind: SymbolKind.Variable,
          detail: `${id.getText()} : ${typeStr}`,
          range: ctxRange(item),
          selectionRange: idRange,
        })
      }
    }
    else if (
      child.ruleIndex === NuXmvParser.RULE_ivarDeclaration
      || child.ruleIndex === NuXmvParser.RULE_frozenvarDeclaration
    ) {
      const prefix = child.ruleIndex === NuXmvParser.RULE_ivarDeclaration ? 'IVAR' : 'FROZENVAR'
      const items = (child as IvarDeclarationContext | FrozenvarDeclarationContext).simpleVarList().simpleVarItem()
      for (const item of items) {
        const id = item.complexIdentifier()
        const idRange = ctxRange(id)
        const typeStr = ctxText(item.simpleTypeSpecifier())
        addDecl(decls, children, {
          name: id.getText(),
          kind: SymbolKind.Variable,
          detail: `${prefix} ${id.getText()} : ${typeStr}`,
          range: ctxRange(item),
          selectionRange: idRange,
        })
      }
    }
    else if (child.ruleIndex === NuXmvParser.RULE_defineDeclaration) {
      const items = (child as DefineDeclarationContext).defineBody().defineItem()
      for (const item of items) {
        const id = item.complexIdentifier()
        const idRange = ctxRange(id)
        addDecl(decls, children, {
          name: id.getText(),
          kind: SymbolKind.Constant,
          detail: `DEFINE ${id.getText()} := ${ctxText(item.expr())}`,
          range: ctxRange(item),
          selectionRange: idRange,
        })
      }
    }
    else if (child.ruleIndex === NuXmvParser.RULE_functionDeclaration) {
      for (const item of (child as FunctionDeclarationContext).functionDeclItem()) {
        const id = item.complexIdentifier()
        const idRange = ctxRange(id)
        addDecl(decls, children, {
          name: id.getText(),
          kind: SymbolKind.Function,
          detail: `FUN ${id.getText()} : ${ctxText(item.functionTypeSpecifier())}`,
          range: ctxRange(item),
          selectionRange: idRange,
        })
      }
    }
    else if (child.ruleIndex === NuXmvParser.RULE_constantsDeclaration) {
      const ids = (child as ConstantsDeclarationContext).constantsBody().complexIdentifier()
      for (const id of ids) {
        const idRange = ctxRange(id)
        addDecl(decls, children, {
          name: id.getText(),
          kind: SymbolKind.EnumMember,
          detail: `CONSTANTS ${id.getText()}`,
          range: idRange,
          selectionRange: idRange,
        })
      }
    }
    else if (
      child.ruleIndex === NuXmvParser.RULE_ctlSpecification
      || child.ruleIndex === NuXmvParser.RULE_invarSpecification
      || child.ruleIndex === NuXmvParser.RULE_ltlSpecification
      || child.ruleIndex === NuXmvParser.RULE_rtctlSpecification
      || child.ruleIndex === NuXmvParser.RULE_computeSpecification
      || child.ruleIndex === NuXmvParser.RULE_pslspecDeclaration
    ) {
      const spec = child as
        | CtlSpecificationContext
        | InvarSpecificationContext
        | LtlSpecificationContext
        | RtctlSpecificationContext
        | ComputeSpecificationContext
        | PslspecDeclarationContext
      const ident = spec.IDENT()
      const specRange = ctxRange(spec)
      const firstText = spec.start?.text ?? 'SPEC'
      const specName = ident ? ident.getText() : firstText
      const selRange = ident ? tokenRange(ident.symbol) : specRange
      if (ident) {
        addDecl(decls, children, {
          name: specName,
          kind: SymbolKind.Property,
          detail: ctxText(spec),
          range: specRange,
          selectionRange: selRange,
        })
      }
      else {
        children.push({
          name: specName,
          detail: ctxText(spec),
          kind: SymbolKind.Property,
          range: specRange,
          selectionRange: selRange,
        })
      }
    }
  }

  return { name, nameRange, range, declarations: decls, children }
}

class OccurrenceVisitor extends AbstractParseTreeVisitor<void> {
  readonly occurrences: IdentifierOccurrence[] = []
  readonly caseRanges: LineSpan[] = []
  private readonly caseStack: number[] = []
  currentModuleIndex = -1

  override visitTerminal(node: TerminalNode): void {
    const ty = node.symbol.type
    if (ty === NuXmvParser.CASE) {
      this.caseStack.push(Math.max(0, node.symbol.line - 1))
      return
    }
    if (ty === NuXmvParser.ESAC) {
      const startLine = this.caseStack.pop()
      const endLine = Math.max(0, node.symbol.line - 1)
      if (startLine !== undefined && endLine > startLine) {
        this.caseRanges.push({ startLine, endLine })
      }
      return
    }
    if (ty !== NuXmvParser.IDENT) {
      return
    }
    this.occurrences.push({
      name: node.getText(),
      range: tokenRange(node.symbol),
      moduleIndex: this.currentModuleIndex,
    })
  }
}

export function buildNuXmvIndex(tree: ProgramContext): NuXmvIndex {
  const modules: ModuleInfo[] = []
  const moduleByName = new Map<string, ModuleInfo>()
  const visitor = new OccurrenceVisitor()

  for (const mod of tree.module_()) {
    const idx = modules.length
    const info = extractModuleInfo(mod)
    modules.push(info)
    if (!moduleByName.has(info.name)) {
      moduleByName.set(info.name, info)
    }
    visitor.currentModuleIndex = idx
    visitor.visit(mod)
  }

  const vars = new Set<string>()
  for (const m of modules) {
    for (const name of m.declarations.keys()) {
      vars.add(name)
    }
  }

  return {
    modules,
    moduleByName,
    occurrences: visitor.occurrences,
    variables: [...vars].sort((a, b) => a.localeCompare(b)),
    caseRanges: visitor.caseRanges,
  }
}
