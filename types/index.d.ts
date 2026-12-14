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

/** Une fenêtre de limite : part utilisée (0 à 100) et heure du reset (ISO 8601). */
export type Window = { percentUsed: number; resetsAt?: string }

/** Token Usage : fenêtres de 5 h et de 7 jours, null tant qu'aucune n'est rapportée. */
export type Limits = { five: Window | null; week: Window | null }

/** Discussions : état d'une discussion avec Claude (règle dans hooks/discussions.tsx). */
export type DiscussionState = 'actif' | 'en attente' | 'nouveau'

export type Discussion = { id: string; title: string; state: DiscussionState; detail: string; updatedAt: string }

/** La liste lue, l'erreur éventuelle de la dernière lecture et son heure (ms). */
export type Discussions = { items: Discussion[]; error: string | null; at: number }

declare module 'claude-code' {
  interface PluginState {
    optimiser: { run: Shaped<Run>; armed: boolean; relay: Shaped<Relay>; caveman: boolean; limits: Shaped<Limits>; tick: number; discussions: Shaped<Discussions> }
  }
}
