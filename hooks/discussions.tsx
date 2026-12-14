// Discussions : barre horizontale de widgets au-dessus des autres mods, un widget par
// conversation Claude qui demande ton attention.
//
// Source des données : l'outil `list_sessions` du serveur MCP `claude-code-remote`, appelé
// avec `$.mcp.call`. Il rend tes sessions Claude Code (titre, `status_bucket`, `unread`,
// dates), lancées depuis l'app desktop comme depuis claude.ai. Relu toutes les 10 secondes
// et à chaque changement d'état de cette session.
//
// États affichés (couleurs de Claude) :
// - orange « à toi »     : Claude attend ta réponse (question ou permission, `BLOCKED`) ;
// - bleu   « non lu »    : Claude a fini et tu n'as pas lu sa réponse (`unread`) ;
// - gris   « travaille » : Claude travaille en ce moment (`WORKING`).
// Tout le reste est masqué : conversations en attente de ton prochain message, lues ou
// terminées sans nouvelle réponse. La conversation où tu te trouves est masquée aussi.
// Ordre : à toi, non lu, travaille ; puis de la plus récente à la plus ancienne.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { Discussion, DiscussionState, Discussions } from '../types'

/** Couleurs de l'app Claude : orange Claude, bleu des teintes de l'app, gris neutre. */
export const COLORS: Record<DiscussionState, string> = {
  'à toi': '#d97757',
  'non lu': '#257de0',
  travaille: '#8a8986',
}
const LABEL: Record<DiscussionState, string> = {
  'à toi': 'À toi de répondre',
  'non lu': 'Réponse non lue',
  travaille: 'Claude travaille',
}
const RANK: Record<DiscussionState, number> = { 'à toi': 0, 'non lu': 1, travaille: 2 }

const SERVER = 'claude-code-remote'
const REFRESH_MS = 10_000
const MAX = 12

const EMPTY: Discussions = { items: [], error: null, at: 0 }
const list = atom({ plugin: 'optimiser', key: 'discussions' } as const, EMPTY, { shape: 'discussions-2' })

let poller: { cancel: () => void } | undefined
let selfId = ''

type Raw = { id?: string; title?: string; status_bucket?: string; unread?: boolean; updated_at?: string; created_at?: string }

/** État d'une conversation, ou null quand elle est masquée. */
export const stateOf = (s: Raw): DiscussionState | null => {
  const bucket = (s.status_bucket ?? '').replace('SESSION_STATUS_BUCKET_', '')
  if (bucket === 'BLOCKED') return 'à toi'
  if (bucket === 'WORKING') return 'travaille'
  if (s.unread === true) return 'non lu'
  return null
}

/** Même identifiant, que la session soit écrite `session_…` ou `cse_…`. */
const sameSession = (a: string, b: string) =>
  a !== '' && b !== '' && a.slice(a.indexOf('_')) === b.slice(b.indexOf('_'))

/** Lit le JSON que rend l'outil, même entouré d'un texte d'encadrement. */
export const parseSessions = (text: string, self = ''): Discussion[] => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  const body = JSON.parse(text.slice(start, end + 1)) as { ccr?: { data?: Raw[] }; data?: Raw[] }
  const rows = body.ccr?.data ?? body.data ?? []
  const out: Discussion[] = []
  for (const s of rows) {
    if (typeof s.id !== 'string' || !s.id.startsWith('session_') || sameSession(s.id, self)) continue
    const state = stateOf(s)
    if (!state) continue
    out.push({ id: s.id, title: (s.title ?? '').trim() || 'Sans titre', state, updatedAt: s.updated_at ?? s.created_at ?? '' })
  }
  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX)
}

