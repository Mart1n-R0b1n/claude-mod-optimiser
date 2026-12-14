// Discussions : barre latérale qui liste tes discussions avec Claude et l'état de chacune.
//
// Source des données : l'outil `list_sessions` du serveur MCP `claude-code-remote`, appelé
// avec `$.mcp.call`. Il rend tes sessions Claude Code (titre, `status_bucket`, `unread`,
// dates), celles lancées depuis l'app desktop comme depuis claude.ai. Il est relu toutes les
// 10 secondes et à chaque changement d'état de cette session.
//
// États (règle documentée dans le README) :
// - actif      : Claude travaille en ce moment (`status_bucket` = WORKING) ;
// - nouveau    : Claude ne travaille pas et la discussion a une réponse que tu n'as pas lue
//                (`unread` = true) ;
// - en attente : tout le reste, c'est-à-dire que la discussion attend ton prochain message
//                (bloquée sur une question ou une permission, terminée ou en erreur).
// Ordre d'affichage : actif, puis nouveau, puis en attente ; du plus récent au plus ancien.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Discussion, DiscussionState, Discussions } from '../types'

const ACCENT = '#2459e6'
const ACCENT_SOFT = '#7aa3ff'
const WARN = '#e69a24'
const FRESH = '#1f9d6b'

export const PANE = 'discussions'
const SERVER = 'claude-code-remote'
const REFRESH_MS = 10_000
const MAX = 30

const EMPTY: Discussions = { items: [], error: null, at: 0 }
const list = atom({ plugin: 'optimiser', key: 'discussions' } as const, EMPTY, { shape: 'discussions-1' })

let poller: { cancel: () => void } | undefined
let selfId = ''

type Raw = {
  id?: string
  title?: string
  status_bucket?: string
  session_status?: string
  unread?: boolean
  updated_at?: string
  created_at?: string
}

/** État d'une discussion, selon la règle ci-dessus. */
export const stateOf = (s: Raw): DiscussionState => {
  const bucket = (s.status_bucket ?? '').replace('SESSION_STATUS_BUCKET_', '')
  if (bucket === 'WORKING') return 'actif'
  if (s.unread === true) return 'nouveau'
  return 'en attente'
}

/** Précision affichée sous l'état « en attente ». */
const detailOf = (s: Raw) => {
  const bucket = (s.status_bucket ?? '').replace('SESSION_STATUS_BUCKET_', '')
  if (bucket === 'BLOCKED') return 'attend ta réponse'
  if (bucket === 'FAILED') return 'erreur'
  if (bucket === 'REVIEW_READY') return 'à relire'
  return 'terminée'
}

const RANK: Record<DiscussionState, number> = { actif: 0, nouveau: 1, 'en attente': 2 }

/** Lit le JSON que rend l'outil, même entouré d'un texte d'encadrement. */
export const parseSessions = (text: string): Discussion[] => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  const body = JSON.parse(text.slice(start, end + 1)) as { ccr?: { data?: Raw[] }; data?: Raw[] }
  const rows = body.ccr?.data ?? body.data ?? []
  return rows
    .filter((s): s is Raw & { id: string } => typeof s.id === 'string' && s.id.startsWith('session_'))
    .map(s => {
      const state = stateOf(s)
      return {
        id: s.id,
        title: (s.title ?? '').trim() || 'Sans titre',
        state,
        detail: state === 'en attente' ? detailOf(s) : state === 'actif' ? 'Claude travaille' : 'réponse non lue',
        updatedAt: s.updated_at ?? s.created_at ?? '',
      }
    })
    .sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX)
}

async function refresh($: EngineInterface) {
  try {
    const res = await $.mcp.call(SERVER, 'list_sessions', { mine: true, limit: MAX })
    const text = (res.content ?? [])
      .map(b => (b && typeof b === 'object' && 'text' in b && typeof b.text === 'string' ? b.text : ''))
      .join('\n')
    if (res.isError) throw new Error(text.slice(0, 160) || 'erreur du serveur')
    const items = parseSessions(text)
    await update($, list, () => ({ items, error: null, at: Date.now() }))
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    await update($, list, prev => ({ ...prev, error: `Liste indisponible : ${reason}`, at: Date.now() }))
  }
}

/** « à l'instant », « il y a 5 min », « il y a 2 h », « il y a 3 j ». */
export const ago = (iso: string, now: number) => {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const min = Math.max(0, Math.floor((now - t) / 60_000))
  if (min < 1) return 'à l’instant'
  if (min < 60) return `il y a ${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `il y a ${h} h`
  return `il y a ${Math.floor(h / 24)} j`
}

const COLOR: Record<DiscussionState, string> = { actif: ACCENT, nouveau: FRESH, 'en attente': WARN }
const LABEL: Record<DiscussionState, string> = { actif: 'Actif', nouveau: 'Nouveau', 'en attente': 'En attente' }

/** Pastille de verre de 14 px, couleur de l'état, avec reflet et halo. */
const dotSvg = (state: DiscussionState) => {
  const c = COLOR[state]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14">
<defs><radialGradient id="d" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset=".35" stop-color="${c}" stop-opacity=".85"/><stop offset="1" stop-color="${c}"/></radialGradient>
<filter id="g" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="0" stdDeviation="1.1" flood-color="${c}" flood-opacity=".7"/></filter></defs>
<circle cx="7" cy="7" r="5" fill="url(#d)" filter="url(#g)"/>${state === 'actif' ? `<circle cx="7" cy="7" r="6.4" fill="none" stroke="${c}" stroke-opacity=".45"/>` : ''}
</svg>`
}

