import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { WebSocket, WebSocketServer } from 'ws'
import { DEFAULT_MCP_BRIDGE_PORT } from '@openpiano/agent'
import type { ToolResult } from '@openpiano/agent'
import { OPENPIANO_VERSION } from './bridge-types'
import type { BridgeExecutor, BridgeStatus, TabInfo } from './bridge-types'
import { createOpenPianoMcpServer } from './server'

const CALL_TIMEOUT_MS = 45_000
const MAX_RPC_BODY_BYTES = 16 * 1024 * 1024 // 16 MiB (handles large base64 MIDI files)
const MAX_MCP_SESSIONS = 64
const MCP_SESSION_TTL_MS = 30 * 60_000
const DEFAULT_REMOTE_ORIGINS = ['https://openpiano.net', 'https://www.openpiano.net'] as const

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.flac': 'audio/flac',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.txt': 'text/plain; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.dat': 'application/octet-stream',
}

const IMMUTABLE_STATIC_RE =
  /^\/(assets\/.*|music\/grand\/.*\.flac|music\/classics\/.*\.mid|stage\/.*\.(webp|dat)|.*\.wasm)$/

interface ConnectedTab {
  socket: WebSocket
  info: TabInfo
  alive: boolean
}

interface PendingCall {
  resolve: (result: ToolResult) => void
  timer: ReturnType<typeof setTimeout>
  socket: WebSocket
}

interface HttpMcpSession {
  server: McpServer
  transport: StreamableHTTPServerTransport
  lastUsedAt: number
}

export interface BridgeHubOptions {
  host?: string
  port?: number
  /** Directory containing built static web files (optional, e.g. repo `dist/`). */
  staticDir?: string
  /** Additional origins permitted to open WebSocket bridge connections. */
  allowOrigins?: string[]
  /** When true, only allow loopback origins (disables default https://openpiano.net pairing). */
  localOnly?: boolean
}

export function formatHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function isLoopbackName(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    hostname === '::1'
  )
}

function isAllowedHostHeader(hostHeader: string | undefined, boundHost: string): boolean {
  if (!hostHeader) return true
  try {
    const parsed = new URL(`http://${hostHeader}`)
    return isLoopbackName(parsed.hostname) || parsed.hostname === formatHost(boundHost)
  } catch {
    return false
  }
}

function isAllowedOrigin(
  origin: string | undefined,
  extra: readonly string[],
  localOnly: boolean,
): boolean {
  if (!origin) return true // Non-browser clients / tests
  if (extra.includes(origin)) return true
  if (!localOnly && (DEFAULT_REMOTE_ORIGINS as readonly string[]).includes(origin)) return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return isLoopbackName(parsed.hostname)
  } catch {
    return false
  }
}

class HttpBodyError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    total += buf.length
    if (total > MAX_RPC_BODY_BYTES) throw new HttpBodyError(413, 'Request body too large.')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpBodyError(400, 'Invalid JSON body.')
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  })
  res.end(data)
}

/**
 * Local loopback HTTP + WebSocket bridge hub.
 *
 * Hosts:
 * - `WS  /ws`      Live OpenPiano browser tabs (zero-config on localhost)
 * - `ANY /mcp`     MCP Streamable HTTP transport for HTTP MCP clients
 * - `POST /rpc`    Internal loopback RPC so multiple stdio MCP servers share one hub
 * - `GET /health`  Health & connected tab inventory
 * - `GET /*`       Optional static hosting of built OpenPiano `dist/`
 */
export class BridgeHub implements BridgeExecutor {
  private readonly host: string
  private readonly requestedPort: number
  private readonly staticDir: string | undefined
  private readonly allowOrigins: string[]
  private readonly localOnly: boolean
  private readonly tabs = new Map<string, ConnectedTab>()
  private readonly pending = new Map<string, PendingCall>()
  private readonly mcpSessions = new Map<string, HttpMcpSession>()
  private readonly server: HttpServer
  private readonly wss: WebSocketServer
  private heartbeat: ReturnType<typeof setInterval> | undefined
  private boundPort: number

