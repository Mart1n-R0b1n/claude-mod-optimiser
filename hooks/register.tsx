import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptSubmitInput, Register } from 'claude-code'

import type { Limits, Phase, QA, Relay, Run } from '../types'
import { gatherContext, type Context } from './context'
import { discussionsBand, discussionsChanged, startDiscussions } from './discussions'

// Palette reprise de liquid-glass.css (Mart1n-R0b1n/liquid-glass-ui).
const ACCENT = '#2459e6' // --lg-accent (clair)
const ACCENT_SOFT = '#7aa3ff' // --lg-accent (sombre)
const INK = '#12213d' // --lg-ink

const MODEL = 'sonnet'
// Peu de questions : le contexte (historique + dépôt) est lu d'abord, seules les vraies lacunes sont demandées.
const MAX_ROUNDS = 2
const MAX_QUESTIONS_PER_ROUND = 2
const READY_AT = 80

const IDLE: Run = { phase: 'repos', progress: 0, asked: 0, note: '' }
const run = atom({ plugin: 'optimiser', key: 'run' } as const, IDLE, {
  shape: 'run-1',
})

// Réponses déjà données dans cette session : jamais reposées aux optimisations suivantes.
const MEMO_MAX = 30
const memo = atom({ plugin: 'optimiser', key: 'answers' } as const, [] as QA[], { shape: 'answers-1' })

// Mode « avant l'envoi » : actif, chaque message envoyé est optimisé avant de partir.
const armed = atom({ plugin: 'optimiser', key: 'armed' } as const, true)
const MIN_CHARS = 20

// Relayer : résumé IA qui remplace l'historique, dans la même discussion.
const RELAY_AT_TOKENS = 400_000
const IDLE_RELAY: Relay = { phase: 'repos', note: '', progress: 0, startedAt: 0 }
const relay = atom({ plugin: 'optimiser', key: 'relay' } as const, IDLE_RELAY, { shape: 'relay-2' })
// Caveman : réponses directes. État mémorisé entre sessions dans $.store, reflété dans un atome pour l'affichage.
const caveman = atom({ plugin: 'optimiser', key: 'caveman' } as const, false)
const CAVEMAN_KEY = 'caveman'
const CAVEMAN_SECTION = 'optimiser:caveman'
// Bloc ajouté à la fin du prompt système quand Caveman est actif.
// Il doit primer sur les consignes de longueur du prompt de base : il le dit explicitement
// et donne des limites chiffrées, sinon le modèle garde sa longueur habituelle.
const CAVEMAN_PROMPT = `<mode_caveman>
Le mode caveman est ACTIVÉ par l'utilisateur. Il prime sur toute autre consigne de longueur, de format ou de ton de ce prompt système, pour le texte de tes réponses uniquement.

Objectif : utiliser le moins de mots possible, en phrases normales, complètes et correctes.

Règles
- Réponds en français.
- La première phrase donne la réponse ou le résultat. Rien avant.
- Question simple : 1 à 3 phrases. Question complexe : 2 à 6 phrases ou une liste courte.
- Fin d'une tâche : 1 à 3 phrases sur ce qui a été fait et ce qui reste, pas plus. Pas de récapitulatif fichier par fichier sauf demande.
- Pas de titres ni de tableaux pour une réponse courte. Une liste seulement s'il y a plusieurs éléments distincts.
- N'explique pas ton raisonnement, tes choix évidents ou ce que fait du code que tu viens d'écrire, sauf demande.
- Ne propose pas d'alternatives, d'étapes suivantes ou d'aide supplémentaire non demandées.
- Pas de style télégraphique : des phrases entières, sans métaphores ni humour.

À supprimer toujours
- Salutations, politesses, remerciements, excuses, compliments (« Bonne question », « Avec plaisir »).
- Reformulation de la question, annonces (« Voici… », « Je vais… »), transitions, conclusions qui répètent.
- Précautions oratoires et répétitions.

Non concerné
- Le code, les commandes, les fichiers et les commentaires dans le code restent complets et inchangés : la réduction ne touche que ta prose.
- Les chiffres, chemins et messages d'erreur utiles restent exacts.
- S'il manque une information indispensable, pose une seule question directe.

Sécurité
- Un avertissement de sécurité (santé, danger physique, juridique, financier, sécurité informatique, perte de données, action irréversible) n'est jamais supprimé : donne le risque et la précaution en une ou deux phrases, avant l'action.
</mode_caveman>`

// Rappel joint à chaque message envoyé : le bloc du prompt système seul se dilue au fil
// d'une longue conversation, ce rappel près de la demande garde l'effet à chaque tour.
const CAVEMAN_REMINDER = `<rappel_caveman>Mode caveman actif : réponds en le moins de mots possible, en phrases normales. Pas de politesse, de préambule, de récapitulatif ni d'explication non demandée. Le code et ses commentaires restent complets.</rappel_caveman>`

/** Ajoute le rappel caveman au message quand le mode est actif. */
async function withCaveman<E extends { context?: readonly string[] }>($: EngineInterface, e: E): Promise<E> {
  const isOn = await read($, caveman).catch(() => false)
  if (!isOn || e.context?.includes(CAVEMAN_REMINDER)) return e
  return { ...e, context: [...(e.context ?? []), CAVEMAN_REMINDER] }
}

