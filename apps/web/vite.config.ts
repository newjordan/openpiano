import { extname, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const root = resolve(import.meta.dirname, '../..')

const PREVIEW_IMMUTABLE_RE =
  /^\/(assets\/.*|music\/grand\/.*\.flac|music\/classics\/.*\.mid|stage\/.*\.(webp|dat)|.*\.wasm)$/

const PREVIEW_MIME_OVERRIDES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.flac': 'audio/flac',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.dat': 'application/octet-stream',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

function previewServingHeaders(): Plugin {
  return {
    name: 'openpiano-preview-headers',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '/').split('?')[0]
        const ext = extname(pathname).toLowerCase()
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
        res.setHeader('X-Frame-Options', 'DENY')
        const overrideMime = PREVIEW_MIME_OVERRIDES[ext]
        if (overrideMime) res.setHeader('Content-Type', overrideMime)
        if (PREVIEW_IMMUTABLE_RE.test(pathname)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
          if (ext === '.js' || ext === '.mjs') {
            res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
          }
        } else if (!ext || ext === '.html') {
          res.setHeader('Cache-Control', 'no-cache')
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
          res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
        }
        next()
      })
    },
  }
}

export default defineConfig(({ mode }) => ({
  cacheDir: resolve(root, 'node_modules/.openpiano/' + mode),
  base: '/',
  publicDir: resolve(root, 'public'),
  plugins: [previewServingHeaders()],
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    license: { fileName: 'third-party.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three\/build\/three\.core\.js/ },
            { name: 'three-renderer', test: /three\/build\/three\.module\.js/ },
            { name: 'score-catalog', test: /packages\/score\/src\/catalogue\// },
            { name: 'vendor', test: /node_modules\/(lucide|@vercel\/analytics)\// },
          ],
        },
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
    },
  },
  server: {
    host: '127.0.0.1',
    fs: {
      allow: [root],
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/.work/**',
        '**/.venv/**',
        '**/exports/**',
      ],
    },
    watch: {
      ignored: [
        '**/.work/**',
        '**/.venv/**',
        '**/exports/**',
        '**/art/**/*.py',
        '**/art/**/__pycache__/**',
      ],
    },
  },
  optimizeDeps: { noDiscovery: true, include: ['lucide', 'three', 'mediabunny'] },
}))