const link = (id: string) => `https://claude.ai/code/${id}`

function openPane($: EngineInterface) {
  return $.ui.open({ id: PANE, title: 'Discussions', columns: 38 })
}

/**
 * Début de session : commande /discussions, relecture toutes les 10 s, ouverture de la barre.
 * Appelé par le hook `session.start` du plugin (un seul `session.start` par plugin).
 */
export async function startDiscussions($: EngineInterface) {
  await $.command.register({
    name: 'discussions',
    description: 'Ouvre ou ferme la barre latérale des discussions avec Claude',
  })
  selfId = await $.session.id().catch(() => '')
  poller?.cancel()
  poller = $.clock.every(REFRESH_MS, () => void refresh($))
  void refresh($)
  const wanted = await $.store.get('discussions-ouvert').catch(() => undefined)
  if (wanted !== false) void openPane($).catch(() => undefined)
}

/** Un changement d'état de cette session (travail, attente, repos) relit la liste aussitôt. */
export function discussionsChanged($: EngineInterface) {
  void refresh($)
}

export const registerDiscussions: Register = on => {
  on('command.run', { command: 'discussions' }, async $ => {
    const panes = await $.ui.panes().catch(() => [])
    const isOpen = panes.some(p => p.id === PANE)
    if (isOpen) {
      await $.ui.close({ id: PANE })
      await $.store.set('discussions-ouvert', false)
      return { text: 'Barre des discussions fermée.' }
    }
    await $.store.set('discussions-ouvert', true)
    await openPane($)
    void refresh($)
    return { text: 'Barre des discussions ouverte.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Link, Text } = $.ui.resolve(e)
    const Svg = e.surface === 'desktop' ? $.ui.resolve(e).Svg : null
    const { items, error, at } = await read($, list)
    // `at` change à chaque relecture : les âges (« il y a 3 min ») avancent avec elle.
    const now = Date.now()
    const count = (s: DiscussionState) => items.filter(x => x.state === s).length
    
    const head = (
      <Box flexDirection="column" gap={0}>
        <Text wrap="truncate-end">
          <Text bold color={ACCENT}>{count('actif')} actif{count('actif') > 1 ? 's' : ''}</Text>
          <Text dimColor> · </Text>
          <Text bold color={FRESH}>{count('nouveau')} nouveau{count('nouveau') > 1 ? 'x' : ''}</Text>
          <Text dimColor> · </Text>
          <Text bold color={WARN}>{count('en attente')} en attente</Text>
        </Text>
        <Text dimColor wrap="truncate-end">
          {at ? `Mis à jour ${ago(new Date(at).toISOString(), now)}` : 'Chargement…'}
        </Text>
      </Box>
    )

    const rows = items.map(d => {
      const isSelf = selfId !== '' && d.id === selfId
      const title = isSelf ? `${d.title} (ici)` : d.title
      return Svg ? (
        <Box
          key={d.id}
          flexDirection="row"
          alignItems="center"
          gap={1}
          paddingX={1}
          borderStyle="round"
          borderColor={d.state === 'en attente' ? ACCENT_SOFT : COLOR[d.state]}
        >
          <Svg source={dotSvg(d.state)} alt={LABEL[d.state]} width={14} height={14} />
          <Box flexDirection="column" flexShrink={1} minWidth={0}>
            <Link href={link(d.id)} label={title} />
            <Text dimColor wrap="truncate-end">
              <Text color={COLOR[d.state]}>{LABEL[d.state]}</Text> · {d.detail} · {ago(d.updatedAt, now)}
            </Text>
          </Box>
        </Box>
      ) : (
        <Box key={d.id} flexDirection="column">
          <Text wrap="truncate-end">
            <Text color={COLOR[d.state]}>● </Text>
            <Link href={link(d.id)} label={title} />
          </Text>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {LABEL[d.state]} · {d.detail} · {ago(d.updatedAt, now)}
          </Text>
        </Box>
      )
    })

    return (
      <Box flexDirection="column" gap={1}>
        {head}
        {error ? <Text color="#c42b36">{error}</Text> : null}
        {items.length === 0 && !error ? <Text dimColor>Aucune discussion pour l’instant.</Text> : null}
        {rows}
      </Box>
    )
  })
}
