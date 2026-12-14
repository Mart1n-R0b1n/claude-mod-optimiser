import { expect, mock, test } from 'claude-code/testing'
import { tokensSvg } from '../hooks/register'
import { ago, PANE as DISCUSSIONS, parseSessions } from '../hooks/discussions'

const BAND = {
  plugin: 'optimiser',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const

const usage = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}
const OPTIMISED = '**Objectif** : un site portfolio'

const fakeModel = (on: any) => {
  let analyses = 0
  on('model.complete', (_: unknown, e: any) => {
    if (e.system?.includes('réorganises')) {
      expect(e.prompt).toContain('Portfolio')
      return { value: { isAnswered: true, text: JSON.stringify({ prompt: OPTIMISED }), usage } }
    }
    analyses += 1
    const body =
      analyses === 1
        ? { completude: 30, questions: [{ question: 'Quel type de site', header: 'Type', options: ['Portfolio', 'Boutique'] }] }
        : { completude: 95, questions: [] }
    return { value: { isAnswered: true, usage, text: JSON.stringify(body) } }
  })
}

const fakeAsk = (on: any, final: string, asked: string[]) =>
  on('tool.call', (_: unknown, e: any) => {
    if (e.tool !== 'AskUserQuestion') return { result: {} }
    const q = e.questions[0].question
    asked.push(q)
    const answer = q.startsWith('Quel message') ? final : 'Portfolio'
    return { result: { questions: e.questions, answers: { [q]: answer } } }
  })

test('le message est optimisé à l’envoi, après les questions', async ($, on) => {
  const asked: string[] = []
  const sent: string[] = []
  fakeModel(on)
  fakeAsk(on, 'Envoyer l’optimisé', asked)
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })

  await $.prompt.submit({ text: 'fais moi un site web pour moi', wait: false, origin: { kind: 'composer' } } as any)

  expect(asked).toEqual(['Quel type de site ?', 'Quel message veux-tu envoyer ?'])
  expect(sent).toEqual([OPTIMISED])
})

test('« Envoyer l’original » garde le texte tapé', async ($, on) => {
  const sent: string[] = []
  fakeModel(on)
  fakeAsk(on, 'Envoyer l’original', [])
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.prompt.submit({ text: 'fais moi un site web pour moi', wait: false, origin: { kind: 'composer' } } as any)
  expect(sent).toEqual(['fais moi un site web pour moi'])
})

test('un message court passe sans questions', async ($, on) => {
  let calls = 0
  const sent: string[] = []
  on('model.complete', () => {
    calls += 1
    return { value: { isAnswered: false, reason: 'empty-reply', usage } }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.prompt.submit({ text: 'ok merci', wait: false, origin: { kind: 'composer' } } as any)
  expect(calls).toBe(0)
  expect(sent).toEqual(['ok merci'])
})

test('le bouton active et désactive, sur chaque surface', async ($, on) => {
  on('ui.toast', () => ({ value: undefined }))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Activé/ }))?.text).toContain('Activé')
    await ui.press({ key: 'optimiser' })
    expect((await ui.find({ type: 'Text', text: /Désactivé/ }))?.text).toContain('Désactivé')
    await ui.press({ key: 'optimiser' })
    await ui.unmount()
  }
})

const SUMMARY = '# Résumé de la conversation\n\n## Objectif de l’utilisateur\nUn mod Relayer qui marche.'

// Le « moteur » simulé du relais : état de la session, fork, fichier, /clear, envoi.
const fakeRelay = (on: any, opts: { status?: 'busy' | 'idle'; clearFails?: boolean } = {}) => {
  const log = { forks: 0, files: [] as string[], cleared: 0, submitted: [] as string[], loads: 0 }
  const clock = mock.clock(on)
  ;(log as any).clock = clock
  on('ui.toast', () => ({ value: undefined }))
  on('session.info', () => ({ value: { state: { status: opts.status ?? 'idle' } } }))
  on('model.fork', () => {
    log.forks += 1
    return { value: { isAnswered: true, text: SUMMARY, usage } }
  })
  on('fs.write', (_: unknown, e: any) => {
    log.files.push(`${e.path}::${e.text}`)
    return { value: { version: 1 } }
  })
  on('command.run', (_: unknown, e: any) => {
    if (e.command !== 'clear') return { text: '' }
    if (opts.clearFails) throw new Error('clear indisponible')
    log.cleared += 1
    return { text: '' }
  })
  on('session.load', () => {
    log.loads += 1
    return { skip: 'hors du terminal' }
  })
  on('prompt.submit', (_: unknown, e: any) => {
    log.submitted.push(e.text)
    return { text: e.text }
  })
  return log
}

