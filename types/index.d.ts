export type Phase = 'repos' | 'analyse' | 'questions' | 'reecriture' | 'pret' | 'erreur'

export type Run = {
  phase: Phase
  /** 0 à 100 : à quel point le prompt est complet. */
  progress: number
  /** Questions posées jusqu'ici. */
  asked: number
  note: string
}

export type Relay = {
  phase: 'repos' | 'resume' | 'pret' | 'erreur'
  note: string
  progress: number
  /** Début du relais en cours (ms), pour ne pas rester bloqué. */
  startedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    optimiser: { run: Shaped<Run>; armed: boolean; relay: Shaped<Relay>; caveman: boolean }
  }
}
