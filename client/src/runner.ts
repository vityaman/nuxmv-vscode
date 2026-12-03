import { type ChildProcess, spawn } from 'node:child_process'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

export interface NuXmvCliError {
  readonly line0: number
  readonly message: string
}

const CLI_ERROR_RE = /^(?:file .+?: )?line (\d+):\s*(.+)$/i

export function parseNuXmvCliErrors(output: string): NuXmvCliError[] {
  const errors: NuXmvCliError[] = []
  for (const rawLine of output.split(/\r?\n/)) {
    const match = CLI_ERROR_RE.exec(rawLine.trim())
    if (!match) {
      continue
    }
    const lineNum = Number.parseInt(match[1], 10)
    if (!Number.isNaN(lineNum) && lineNum >= 1) {
      errors.push({ line0: lineNum - 1, message: match[2] })
    }
  }
  return errors
}

export class NuXmvCliRunner implements vscode.Disposable {
  private readonly output = vscode.window.createOutputChannel('nuXmv')
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('nuxmv-cli')
  private activeChild: ChildProcess | undefined

  async verifyActiveFile(targetUri?: vscode.Uri): Promise<void> {
    const doc = targetUri
      ? await vscode.workspace.openTextDocument(targetUri)
      : vscode.window.activeTextEditor?.document
    if (!doc) {
      void vscode.window.showInformationMessage('Open a nuXmv file first.')
      return
    }
    if (doc.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage('Save the file to disk before running nuXmv.')
      return
    }
    if (doc.isDirty && !(await doc.save())) {
      return
    }

    this.cancelActive()
    this.diagnostics.delete(doc.uri)

    const config = vscode.workspace.getConfiguration('nuxmv')
    const rawExe = config.get('executablePath', 'nuXmv')
    const exe = rawExe.startsWith('~/') ? path.join(os.homedir(), rawExe.slice(2)) : rawExe
    const extraArgs = config.get<string[]>('extraArgs', [])
    const filePath = doc.uri.fsPath
    const args = [...extraArgs, filePath]

    this.output.clear()
    this.output.appendLine(`> ${exe} ${args.join(' ')}`)
    this.output.show(true)

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `nuXmv: verifying ${path.basename(filePath)}`,
        cancellable: true,
      },
      (_progress, token) =>
        new Promise<void>((resolve) => {
          const child = spawn(exe, args, { cwd: path.dirname(filePath) })
          this.activeChild = child
          let stderrBuf = ''
          let cancelled = false

          const cancelSub = token.onCancellationRequested(() => {
            cancelled = true
            child.kill()
          })

          child.stdout.on('data', (chunk: Buffer) => {
            this.output.append(chunk.toString())
          })
          child.stderr.on('data', (chunk: Buffer) => {
            const text = chunk.toString()
            stderrBuf += text
            this.output.append(text)
          })

          child.on('error', (err: NodeJS.ErrnoException) => {
            cancelSub.dispose()
            if (this.activeChild === child) {
              this.activeChild = undefined
            }
            if (err.code === 'ENOENT') {
              void vscode.window
                .showErrorMessage(`nuXmv executable not found: "${exe}".`, 'Open Settings')
                .then((choice) => {
                  if (choice === 'Open Settings') {
                    void vscode.commands.executeCommand(
                      'workbench.action.openSettings',
                      'nuxmv.executablePath',
                    )
                  }
                })
            }
            else {
              void vscode.window.showErrorMessage(`Failed to run nuXmv: ${err.message}`)
            }
            resolve()
          })

          child.on('close', (code) => {
            cancelSub.dispose()
            if (this.activeChild === child) {
              this.activeChild = undefined
            }
            if (cancelled) {
              this.output.appendLine('\n[nuXmv cancelled]')
              resolve()
              return
            }
            this.output.appendLine(`\n[nuXmv exited with code ${String(code ?? -1)}]`)
            const parsed = parseNuXmvCliErrors(stderrBuf)
            if (parsed.length > 0) {
              this.diagnostics.set(
                doc.uri,
                parsed.map((e) => {
                  const line = Math.min(e.line0, Math.max(0, doc.lineCount - 1))
                  return new vscode.Diagnostic(
                    doc.lineAt(line).range,
                    e.message,
                    vscode.DiagnosticSeverity.Error,
                  )
                }),
              )
            }
            resolve()
          })
        }),
    )
  }

  private cancelActive(): void {
    if (this.activeChild) {
      this.activeChild.kill()
      this.activeChild = undefined
    }
  }

  dispose(): void {
    this.cancelActive()
    this.diagnostics.dispose()
    this.output.dispose()
  }
}