test('Relayer est à droite d’Optimiser, cliquable au repos, et fait tout le relais', async ($, on) => {
  const log = fakeRelay(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface, props: { ...BAND.props, isWorking: true } })
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map((b: any) => b.key)).toEqual(['optimiser', 'relayer', 'caveman'])
    // isWorking figé à true dans le dessin : le clic doit quand même marcher (état lu en direct).
    await ui.press({ key: 'relayer' })
    await ui.unmount()
    await $.prompt.submit({ text: 'ok', wait: false, origin: { kind: 'composer' } } as any).catch(() => undefined)
  }
  expect(log.forks).toBe(2)
  expect(log.cleared).toBe(2)
  expect(log.files.length).toBe(2)
  expect(log.files[0]).toMatch(/relais\/relais-\d{8}-\d{6}\.md::# Résumé de la conversation/)
  const relayed = log.submitted.filter(t => t.startsWith('# Relais de conversation'))
  expect(relayed.length).toBe(2)
  expect(relayed[0]).toContain(SUMMARY)
  expect(relayed[0]).toContain('relais/relais-')
})

test('pendant une vraie réponse, Relayer ne vide rien', async ($, on) => {
  const log = fakeRelay(on, { status: 'busy' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'relayer' })
  expect(log.forks).toBe(0)
  expect(log.cleared).toBe(0)
  await ui.unmount()
})

test('si la conversation ne peut pas être vidée, l’erreur réelle est affichée', async ($, on) => {
  const log = fakeRelay(on, { clearFails: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'relayer' })
  expect(log.loads).toBe(1)
  const text = (await ui.find({ type: 'Text', text: /Relais impossible/ }))?.text ?? ''
  expect(text).toContain('hors du terminal')
  expect(text).not.toContain('pendant une réponse')
  expect(log.submitted.length).toBe(0)
  await ui.unmount()
})

test('relais automatique à 400k tokens, pas en dessous', async ($, on) => {
  const log = fakeRelay(on)
  let tokens = 120_000
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens, window: 1_000_000 }, rateLimits: [] } }))
  on('session.state', (_: unknown, e: any) => e)

  await $.session.state({ status: 'idle' } as any)
  await (log as any).clock.advance(10)
  expect(log.forks).toBe(0)

  tokens = 400_000
  await $.session.state({ status: 'idle' } as any)
  await (log as any).clock.advance(10)
  expect(log.forks).toBe(1)
  expect(log.cleared).toBe(1)
})

const COMPOSE = { model: 'm', promptModel: 'm', surfaces: ['desktop'], tools: [], outputStyle: null, traits: [] } as const
const baseCompose = (on: any) =>
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))

test('Caveman : le bouton active le mode, l’enregistre et ajoute le bloc au prompt système', async ($, on) => {
  const stored: unknown[] = []
  on('store.set', (_: unknown, e: any) => {
    if (e.key === 'caveman') stored.push(e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('ui.toast', () => ({ value: undefined }))
  baseCompose(on)

  let { sections } = await $.prompt.compose(COMPOSE)
  expect(sections.map(x => x.id)).toEqual(['intro'])

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'caveman' })
    await ui.unmount()
    ;({ sections } = await $.prompt.compose(COMPOSE))
    const isOn = surface === 'terminal'
    expect(sections.some(x => x.id === 'optimiser:caveman')).toBe(isOn)
    if (isOn) expect(sections.at(-1)?.text).toContain('avertissements de sécurité ne sont jamais raccourcis')
  }
  expect(stored).toEqual([true, false])
})

