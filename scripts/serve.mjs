import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { createGzip } from 'node:zlib'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.flac': 'audio/flac',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.dat': 'application/octet-stream',
}

const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.wasm',
  '.svg',
  '.xml',
  '.md',
  '.txt',
  '.tsv',
  '.webmanifest',
])

const PIECE_ROUTE_RE =
  /^\/piece\/(00[1-9]|0[1-9][0-9]|[12][0-9]{2}|3[0-2][0-9]|33[0-2])(?:-[a-z0-9-]+)?\/?$/
const PAGE_ROUTE_RE = /^\/(about|docs|contact|privacy)\/?$/
const IMMUTABLE_PATH_RE =
  /^\/(assets\/.*|music\/grand\/.*\.flac|music\/classics\/.*\.mid|stage\/.*\.(webp|dat)|.*\.wasm)$/
const PUBLIC_CORS_RE = /^\/(openapi\.json|\.well-known\/.*\.json)$/
const PUBLIC_CARD_RE =
  /^\/(og-image\.jpg|icon-512\.png|apple-touch-icon\.png|mark\.svg|robots\.txt|sitemap\.xml|site\.webmanifest|openapi\.json|\.well-known\/.*|.*\.md)$/

function resolvePort(raw) {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw Error(`Invalid port "${raw}". Expected an integer between 0 and 65535.`)
  }
  return port
}

function acceptsMarkdown(accept) {
  return typeof accept === 'string' && /text\/markdown/i.test(accept)
}

function acceptsJson(accept) {
  return typeof accept === 'string' && /application\/json/i.test(accept)
}

function acceptsGzip(acceptEncoding) {
  return typeof acceptEncoding === 'string' && /\bgzip\b/i.test(acceptEncoding)
}

function parseByteRange(rangeHeader, size) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=')) return null
  const spec = rangeHeader.slice(6).split(',')[0]?.trim()
  if (!spec) return null
  const dash = spec.indexOf('-')
  if (dash < 0) return null
  const startRaw = spec.slice(0, dash).trim()
  const endRaw = spec.slice(dash + 1).trim()
  let start
  let end
  if (!startRaw) {
    const suffix = Number(endRaw)
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(startRaw)
    end = endRaw ? Number(endRaw) : size - 1
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end) {
      return 'invalid'
    }
    end = Math.min(end, size - 1)
  }
  if (start >= size) return 'unsatisfiable'
  return { start, end }
}

function resolveCandidate(distDir, rel) {
  const full = resolve(distDir, rel)
  const relPath = relative(distDir, full)
  if (relPath.startsWith('..') || isAbsolute(relPath)) return { forbidden: true }
  try {
    let target = full
    let st = statSync(target)
    if (st.isDirectory()) {
      target = join(target, 'index.html')
      st = statSync(target)
    }
    if (!st.isFile()) return null
    return { path: target, stat: st }
  } catch {
    return null
  }
}

function buildHeaders(pathname, ext, stat) {
  const mime = MIME_TYPES[ext] ?? 'application/octet-stream'
  const isHtml = ext === '.html'
  const isImmutable = IMMUTABLE_PATH_RE.test(pathname)
  const headers = {
    'content-type': mime,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'DENY',
    'accept-ranges': 'bytes',
    etag: `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`,
    'last-modified': stat.mtime.toUTCString(),
  }

  if (isHtml) {
    headers['cache-control'] = 'no-cache'
    headers['cross-origin-opener-policy'] = 'same-origin'
    headers['cross-origin-embedder-policy'] = 'credentialless'
    headers['cross-origin-resource-policy'] = 'same-origin'
    headers.vary = 'Accept, Accept-Encoding'
  } else if (isImmutable) {
    headers['cache-control'] = 'public, max-age=31536000, immutable'
    headers['cross-origin-resource-policy'] = 'same-origin'
    if (ext === '.js' || ext === '.mjs') {
      headers['cross-origin-embedder-policy'] = 'credentialless'
    }
    if (COMPRESSIBLE.has(ext)) headers.vary = 'Accept-Encoding'
  } else if (PUBLIC_CARD_RE.test(pathname)) {
    headers['cache-control'] = 'public, max-age=3600'
    headers['cross-origin-resource-policy'] = 'cross-origin'
    headers.vary = ext === '.md' ? 'Accept, Accept-Encoding' : 'Accept-Encoding'
    if (PUBLIC_CORS_RE.test(pathname)) headers['access-control-allow-origin'] = '*'
  } else {
    headers['cache-control'] = 'public, max-age=3600'
    headers['cross-origin-resource-policy'] = 'same-origin'
    if (COMPRESSIBLE.has(ext)) headers.vary = 'Accept-Encoding'
  }

  return headers
}

/**
 * Create a lightweight production static server for OpenPiano's `dist/` output.
 * Mirrors production cache, MIME, security, COOP/COEP, content negotiation, and
 * range-streaming semantics for both localhost development and containers.
 */
