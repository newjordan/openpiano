import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { agentTools, connectMcpBridge } from '@openpiano/agent'
import type { CameraView, PlayerPort } from '@openpiano/agent'
import { parseMidi, pieces } from '@openpiano/score'
import type { MidiScore } from '@openpiano/score'
import { BridgeHub } from '../src/bridge-hub'

function mockPlayerPort() {
  let score: MidiScore | undefined
  let composer = ''
  let playing = false
  let position = 0
  let camera: CameraView = 'auto'
  let speed = 1
  let volume = 0.85
  let hands = true
  let cinema = false

  const port: PlayerPort = {
    pieces,
    async load(source, name = '') {
      if (source instanceof File) {
        score = parseMidi(await source.arrayBuffer(), source.name)
        composer = name
      } else {
        score = {
          title: source.title,
          notes: new Array(64),
          pedals: [],
          duration: source.seconds,
          warnings: [],
        }
        composer = source.composer
      }
      playing = false
      position = 0
      return { warnings: score.warnings }
    },
    async play() {
      playing = true
      return true
    },
    pause() {
      playing = false
    },
    seek(seconds) {
      position = seconds
    },
    configure(config) {
      if (config.camera) camera = config.camera
      if (config.speed != null) speed = config.speed
      if (config.volume != null) volume = config.volume
      if (config.muted === true) volume = 0
      if (config.hands != null) hands = config.hands
      if (config.cinema != null) cinema = config.cinema
    },
    state: () => ({
      title: score?.title ?? '',
      composer,
      duration: score?.duration ?? 0,
      position,
      playing,
      notes: score?.notes.length ?? 0,
      camera,
      speed,
      volume,
      hands,
      cinema,
    }),
  }
  return { port, score: () => score }
}

async function waitForTabCount(hub: BridgeHub, count: number) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if ((await hub.status()).connectedTabs === count) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw Error(`Timed out waiting for ${count} connected tabs`)
}

