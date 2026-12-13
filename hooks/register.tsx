import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Phase, Relay, Run } from '../types'

// Palette reprise de liquid-glass.css (Mart1n-R0b1n/liquid-glass-ui).
const ACCENT = '#2459e6' // --lg-accent (clair)
const ACCENT_SOFT = '#7aa3ff' // --lg-accent (sombre)
const INK = '#12213d' // --lg-ink

const MODEL = 'sonnet'
const MAX_ROUNDS = 4
const MAX_QUESTIONS_PER_ROUND = 3
const READY_AT = 90

const IDLE: Run = { phase: 'repos', progress: 0, asked: 0, note: '' }
const run = atom({ plugin: 'optimiser', key: 'run' } as const, IDLE, {
  shape: 'run-1',
})

// Mode « avant l'envoi » : actif, chaque message envoyé est optimisé avant de partir.
const armed = atom({ plugin: 'optimiser', key: 'armed' } as const, true)
const MIN_CHARS = 20

// Relayer : résumé IA qui remplace l'historique, dans la même discussion.
const RELAY_AT_TOKENS = 400_000
const IDLE_RELAY: Relay = { phase: 'repos', note: '', progress: 0 }
const relay = atom({ plugin: 'optimiser', key: 'relay' } as const, IDLE_RELAY, { shape: 'relay-1' })
const RELAY_INSTRUCTIONS = `Résume la discussion pour repartir de zéro sans rien perdre d'important.
Garde : l'objectif de l'utilisateur et ses préférences, les décisions prises, l'état actuel du travail (fichiers, chemins, commandes, versions), ce qui reste à faire, les erreurs rencontrées et leurs solutions.
Laisse de côté les échanges sans suite, les essais abandonnés et les sorties d'outils déjà exploitées.
Écris le résumé dans la langue de l'utilisateur.`

const isBusy = (phase: Phase) =>
  phase === 'analyse' || phase === 'questions' || phase === 'reecriture'

type Question = { question: string; header: string; options: string[] }
type Analysis = { completude: number; questions: Question[] }
type QA = { question: string; answer: string }