export function createStaticServer({
  distDir = resolve(import.meta.dirname, '../dist'),
  host = process.env.HOST || '0.0.0.0',
  port = resolvePort(process.env.PORT ?? '4173'),
} = {}) {
  const root = resolve(distDir)
  if (!existsSync(join(root, 'index.html'))) {
    throw Error(`Missing built app at ${root}. Run "pnpm build" before serving.`)
  }

  const server = createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        allow: 'GET, HEAD',
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
      })
      res.end('Method Not Allowed')
      return
    }

    let url
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1')
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }

    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Malformed URL encoding')
      return
    }

    if (pathname === '/healthz') {
      const body = JSON.stringify({ ok: true })
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(method === 'HEAD' ? undefined : body)
      return
    }

    const accept = req.headers.accept
    let rel
    if (pathname === '/') {
      rel = acceptsMarkdown(accept) ? 'index.md' : 'index.html'
    } else if (PIECE_ROUTE_RE.test(pathname)) {
      rel = 'index.html'
    } else {
      const pageMatch = pathname.match(PAGE_ROUTE_RE)
      if (pageMatch) {
        rel = acceptsMarkdown(accept) ? `${pageMatch[1]}.md` : `${pageMatch[1]}/index.html`
      } else {
        rel = pathname.replace(/^\/+/, '')
      }
    }

    let status = 200
    let target = resolveCandidate(root, rel)
    if (target && 'forbidden' in target) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }

    if (!target) {
      status = 404
      const fallback = acceptsMarkdown(accept)
        ? '404.md'
        : acceptsJson(accept)
          ? '404.json'
          : '404.html'
      target = resolveCandidate(root, fallback)
      if (!target || 'forbidden' in target) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(method === 'HEAD' ? undefined : 'Not Found')
        return
      }
    }

    const { path: filePath, stat } = target
    const ext = extname(filePath).toLowerCase()
    const headers = buildHeaders(pathname, ext, stat)

    if (status === 200 && req.headers['if-none-match'] === headers.etag) {
      res.writeHead(304, headers)
      res.end()
      return
    }

    const range = status === 200 ? parseByteRange(req.headers.range, stat.size) : null
    if (range === 'invalid') {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Invalid Range header')
      return
    }
    if (range === 'unsatisfiable') {
      res.writeHead(416, {
        'content-range': `bytes */${stat.size}`,
        'x-content-type-options': 'nosniff',
      })
      res.end()
      return
    }

    if (range) {
      const chunkLen = range.end - range.start + 1
      res.writeHead(206, {
        ...headers,
        'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
        'content-length': chunkLen,
      })
      if (method === 'HEAD') {
        res.end()
        return
      }
      const stream = createReadStream(filePath, { start: range.start, end: range.end })
      stream.on('error', () => res.destroy())
      stream.pipe(res)
      return
    }

    const useGzip =
      method === 'GET' &&
      COMPRESSIBLE.has(ext) &&
      stat.size >= 512 &&
      acceptsGzip(req.headers['accept-encoding'])
    if (useGzip) {
      res.writeHead(status, {
        ...headers,
        'content-encoding': 'gzip',
        vary: headers.vary ?? 'Accept-Encoding',
      })
      const stream = createReadStream(filePath)
      const gzip = createGzip({ level: 6 })
      stream.on('error', () => res.destroy())
      gzip.on('error', () => res.destroy())
      stream.pipe(gzip).pipe(res)
      return
    }

    res.writeHead(status, {
      ...headers,
      'content-length': stat.size,
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(filePath)
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  })

  return {
    server,
    start: () =>
      new Promise((resolveStart, rejectStart) => {
        server.once('error', rejectStart)
        server.listen(port, host, () => {
          server.off('error', rejectStart)
          const addr = server.address()
          const boundPort = typeof addr === 'object' && addr ? addr.port : port
          resolveStart({ host, port: boundPort })
        })
      }),
    close: () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      }),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const rawArgs = process.argv.slice(2)
  const { values } = parseArgs({
    args: rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs,
    strict: true,
    allowPositionals: false,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      dir: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (values.help) {
    process.stdout.write(
      [
        'Usage: node scripts/serve.mjs [options]',
        '',
        'Serve the built OpenPiano static bundle (dist/) with production cache,',
        'MIME, range-streaming, and security headers.',
        '',
        'Options:',
        '  --host <ip>    Bind address (default: HOST env or 0.0.0.0)',
        '  --port <n>     Listen port (default: PORT env or 4173)',
        '  --dir <path>   Static directory (default: dist/)',
        '  -h, --help     Show this help text',
        '',
      ].join('\n'),
    )
    process.exit(0)
  }

  const host = values.host ?? (process.env.HOST || '0.0.0.0')
  const port = resolvePort(values.port ?? process.env.PORT ?? '4173')
  const distDir = values.dir ? resolve(values.dir) : resolve(import.meta.dirname, '../dist')
  const instance = createStaticServer({ distDir, host, port })
  const info = await instance.start()
  const displayHost = info.host === '0.0.0.0' || info.host === '::' ? '127.0.0.1' : info.host
  process.stdout.write(
    `OpenPiano production server listening on http://${displayHost}:${info.port}/\n`,
  )
  if (info.host === '0.0.0.0') {
    process.stdout.write(`Bound interface: http://0.0.0.0:${info.port}/ (container-ready)\n`)
  }

  let closing = false
  const shutdown = () => {
    if (closing) return
    closing = true
    void instance.close().then(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