async function refresh($: EngineInterface) {
  try {
    const res = await $.mcp.call(SERVER, 'list_sessions', { mine: true, limit: 40 })
    const text = (res.content ?? [])
      .map(b => (b && typeof b === 'object' && 'text' in b && typeof b.text === 'string' ? b.text : ''))
      .join('\n')
    if (res.isError) throw new Error(text.slice(0, 160) || 'erreur du serveur')
    const items = parseSessions(text, selfId)
    await update($, list, () => ({ items, error: null, at: Date.now() }))
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    await update($, list, prev => ({ ...prev, error: reason, at: Date.now() }))
  }
}

/** Début de session : relecture toutes les 10 s. Appelé par le `session.start` du plugin. */
export async function startDiscussions($: EngineInterface) {
  selfId = (await $.env.get('CLAUDE_CODE_REMOTE_SESSION_ID').catch(() => undefined)) ?? ''
  poller?.cancel()
  poller = $.clock.every(REFRESH_MS, () => void refresh($))
  void refresh($)
}

/** Un changement d'état de cette session relit la liste aussitôt. */
export function discussionsChanged($: EngineInterface) {
  void refresh($)
}

/** Icône d'état de 16 px : anneau qui tourne (travaille), point (non lu), « ! » (à toi). */
export const iconSvg = (state: DiscussionState) => {
  const c = COLORS[state]
  const glow = `<filter id="g" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="0" stdDeviation="1" flood-color="${c}" flood-opacity=".6"/></filter>`
  const shape =
    state === 'travaille'
      ? `<circle cx="8" cy="8" r="5.5" fill="none" stroke="${c}" stroke-opacity=".3" stroke-width="2"/><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" filter="url(#g)"/>`
      : state === 'non lu'
        ? `<circle cx="8" cy="8" r="4.5" fill="${c}" filter="url(#g)"/><circle cx="6.6" cy="6.4" r="1.4" fill="#fff" opacity=".7"/>`
        : `<circle cx="8" cy="8" r="6.5" fill="${c}" filter="url(#g)"/><rect x="7.1" y="4" width="1.8" height="5.2" rx=".9" fill="#fff"/><circle cx="8" cy="11.4" r="1.05" fill="#fff"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><defs>${glow}</defs>${shape}</svg>`
}

const link = (id: string) => `https://claude.ai/code/${id}`

/**
 * La barre des widgets, deux par ligne, à placer au-dessus des autres mods ; null quand
 * aucune conversation n'est à montrer. Fond teinté de la couleur de l'état, bord de verre.
 */
export async function discussionsBand($: EngineInterface, e: RenderInput) {
  const { items } = await read($, list)
  if (items.length === 0) return null
  const pairs: Discussion[][] = []
  for (let i = 0; i < items.length; i += 2) pairs.push(items.slice(i, i + 2))

  if (e.surface === 'desktop') {
    const { Box, Link, Svg } = $.ui.resolve(e)
    return (
      <Box key="discussions" flexDirection="column" gap={1}>
        {pairs.map(pair => (
          <Box key={pair.map(d => d.id).join('+')} flexDirection="row" gap={1}>
            {pair.map(d => (
              <Box
                key={d.id}
                width="50%"
                flexDirection="row"
                alignItems="center"
                gap={1}
                paddingX={1}
                borderStyle="round"
                borderColor={`${COLORS[d.state]}99`}
                backgroundColor={`${COLORS[d.state]}26`}
              >
                <Svg source={iconSvg(d.state)} alt={LABEL[d.state]} width={16} height={16} />
                <Link href={link(d.id)} label={d.title} />
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  }

  const { Box, Link, Text } = $.ui.resolve(e)
  const MARK: Record<DiscussionState, string> = { 'à toi': '!', 'non lu': '●', travaille: '◌' }
  return (
    <Box key="discussions" flexDirection="column">
      {pairs.map(pair => (
        <Box key={pair.map(d => d.id).join('+')} flexDirection="row" gap={2}>
          {pair.map(d => (
            <Box key={d.id} width="50%" flexDirection="row">
              <Text color={COLORS[d.state]}>{MARK[d.state]} </Text>
              <Link href={link(d.id)} label={d.title} />
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  )
}