const ANALYSIS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['completude', 'questions'],
  properties: {
    completude: { type: 'integer' },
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
On te donne le brouillon d'un utilisateur et les réponses qu'il a déjà données.
1. Estime "completude" (0 à 100) : à quel point l'assistant aurait TOUTES les informations pour faire exactement ce que veut l'utilisateur, sans deviner (objectif, contexte, contraintes, format/livrable attendu, critères de réussite, périmètre).
2. Si completude < ${READY_AT}, propose au plus ${MAX_QUESTIONS_PER_ROUND} questions, les plus utiles d'abord, jamais une question déjà posée ni dont la réponse est déjà dans le brouillon.
   - "question" : courte, se termine par "?".
   - "header" : 1 ou 2 mots, 12 caractères max.
   - "options" : 2 à 4 réponses probables, courtes (l'utilisateur peut aussi taper sa propre réponse).
3. Si completude >= ${READY_AT}, renvoie "questions": [].
Écris dans la langue du brouillon. Réponds uniquement en JSON : {"completude": number, "questions": [{"question","header","options"}]}.`

const REWRITE_SYSTEM = `Tu réorganises le brouillon d'un utilisateur en un prompt clair et complet, prêt à être envoyé à un assistant.
- Intègre toutes les réponses aux questions. N'invente aucun fait ni exigence.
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

const describe = (draft: string, qa: QA[]) =>
  `<brouillon>\n${draft}\n</brouillon>\n` +
  (qa.length === 0
    ? '<reponses>aucune</reponses>'
    : `<reponses>\n${qa.map(x => `- ${x.question}\n  → ${x.answer}`).join('\n')}\n</reponses>`)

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

  const qa: QA[] = []
  let isStopped = false

  for (let round = 0; round < MAX_ROUNDS && !isStopped; round++) {
    const r = await $.model.complete({
      model: MODEL,
      system: ANALYSIS_SYSTEM,
      prompt: describe(draft, qa),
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
    const questions = (analysis.questions ?? []).slice(0, MAX_QUESTIONS_PER_ROUND)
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

  await set({ phase: 'reecriture', progress: Math.max((await read($, run)).progress, 92) })
  const w = await $.model.complete({
    model: MODEL,
    system: REWRITE_SYSTEM,
    prompt: describe(draft, qa),
    schema: REWRITE_SCHEMA,
    maxTokens: 4000,
  })
  const rewritten = w.isAnswered ? parseJson<{ prompt: string }>(w.text)?.prompt?.trim() : undefined
  if (!rewritten) {
    await set({ phase: 'erreur', note: 'Réécriture impossible : message original conservé.' })
    return null
  }
  await set({ phase: 'pret', progress: 100 })
  return { text: rewritten, answers: qa.length }
}

// Relayer : la conversation est remplacée par un résumé IA (la compaction de /compact).
async function relayNow($: EngineInterface, reason: 'bouton' | 'auto'): Promise<string> {
  const current = await read($, relay)
  if (current.phase === 'resume') return 'Relais déjà en cours.'
  await update($, relay, () => ({ phase: 'resume', note: '', progress: 35 }))
  try {
    const r = await $.session.compact({ instructions: RELAY_INSTRUCTIONS })
    if (r.skip !== undefined) {
      await update($, relay, () => ({ phase: 'erreur', note: `Relais refusé : ${r.skip}`, progress: 0 }))
      return `Relais refusé : ${r.skip}`
    }
    const k = (n?: number) => (n === undefined ? '?' : `${Math.round(n / 1000)}k`)
    const note = `Relayé${reason === 'auto' ? ' automatiquement' : ''} : ${k(r.tokensBefore)} → ${k(r.tokensAfter)} tokens`
    await update($, relay, () => ({ phase: 'pret', note, progress: 100 }))
    $.ui.toast(`${note}. On repart de zéro avec le résumé.`)
    return note
  } catch {
    await update($, relay, () => ({ phase: 'erreur', note: 'Relais impossible pendant une réponse : réessaie après.', progress: 0 }))
    return 'Relais impossible.'
  }
}

const SEND = 'Envoyer l’optimisé'
const ORIGINAL = 'Envoyer l’original'
const CANCEL = 'Annuler'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'optimiser',
      description: 'Optimise le texte donné en argument, ou active/désactive l’optimisation avant l’envoi',
    })
    await $.command.register({
      name: 'relayer',
      description: 'Résume la discussion et repart de zéro avec ce résumé (auto au-delà de 400k tokens)',
    })
    return next(e)
  })

  on('command.run', { command: 'relayer' }, async $ => ({ text: await relayNow($, 'bouton') }))

  // Déclenchement automatique : dès que la session est au repos au-delà de 400k tokens de contexte.
  on('session.state', async ($, e, next) => {
    const result = await next(e)
    // Après un échec, pas de nouvel essai auto avant le prochain message (évite une boucle).
    const last = await read($, relay).catch(() => IDLE_RELAY)
    if (e.status === 'idle' && last.phase === 'repos') {
      const tokens = (await $.session.usage().catch(() => undefined))?.context.tokens ?? 0
      if (tokens > RELAY_AT_TOKENS) await relayNow($, 'auto')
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
  on('prompt.submit', async ($, e, next) => {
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
  }).catch(($, e, next) => next(e)) // en cas de panne, le message original part tel quel

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const r = await read($, run)
    const isOn = await read($, armed)
    const rl = await read($, relay)
    const relaying = rl.phase === 'resume'
    const doRelay = async () => {
      if (relaying || busy) return
      if (e.props.isWorking) {
        $.ui.toast('Attends la fin de la réponse en cours pour relayer.')
        return
      }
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
      ? 'Résumé de la discussion…'
      : rl.phase === 'pret' || rl.phase === 'erreur'
        ? rl.note
        : busy
      ? `${label(r)} · ${r.progress} %`
      : r.phase === 'erreur'
        ? r.note
        : isOn
          ? 'Activé : ton message sera optimisé à l’envoi'
          : 'Désactivé : clique pour activer'

    if (e.surface === 'terminal') {
      const { Box, Button, Progress, Text } = $.ui.resolve(e)
      return (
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
          {busy ? (
            <Progress label={label(r)} value={r.progress} max={100} valueText={`${r.progress} %`} color={ACCENT} />
          ) : (
            <Text dimColor>{status}</Text>
          )}
        </Box>
      )
    }

    const { Box, Button, Svg, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" alignItems="center" gap={1}>
        <Button key="optimiser" label={isOn ? 'Optimiser (activé)' : 'Optimiser (désactivé)'} plain onPress={toggle}>
          <Box
            flexDirection="row"
            alignItems="center"
            gap={1}
            paddingX={1}
            borderStyle="round"
            borderColor={isOn ? ACCENT : ACCENT_SOFT}
          >
            <Svg
              source={orb(busy ? r.progress : isOn ? 100 : 0, busy ? r.phase : 'repos', false)}
              alt={busy ? `Optimisation : ${r.progress} %` : isOn ? 'Optimiser activé' : 'Optimiser désactivé'}
              width={36}
              height={36}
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
            borderStyle="round"
            borderColor={ACCENT}
          >
            <Svg
              source={orb(relaying ? rl.progress : 0, relaying ? 'reecriture' : 'repos', false, 'relay')}
              alt={relaying ? 'Relais en cours' : 'Relayer'}
              width={36}
              height={36}
            />
            <Text bold color={ACCENT}>
              Relayer
            </Text>
          </Box>
        </Button>
        <Text dimColor>{status}</Text>
      </Box>
    )
  })
}
