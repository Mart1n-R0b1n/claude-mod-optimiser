import { expect, test } from 'claude-code/testing'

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

test('Relayer est à droite d’Optimiser et résume la discussion', async ($, on) => {
  const compacts: (string | undefined)[] = []
  on('ui.toast', () => ({ value: undefined }))
  on('session.compact', (_, e) => {
    compacts.push(e.instructions)
    return { messages: [{ role: 'user', text: 'Résumé', toolUses: [] }] as any, tokensBefore: 420_000, tokensAfter: 12_000 }
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    compacts.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map((b: any) => b.key)).toEqual(['optimiser', 'relayer'])
    await ui.press({ key: 'relayer' })
    expect(compacts.length).toBe(1)
    expect(compacts[0]).toContain('repartir de zéro')
    expect((await ui.find({ type: 'Text', text: /Relayé/ }))?.text).toContain('420k → 12k')
    await ui.unmount()
    await $.prompt.submit({ text: 'ok', wait: false, origin: { kind: 'composer' } } as any).catch(() => undefined)
  }
})

test('relais automatique au-delà de 400k tokens, pas en dessous', async ($, on) => {
  let compacts = 0
  let tokens = 120_000
  on('ui.toast', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens, window: 1_000_000 }, rateLimits: [] } }))
  on('session.compact', () => {
    compacts += 1
    return { messages: [{ role: 'user', text: 'Résumé', toolUses: [] }] as any, tokensBefore: tokens, tokensAfter: 10_000 }
  })
  on('session.state', (_, e) => e as any)

  await $.session.state({ status: 'idle' } as any)
  expect(compacts).toBe(0)

  tokens = 410_000
  await $.session.state({ status: 'idle' } as any)
  expect(compacts).toBe(1)
})
