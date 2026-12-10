/**
 * Scénarios de démo enregistrés (`demo/*.json`) : un chercheur pose des nœuds, écrit une démonstration, la soumet ;
 * l'orchestrateur la fait vérifier et Lean la prouve. Ce module est pur : lecture et validation du JSON, état du
 * graphe et de la conversation à un instant donné du scénario. Le serveur simulé (`scenario-serveur.ts`) s'en sert
 * pour rejouer l'histoire sans réseau ; le déroulé à l'écran est dans `scenario.ts`.
 */

import type {
  Agent, Arete, Demonstration, Graphe, Message, Noeud, PlacementVue, Statut, TypeNoeud, Validite, Vue,
} from './api'

/** Un nœud posé par le chercheur, avec sa case dans la grille. */
export interface NoeudScenario {
  id: string
  nom: string
  enonce: string
  type: TypeNoeud
  admis: boolean
  raison_admis: string
  colonne: number
  ligne: number
}

export interface DemonstrationScenario {
  noeud_id: string
  nom_demonstration: string
  justifie_par: string[]
  demonstration: string
}

export interface VerdictScenario {
  validite: 'valide' | 'invalide'
  confiance: number
  justification: string
  /** Preuve Lean 4 (Mathlib) qui compile ; null si Lean ne l'a pas prouvée. */
  lean: string | null
  modele: string
}

/** Un message de la conversation, `t` secondes après la soumission. */
export interface MessageScenario {
  t: number
  role: Message['role']
  contenu: string
  donnees?: Record<string, unknown> | null
  agent?: string | null
}

/** L'arbre des agents à partir de `t` ; `debut`, `fin` et `depuis` y sont relatifs à la soumission. */
export interface AgentsScenario {
  t: number
  agents: Agent[]
}

export interface ScenarioEnregistre {
  version: 1
  /** Court, sans espace : « lean », « syllogisme ». */
  id: string
  projet: { nom: string; description: string }
  /** Signature des écritures du chercheur. */
  auteur: string
  /** Dans l'ordre où le chercheur les pose. */
  noeuds: NoeudScenario[]
  demonstration: DemonstrationScenario
  verdict: VerdictScenario
  conversation: {
    titre: string
    /** Message de soumission (pour l'espace figé : celui du scénario joué est celui que la fenêtre envoie). */
    question: string
    /** Fin du tour de l'orchestrateur (s). */
    duree: number
    /** Instant où le verdict est écrit dans le graphe (s). */
    verdict_a: number
    messages: MessageScenario[]
    agents: AgentsScenario[]
  }
}

/** Avancement de la démonstration dans le graphe. */
export type PhaseDemonstration = 'absente' | 'soumise' | 'jugee'

/** Étapes du scénario, dans l'ordre où elles se jouent (bandeau de `scenario.ts`). */
export const ETAPES = [
  { id: 'espace', libelle: 'Espace « Démo · Scénario Lean »' },
  { id: 'noeuds', libelle: 'Le chercheur pose les nœuds' },
  { id: 'fenetre', libelle: 'Il écrit la démonstration' },
  { id: 'soumission', libelle: 'Il la soumet à l’IA' },
  { id: 'verification', libelle: 'L’orchestrateur la fait vérifier' },
  { id: 'verdict', libelle: 'Lean la prouve : flèche verte' },
] as const

export type IdEtape = (typeof ETAPES)[number]['id']

/** L'étape qui suit `id` (null après la dernière). */
export function etapeSuivante(id: IdEtape): IdEtape | null {
  const i = ETAPES.findIndex((e) => e.id === id)
  return ETAPES[i + 1]?.id ?? null
}

// ─── Lecture ──────────────────────────────────────────────────────────────────

class ScenarioInvalide extends Error {}

function verifier(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ScenarioInvalide(`Scénario enregistré invalide : ${message}`)
}

const estTexte = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const estNombre = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const objet = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

