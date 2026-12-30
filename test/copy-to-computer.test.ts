// copy_to_computer (src/core/copy-to-computer.ts): a file of the conversation or of Documentos goes to the agent's computer
// byte for byte, only from where the agent may already read it, and never over a file that is already there.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FolderAccess } from '../src/shared/docs'
import type { Agent, Artifact, EngineId, Person, Settings } from '../src/shared/types'
import { Computers } from '../src/core/computer'
import { COPY_TO_COMPUTER, copyToComputer } from '../src/core/copy-to-computer'
import { Db } from '../src/core/db'
import { Docs } from '../src/core/docs'
import { callTool, fakeEngine } from '../src/core/engines/fake'
import type { Engine, Turn } from '../src/core/engines/types'
import { Gateway, textResult } from '../src/core/gateway'
import { Runner } from '../src/core/runs'

const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({ id, name: id[0]!.toUpperCase() + id.slice(1), handle: id, role: '', color: 'sky', instructions: '', modelId: 'sonnet', effort: 'low', limit: 1_000_000, used: 0, grants: {}, memory: 'auto', computer: false, archived: false, ...extra })
const textOf = (r: { content: unknown[] }): string => (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n')
// Every byte value, then noise: what a text round trip (UTF-8, a line ending, a NUL) would spoil.
const binary = (): Buffer => Buffer.concat([Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from('\r\n\0'), randomBytes(300_000)])

describe('copyToComputer', () => {
  const att = (name: string): Artifact => ({ id: `id-${name}`, agentId: '', conversationId: 'c', messageId: 'm', kind: 'image', name, title: name, source: 'anexo', size: 1, createdAt: 0 })
  let dataDir: string
  const puts: { path: string; data: Buffer; overwrite: boolean }[] = []
  const put = async (path: string, data: Buffer, overwrite: boolean) => (puts.push({ path, data, overwrite }), { result: textResult('ok') })
  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'copy-pure-'))
    mkdirSync(join(dataDir, 'artifacts', 'id-a.png'), { recursive: true })
    writeFileSync(join(dataDir, 'artifacts', 'id-a.png', 'a.png'), 'A')
  })

  it('takes one source and a path, and a folder keeps the file its name', async () => {
    const from = { attachments: [att('a.png')], dataDir, document: () => ({ doc: { name: 'd.pdf' }, bytes: Buffer.from('D'), note: 'official version' }) }
    expect((await copyToComputer({ path: 'x' }, from, put)).result.isError).toBe(true)
    expect((await copyToComputer({ attachment: 'a.png', document: 'd.pdf', path: 'x' }, from, put)).result.isError).toBe(true)
    expect((await copyToComputer({ attachment: 'a.png' }, from, put)).result.isError).toBe(true)
    expect(puts).toHaveLength(0)
    await copyToComputer({ attachment: '[attached image: A.PNG]', path: 'assets/' }, from, put)
    const doc = await copyToComputer({ document: 'd.pdf', path: '/projetos/app/d.pdf', overwrite: true }, from, put)
    expect(puts.map((p) => [p.path, p.data.toString(), p.overwrite])).toEqual([['assets/a.png', 'A', false], ['/projetos/app/d.pdf', 'D', true]])
    expect(textOf(doc.result)).toContain('official version') // which version it got, as docs_read says
    expect((await copyToComputer({ attachment: 'b.png', path: 'x' }, from, put)).result.isError).toBe(true)
    expect((await copyToComputer({ document: 'd.pdf', path: 'x' }, { attachments: [], dataDir }, put)).result.isError).toBe(true)
  })

  it('is described in the language of the app, with path required', () => {
    expect(COPY_TO_COMPUTER.inputSchema.required).toEqual(['path'])
    expect(Object.keys(COPY_TO_COMPUTER.inputSchema.properties ?? {})).toEqual(['attachment', 'document', 'path', 'overwrite'])
  })
})

