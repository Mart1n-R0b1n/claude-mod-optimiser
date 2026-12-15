import type { EngineInterface } from 'claude-code'

/**
 * Contexte donné à l'analyse avant toute question :
 * - l'historique récent de la conversation (ce que l'utilisateur a déjà dit ou décidé) ;
 * - le projet : langages et stack déduits des fichiers du dépôt.
 * Tout est lu en « au mieux » : une lecture refusée ou absente ne bloque jamais l'optimisation.
 */

const HISTORY_MESSAGES = 30
const HISTORY_CHARS = 12_000
const MESSAGE_CHARS = 1_500
const MANIFEST_CHARS = 1_500
const README_CHARS = 1_200

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.venv', 'venv',
  '__pycache__', '.gradle', '.idea', '.vscode', 'coverage', 'Pods', '.dart_tool', '.cache', 'bin', 'obj',
])

/** Extension → langage, pour compter les fichiers source. */
const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript (React)', js: 'JavaScript', jsx: 'JavaScript (React)', mjs: 'JavaScript',
  cjs: 'JavaScript', vue: 'Vue', svelte: 'Svelte', py: 'Python', rb: 'Ruby', php: 'PHP', go: 'Go', rs: 'Rust',
  java: 'Java', kt: 'Kotlin', kts: 'Kotlin', swift: 'Swift', m: 'Objective-C', dart: 'Dart', cs: 'C#',
  fs: 'F#', cpp: 'C++', cc: 'C++', c: 'C', h: 'C/C++', scala: 'Scala', ex: 'Elixir', exs: 'Elixir',
  clj: 'Clojure', hs: 'Haskell', lua: 'Lua', r: 'R', sql: 'SQL', sh: 'Shell', html: 'HTML', css: 'CSS',
  scss: 'SCSS', md: 'Markdown',
}

/** Fichiers qui révèlent la stack, lus (tronqués) quand ils sont à la racine. */
const MANIFESTS = [
  'package.json', 'tsconfig.json', 'pyproject.toml', 'requirements.txt', 'Pipfile', 'go.mod', 'Cargo.toml',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'Gemfile', 'composer.json', 'pubspec.yaml',
  'Package.swift', 'Podfile', 'mix.exs', 'deno.json', 'app.json', 'Dockerfile', 'docker-compose.yml',
  '.claude-plugin/plugin.json',
]
const NOTES = ['CLAUDE.md', 'README.md', 'readme.md', 'README']

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

/** Historique récent : les derniers échanges, les plus récents gardés en priorité. */
export async function readHistory($: EngineInterface): Promise<string> {
  const rows = await $.session.messages({ last: HISTORY_MESSAGES }).catch(() => null)
  if (!rows || 'deny' in rows) return ''
  const lines: string[] = []
  let size = 0
  for (const row of [...rows].reverse()) {
    const text = row.text?.trim()
    if (!text) continue
    const line = `[${row.role === 'user' ? 'utilisateur' : 'assistant'}] ${cut(text, MESSAGE_CHARS)}`
    if (size + line.length > HISTORY_CHARS) break
    lines.unshift(line)
    size += line.length
  }
  return lines.join('\n\n')
}

const join = (base: string, name: string) => (base ? `${base.replace(/\/$/, '')}/${name}` : name)

/** Résumé du projet : langages comptés sur deux niveaux, manifestes et notes du dépôt. */
export async function readProject($: EngineInterface): Promise<string> {
  const repo = await $.session.repo().catch(() => null)
  const base = repo?.root ?? (await $.session.cwd().catch(() => ''))
  const top = await $.fs.list(base || undefined).catch(() => null)
  if (!top || top.length === 0) return ''

  const counts = new Map<string, number>()
  const count = (name: string) => {
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
    const lang = LANGUAGES[ext]
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  const dirs: string[] = []
  for (const entry of top) {
    if (entry.kind === 'file') count(entry.name)
    else if (entry.kind === 'dir' && !IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) dirs.push(entry.name)
  }
  // Un niveau de plus, puis un second pour les dossiers sources usuels (src/, app/, lib/…).
  const sub = await Promise.all(
    dirs.slice(0, 25).map(async d => ({ d, list: await $.fs.list(join(base, d)).catch(() => []) })),
  )
  const deeper: string[] = []
  for (const { d, list } of sub) {
    for (const entry of list) {
      if (entry.kind === 'file') count(entry.name)
      else if (entry.kind === 'dir' && !IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) deeper.push(`${d}/${entry.name}`)
    }
  }
  const third = await Promise.all(deeper.slice(0, 30).map(p => $.fs.list(join(base, p)).catch(() => [])))
  for (const list of third) for (const entry of list) if (entry.kind === 'file') count(entry.name)

  const names = new Set(top.map(x => x.name))
  const parts: string[] = []
  if (base) parts.push(`Dossier du projet : ${base}`)
  parts.push(`Fichiers et dossiers à la racine : ${top.map(x => (x.kind === 'dir' ? `${x.name}/` : x.name)).slice(0, 60).join(', ')}`)
  const langs = [...counts.entries()]
    .filter(([l]) => l !== 'Markdown')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
  if (langs.length) parts.push(`Langages détectés (nombre de fichiers) : ${langs.map(([l, n]) => `${l} (${n})`).join(', ')}`)

  const manifests = MANIFESTS.filter(m => names.has(m.split('/')[0] ?? m))
  const read = (name: string, max: number) =>
    $.fs.read(join(base, name)).then(t => (typeof t === 'string' ? cut(t.trim(), max) : '')).catch(() => '')
  for (const m of manifests.slice(0, 6)) {
    const text = await read(m, MANIFEST_CHARS)
    if (text) parts.push(`--- ${m} ---\n${text}`)
  }
  const note = NOTES.find(n => names.has(n))
  if (note) {
    const text = await read(note, README_CHARS)
    if (text) parts.push(`--- ${note} (début) ---\n${text}`)
  }
  return parts.join('\n')
}

export type Context = { history: string; project: string }

export async function gatherContext($: EngineInterface): Promise<Context> {
  const [history, project] = await Promise.all([
    readHistory($).catch(() => ''),
    readProject($).catch(() => ''),
  ])
  return { history, project }
}