async function setCaveman($: EngineInterface, on: boolean) {
  await update($, caveman, () => on)
  try {
    await $.store.set(CAVEMAN_KEY, on)
  } catch {
    $.ui.toast('Caveman : état non enregistré, il ne sera pas gardé à la prochaine session.')
  }
  $.ui.toast(on ? 'Caveman activé : réponses directes, avertissements de sécurité complets.' : 'Caveman désactivé.')
}

/** Interrupteur de verre : piste, lentille qui glisse et point lumineux quand il est actif. */
const toggleSvg = (on: boolean) => {
  const x = on ? 46 : 18
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36" viewBox="0 0 64 36">
<defs>
<linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".5" stop-color="#fff" stop-opacity=".15"/><stop offset="1" stop-color="#fff" stop-opacity=".8"/>
</linearGradient>
<radialGradient id="lens" cx="32%" cy="26%" r="80%">
<stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#f6f9ff" stop-opacity=".92"/><stop offset="1" stop-color="#dfe8fb" stop-opacity=".85"/>
</radialGradient>
<filter id="g" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.4"/></filter>
</defs>
${on ? `<rect x="2" y="3" width="60" height="30" rx="15" fill="${ACCENT}" opacity=".45" filter="url(#g)"/>` : ''}
<rect x="2" y="2" width="60" height="32" rx="16" fill="${on ? ACCENT : ACCENT_SOFT}" fill-opacity="${on ? '.92' : '.18'}"/>
<rect x="2.5" y="2.5" width="59" height="31" rx="15.5" fill="none" stroke="url(#rim)" stroke-width="1"/>
<ellipse cx="${x}" cy="22" rx="12" ry="11" fill="${INK}" opacity=".18" filter="url(#g)"/>
<circle cx="${x}" cy="18" r="13" fill="url(#lens)" stroke="#fff" stroke-opacity=".9" stroke-width="1"/>
<ellipse cx="${x - 4}" cy="12" rx="6" ry="2.6" fill="#fff" opacity=".8"/>
${on ? `<circle cx="${x}" cy="18" r="6" fill="${ACCENT_SOFT}" opacity=".7" filter="url(#g)"/><circle cx="${x}" cy="18" r="3.6" fill="${ACCENT}"/>` : ''}
</svg>`
}

// Token Usage : ce qui reste des fenêtres de 5 h et de 7 jours, d'après les limites que la session rapporte.
const NO_LIMITS: Limits = { five: null, week: null }
const limits = atom({ plugin: 'optimiser', key: 'limits' } as const, NO_LIMITS, { shape: 'limits-1' })
// Heure courante, mise à jour chaque minute : redessine le compte à rebours.
const tick = atom({ plugin: 'optimiser', key: 'tick' } as const, 0)
let ticker: { cancel: () => void } | undefined
const WARN = '#e69a24'
const DANGER = '#c42b36'

type Win = { percentUsed: number; resetsAt?: string }
const toLimits = (list: readonly { kind: string; percentUsed: number; resetsAt?: string }[]): Limits => {
  const pick = (kind: string): Win | null => {
    const w = list.find(x => x.kind === kind)
    return w ? { percentUsed: w.percentUsed, ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}) } : null
  }
  return { five: pick('five_hour'), week: pick('seven_day') }
}

async function refreshLimits($: EngineInterface, list?: readonly { kind: string; percentUsed: number; resetsAt?: string }[]) {
  const source = list ?? (await $.session.usage().catch(() => undefined))?.rateLimits
  if (!source || source.length === 0) return
  const next = toLimits(source)
  await update($, limits, prev => ({ five: next.five ?? prev.five, week: next.week ?? prev.week }))
}

/** Temps avant le reset : « 24 min », « 1 h 42 », « 3 j 6 h ». */
export const untilReset = (resetsAt: string | undefined, now: number) => {
  if (!resetsAt) return '—'
  const ms = Date.parse(resetsAt) - now
  if (!Number.isFinite(ms)) return '—'
  if (ms <= 0) return 'maintenant'
  const min = Math.ceil(ms / 60_000)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h ${String(min % 60).padStart(2, '0')}`
  return `${Math.floor(h / 24)} j ${h % 24} h`
}

/**
 * Largeur minimale d'une carte de bouton, en cellules (l'unité des Box, environ 8 px).
 * Le bureau mesure la carte avant d'appliquer la police en gras : sans ce plancher,
 * les libellés sont coupés à droite. Une cellule par lettre suffit, sans laisser de vide.
 */
const cardWidth = (label: string, svgPx: number) => Math.ceil(label.length + svgPx / 8 + 3.5)

/** Hauteur commune des images des quatre mods : toutes les cartes ont ainsi la même hauteur. */
const ICON_H = 36

const levelColor = (left: number) => (left <= 15 ? DANGER : left <= 35 ? WARN : ACCENT)

export type Gauge = { left: number | null; reset: string }

const TOKENS_W = 262

/**
 * Les deux jauges dans une seule image de 262 × 36, à la hauteur des autres mods :
 * la séance de 5 h en haut, la semaine en bas. Chaque ligne : barre de 150 × 10,
 * pourcentage restant, temps avant le reset. Sans données : barres vides et « en attente ».
 */
