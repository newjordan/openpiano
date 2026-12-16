<div align="center">

<img src="public/mark.svg" alt="OpenPiano" width="52" height="52" />

# OpenPiano

**Watch and hear any piano MIDI file played on an open-front upright piano in your browser.**

[Play Live at openpiano.net](https://openpiano.net) · [npm (`openpiano`)](https://www.npmjs.com/package/openpiano) · [Documentation](https://openpiano.net/docs) · [OpenAPI Spec](https://openpiano.net/openapi.json) · [llms.txt](https://openpiano.net/llms.txt)

<br />

<img src="docs/media/demo.avif" alt="OpenPiano playing Beethoven's Für Elise with animated hands, keys, and upright hammers" width="860" />

</div>

<br />

Drop a Standard MIDI File into the window, or pick from 332 built-in classical piano works, and OpenPiano performs it in real time. Every key dip, wooden wippen, felt hammer throw, wrist arc, and finger placement runs straight from the score and stays locked to the 48 kHz audio clock.

Nothing leaves your machine. MIDI parsing, fingering planning, audio synthesis, and even 4K video export happen locally in your browser.

> **Hands-Research Fork (`newjordan/openpiano`)**: This MIT-licensed fork of [`qiao/openpiano`](https://github.com/qiao/openpiano) integrates articulated piano-hand kinematics from [`newjordan/hands-research-oss`](https://github.com/newjordan/hands-research-oss) — contact-aware distal arch coupling, convex reach-envelope phrase resolution, natural white-key depth settling, leap-damped wrist/pad motion, inter-hand thumb clearance, and quiet free-digit composure (original composure work also submitted upstream in [`qiao/openpiano#4`](https://github.com/qiao/openpiano/pull/4)), alongside production static serving (`pnpm serve`).

---

## Highlights

- **Open-front upright mechanics.** All 88 keys drive individual levers, wippens, and felt hammers across six calibrated studio camera angles, plus an automatic **Auto** camera mode that cuts with the phrasing, pitch range, and rests of the music.
- **Biomechanical two-hand fingering.** A dynamic-programming fingering solver runs in a Web Worker to assign natural left- and right-hand fingers across chords, scales, and arpeggios, feeding smooth wrist splines and collision-free hand inverse kinematics.
- **48 kHz lossless studio piano audio.** Powered by 550 lossless 16-bit stereo FLAC recordings from Accurate-Salamander Grand Piano V6.3 across 16 velocity layers, per-key tuning, three-layer sympathetic string release resonances, and chromatic key and pedal mechanics.
- **332 classical works built in.** Browse works by 25 composers including Bach, Beethoven, Brahms, Chopin, Debussy, Liszt, Mozart, Rachmaninoff, Schubert, Schumann, and Tchaikovsky.
- **Local 4K video export.** Render offline 48 kHz stereo audio and multi-exposure motion-blurred 3D frames into downloadable MP4 (H.264/AAC) or WebM (VP9/Opus) files at 720p, 1080p, or 4K (24, 30, or 60 fps) using browser WebCodecs.
- **Playable by AI agents.** Exposes eight tools over [WebMCP](https://webmachinelearning.github.io/webmcp/) in the browser and [MCP](https://modelcontextprotocol.io/) over stdio or Streamable HTTP, so an assistant can play notes, chords, ABC compositions, or classical pieces live.

---

## Camera Views & Modes

<table>
  <tr>
    <td width="50%">
      <img src="docs/media/treble.jpg" alt="Treble camera view playing Beethoven's Moonlight Sonata" />
      <br />
      <sub><strong>Treble stage.</strong> Warm key-lit view down the keyboard and exposed upright hammer rail.</sub>
    </td>
    <td width="50%">
      <img src="docs/media/overhead.jpg" alt="Overhead 88-key camera view playing Chopin's Ballade No. 1" />
      <br />
      <sub><strong>Overhead 88-key view.</strong> Full keyboard framing for studying hand posture and fingering.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/media/pov.jpg" alt="First-person pianist POV playing Debussy's Clair de lune" />
      <br />
      <sub><strong>First-person POV.</strong> Look down at the keys and action from the pianist's bench.</sub>
    </td>
    <td width="50%">
      <img src="docs/media/agent.jpg" alt="Agent mode on Bass camera view playing a jazz chord turnaround" />
      <br />
      <sub><strong>Agent mode (Bass angle).</strong> Minimal distraction-free stage whenever an AI agent takes over the piano.</sub>
    </td>
  </tr>
</table>

---

## Quick Start

Requires Node.js 22.12+, pnpm 10, and a WebGL 2 browser (tested with Node.js 24.10, pnpm 10.8, and Chrome).

```sh
pnpm install
pnpm dev
```

Open the local URL Vite prints. OpenPiano loads a familiar piece (such as _Für Elise_ or _Clair de lune_) without autoplaying; press **Space** or click **Play** to begin, or drag any `.mid`, `.midi`, or `.kar` file anywhere onto the window.

### Keyboard Shortcuts

| Key              | Action                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `Space`          | Play or pause                                                                               |
| `Left` / `Right` | Seek backward or forward 5 seconds                                                          |
| `Home`           | Jump back to the start                                                                      |
| `L`              | Open the 332-piece library search                                                           |
| `C`              | Cycle cameras (`Auto`, `Treble`, `Bass`, `Key level`, `Action`, `Overhead`, `First person`) |
| `H`              | Show or hide the hands (keys and hammers keep moving)                                       |
| `W`              | Toggle 16:9 full height and 21:9 cinema frame                                               |
| `N` / `P`        | Next piece, or restart / previous piece                                                     |
| `M`              | Mute or restore volume                                                                      |
| `F`              | Toggle full screen                                                                          |

During playback, the controls fade out once the pointer rests, leaving only the subtle OpenPiano watermark. Move the pointer or press any key to bring the bar back.

---

## Let an AI Agent Play the Piano (WebMCP & MCP)

OpenPiano lets AI agents perform directly on the 3D piano through both in-browser **WebMCP** and external **MCP** clients (Claude Code, Claude Desktop, Cursor, Antigravity, and others).

```text
external MCP agent (stdio / HTTP) -> @openpiano/mcp -(WS :4177)-+
in-browser agent (WebMCP) ---------> document.modelContext -----+-> tool -> player
page script -----------------------> window.openPiano ----------+
```

### Live Player Tools

| Tool               | What it does                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `play_notes`       | Play note names (`"C4"`, `"F#3"`, `"Bb4"`) or MIDI pitches (`21-108`) as a melody, chord, or arpeggio               |
| `play_chord`       | Play named chords (`"Cmaj7"`, `"F#m7b5"`, `"C/E"`) or progressions (`["Dm7", "G7", "Cmaj7"]`) with two-hand voicing |
| `play_music`       | Perform full two-hand scores via ABC notation, exact timed notes (with optional pedals), or base64 MIDI             |
| `find_pieces`      | Search the 332-piece classical library by composer or title                                                         |
| `play_piece`       | Load and play a work from the library by ID                                                                         |
| `control_playback` | Play, pause, restart, or seek to a timestamp                                                                        |
| `configure_player` | Set camera, speed (`0.25-2`), volume, mute, hands visibility, or 21:9 cinema frame                                  |
| `get_player_state` | Read active piece metadata, playback time, and player settings                                                      |

### Connect an External MCP Client (Zero-Clone CLI)

Install nothing and add the published [`openpiano`](https://www.npmjs.com/package/openpiano) CLI directly to Claude Desktop, Claude Code, Cursor, Antigravity, or any MCP client:

```json
{
  "mcpServers": {
    "openpiano": {
      "command": "npx",
      "args": ["-y", "openpiano"]
    }
  }
}
```

Then launch OpenPiano as a standalone chromeless Chrome app window with `npx -y openpiano app` (or open [https://openpiano.net/?mcp=1](https://openpiano.net/?mcp=1) in any browser) to link the live 3D piano to your local MCP bridge on `ws://127.0.0.1:4177/ws`. You can also search the library or play chords straight from your terminal:

```sh
npx -y openpiano app --size 1440x860             # Standalone Chrome app window (no tab/URL bar)
npx -y openpiano mcp --http --app                # Start Streamable HTTP MCP + open standalone app
npx -y openpiano pieces chopin nocturne          # Search all 332 classical works
npx -y openpiano play "Dm9 | G13 | Cmaj9"        # Play a chord progression on a connected tab
```

Developing from a local repo checkout? `pnpm mcp` (stdio) and `pnpm mcp:http` (Streamable HTTP) run directly from source, and any tab on `localhost` or `127.0.0.1` auto-connects unless `?mcp=off` is set.

For remote read-only catalog search, composing guides, and prompts without running anything locally, point any Streamable HTTP MCP client at `https://openpiano.net/mcp`.

### Quick Examples

Play a jazz turnaround in the browser console or from a WebMCP agent:

```js
await window.openPiano.callTool('play_chord', {
  chords: ['Dm9', 'G13', 'Cmaj9'],
  style: 'arpeggio',
})
```

Write and perform a two-hand piece with ABC notation (`V:1` right hand, `V:2 clef=bass` left hand):

```js
await window.openPiano.callTool('play_music', {
  title: 'Evening Prelude',
  abc: `X:1
M:3/4
L:1/8
Q:1/4=96
K:C
V:1 clef=treble
E2 G2 c2 | B4 A2 | G2 e2 d2 | c6 |
V:2 clef=bass
C,4 G,2 | F,4 C2 | G,4 B,2 | C,6 |`,
})
```

Why ABC notation for LLMs? It avoids manual timestamp math, supports keys, accidentals, chords, tuplets, grace notes, repeats, and tempo changes, and uses roughly 6x fewer tokens than JSON note arrays (measured on a 72-note waltz with `o200k_base`):

| Format                      | Tokens |
| --------------------------- | ------ |
| `abc`                       | 235    |
| `midi_base64`               | 543    |
| `notes` (`unit: "beats"`)   | 1,165  |
| `notes` (`unit: "seconds"`) | 1,431  |

If a browser withholds audio before the user clicks the page, the tool still loads the score cleanly and returns `playing: false` with a prompt asking the user to click **Play**.

---

## Public Catalog API

The hosted site also exposes a read-only REST API documented by [openapi.json](https://openpiano.net/openapi.json) and supports `Accept: text/markdown` content negotiation across its pages.

```sh
curl "https://openpiano.net/api/v1/pieces?q=chopin+nocturne&limit=5"
curl -H "Accept: text/markdown" https://openpiano.net/
```

---

## Architecture

OpenPiano is structured as a pnpm workspace with strict unidirectional TypeScript project references (`tsc -b`):

```text
apps/web (@openpiano/web)        Composition root, HUD, Web Worker, WebCodecs video export
  ├── @openpiano/agent           Shared tool definitions, WebMCP registration, MCP bridge
  ├── @openpiano/stage           WebGL 2 upright piano, dual-quaternion skinning, lens pass
  │     └── @openpiano/motion    Action physics, wrist splines, hand/arm IK, camera director
  ├── @openpiano/audio           Progressively streamed lossless FLAC engine & offline DSP
  └── @openpiano/fingering       Biomechanical two-hand fingering planner
        └── @openpiano/score     Domain core: MIDI, ABC, chords, 332-piece catalogue
packages/mcp (@openpiano/mcp)    Node.js MCP server (stdio + Streamable HTTP) & WS bridge hub
packages/cli (openpiano)         Published npm CLI & zero-clone MCP binary (`npx -y openpiano`)
api/                             Vercel read-only catalog API & remote Streamable HTTP MCP
```

Under the hood, a MIDI file flows through four stages:

1. **Parse & plan (Web Worker):** Converts MIDI, ABC, or chords into note and pedal timelines, then runs the fingering planner off the main thread.
2. **Motion & physics:** Drives 88 key and hammer trajectories, monotone chord-cluster wrist splines, collision-free hand IK, and automatic camera cuts.
3. **WebGL 2 stage & lens:** Draws the piano action against Cycles-baked studio lightmaps, dual-quaternion skinned hands, precomputed cloth sleeves, soft Vogel-disk shadows, glossy key reflections, depth-of-field bokeh, bloom, and subtle studio dust.
4. **Audio & export:** Streams only the active playback window of lossless FLAC samples into Web Audio (backed by a shared LRU cache) and reuses identical EQ, room convolution, and limiting for offline MP4/WebM export.

---

## Build & Test

```sh
pnpm check         # Strict TypeScript project-reference check across all packages and tests
pnpm test          # Unit tests for score, fingering, motion, audio, agent, and MCP
pnpm test:browser  # Production build + full Playwright E2E, layout, WebMCP, and MCP suite
pnpm build         # Static production build into dist/
pnpm preview       # Serve dist/ locally with Vite preview (127.0.0.1:4173)
pnpm serve         # Serve dist/ with the dependency-free Node production server
```

### Production Serving & Deployment

Build the production bundle and start the standalone Node static server (`scripts/serve.mjs`):

```sh
pnpm build
pnpm serve -- --host 0.0.0.0 --port 4173
```

You can also configure binding with `HOST` and `PORT` environment variables (defaults: `127.0.0.1` and `4173`).

- **HTTP, Caching & Isolation Headers** (aligned across `scripts/serve.mjs`, `vite preview`, `@openpiano/mcp` `BridgeHub`, and `vercel.json`):
  - `Cache-Control: public, max-age=31536000, immutable` on hashed `/assets/*` bundles and stage/music media (`/stage/*`, `/music/*`, `.wasm`, `.flac`, `.dat`, `.webp`, `.mid`, etc.).
  - `Cache-Control: no-cache` with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` on HTML documents for isolated high-resolution timers without blocking cross-origin assets.
  - Explicit MIME types (`.wasm`, `.flac`, `.mid`, `.dat`, `.webp`, `.webmanifest`) and `X-Content-Type-Options: nosniff`; `scripts/serve.mjs` additionally handles `ETag` / `304`, gzip compression on compressible text/JSON assets, HTTP `Range` (`206 Partial Content`) streaming, SPA fallback (`/piece/*`, `/about`, `/docs`, `/contact`, `/privacy`), `GET /healthz`, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Bundle Chunking**: Vite (`apps/web/vite.config.ts`) splits `score-catalog`, `three-core`, `three-renderer`, `movie`, and `vendor` chunks cleanly out of the initial entry bundle.

### Kinematics & Posture Benchmarks

Measured across four classical repertoire pieces (both the first `<60s` window and the full piece; regression-locked in `packages/motion/tests/composure.test.ts`):

| Piece     | Upright Straight-Post (`<60s` / Full) | Reversed Fingers (`<60s` / Full)   | Attack / Stem Errors (Full) |
| --------- | ------------------------------------- | ---------------------------------- | --------------------------- |
| `031.mid` | `0 → 0 (0.00%)` / `2 → 0 (0.00%)`     | `3 → 0 (0.00%)` / `24 → 7 (0.48%)` | `0 → 0` / `0 → 0`           |
| `140.mid` | `1 → 0 (0.00%)` / `7 → 1 (0.08%)`     | `1 → 0 (0.00%)` / `7 → 3 (0.25%)`  | `1 → 0` / `0 → 0`           |
| `194.mid` | `8 → 0 (0.00%)` / `27 → 4 (0.34%)`    | `5 → 0 (0.00%)` / `25 → 3 (0.26%)` | `4 → 3` / `0 → 0`           |
| `195.mid` | `0 → 0 (0.00%)` / `17 → 0 (0.00%)`    | `5 → 0 (0.00%)` / `44 → 2 (0.24%)` | `2 → 0` / `0 → 0`           |

<details>
<summary><strong>Rebuilding 3D assets, soundfont, and classical library</strong></summary>

### 3D Upright Piano & Hands

Pre-built web assets already live in `public/stage/`. Rebuilding the upright cabinet requires Blender 5.2 and `cwebp`:

```sh
sh art/instrument/build.sh model   # Builds exports/Upright.blend with six calibrated cameras
sh art/instrument/build.sh bake    # Rebuilds meshes, keyboard layout, and 4K lightmaps (PIANO_CPU=1 for CPU)
```

Camera poses live in `packages/motion/src/data/views.json` and matching lamp positions live in `packages/stage/src/data/lights.json`.

To rebuild the rigged hand geometry, point `HAND_BUNDLE` at Blender Studio's Human Base Meshes bundle v1.4.1 (`human_base_meshes_bundle.blend`) with Python, NumPy, SciPy, and trimesh:

```sh
blender --background --factory-startup --disable-autoexec "$HAND_BUNDLE" \
  --python-exit-code 1 --python art/performer/extract.py
python3 art/performer/rig.py
```

### Soundbank & Classical MIDI Catalogue

Import and calibrate the 550 lossless 48 kHz 16-bit FLAC samples from [zynthian-salamander-grand](https://github.com/jlearman/zynthian-salamander-grand) (requires `ffmpeg`):

```sh
node --import tsx art/music/soundfont.ts /path/to/zynthian-salamander-grand
```

Re-import the 332 verified classical MIDI works and regenerate `packages/score/src/catalogue/classics.json` and `public/music/classics/LICENSES.tsv`:

```sh
node --import tsx art/music/classics.ts /path/to/ClassicalPianoMIDI-dataset
```

</details>

---

## License & Credits

OpenPiano source code is licensed under the [MIT License](LICENSE). Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

Bundled piano recordings, classical MIDI sequences, the hand base mesh, and fonts remain under their respective open licenses (summarized in [NOTICE](NOTICE)):

| Asset                       | Source                                                                                                                                            | License                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Piano samples (48 kHz FLAC) | Accurate-Salamander Grand Piano V6.3 (Chisato Yamauchi, Hiroharu Narikawa, Jeff Learman; adapted from Alexander Holm's Salamander Grand Piano V3) | [CC BY 3.0](public/licenses/salamander-grand.txt) |
| 332 classical MIDI works    | Bernd Krueger's [Classical Piano MIDI Page](http://www.piano-midi.de) (all 25 composers in the public domain worldwide)                           | [CC BY-SA 3.0 DE](public/licenses/piano-midi.txt) |
| Hand base mesh              | Blender Studio Human Base Meshes bundle v1.4.1                                                                                                    | [CC0 1.0](public/stage/credits.txt)               |
| Full attribution ledgers    | [Music credits](public/music/credits.txt) · [MIDI license ledger](public/music/classics/LICENSES.tsv) · `dist/third-party.md`                     | Various open licenses                             |