test('Caveman : l’état enregistré est repris au début d’une session', async ($, on) => {
  on('command.register', (_: unknown, e: any) => ({ value: { command: e.name } }))
  on('store.get', (_: unknown, e: any) => ({ value: e.key === 'caveman' ? true : undefined }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  baseCompose(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const { sections } = await $.prompt.compose(COMPOSE)
  expect(sections.map(x => x.id)).toEqual(['intro', 'optimiser:caveman'])
})

test('Token Usage : en attente, puis les deux jauges avec % restant et reset', async ($, on) => {
  const now = Date.now()
  const inMin = (m: number) => new Date(now + (m - 0.5) * 60_000).toISOString()
  on('session.measure', (_: unknown, e: any) => ({ changed: e.changed }))
  {
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /en attente/ })).toBeTruthy()
    await ui.unmount()
  }
  {
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ key: 'tokens' })).toBeTruthy()
    await ui.unmount()
  }
  await $.session.measure({
    context: { window: 200_000 } as any,
    rateLimits: [
      { kind: 'five_hour', percentUsed: 62, resetsAt: inMin(102) },
      { kind: 'seven_day', percentUsed: 29, resetsAt: inMin(78 * 60) },
    ],
    changed: ['rateLimits'],
  } as any)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /38 %/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /71 %/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /1 h 42/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /3 j 6 h/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /5 h |7 j / })).toBeFalsy()
  await ui.unmount()
  const svg = tokensSvg([
    { left: 38, reset: '1 h 42' },
    { left: 71, reset: '3 j 6 h' },
  ])
  for (const t of ['38 %', '71 %', '↻ 1 h 42', '↻ 3 j 6 h', 'height="36"']) expect(svg).toContain(t)
  expect(tokensSvg([{ left: null, reset: '—' }, { left: null, reset: '—' }])).toContain('en attente')
})

const SESSIONS = (now: number) =>
  `<other-session nonce="x">Encadrement.\n${JSON.stringify({
    ccr: {
      data: [
        { id: 'session_a', title: 'Ancienne', status_bucket: 'SESSION_STATUS_BUCKET_COMPLETED', updated_at: new Date(now - 3 * 3600_000).toISOString() },
        { id: 'session_b', title: 'Appli Android', status_bucket: 'SESSION_STATUS_BUCKET_WORKING', updated_at: new Date(now - 60_000).toISOString() },
        { id: 'session_c', title: 'Réponse fraîche', status_bucket: 'SESSION_STATUS_BUCKET_COMPLETED', unread: true, updated_at: new Date(now - 5 * 60_000).toISOString() },
        { id: 'session_d', title: 'Bloquée', status_bucket: 'SESSION_STATUS_BUCKET_BLOCKED', updated_at: new Date(now - 10 * 60_000).toISOString() },
      ],
    },
  })}\n</other-session nonce="x">`

test('Discussions : états actif, nouveau et en attente, triés, à partir de list_sessions', async () => {
  const now = Date.now()
  const list = parseSessions(SESSIONS(now))
  expect(list.map(d => [d.id, d.state])).toEqual([
    ['session_b', 'actif'],
    ['session_c', 'nouveau'],
    ['session_d', 'en attente'],
    ['session_a', 'en attente'],
  ])
  expect(list[2]?.detail).toBe('attend ta réponse')
  expect(ago(new Date(now - 3 * 3600_000).toISOString(), now)).toBe('il y a 3 h')
})

test('Discussions : la barre latérale liste les discussions, chacune avec un lien qui l’ouvre', async ($, on) => {
  const now = Date.now()
  let calls = 0
  on('mcp.call', (_: unknown, e: any) => {
    expect([e.server, e.tool]).toEqual(['claude-code-remote', 'list_sessions'])
    calls += 1
    return { value: { content: [{ type: 'text', text: SESSIONS(now) }], isError: false } }
  })
  on('command.register', (_: unknown, e: any) => ({ value: { command: e.name } }))
  on('store.get', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true } as any)
  await new Promise(r => (globalThis as any).setTimeout(r, 20))
  expect(calls).toBeGreaterThan(0)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({
      plugin: 'optimiser',
      component: 'Pane',
      requestId: DISCUSSIONS,
      props: { title: 'Discussions', isFocused: false, bodyColumns: 38, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
      surface,
    } as any)
    expect(await ui.find({ type: 'Text', text: /1 actif/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /1 nouveau/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /2 en attente/ })).toBeTruthy()
    const open = await ui.find({ type: 'Link', text: /Appli Android/ })
    expect(open).toBeTruthy()
    await ui.unmount()
  }
})