test('Streamable HTTP MCP server lists tools/resources/prompts and controls a live bridged piano', async () => {
  const hub = new BridgeHub({ host: '127.0.0.1', port: 0 })
  await hub.start()
  const transport = new StreamableHTTPClientTransport(new URL(hub.mcpUrl))
  const client = new Client({ name: 'openpiano-test-client', version: '1.0.0' })
  let bridge: ReturnType<typeof connectMcpBridge> | undefined

  try {
    await client.connect(transport)

    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        'play_notes',
        'play_chord',
        'play_music',
        'find_pieces',
        'play_piece',
        'control_playback',
        'configure_player',
        'get_player_state',
      ],
    )

    // Resources and prompts are exposed cleanly.
    const { resources } = await client.listResources()
    assert.equal(resources.length, 3)
    const lib = await client.readResource({ uri: 'openpiano://library' })
    const libJson = JSON.parse((lib.contents[0] as { text: string }).text)
    assert.equal(libJson.total_pieces, 332)

    const { prompts } = await client.listPrompts()
    assert.equal(prompts.length, 2)
    const prompt = await client.getPrompt({
      name: 'play-chord-progression',
      arguments: { progression: 'Dm7 G7 Cmaj7', style: 'arpeggio' },
    })
    assert.equal(prompt.messages.length, 1)

    // Library search works immediately even before a browser tab connects.
    const found = await client.callTool({ name: 'find_pieces', arguments: { query: 'fur elise' } })
    assert.equal(found.isError, false)
    const foundData = found.structuredContent as Record<string, any>
    assert.equal(foundData.ok, true)
    assert.ok(foundData.total >= 1)

    // Before a tab connects, get_player_state reports connected: false and play_chord explains how to connect.
    const preState = await client.callTool({ name: 'get_player_state', arguments: {} })
    assert.equal((preState.structuredContent as Record<string, any>).connected, false)
    const prePlay = await client.callTool({ name: 'play_chord', arguments: { chord: 'Cmaj7' } })
    assert.equal(prePlay.isError, true)
    assert.match(
      String((prePlay.structuredContent as Record<string, any>).error),
      /No OpenPiano browser tab/,
    )

    // Now connect a live browser bridge client backed by our mock player.
    const mock = mockPlayerPort()
    bridge = connectMcpBridge(agentTools(mock.port), { url: hub.bridgeUrl })
    await waitForTabCount(hub, 1)

    // Play individual notes.
    const notesRes = await client.callTool({
      name: 'play_notes',
      arguments: { notes: ['C4', 'E4', 'G4', 'C5'], style: 'arpeggio' },
    })
    assert.equal(notesRes.isError, false)
    const notesData = notesRes.structuredContent as Record<string, any>
    assert.equal(notesData.ok, true)
    assert.equal(notesData.playing, true)
    assert.deepEqual(notesData.played_notes, ['C4', 'E4', 'G4', 'C5'])

    // Play a chord progression.
    const chordRes = await client.callTool({
      name: 'play_chord',
      arguments: { chords: ['Dm7', 'G7', 'Cmaj7'], style: 'block', duration: 1.5 },
    })
    assert.equal(chordRes.isError, false)
    const chordData = chordRes.structuredContent as Record<string, any>
    assert.equal(chordData.title, 'Dm7 – G7 – Cmaj7')
    assert.equal(mock.score()?.pedals.length, 3)

    // Configure camera and hands, then pause.
    const cfgRes = await client.callTool({
      name: 'configure_player',
      arguments: { camera: 'pov', speed: 0.75, hands: false },
    })
    assert.equal(cfgRes.isError, false)
    assert.equal((cfgRes.structuredContent as Record<string, any>).camera, 'pov')
    assert.equal((cfgRes.structuredContent as Record<string, any>).hands, false)

    const pauseRes = await client.callTool({
      name: 'control_playback',
      arguments: { action: 'pause' },
    })
    assert.equal((pauseRes.structuredContent as Record<string, any>).playing, false)

    const liveState = await client.callTool({ name: 'get_player_state', arguments: {} })
    const liveData = liveState.structuredContent as Record<string, any>
    assert.equal(liveData.connected, true)
    assert.equal(liveData.title, 'Dm7 – G7 – Cmaj7')
    assert.equal(liveData.camera, 'pov')
  } finally {
    bridge?.disconnect()
    await client.close().catch(() => {})
    await transport.close().catch(() => {})
    await hub.close()
  }
})

test('Stdio MCP CLI attaches as proxy to a running BridgeHub and plays chords on the connected piano', async () => {
  const hub = new BridgeHub({ host: '127.0.0.1', port: 0 })
  await hub.start()
  const mock = mockPlayerPort()
  const bridge = connectMcpBridge(agentTools(mock.port), { url: hub.bridgeUrl })
  await waitForTabCount(hub, 1)

  const cliPath = resolve(import.meta.dirname, '../src/cli.ts')
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', cliPath, '--port', String(hub.port), '--no-static'],
    stderr: 'pipe',
  })
  const client = new Client({ name: 'openpiano-stdio-test', version: '1.0.0' })

  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.equal(tools.length, 8)

    const res = await client.callTool({
      name: 'play_chord',
      arguments: { chord: 'Am9', style: 'arpeggio' },
    })
    assert.equal(res.isError, false)
    const data = res.structuredContent as Record<string, any>
    assert.equal(data.ok, true)
    assert.equal(data.title, 'Am9')
    assert.equal(data.playing, true)
    assert.equal(mock.score()?.title, 'Am9')
  } finally {
    await client.close().catch(() => {})
    await transport.close().catch(() => {})
    bridge.disconnect()
    await hub.close()
  }
})