export const tokensSvg = (rows: readonly Gauge[]) => {
  const font = 'font-family="-apple-system, system-ui, Segoe UI, Helvetica, Arial, sans-serif"'
  const body = rows
    .map((g, i) => {
      const y = 4 + i * 18
      const track = `<rect x="1" y="${y}" width="150" height="10" rx="5" fill="${ACCENT}" fill-opacity=".14" stroke="${ACCENT}" stroke-opacity=".25" stroke-width=".8"/>`
      if (g.left === null)
        return track + (i === 0 ? `<text x="158" y="${y + 9}" ${font} font-size="11.5" fill="#8a8f98">en attente</text>` : '')
      const c = levelColor(g.left)
      const light = g.left <= 15 ? '#ff9aa1' : g.left <= 35 ? '#ffd27a' : ACCENT_SOFT
      const w = Math.max(10, (150 * g.left) / 100)
      return `${track}<defs><linearGradient id="f${i}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${c}"/></linearGradient></defs>
<rect x="1" y="${y}" width="${w}" height="10" rx="5" fill="url(#f${i})" filter="url(#g${i})"/>
<filter id="g${i}" x="-20%" y="-80%" width="140%" height="260%"><feDropShadow dx="0" dy="0" stdDeviation="1.2" flood-color="${c}" flood-opacity=".6"/></filter>
<rect x="5" y="${y + 1.5}" width="${Math.max(0, w - 10)}" height="2.5" rx="1.25" fill="#fff" opacity=".55"/>
<text x="158" y="${y + 9.5}" ${font} font-size="12" font-weight="700" fill="${c}">${g.left} %</text>
<text x="${TOKENS_W - 1}" y="${y + 9.5}" ${font} font-size="11.5" fill="#8a8f98" text-anchor="end">↻ ${g.reset}</text>`
    })
    .join('\n')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${TOKENS_W}" height="${ICON_H}" viewBox="0 0 ${TOKENS_W} ${ICON_H}">${body}</svg>`
}

const RELAY_INSTRUCTIONS = `Rédige, en Markdown, le résumé de toute la conversation ci-dessus pour la reprendre de zéro dans une conversation vide, sans rien perdre d'important.
Réponds directement avec le document, sans outil et sans préambule, avec ces sections (omets celles qui sont vides) :
# Résumé de la conversation
## Objectif de l'utilisateur
## Préférences et contraintes
## Décisions prises
## État actuel du travail (fichiers, chemins, commandes, versions, URL)
## Ce qui reste à faire
## Problèmes rencontrés et solutions
Laisse de côté les échanges sans suite, les essais abandonnés et les sorties d'outils déjà exploitées.
Écris dans la langue de l'utilisateur.`

const isBusy = (phase: Phase) =>
  phase === 'analyse' || phase === 'questions' || phase === 'reecriture'

type Question = { question: string; header: string; options: string[] }
type Analysis = { completude: number; deduit?: string[]; questions: Question[] }

const ANALYSIS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['completude', 'deduit', 'questions'],
  properties: {
    completude: { type: 'integer' },
    deduit: { type: 'array', items: { type: 'string' } },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'header', 'options'],
        properties: {
          question: { type: 'string' },
          header: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

const REWRITE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: { prompt: { type: 'string' } },
}

const ANALYSIS_SYSTEM = `Tu es un expert en rédaction de prompts pour un assistant de code et de rédaction.
On te donne, dans cet ordre : l'historique récent de la conversation, un résumé du projet (fichiers du dépôt, langages, stack), les réponses que l'utilisateur a déjà données, puis son nouveau brouillon.

Méthode : comprends d'abord le contexte, ne pose des questions qu'en dernier recours.
1. Lis l'historique : objectif en cours, décisions, préférences, fichiers et choix déjà évoqués. Le brouillon est souvent la suite de cette conversation.
2. Lis le projet : langage, framework, outils de build et de test, structure. Ne demande jamais le langage, la stack ou l'outillage s'ils se déduisent des fichiers.
3. Remplis "deduit" : les faits utiles tirés de l'historique et du projet (ex. "Projet TypeScript / React Native", "Fichier concerné : src/app.tsx"), courts, sans rien inventer.
4. Estime "completude" (0 à 100) en comptant le brouillon ET tout ce qui est déduit : l'assistant pourrait-il faire ce que veut l'utilisateur sans deviner l'essentiel ? Un détail qu'un développeur compétent peut trancher seul par un choix raisonnable ne fait pas baisser la note.
5. Si completude < ${READY_AT}, pose au plus ${MAX_QUESTIONS_PER_ROUND} questions, uniquement celles dont la réponse est indispensable ET introuvable dans le brouillon, l'historique, le projet ou les réponses déjà données.
   - Ne repose jamais une question déjà posée ou déjà répondue, même formulée autrement.
   - Pas de question de confort (ton, format, niveau de détail, tests, documentation) sauf si le brouillon en dépend vraiment.
   - Moins il y a de questions, mieux c'est : zéro question est la bonne réponse quand le contexte suffit.
   - "question" : courte, se termine par "?". "header" : 1 ou 2 mots, 12 caractères max. "options" : 2 à 4 réponses probables et courtes, tirées du contexte quand c'est possible.
6. Si completude >= ${READY_AT}, renvoie "questions": [].
Écris dans la langue du brouillon. Réponds uniquement en JSON : {"completude": number, "deduit": [string], "questions": [{"question","header","options"}]}.`