// Computers.putFile on a Linux computer, with a `docker` that runs the command right here (as in computer.test.ts),
// and on the Mac, where it is the Mac's own file system.
describe.skipIf(process.platform === 'win32')('putFile', () => {
  let dir: string
  let path: string | undefined
  let computers: Computers
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'copy-put-')))
    writeFileSync(join(dir, 'docker'), '#!/bin/bash\nwhile [ "$1" != "timeout" ]; do shift; [ $# -eq 0 ] && exit 1; done\nshift 4\nshift 2\nexec bash -c "$1"\n', { mode: 0o755 })
    path = process.env['PATH']
    process.env['PATH'] = `${dir}:${path}`
    computers = new Computers({ db: new Db(join(dir, 'test.db')), dataDir: dir, emit: () => {} })
    ;(computers as unknown as { hostOwner(): Promise<null> }).hostOwner = async () => null
    ;(computers as unknown as { ensure(): Promise<void> }).ensure = async () => {}
  })
  afterAll(() => {
    process.env['PATH'] = path
  })

  describe.each([['linux', agent('ana', { computer: true })], ['mac', agent('ana', { computer: true, computerKind: 'mac' })]] as const)('on %s', (kind, ana) => {
    it('writes the bytes exactly, making the folders on the way', async () => {
      const data = binary()
      const file = join(dir, kind, 'assets', 'planta.png')
      const r = await computers.putFile(ana, file, data, false)
      expect(r.result.isError).toBeFalsy()
      expect(readFileSync(file).equals(data)).toBe(true)
    })

    it('leaves a file that is already there, unless overwrite', async () => {
      const file = join(dir, kind, 'README.md')
      mkdirSync(join(dir, kind), { recursive: true })
      writeFileSync(file, 'do projeto')
      const kept = await computers.putFile(ana, file, Buffer.from('outro'), false)
      expect(kept.result.isError).toBe(true)
      expect(textOf(kept.result)).toContain('overwrite: true')
      expect(readFileSync(file, 'utf8')).toBe('do projeto')
      expect((await computers.putFile(ana, file, Buffer.from('outro'), true)).result.isError).toBeFalsy()
      expect(readFileSync(file, 'utf8')).toBe('outro')
    })

    // Root writes through a folder's permissions: there a read-only lent folder is the Docker test's (computer.test.ts).
    it.skipIf(process.getuid?.() === 0)('fails where the computer cannot write', async () => {
      const ro = join(dir, kind, 'somente-leitura')
      mkdirSync(ro, { recursive: true })
      chmodSync(ro, 0o555)
      try {
        expect((await computers.putFile(ana, join(ro, 'x.png'), Buffer.from('x'), true)).result.isError).toBe(true)
        expect(existsSync(join(ro, 'x.png'))).toBe(false)
      } finally {
        chmodSync(ro, 0o755)
      }
    })
  })
})

