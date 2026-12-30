// A file of this conversation or of Documentos, copied to the agent's computer as it is: view_image gives the
// model pixels and read_attachment and docs_read give it text, but a project on the computer needs the file.
// Access is the caller's: the attachments this reply may see, and Documentos read as docs_read reads them.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { L } from '../shared/lang'
import type { Artifact } from '../shared/types'
import { textResult, type ToolDef } from './gateway'

export const COPY_TO_COMPUTER: ToolDef = {
  name: 'copy_to_computer',
  get description() {
    return L('core.copyToComputer.description')
  },
  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        attachment: { type: 'string', description: L('core.copyToComputer.arg.attachment') },
        document: { type: 'string', description: L('core.docsTools.arg.documentAPathOrAnId') },
        path: { type: 'string', description: L('core.copyToComputer.arg.path') },
        overwrite: { type: 'boolean', description: L('core.copyToComputer.arg.overwrite') }
      },
      required: ['path']
    }
  }
}

export interface CopySources {
  attachments: Artifact[] // the files and images of the messages this reply sees, oldest first
  dataDir: string
  document?: (ref: string) => { doc: { name: string }; bytes: Buffer; note?: string } // Docs.bytesFor; absent without Documentos
}

type Put = (path: string, data: Buffer, overwrite: boolean) => Promise<{ result: CallToolResult }>

export async function copyToComputer(args: Record<string, unknown>, from: CopySources, put: Put): Promise<{ result: CallToolResult; detail: string }> {
  const str = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string).trim() : '')
  const attachment = str('attachment').replace(/^\[?(?:imagem anexada|attached image|arquivo anexado|attached file):\s*/i, '').replace(/\]$/, '')
  const ref = str('document')
  const path = str('path')
  const fail = (text: string, detail = ''): { result: CallToolResult; detail: string } => ({ result: textResult(text, true), detail })
  if (!path || !attachment === !ref) return fail(L('core.copyToComputer.giveOneSourceAndAPath'))

  let file: { name: string; data: Buffer; note?: string }
  if (attachment) {
    // The newest with that name, as view_image and read_attachment find it.
    const found = from.attachments.findLast((a) => a.name === attachment) ?? from.attachments.findLast((a) => a.name.toLowerCase() === attachment.toLowerCase())
    let data: Buffer | undefined
    try {
      data = found && readFileSync(join(from.dataDir, 'artifacts', found.id, found.name))
    } catch {
      data = undefined
    }
    if (!found || !data) return fail(L('core.copyToComputer.noSuchAttachment', { name: attachment, names: from.attachments.map((a) => a.name).join(', ') }), attachment)
    file = { name: found.name, data }
  } else {
    if (!from.document) return fail(L('core.runs.youDoNotHaveAccessToDocuments'), ref)
    try {
      const got = from.document(ref)
      file = { name: got.doc.name, data: got.bytes, ...(got.note ? { note: got.note } : {}) }
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e), ref)
    }
  }
  const { name, data, note } = file
  // A folder (ending in a separator) takes the file under its own name.
  const target = /[\\/]$/.test(path) ? `${path}${name}` : path
  const { result } = await put(target, data, args['overwrite'] === true)
  const said = note && !result.isError ? { ...result, content: [...result.content, { type: 'text' as const, text: note }] } : result
  return { result: said, detail: `${name} → ${target}` }
}