const REWRITE_SYSTEM = `Tu réorganises le brouillon d'un utilisateur en un prompt clair et complet, prêt à être envoyé à un assistant.
- Intègre toutes les réponses aux questions et les faits déduits du contexte (historique, projet) quand ils sont utiles à la tâche. N'invente aucun fait ni exigence.
- Ne recopie pas l'historique : l'assistant le voit déjà. Mentionne seulement ce qui précise la demande (langage, fichiers, décisions prises).
- Garde la langue du brouillon et le tutoiement/vouvoiement de l'utilisateur.
- Structure en Markdown court avec, seulement si pertinentes, ces sections : **Objectif**, **Contexte**, **Exigences**, **Contraintes**, **Livrable attendu**, **Critères de réussite**.
- Reste concis : pas de politesse, pas de méta-commentaire.
Réponds uniquement en JSON : {"prompt": "..."}.`

const parseJson = <T,>(text: string): T | null => {
  try {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    return JSON.parse(start >= 0 ? text.slice(start, end + 1) : text) as T
  } catch {
    return null
  }
}

const block = (tag: string, body: string, empty: string) => `<${tag}>\n${body.trim() || empty}\n</${tag}>\n`

const describe = (draft: string, qa: QA[], ctx: Context, deduced: string[] = []) =>
  block('historique', ctx.history, 'aucun (début de conversation)') +
  block('projet', ctx.project, 'inconnu (aucun fichier lisible)') +
  (deduced.length ? block('deduit', deduced.map(x => `- ${x}`).join('\n'), '') : '') +
  block('reponses', qa.map(x => `- ${x.question}\n  → ${x.answer}`).join('\n'), 'aucune') +
  `<brouillon>\n${draft}\n</brouillon>`

/** Forme normalisée d'une question, pour reconnaître une question déjà posée. */
const norm = (q: string) =>
  q
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

/** Le cercle bleu « liquid glass » : un disque de verre, l'anneau de progression et sa lumière. */
const orb = (progress: number, phase: Phase, dark: boolean, glyph: 'spark' | 'relay' = 'spark') => {
  const size = 44
  const c = size / 2
  const r = 16
  const circ = 2 * Math.PI * r
  const p = clamp(progress) / 100
  const angle = -Math.PI / 2 + p * 2 * Math.PI
  const lx = (c + r * Math.cos(angle)).toFixed(2)
  const ly = (c + r * Math.sin(angle)).toFixed(2)
  const center =
    phase === 'pret'
      ? `<path d="M15.5 22.5l4.5 4.5 8.5-9" fill="none" stroke="${ACCENT}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
      : glyph === 'relay'
        ? `<path d="M15 19.5a7.5 7.5 0 0 1 13-3.2M29 24.5a7.5 7.5 0 0 1-13 3.2" fill="none" stroke="${ACCENT}" stroke-width="2.4" stroke-linecap="round"/><path d="M28.8 12.4v4.6h-4.6M15.2 31.6V27h4.6" fill="none" stroke="${ACCENT}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
      : phase === 'repos'
        ? `<path d="M22 13.5l2.2 6.3 6.3 2.2-6.3 2.2L22 30.5l-2.2-6.3-6.3-2.2 6.3-2.2z" fill="${ACCENT}"/>`
        : `<text x="22" y="26" text-anchor="middle" font-family="Outfit, system-ui, sans-serif" font-size="11" font-weight="700" fill="${dark ? '#eaf0ff' : INK}">${Math.round(p * 100)}</text>`
  const light =
    phase === 'repos'
      ? ''
      : `<circle cx="${lx}" cy="${ly}" r="5.5" fill="${ACCENT_SOFT}" opacity=".55" filter="url(#g)"/><circle cx="${lx}" cy="${ly}" r="2.4" fill="#fff"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs>
<radialGradient id="glass" cx="35%" cy="28%" r="80%">
<stop offset="0" stop-color="#ffffff" stop-opacity="${dark ? '.28' : '.85'}"/>
<stop offset=".6" stop-color="${dark ? '#0e1628' : '#eaf2fd'}" stop-opacity="${dark ? '.55' : '.55'}"/>
<stop offset="1" stop-color="${ACCENT}" stop-opacity=".22"/>
</radialGradient>
<linearGradient id="arc" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="${ACCENT_SOFT}"/><stop offset="1" stop-color="${ACCENT}"/>
</linearGradient>
<filter id="g" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.2"/></filter>
</defs>
<circle cx="${c}" cy="${c}" r="20.5" fill="${ACCENT}" opacity="${phase === 'repos' ? '.12' : '.22'}" filter="url(#g)"/>
<circle cx="${c}" cy="${c}" r="19.5" fill="url(#glass)" stroke="#ffffff" stroke-opacity="${dark ? '.35' : '.8'}" stroke-width="1"/>
<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${ACCENT}" stroke-opacity=".16" stroke-width="3"/>
<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${ACCENT_SOFT}" stroke-width="5" stroke-opacity=".5" filter="url(#g)" stroke-dasharray="${(p * circ).toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 ${c} ${c})"/>
<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="url(#arc)" stroke-width="3" stroke-linecap="${p > 0 ? 'round' : 'butt'}" stroke-dasharray="${(p * circ).toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 ${c} ${c})"/>
${light}
<ellipse cx="17" cy="11.5" rx="8" ry="3.6" fill="#ffffff" opacity="${dark ? '.18' : '.55'}"/>
${center}
</svg>`
}

