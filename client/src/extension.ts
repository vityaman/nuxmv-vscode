import * as vscode from 'vscode'
import { NuXmvLSPClient } from './client.js'
import { NuXmvCliRunner } from './runner.js'

let client: NuXmvLSPClient | undefined

export function activate(context: vscode.ExtensionContext): void {
  client = new NuXmvLSPClient(context)
  client.start()

  const runner = new NuXmvCliRunner()
  context.subscriptions.push(
    runner,
    vscode.commands.registerCommand('nuxmv.verifyFile', (uri?: vscode.Uri) =>
      runner.verifyActiveFile(uri),
    ),
  )
}

export async function deactivate(): Promise<void> {
  await client?.stop()
  client = undefined
}