/** Lit et valide un scénario enregistré ; lève une erreur qui dit ce qui ne va pas. */
export function lireScenario(brut: unknown): ScenarioEnregistre {
  const s = objet(brut)
  verifier(s.version === 1, 'version attendue : 1')
  verifier(estTexte(s.id) && /^[a-z0-9_-]+$/.test(s.id), 'id manquant ou mal formé')
  verifier(estTexte(objet(s.projet).nom), 'projet.nom manquant')
  verifier(estTexte(s.auteur), 'auteur manquant')
  verifier(Array.isArray(s.noeuds) && s.noeuds.length > 0, 'aucun nœud')
  const ids = new Set<string>()
  const cases = new Set<string>()
  for (const brutNoeud of s.noeuds as unknown[]) {
    const n = objet(brutNoeud)
    verifier(estTexte(n.id) && /^[a-z0-9_]+$/.test(n.id), `id de nœud mal formé : ${String(n.id)}`)
    verifier(!ids.has(n.id), `nœud en double : ${n.id}`)
    verifier(estTexte(n.nom) && estTexte(n.enonce), `nom ou énoncé manquant : ${n.id}`)
    verifier(estTexte(n.type), `type manquant : ${n.id}`)
    verifier(typeof n.admis === 'boolean', `admis manquant : ${n.id}`)
    verifier(!n.admis || estTexte(n.raison_admis), `raison d'admettre manquante : ${n.id}`)
    verifier(Number.isInteger(n.colonne) && Number.isInteger(n.ligne), `case manquante : ${n.id}`)
    const k = `${String(n.colonne)},${String(n.ligne)}`
    verifier(!cases.has(k), `deux nœuds dans la case ${k}`)
    ids.add(n.id)
    cases.add(k)
  }
  const d = objet(s.demonstration)
  verifier(estTexte(d.noeud_id) && ids.has(d.noeud_id), 'la démonstration conclut sur un nœud inconnu')
  verifier(estTexte(d.nom_demonstration) && estTexte(d.demonstration), 'démonstration sans nom ou sans texte')
  verifier(Array.isArray(d.justifie_par) && d.justifie_par.every((p) => typeof p === 'string' && ids.has(p) && p !== d.noeud_id),
    'prémisse inconnue')
  const v = objet(s.verdict)
  verifier(v.validite === 'valide' || v.validite === 'invalide', 'verdict.validite : valide ou invalide')
  verifier(estNombre(v.confiance) && v.confiance >= 0 && v.confiance <= 1, 'verdict.confiance entre 0 et 1')
  verifier(v.lean === null || (estTexte(v.lean) && v.lean.includes('import Mathlib') && !/\bsorry\b/.test(v.lean)),
    'verdict.lean : un fichier Lean 4 complet, sans sorry')
  const c = objet(s.conversation)
  verifier(estTexte(c.titre) && estTexte(c.question), 'conversation sans titre ou sans question')
  verifier(estNombre(c.duree) && estNombre(c.verdict_a) && c.verdict_a <= c.duree, 'durées incohérentes')
  verifier(Array.isArray(c.messages) && Array.isArray(c.agents) && c.agents.length > 0, 'messages ou agents manquants')
  let avant = -Infinity
  for (const m of c.messages as unknown[]) {
    const o = objet(m)
    verifier(estNombre(o.t) && o.t >= avant && o.t <= (c.duree as number), 'messages hors de la durée ou dans le désordre')
    verifier(['utilisateur', 'assistant', 'outil', 'systeme'].includes(String(o.role)) && typeof o.contenu === 'string', 'message mal formé')
    avant = o.t
  }
  avant = -Infinity
  for (const a of c.agents as unknown[]) {
    const o = objet(a)
    verifier(estNombre(o.t) && o.t >= avant && Array.isArray(o.agents), 'arbres des agents dans le désordre')
    avant = o.t
  }
  return brut as ScenarioEnregistre
}

// ─── État à un instant donné ─────────────────────────────────────────────────

/** Statut d'un nœud, comme `atlas/graphe.py` (`_statut`, prémisses établies). */
function statut(etabli: boolean, demos: Demonstration[]): Statut {
  if (etabli) return 'etabli'
  const validites = new Set(demos.map((d) => d.validite))
  if (validites.has('valide')) return 'suspendu'
  if (validites.has('a_verifier')) return 'a_verifier'
  return demos.length ? 'invalide' : 'ouvert'
}