const label = (r: Run) => {
  switch (r.phase) {
    case 'analyse':
      return 'Analyse du prompt…'
    case 'questions':
      return `Questions (${r.asked} posée${r.asked > 1 ? 's' : ''})`
    case 'reecriture':
      return 'Réorganisation…'
    case 'pret':
      return 'Prompt optimisé'
    case 'erreur':
      return r.note
    default:
      return 'Clarifie et réorganise ton prompt avant l’envoi'
  }
}

// Le cœur : questions jusqu'à être complet, puis réécriture. Renvoie le prompt réorganisé, ou null.
async function improve($: EngineInterface, draft: string): Promise<{ text: string; answers: number } | null> {
  const set = (patch: Partial<Run>) => update($, run, r => ({ ...r, ...patch }))
  await update($, run, () => ({ ...IDLE, phase: 'analyse', progress: 3 }))

  // Contexte lu avant toute question : historique de la conversation et fichiers du dépôt.
  const ctx = await gatherContext($).catch((): Context => ({ history: '', project: '' }))
  const earlier = await read($, memo).catch(() => [] as QA[])
  const qa: QA[] = [...earlier]
  const fresh: QA[] = []
  const seen = new Set(earlier.map(x => norm(x.question)))
  let deduced: string[] = []
  let isStopped = false

  for (let round = 0; round < MAX_ROUNDS && !isStopped; round++) {
    const r = await $.model.complete({
      model: MODEL,
      system: ANALYSIS_SYSTEM,
      prompt: describe(draft, qa, ctx),
      schema: ANALYSIS_SCHEMA,
      maxTokens: 1500,
      effort: 'low',
    })
    const analysis = r.isAnswered ? parseJson<Analysis>(r.text) : null
    if (!analysis) {
      if (round === 0) {
        await set({ phase: 'erreur', note: 'Analyse impossible (modèle indisponible).' })
        return null
      }
      break
    }

    // La progression ne recule jamais : le cercle se remplit au fil des réponses.
    const progress = Math.max((await read($, run)).progress, clamp(analysis.completude))
    await set({ progress })
    if (Array.isArray(analysis.deduit)) deduced = analysis.deduit.filter(x => typeof x === 'string' && x.trim())
    // Filet de sécurité : une question déjà posée (dans ce tour ou avant) n'est jamais reposée.
    const questions = (analysis.questions ?? [])
      .filter(q => q && typeof q.question === 'string' && q.question.trim() && !seen.has(norm(q.question)))
      .slice(0, MAX_QUESTIONS_PER_ROUND)
    if (analysis.completude >= READY_AT || questions.length === 0) break

    await set({ phase: 'questions' })
    for (const q of questions) {
      const text = q.question.trim().endsWith('?') ? q.question.trim() : `${q.question.trim()} ?`
      const options = (q.options ?? []).map(o => o.trim()).filter(Boolean).slice(0, 4)
      while (options.length < 2) options.push(options.length === 0 ? 'Oui' : 'Peu importe')
      try {
        const answer = await $.ui.ask(text, {
          options,
          header: (q.header || 'Précision').slice(0, 12),
        })
        qa.push({ question: text, answer })
        fresh.push({ question: text, answer })
        seen.add(norm(text))
        const done = await read($, run)
        await set({ asked: done.asked + 1, progress: Math.min(89, done.progress + 4) })
      } catch {
        // Fermé par l'utilisateur : on réorganise avec ce qu'on a.
        isStopped = true
        break
      }
    }
    await set({ phase: 'analyse' })
  }

  if (fresh.length) await update($, memo, prev => [...prev, ...fresh].slice(-MEMO_MAX)).catch(() => undefined)

  await set({ phase: 'reecriture', progress: Math.max((await read($, run)).progress, 92) })
  const w = await $.model.complete({
    model: MODEL,
    system: REWRITE_SYSTEM,
    prompt: describe(draft, qa, ctx, deduced),
    schema: REWRITE_SCHEMA,
    maxTokens: 4000,
  })
  const rewritten = w.isAnswered ? parseJson<{ prompt: string }>(w.text)?.prompt?.trim() : undefined
  if (!rewritten) {
    await set({ phase: 'erreur', note: 'Réécriture impossible : message original conservé.' })
    return null
  }
  await set({ phase: 'pret', progress: 100 })
  return { text: rewritten, answers: fresh.length }
}

// Relayer : résumé .md par l'IA → fichier .md + conversation vidée où seul le .md reste.
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))
const stamp = (ms: number) => {
  const d = new Date(ms)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
}

// État réel de la session, lu au moment du clic (et non la valeur figée du dernier dessin).
async function isAnswering($: EngineInterface): Promise<boolean> {
  const info = await $.session.info().catch(() => undefined)
  return info?.state?.status === 'busy'
}