  constructor(options: BridgeHubOptions = {}) {
    this.host = options.host ?? '127.0.0.1'
    this.requestedPort = options.port ?? DEFAULT_MCP_BRIDGE_PORT
    this.boundPort = this.requestedPort
    this.staticDir =
      options.staticDir && existsSync(join(options.staticDir, 'index.html'))
        ? resolve(options.staticDir)
        : undefined
    this.allowOrigins = options.allowOrigins ?? []
    this.localOnly = options.localOnly ?? false

    this.server = createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : 'Internal server error.',
          })
        }
      })
    })

    this.wss = new WebSocketServer({ noServer: true })
    this.server.on('upgrade', (req, socket, head) => {
      if (!isAllowedHostHeader(req.headers.host, this.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
        socket.destroy()
        return
      }
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://${formatHost(this.host)}`)
      } catch {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
        socket.destroy()
        return
      }
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
        socket.destroy()
        return
      }
      const origin = req.headers.origin
      if (!isAllowedOrigin(origin, this.allowOrigins, this.localOnly)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.registerSocket(ws)
      })
    })
  }

  get port(): number {
    return this.boundPort
  }

  get bridgeUrl(): string {
    return `ws://${formatHost(this.host)}:${this.boundPort}/ws`
  }

  get mcpUrl(): string {
    return `http://${formatHost(this.host)}:${this.boundPort}/mcp`
  }

  get appUrl(): string | undefined {
    if (!this.staticDir) return undefined
    const query = this.boundPort === DEFAULT_MCP_BRIDGE_PORT ? '' : `?mcp=${this.boundPort}`
    return `http://${formatHost(this.host)}:${this.boundPort}/${query}`
  }

  async start(): Promise<void> {
    await new Promise<void>((resolveStart, rejectStart) => {
      this.server.once('error', rejectStart)
      this.server.listen(this.requestedPort, this.host, () => {
        this.server.off('error', rejectStart)
        const address = this.server.address() as AddressInfo | null
        if (address) this.boundPort = address.port
        resolveStart()
      })
    })
    this.heartbeat = setInterval(() => {
      for (const [id, tab] of this.tabs) {
        if (!tab.alive) {
          tab.socket.terminate()
          this.removeTab(id)
          continue
        }
        tab.alive = false
        try {
          tab.socket.send(JSON.stringify({ type: 'ping', ts: Date.now() }))
        } catch {
          this.removeTab(id)
        }
      }
    }, 25_000)
    this.heartbeat.unref()
  }

  async status(): Promise<BridgeStatus> {
    return {
      app: 'openpiano-mcp',
      version: OPENPIANO_VERSION,
      bridgeUrl: this.bridgeUrl,
      mcpUrl: this.mcpUrl,
      ...(this.appUrl ? { appUrl: this.appUrl } : {}),
      connectedTabs: this.tabs.size,
      tabs: [...this.tabs.values()].map((t) => ({ ...t.info })),
    }
  }

  async callTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
    const target = this.pickActiveTab()
    if (!target) {
      const targetHint = this.appUrl
        ? `Open ${this.appUrl} (or your running OpenPiano dev page) in a browser tab`
        : 'Open your running OpenPiano page (e.g. `pnpm dev`) in a browser tab'
      return {
        ok: false,
        connected: false,
        bridge_url: this.bridgeUrl,
        ...(this.appUrl ? { app_url: this.appUrl } : {}),
        error:
          `No OpenPiano browser tab is connected to the MCP bridge. ${targetHint}; ` +
          `it connects automatically to ${this.bridgeUrl}.`,
      }
    }

    const id = randomUUID()
    return new Promise<ToolResult>((resolveCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolveCall({
          ok: false,
          error: `Timed out waiting for OpenPiano browser tab to respond to "${name}".`,
        })
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, { resolve: resolveCall, timer, socket: target.socket })
      try {
        target.socket.send(JSON.stringify({ type: 'call', id, name, input }))
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        this.removeTab(target.info.tabId)
        resolveCall({
          ok: false,
          error: 'Lost connection to the OpenPiano browser tab. Retry once the tab reconnects.',
        })
      }
    })
  }

  async close(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = undefined
    }
    for (const [, call] of this.pending) {
      clearTimeout(call.timer)
      call.resolve({ ok: false, error: 'Bridge server shut down.' })
    }
    this.pending.clear()
    for (const [, tab] of this.tabs) {
      try {
        tab.socket.terminate()
      } catch {
        // Ignore close errors.
      }
    }
    this.tabs.clear()
    for (const [, session] of this.mcpSessions) {
      await session.transport.close().catch(() => {})
      await session.server.close().catch(() => {})
    }
    this.mcpSessions.clear()
    await new Promise<void>((done) => this.wss.close(() => done()))
    await new Promise<void>((done) => {
      this.server.close(() => done())
      this.server.closeAllConnections?.()
    })
  }

  private pickActiveTab(): ConnectedTab | undefined {
    let best: ConnectedTab | undefined
    for (const tab of this.tabs.values()) {
      if (tab.socket.readyState !== WebSocket.OPEN) continue
      if (!best) {
        best = tab
        continue
      }
      const rank = (t: ConnectedTab) =>
        (t.info.focused ? 4 : 0) + (t.info.visibility === 'visible' ? 2 : 0)
      const diff = rank(tab) - rank(best)
      if (diff > 0 || (diff === 0 && tab.info.lastActiveAt > best.info.lastActiveAt)) {
        best = tab
      }
    }
    return best
  }

  private registerSocket(ws: WebSocket) {
    let tabId = 'tab-' + randomUUID().slice(0, 8)
    const now = new Date().toISOString()
    const entry: ConnectedTab = {
      socket: ws,
      alive: true,
      info: {
        tabId,
        url: '',
        title: 'OpenPiano',
        visibility: 'visible',
        focused: true,
        connectedAt: now,
        lastActiveAt: now,
      },
    }
    this.tabs.set(tabId, entry)

    ws.on('message', (data) => {
      entry.alive = true
      const raw = typeof data === 'string' ? data : data.toString('utf8')
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(raw) as Record<string, unknown>
      } catch {
        return
      }
      if (msg.type === 'pong') return
      if (msg.type === 'hello' || msg.type === 'status') {
        const nextId = typeof msg.tabId === 'string' && msg.tabId ? msg.tabId : tabId
        if (nextId !== tabId) {
          if (this.tabs.get(tabId)?.socket === ws) this.tabs.delete(tabId)
          const existing = this.tabs.get(nextId)
          if (existing && existing.socket !== ws) {
            try {
              existing.socket.close()
            } catch {
              // Ignore close errors.
            }
          }
          tabId = nextId
          entry.info.tabId = tabId
          this.tabs.set(tabId, entry)
        }
        if (typeof msg.url === 'string') entry.info.url = msg.url
        if (typeof msg.title === 'string') entry.info.title = msg.title
        if (typeof msg.visibility === 'string') entry.info.visibility = msg.visibility
        if (typeof msg.focused === 'boolean') entry.info.focused = msg.focused
        entry.info.lastActiveAt = new Date().toISOString()
        return
      }
      if (msg.type === 'result' && typeof msg.id === 'string') {
        const pending = this.pending.get(msg.id)
        if (!pending || pending.socket !== ws) return
        clearTimeout(pending.timer)
        this.pending.delete(msg.id)
        entry.info.lastActiveAt = new Date().toISOString()
        const result =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as ToolResult)
            : { ok: false, error: 'Malformed tool result from browser tab.' }
        pending.resolve(result)
      }
    })

    ws.on('close', () => this.removeTab(tabId, ws))
    ws.on('error', () => this.removeTab(tabId, ws))
  }

  private removeTab(tabId: string, ws?: WebSocket) {
    const current = this.tabs.get(tabId)
    if (ws && current && current.socket !== ws) return
    const socket = ws ?? current?.socket
    if (!ws || current?.socket === ws) this.tabs.delete(tabId)
    if (!socket) return
    for (const [id, call] of this.pending) {
      if (call.socket !== socket) continue
      clearTimeout(call.timer)
      this.pending.delete(id)
      call.resolve({
        ok: false,
        error: 'The OpenPiano browser tab disconnected before finishing the request.',
      })
    }
  }

  private pruneMcpSessions() {
    const now = Date.now()
    for (const [id, session] of this.mcpSessions) {
      if (now - session.lastUsedAt > MCP_SESSION_TTL_MS) {
        this.mcpSessions.delete(id)
        void session.transport.close().catch(() => {})
        void session.server.close().catch(() => {})
      }
    }
    while (this.mcpSessions.size >= MAX_MCP_SESSIONS) {
      const oldest = this.mcpSessions.keys().next().value
      if (!oldest) break
      const session = this.mcpSessions.get(oldest)
      this.mcpSessions.delete(oldest)
      if (session) {
        void session.transport.close().catch(() => {})
        void session.server.close().catch(() => {})
      }
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedHostHeader(req.headers.host, this.host)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host.' })
      return
    }
    const url = new URL(req.url ?? '/', `http://${formatHost(this.host)}:${this.boundPort}`)

    if (url.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, await this.status())
      return
    }

    if (url.pathname === '/rpc' && req.method === 'POST') {
      // Internal loopback RPC is strictly for local non-browser MCP proxies; reject browser CSRF.
      if (req.headers.origin) {
        sendJson(res, 403, {
          ok: false,
          error: 'Browser cross-origin requests to /rpc are forbidden.',
        })
        return
      }
      const ct = String(req.headers['content-type'] ?? '').toLowerCase()
      if (!ct.startsWith('application/json')) {
        sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.' })
        return
      }
      let rawBody: unknown
      try {
        rawBody = await readJsonBody(req)
      } catch (err) {
        const status = err instanceof HttpBodyError ? err.status : 400
        sendJson(res, status, {
          ok: false,
          error: err instanceof Error ? err.message : 'Invalid request body.',
        })
        return
      }
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object.' })
        return
      }
      const body = rawBody as Record<string, unknown>
      if (typeof body.name !== 'string') {
        sendJson(res, 400, { ok: false, error: 'Missing tool `name`.' })
        return
      }
      const input =
        body.input && typeof body.input === 'object' && !Array.isArray(body.input)
          ? (body.input as Record<string, unknown>)
          : {}
      const result = await this.callTool(body.name, input)
      sendJson(res, 200, result)
      return
    }

    if (url.pathname === '/mcp') {
      await this.handleMcpHttp(req, res)
      return
    }

    if (this.staticDir && (req.method === 'GET' || req.method === 'HEAD')) {
      this.serveStatic(url.pathname, req.method === 'HEAD', res)
      return
    }

    sendJson(res, 404, {
      ok: false,
      error: 'Not found.',
      endpoints: { health: '/health', mcp: '/mcp', ws: '/ws' },
    })
  }

  private async handleMcpHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin
    if (origin && !isAllowedOrigin(origin, this.allowOrigins, this.localOnly)) {
      sendJson(res, 403, { error: 'Forbidden origin.' })
      return
    }
    if (origin) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('vary', 'Origin')
      res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS')
      res.setHeader(
        'access-control-allow-headers',
        'content-type, accept, mcp-session-id, mcp-protocol-version',
      )
      res.setHeader('access-control-expose-headers', 'mcp-session-id, mcp-protocol-version')
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const headerSession = req.headers['mcp-session-id']
    const sessionId = Array.isArray(headerSession) ? headerSession[0] : headerSession

    if (sessionId) {
      const existing = this.mcpSessions.get(sessionId)
      if (!existing) {
        sendJson(res, 404, {
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Session not found.' },
          id: null,
        })
        return
      }
      existing.lastUsedAt = Date.now()
      // Refresh Map order so pruneMcpSessions evicts the least-recently-used session.
      this.mcpSessions.delete(sessionId)
      this.mcpSessions.set(sessionId, existing)
      await existing.transport.handleRequest(req, res)
      return
    }

    if (req.method !== 'POST') {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: missing mcp-session-id header.' },
        id: null,
      })
      return
    }

    this.pruneMcpSessions()
    let initialized = false
    const mcpServer = createOpenPianoMcpServer(this)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        initialized = true
        this.mcpSessions.set(id, { server: mcpServer, transport, lastUsedAt: Date.now() })
      },
    })
    transport.onclose = () => {
      if (transport.sessionId) this.mcpSessions.delete(transport.sessionId)
      void mcpServer.close().catch(() => {})
    }
    await mcpServer.connect(transport)
    try {
      await transport.handleRequest(req, res)
    } finally {
      if (!initialized) {
        await transport.close().catch(() => {})
        await mcpServer.close().catch(() => {})
      }
    }
  }

  private serveStatic(pathname: string, headOnly: boolean, res: ServerResponse) {
    if (!this.staticDir) return
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      sendJson(res, 400, { error: 'Malformed URL encoding.' })
      return
    }
    const isPieceRoute =
      /^\/piece\/(00[1-9]|0[1-9][0-9]|[12][0-9]{2}|3[0-2][0-9]|33[0-2])(?:-[a-z0-9-]+)?\/?$/.test(
        decoded,
      )
    const rel = decoded === '/' || isPieceRoute ? 'index.html' : decoded.replace(/^\/+/, '')
    const full = resolve(this.staticDir, rel)
    const relPath = relative(this.staticDir, full)
    // Prevent path traversal outside dist/ on both POSIX and Windows.
    if (relPath.startsWith('..') || isAbsolute(relPath)) {
      sendJson(res, 403, { error: 'Forbidden.' })
      return
    }
    let filePath = full
    try {
      const st = statSync(filePath)
      if (st.isDirectory()) filePath = join(filePath, 'index.html')
      const finalStat = statSync(filePath)
      if (!finalStat.isFile()) {
        sendJson(res, 404, { error: 'File not found.' })
        return
      }
      const ext = extname(filePath).toLowerCase()
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream'
      const headers: Record<string, string | number> = {
        'content-type': mime,
        'content-length': finalStat.size,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'cache-control': IMMUTABLE_STATIC_RE.test(decoded)
          ? 'public, max-age=31536000, immutable'
          : ext === '.html'
            ? 'no-cache'
            : 'public, max-age=3600',
      }
      if (ext === '.html') {
        headers['cross-origin-opener-policy'] = 'same-origin'
        headers['cross-origin-embedder-policy'] = 'credentialless'
      }
      res.writeHead(200, headers)
      if (headOnly) {
        res.end()
        return
      }
      const stream = createReadStream(filePath)
      stream.on('error', () => {
        if (!res.headersSent) sendJson(res, 500, { error: 'Could not read static file.' })
        else res.destroy()
      })
      stream.pipe(res)
    } catch {
      sendJson(res, 404, { error: 'File not found.' })
    }
  }
}