/**
 * Graphe de l'espace du scénario : les nœuds déjà posés (`poses`, dans l'ordre du scénario), et la démonstration
 * selon `phase` ; `texte` remplace celui du scénario (ce que la fenêtre a vraiment envoyé).
 */
export function grapheDuScenario(
  sc: ScenarioEnregistre, projetId: string, poses: ReadonlySet<string>, phase: PhaseDemonstration, texte?: string,
): Graphe {
  const d = sc.demonstration
  const demo: Demonstration | null = phase === 'absente' || !poses.has(d.noeud_id) ? null : {
    projet_id: projetId,
    noeud_id: d.noeud_id,
    nom_demonstration: d.nom_demonstration,
    justifie_par: d.justifie_par.filter((p) => poses.has(p)),
    roles: {},
    demonstration: texte ?? d.demonstration,
    validite: (phase === 'jugee' ? sc.verdict.validite : 'a_verifier') as Validite,
    confiance: phase === 'jugee' ? sc.verdict.confiance : null,
    lean: phase === 'jugee' ? sc.verdict.lean : null,
    auteur: sc.auteur,
  }
  const noeuds = sc.noeuds.filter((n) => poses.has(n.id))
  const etablis = new Set(noeuds.filter((n) => n.admis).map((n) => n.id))
  if (demo && demo.validite === 'valide' && demo.justifie_par.every((p) => etablis.has(p))) etablis.add(demo.noeud_id)
  const resultat: Noeud[] = noeuds.map((n) => {
    const demos = demo && demo.noeud_id === n.id ? [demo] : []
    return {
      projet_id: projetId,
      id: n.id,
      nom: n.nom,
      enonce: n.enonce,
      admis: n.admis,
      type: n.type,
      details: null,
      parents: demos.length ? [...demo!.justifie_par] : [],
      enfants: demo && demo.justifie_par.includes(n.id) ? [demo.noeud_id] : [],
      conversation_id: null,
      statut: statut(etablis.has(n.id), demos),
      demonstrations: demos,
    }
  })
  const aretes: Arete[] = demo
    ? demo.justifie_par.map((p) => ({
      source: p, cible: demo.noeud_id, nom_demonstration: demo.nom_demonstration, validite: demo.validite, lean: !!demo.lean,
    }))
    : []
  return { noeuds: resultat, aretes }
}

/** Vue de l'espace : chaque nœud posé dans sa case, hors cadre. */
export function vueDuScenario(sc: ScenarioEnregistre, poses: ReadonlySet<string>): Vue {
  const placements: PlacementVue[] = sc.noeuds.filter((n) => poses.has(n.id)).map((n) => ({
    noeud_id: n.id, groupe_id: null, colonne: n.colonne, ligne: n.ligne, largeur: 1, hauteur: 1, fixe: true,
  }))
  return { groupes: [], placements, etiquettes: [], marques: [], figures: [], documents: [], liens_documents: [] }
}

/** Conversation `ecoule` secondes après la soumission (`t0` : son heure, en secondes depuis l'époque). */
export interface InstantConversation {
  /** Messages du scénario déjà écrits (index dans `conversation.messages`). */
  messages: number[]
  agents: Agent[]
  jugee: boolean
  finie: boolean
}

export function instantConversation(sc: ScenarioEnregistre, ecoule: number, t0: number): InstantConversation {
  const c = sc.conversation
  const messages = c.messages.flatMap((m, i) => (m.t <= ecoule ? [i] : []))
  const arbre = [...c.agents].reverse().find((a) => a.t <= ecoule) ?? c.agents[0]!
  const absolu = (x: number | null | undefined) => (x === null || x === undefined ? null : t0 + x)
  const agents = ecoule < arbre.t ? [] : arbre.agents.map((a) => ({ ...a, debut: t0 + a.debut, fin: absolu(a.fin), depuis: absolu(a.depuis) }))
  return { messages, agents, jugee: ecoule >= c.verdict_a, finie: ecoule >= c.duree }
}