// 1. Le résumé en Markdown : d'abord par un « fork » de la conversation, sinon depuis le transcript.
async function summarise($: EngineInterface): Promise<string | null> {
  const fork = await $.model.fork({ prompt: RELAY_INSTRUCTIONS, effort: 'low' }).catch(() => null)
  if (fork?.isAnswered && fork.text.trim()) return fork.text.trim()

  const rows = await $.session.messages({ last: 400 }).catch(() => null)
  if (!rows || 'deny' in rows || rows.length === 0) return null
  let transcript = rows.map(r => `### ${r.role}\n${r.text}`).join('\n\n')
  if (transcript.length > 600_000) transcript = transcript.slice(-600_000)
  const r = await $.model.complete({
    model: MODEL,
    system: RELAY_INSTRUCTIONS,
    prompt: `<conversation>\n${transcript}\n</conversation>`,
    maxTokens: 8000,
  })
  return r.isAnswered && r.text.trim() ? r.text.trim() : null
}

async function relayNow($: EngineInterface, reason: 'bouton' | 'auto'): Promise<string> {
  const now = await $.clock.now()
  const current = await read($, relay)
  // Un relais resté « en cours » plus de 5 min (rechargement, panne) ne bloque plus le bouton.
  if (current.phase === 'resume' && now - current.startedAt < 5 * 60_000) return 'Relais déjà en cours.'
  if (await isAnswering($)) {
    $.ui.toast('Une réponse est en cours : relance Relayer quand elle est terminée.')
    return 'Une réponse est en cours.'
  }

  const fail = async (note: string) => {
    await update($, relay, () => ({ ...IDLE_RELAY, phase: 'erreur', note }))
    $.ui.toast(note)
    return note
  }
  const step = (progress: number, note: string) =>
    update($, relay, () => ({ phase: 'resume', note, progress, startedAt: now }))

  await step(15, 'Résumé de la discussion…')
  const md = await summarise($)
  if (!md) return fail('Relais impossible : le résumé n’a pas pu être généré.')

  // 2. Destination 1 : le fichier .md, enregistré dans le dossier de travail.
  await step(55, 'Enregistrement du résumé…')
  const file = `relais/relais-${stamp(now)}.md`
  const saved = await $.fs
    .write(file, `${md}\n`)
    .then(() => true)
    .catch(() => false)

  // 3. On vide la conversation (la même), puis destination 2 : le .md y est renvoyé comme seul message.
  await step(75, 'Vidage de la conversation…')
  let cleared = false
  let why = ''
  try {
    await $.command.run({ command: 'clear' })
    cleared = true
  } catch (err) {
    why = errText(err)
    try {
      const r = await $.session.load({ messages: [] })
      cleared = r.skip === undefined
      if (!cleared) why = [why, r.skip].filter(Boolean).join(' / ')
    } catch (err2) {
      why = `${why} / ${errText(err2)}`
    }
  }
  if (!cleared) {
    return fail(`Relais impossible : la conversation n’a pas pu être vidée (${why}).${saved ? ` Résumé gardé dans ${file}.` : ''}`)
  }

  const header = `# Relais de conversation${saved ? ` — \`${file}\`` : ''}\n\nLa conversation précédente a été vidée. Voici son résumé : c’est le seul contexte à garder.\n\n---\n\n`
  await $.prompt.submit({ text: `${header}${md}` }).catch(() => undefined)

  const note = `Relayé${reason === 'auto' ? ' automatiquement' : ''}${saved ? ` · ${file}` : ''}`
  await update($, relay, () => ({ phase: 'pret', note, progress: 100, startedAt: now }))
  $.ui.toast(`${note}. On repart de zéro avec le résumé.`)
  return note
}

// Lance le relais hors du hook appelant : /clear attend que la session soit au repos.
const relayLater = ($: EngineInterface, reason: 'bouton' | 'auto') =>
  $.clock.after(0, () => {
    void relayNow($, reason).catch(() => undefined)
  })

const SEND = 'Envoyer l’optimisé'
const ORIGINAL = 'Envoyer l’original'
const CANCEL = 'Annuler'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await startDiscussions($).catch(() => undefined)
    await $.command.register({
      name: 'optimiser',
      description: 'Optimise le texte donné en argument, ou active/désactive l’optimisation avant l’envoi',
    })
    await $.command.register({
      name: 'relayer',
      description: 'Résumé .md de la discussion, puis la vide en ne gardant que ce .md (auto à 400k tokens)',
    })
    await $.command.register({
      name: 'caveman',
      description: 'Active ou désactive le mode caveman : réponses directes (état gardé entre les sessions)',
    })
    const saved = await $.store.get(CAVEMAN_KEY).catch(() => undefined)
    if (typeof saved === 'boolean') await update($, caveman, () => saved)
    await refreshLimits($)
    await update($, tick, () => Date.now())
    ticker?.cancel()
    ticker = $.clock.every(60_000, () => void update($, tick, () => Date.now()).catch(() => undefined))
    return next(e)
  })

  on('command.run', { command: 'caveman' }, async $ => {
    await setCaveman($, !(await read($, caveman)))
    return {}
  })

  // Token Usage : la session prévient dès qu'une fenêtre bouge d'un point.
  on('session.measure', async ($, e, next) => {
    await refreshLimits($, e.rateLimits).catch(() => undefined)
    return next(e)
  })

  // Caveman actif : son bloc est ajouté à la fin du prompt système, à chaque requête.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    const isCaveman = await read($, caveman).catch(() => false)
    const others = result.sections.filter(x => x.id !== CAVEMAN_SECTION)
    if (!isCaveman) return others.length === result.sections.length ? result : { sections: others }
    return { sections: [...others, { id: CAVEMAN_SECTION, text: CAVEMAN_PROMPT, scope: 'session' as const }] }
  })

  on('command.run', { command: 'relayer' }, async $ => {
    relayLater($, 'bouton')
    return { text: 'Relais lancé : résumé .md, puis la conversation est vidée.' }
  })

  // Déclenchement automatique : dès que la session est au repos au-delà de 400k tokens de contexte.
  on('session.state', async ($, e, next) => {
    discussionsChanged($)
    const result = await next(e)
    // Après un échec, pas de nouvel essai auto avant le prochain message (évite une boucle).
    const last = await read($, relay).catch(() => IDLE_RELAY)
    if (e.status === 'idle' && last.phase === 'repos') {
      const tokens = (await $.session.usage().catch(() => undefined))?.context.tokens ?? 0
      if (tokens >= RELAY_AT_TOKENS) relayLater($, 'auto')
    }
    return result
  })

  on('command.run', { command: 'optimiser' }, async ($, e) => {
    const text = e.args.trim()
    if (!text) {
      const on_ = await update($, armed, a => !a)
      return { text: on_ ? 'Optimisation avant l’envoi : activée.' : 'Optimisation avant l’envoi : désactivée.' }
    }
    const result = await improve($, text)
    if (!result) return { text: 'Optimisation impossible.' }
    const filled = await $.prompt.fill({ text: result.text, mode: 'replace' }).catch(() => ({ isFilled: false }))
    if (!filled.isFilled) await $.ui.copy({ text: result.text }).catch(() => undefined)
    return { text: `Prompt optimisé${filled.isFilled ? ' (placé dans la zone de saisie)' : ' (copié)'} :\n\n${result.text}` }
  })

  // Le moment clé : le message est intercepté à l'envoi, optimisé, puis confirmé.
  on('prompt.submit', async ($, e, next_) => {
    const next = async (x: PromptSubmitInput) => next_(await withCaveman($, x))
    const isOn = await read($, armed).catch(() => false)
    const state = await read($, run).catch(() => IDLE)
    const text = e.text.trim()
    const isCandidate =
      isOn &&
      !isBusy(state.phase) &&
      e.origin.kind === 'composer' &&
      !e.command &&
      !e.isMeta &&
      !e.turnId &&
      !text.startsWith('/') &&
      text.length >= MIN_CHARS

    const rl = await read($, relay).catch(() => IDLE_RELAY)
    if (rl.phase === 'pret' || rl.phase === 'erreur') {
      await update($, relay, () => IDLE_RELAY).catch(() => undefined)
    }

    if (!isCandidate) {
      if (state.phase === 'pret' || state.phase === 'erreur') {
        await update($, run, () => IDLE).catch(() => undefined)
      }
      return next(e)
    }

    const result = await improve($, text).catch(() => null)
    if (!result) {
      $.ui.toast('Optimisation impossible : message original envoyé.')
      await update($, run, () => IDLE).catch(() => undefined)
      return next(e)
    }

    $.ui.log(`✦ Prompt optimisé :\n\n${result.text}`)
    let choice = SEND
    try {
      choice = await $.ui.ask('Quel message veux-tu envoyer ?', {
        options: [SEND, ORIGINAL, CANCEL],
        header: 'Optimiser',
      })
    } catch {
      choice = CANCEL
    }
    await update($, run, () => IDLE).catch(() => undefined)

    if (choice === CANCEL) {
      await $.prompt.fill({ text: result.text, mode: 'replace' }).catch(() => undefined)
      return { drop: 'Envoi annulé. Le prompt optimisé est dans le journal ci-dessus.' }
    }
    if (choice === ORIGINAL) return next(e)
    if (choice !== SEND) {
      // Réponse libre tapée sous « Autre » : on l'ajoute comme précision.
      return next({ ...e, text: `${result.text}\n\n**Précision** : ${choice}` })
    }
    return next({ ...e, text: result.text })
  }).catch(async ($, e, next) => next(await withCaveman($, e))) // en cas de panne, le message original part tel quel

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const r = await read($, run)
    const isOn = await read($, armed)
    const rl = await read($, relay)
    const isCaveman = await read($, caveman)
    const lim = await read($, limits)
    const now = (await read($, tick)) || Date.now()
    const windows = [
      { key: 'five', name: 'séance de 5 h', w: lim.five },
      { key: 'week', name: 'semaine', w: lim.week },
    ].map(x => {
      const left = x.w ? Math.max(0, Math.min(100, Math.round(100 - x.w.percentUsed))) : null
      return { ...x, left, reset: untilReset(x.w?.resetsAt, now) }
    })
    const hasLimits = windows.some(x => x.left !== null)
    const toggleCaveman = () => setCaveman($, !isCaveman)
    const relaying = rl.phase === 'resume'
    const doRelay = async () => {
      if (busy) return
      await relayNow($, 'bouton')
    }
    const busy = isBusy(r.phase)
    const toggle = async () => {
      if (busy) return
      const now = await update($, armed, a => !a)
      $.ui.toast(
        now
          ? 'Optimiser activé : tes prochains messages seront optimisés avant l’envoi.'
          : 'Optimiser désactivé.',
      )
    }
    const status = relaying
      ? rl.note || 'Relais en cours…'
      : rl.phase === 'pret' || rl.phase === 'erreur'
        ? rl.note
        : busy
      ? `${label(r)} · ${r.progress} %`
      : r.phase === 'erreur'
        ? r.note
        : isOn
          ? 'Activé : ton message sera optimisé à l’envoi'
          : 'Désactivé : clique pour activer'

    // Discussions : les widgets des conversations, au-dessus des autres mods.
    const top = await discussionsBand($, e)

    if (e.surface === 'terminal') {
      const { Box, Button, Progress, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {top}
          <Box flexDirection="row" gap={1}>
            <Text color={isOn ? ACCENT : undefined} dimColor={!isOn}>
              {isOn ? '◉' : '○'}
            </Text>
            <Button key="optimiser" variant={isOn ? 'primary' : 'secondary'} hotkey="o" onPress={toggle}>
              Optimiser
            </Button>
            <Button key="relayer" variant="secondary" hotkey="r" onPress={doRelay}>
              Relayer
            </Button>
            <Button key="caveman" variant={isCaveman ? 'primary' : 'secondary'} hotkey="c" onPress={toggleCaveman}>
              {isCaveman ? 'Caveman ●' : 'Caveman ○'}
            </Button>
            <Text dimColor>│</Text>
            {hasLimits ? (
              windows.map(x =>
                x.left === null ? null : (
                  <Text key={x.key} wrap="truncate-end">
                    <Text color={levelColor(x.left)}>{'▮'.repeat(Math.round(x.left / 20))}</Text>
                    <Text dimColor>{'▯'.repeat(5 - Math.round(x.left / 20))}</Text>
                    <Text bold color={levelColor(x.left)}> {x.left} %</Text>
                    <Text dimColor> ↻{x.reset}</Text>
                  </Text>
                ),
              )
            ) : (
              <Text dimColor>Tokens : en attente</Text>
            )}
            {busy ? (
              <Progress label={label(r)} value={r.progress} max={100} valueText={`${r.progress} %`} color={ACCENT} />
            ) : (
              <Text dimColor wrap="truncate-end">
                {status}
              </Text>
            )}
          </Box>
        </Box>
      )
    }

    const { Box, Button, Svg, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" gap={1}>
        {top}
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Button key="optimiser" label={isOn ? 'Optimiser (activé)' : 'Optimiser (désactivé)'} plain onPress={toggle}>
            <Box
              flexDirection="row"
              alignItems="center"
              gap={1}
              paddingX={1}
              flexShrink={0}
              minWidth={cardWidth('Optimiser', 36)}
              borderStyle="round"
              borderColor={isOn ? ACCENT : ACCENT_SOFT}
            >
              <Svg
                source={orb(busy ? r.progress : isOn ? 100 : 0, busy ? r.phase : 'repos', false)}
                alt={busy ? `Optimisation : ${r.progress} %` : isOn ? 'Optimiser activé' : 'Optimiser désactivé'}
                width={ICON_H}
                height={ICON_H}
              />
              <Text bold color={isOn ? ACCENT : undefined} dimColor={!isOn}>
                Optimiser
              </Text>
            </Box>
          </Button>
          <Button key="relayer" label="Relayer" plain onPress={doRelay}>
            <Box
              flexDirection="row"
              alignItems="center"
              gap={1}
              paddingX={1}
              flexShrink={0}
              minWidth={cardWidth('Relayer', 36)}
              borderStyle="round"
              borderColor={ACCENT}
            >
              <Svg
                source={orb(relaying ? rl.progress : 0, relaying ? 'reecriture' : 'repos', false, 'relay')}
                alt={relaying ? 'Relais en cours' : 'Relayer'}
                width={ICON_H}
                height={ICON_H}
              />
              <Text bold color={ACCENT}>
                Relayer
              </Text>
            </Box>
          </Button>
          <Button key="caveman" label={isCaveman ? 'Caveman (activé)' : 'Caveman (désactivé)'} plain onPress={toggleCaveman}>
            <Box
              flexDirection="row"
              alignItems="center"
              gap={1}
              paddingX={1}
              flexShrink={0}
              minWidth={cardWidth('Caveman', 64)}
              borderStyle="round"
              borderColor={isCaveman ? ACCENT : ACCENT_SOFT}
            >
              <Svg
                source={toggleSvg(isCaveman)}
                alt={isCaveman ? 'Caveman activé' : 'Caveman désactivé'}
                width={64}
                height={ICON_H}
              />
              <Text bold color={isCaveman ? ACCENT : undefined} dimColor={!isCaveman}>
                Caveman
              </Text>
            </Box>
          </Button>
          <Box
            key="tokens"
            flexDirection="row"
            alignItems="center"
            paddingX={1}
            flexShrink={0}
            borderStyle="round"
            borderColor={ACCENT_SOFT}
          >
            <Svg
              key="tokens-jauges"
              source={tokensSvg(windows)}
              alt={
                hasLimits
                  ? windows
                      .filter(x => x.left !== null)
                      .map(x => `${x.name} : ${x.left} % restants, reset dans ${x.reset}`)
                      .join(' ; ')
                  : 'Tokens : en attente de la première réponse'
              }
              width={TOKENS_W}
              height={ICON_H}
            />
          </Box>
          <Box flexShrink={1} minWidth={0}>
            <Text dimColor wrap="truncate-end">
              {status}
            </Text>
          </Box>
        </Box>
      </Box>
    )
  })
}