test('BridgeHub blocks cross-origin CSRF on /rpc, allows openpiano.net on /ws, and validates URLs', async () => {
  const hub = new BridgeHub({ host: '127.0.0.1', port: 0 })
  await hub.start()
  try {
    // Cross-origin browser CSRF POST to /rpc must be rejected with 403.
    const csrf = await fetch(`http://127.0.0.1:${hub.port}/rpc`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
      body: JSON.stringify({ name: 'get_player_state', input: {} }),
    })
    assert.equal(csrf.status, 403)

    // Non-JSON content-type on /rpc without origin must be rejected with 415.
    const wrongType = await fetch(`http://127.0.0.1:${hub.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ name: 'get_player_state', input: {} }),
    })
    assert.equal(wrongType.status, 415)

    // Malformed JSON and non-object JSON on /rpc must return 400 (not 500).
    const badJson = await fetch(`http://127.0.0.1:${hub.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid',
    })
    assert.equal(badJson.status, 400)

    const nullJson = await fetch(`http://127.0.0.1:${hub.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'null',
    })
    assert.equal(nullJson.status, 400)

    // Hosted https://openpiano.net origin is allowed on /mcp CORS preflight with Vary: Origin.
    const preflight = await fetch(`http://127.0.0.1:${hub.port}/mcp`, {
      method: 'OPTIONS',
      headers: { origin: 'https://openpiano.net' },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://openpiano.net')
    assert.equal(preflight.headers.get('vary'), 'Origin')
    assert.match(
      preflight.headers.get('access-control-allow-headers') ?? '',
      /mcp-protocol-version/,
    )

    // Untrusted origin on /mcp is rejected with 403.
    const blocked = await fetch(`http://127.0.0.1:${hub.port}/mcp`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    })
    assert.equal(blocked.status, 403)
  } finally {
    await hub.close()
  }
})

test('BridgeHub static server applies immutable cache, MIME, and COOP/COEP headers', async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const tempDist = mkdtempSync(join(tmpdir(), 'openpiano-static-'))
  try {
    mkdirSync(join(tempDist, 'assets'), { recursive: true })
    mkdirSync(join(tempDist, 'music/grand'), { recursive: true })
    writeFileSync(join(tempDist, 'index.html'), '<!doctype html><html></html>')
    writeFileSync(join(tempDist, 'assets/app-1234.js'), 'export const x = 1')
    writeFileSync(join(tempDist, 'assets/worker-1234.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d]))
    writeFileSync(join(tempDist, 'music/grand/102-1.flac'), 'fLaC')

    const hub = new BridgeHub({ host: '127.0.0.1', port: 0, staticDir: tempDist })
    await hub.start()
    try {
      const home = await fetch(`http://127.0.0.1:${hub.port}/`)
      assert.equal(home.status, 200)
      assert.equal(home.headers.get('cache-control'), 'no-cache')
      assert.equal(home.headers.get('cross-origin-opener-policy'), 'same-origin')
      assert.equal(home.headers.get('cross-origin-embedder-policy'), 'credentialless')
      assert.equal(home.headers.get('x-content-type-options'), 'nosniff')

      const js = await fetch(`http://127.0.0.1:${hub.port}/assets/app-1234.js`)
      assert.equal(js.status, 200)
      assert.equal(js.headers.get('cache-control'), 'public, max-age=31536000, immutable')

      const wasm = await fetch(`http://127.0.0.1:${hub.port}/assets/worker-1234.wasm`)
      assert.equal(wasm.status, 200)
      assert.equal(wasm.headers.get('content-type'), 'application/wasm')
      assert.equal(wasm.headers.get('cache-control'), 'public, max-age=31536000, immutable')

      const flac = await fetch(`http://127.0.0.1:${hub.port}/music/grand/102-1.flac`)
      assert.equal(flac.status, 200)
      assert.equal(flac.headers.get('content-type'), 'audio/flac')
      assert.equal(flac.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    } finally {
      await hub.close()
    }
  } finally {
    rmSync(tempDist, { recursive: true, force: true })
  }
})