// In a real run: what the agent may copy is what it may already see, in this conversation and in Documentos.
describe('copy_to_computer in a run', () => {
  const ready = { installed: true, loggedIn: true }
  const settings = { workspaceName: 'Ana', context: '', engines: Object.fromEntries((['claude', 'codex', 'opencode', 'pi', 'antigravity', 'cursor', 'grok', 'cline', 'hermes', 'endpoint'] as EngineId[]).map((id) => [id, ready])), routerModel: 'haiku', memoryModel: 'haiku', memory: 'auto', chainDepth: 3 } as unknown as Settings
  const bia: Person = { id: 'bia', name: 'Bia', role: 'member', about: '' }
  const ONLY_LIA: FolderAccess = { people: {}, agents: { lia: 'write' }, sectors: {} }
  let root: string
  let db: Db
  let docs: Docs
  let gateway: Gateway
  let owner: Person
  let puts: { agent: string; path: string; data: Buffer }[]
  let next: [string, Record<string, unknown>][] // what the agent calls in its next reply

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'copy-run-'))
    db = new Db(join(root, 'core.db'))
    db.saveAgent(agent('lia', { computer: true }))
    db.saveAgent(agent('rex', { computer: true }))
    db.addPerson(bia)
    owner = db.owner()
    db.createConversation({ id: 'dm', kind: 'dm', name: 'lia', members: ['lia'] })
    db.createConversation({ id: 'dm-rex', kind: 'dm', name: 'rex', members: ['rex'] })
    db.createConversation({ id: 'eng', kind: 'channel', name: 'engenharia', members: ['lia'] })
    docs = new Docs({ dir: join(root, 'documents'), indexPath: join(root, 'docs.db'), artifactsDir: join(root, 'artifacts'), agents: () => db.agents(), people: () => db.people(), artifact: (id) => db.artifact(id), canSeeArtifact: () => true, emit: () => {} })
    docs.init()
    await docs.loaded
    gateway = new Gateway()
    await gateway.start()
    puts = []
    next = []
  })
  afterEach(async () => {
    await gateway.stop()
    docs.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  const runner = (): Runner => {
    const engine: Engine = {
      id: 'claude',
      async *run(turn: Turn) {
        const calls = turn.mcpUrl ? next.splice(0) : []
        const out: string[] = []
        for (const [name, args] of calls) out.push(textOf((await callTool(turn.mcpUrl!, name, args)) as { content: unknown[] }))
        yield { type: 'done', text: out.join('\n---\n') || 'ok', usage: { inputTokens: 1, cacheReadTokens: 0, outputTokens: 1 } }
      }
    }
    const ids: EngineId[] = ['claude', 'codex', 'opencode', 'pi', 'antigravity', 'cursor', 'grok', 'cline', 'hermes', 'endpoint']
    const engines = Object.fromEntries(ids.map((id) => [id, id === 'claude' ? engine : fakeEngine(id)])) as Record<EngineId, Engine>
    const computers = {
      call: async () => ({ result: textResult('ok') }),
      putFile: async (a: Agent, path: string, data: Buffer) => (puts.push({ agent: a.id, path, data }), { result: textResult(`wrote ${path}`) })
    }
    return new Runner({ db, gateway, engines, settings: async () => settings, emit: () => {}, workDir: join(root, 'work'), dataDir: root, docs, computers: computers as never })
  }
  const say = async (r: Runner, conversation: string, text: string, opts: { calls?: [string, Record<string, unknown>][]; image?: Buffer } = {}): Promise<void> => {
    next = [...(opts.calls ?? [])]
    await r.send(conversation, text, opts.image ? [{ name: 'planta.png', mime: 'image/png', data: opts.image.toString('base64') }] : [], undefined, owner.id)
    await r.idle()
  }
  const copyStep = (conversation: string) => db.messages().filter((m) => m.conversationId === conversation && m.author.kind === 'agent').at(-1)?.run?.steps.find((s) => s.tool === 'copy_to_computer')

  it('copies an image attached in this conversation byte for byte, and not one from another conversation', async () => {
    const image = binary()
    const r = runner()
    await say(r, 'eng', '@lia olha a planta', { image })
    await say(r, 'dm', 'copia a planta do canal', { calls: [['copy_to_computer', { attachment: 'planta.png', path: '/work/' }]] })
    expect(puts).toHaveLength(0)
    expect(copyStep('dm')?.status).toBe('error')

    await say(r, 'dm', 'guarda essa', { image })
    await say(r, 'dm', 'copia pro projeto', { calls: [['copy_to_computer', { attachment: 'planta.png', path: '/work/assets/' }]] })
    expect(puts.map((p) => p.path)).toEqual(['/work/assets/planta.png'])
    expect(puts[0]!.data.equals(image)).toBe(true)
    expect(copyStep('dm')?.status).toBe('done')
  })

  it('copies a Document only where the agent and everyone it works for may read it', async () => {
    const pdf = binary()
    const fin = docs.saveFolder(owner, { parentId: null, name: 'Financeiro', rule: '', access: ONLY_LIA })
    await docs.saveFor(db.agent('lia')!, owner, { folderId: fin.id, name: 'contrato.pdf', data: pdf, summary: '', note: '', origin: {} })
    const copy: [string, Record<string, unknown>][] = [['copy_to_computer', { document: 'Financeiro/contrato.pdf', path: 'contrato.pdf' }]]
    const r = runner()

    await say(r, 'dm-rex', 'copia o contrato', { calls: copy }) // an agent without the folder
    await say(r, 'eng', '@lia copia o contrato', { calls: copy }) // Bia reads this channel and not the folder
    expect(puts).toHaveLength(0)
    expect(copyStep('dm-rex')?.status).toBe('error')
    expect(copyStep('eng')?.status).toBe('error')

    await say(r, 'dm', 'copia o contrato', { calls: copy })
    expect(puts.map((p) => [p.agent, p.path])).toEqual([['lia', 'contrato.pdf']])
    expect(puts[0]!.data.equals(pdf)).toBe(true)
  })
})
