/**
 * Serveur simulé dans la page : il remplace les appels de `api` (mêmes signatures) et rejoue des scénarios
 * enregistrés, sans réseau, sans IA, sans rien écrire en base. Sert au scénario « enregistré » (secours de la démo en
 * direct) et à la coquille hors ligne (`/coquille`) : toute l'interface (vue du graphe, conversation, agent graph)
 * tourne alors comme avec le vrai serveur.
 *
 * Deux sortes d'espaces : figés (le scénario fini, sa conversation comprise) et vierges (créés par `creerProjet`,
 * que le scénario remplit : nœuds, démonstration, puis la réponse de l'orchestrateur rejouée à partir de l'envoi).
 */

import {
  api, RefusVue, simulation,
  type Conversation, type EtatConversation, type Execution, type Message, type Projet,
} from './api'
import {
  grapheDuScenario, instantConversation, vueDuScenario,
  type PhaseDemonstration, type ScenarioEnregistre,
} from './scenario-donnees'

interface ConversationSimulee {
  id: string
  projetId: string
  titre: string
  cree: string
  /** Messages de l'utilisateur (avant la réponse rejouée). */
  questions: Message[]
  /** Heure de l'envoi (ms), null tant que rien n'est envoyé. */
  t0: number | null
  /** Instant (s après l'envoi) où le tour a été arrêté. */
  arretA: number | null
}

interface EspaceSimule {
  projet: Projet
  scenario: ScenarioEnregistre
  poses: Set<string>
  phase: PhaseDemonstration
  /** Texte de la démonstration réellement envoyé par la fenêtre. */
  texte?: string
  conversations: ConversationSimulee[]
}

const INDISPONIBLE = 'Indisponible dans la version hors ligne (données figées).'
type Api = typeof api

export class ServeurSimule {
  private espaces: EspaceSimule[] = []
  private scenarios: ScenarioEnregistre[]
  private maintenant: () => number
  private original: Api | null = null
  private compteur = 0

  /** `scenarios[0]` sert aux espaces créés par `creerProjet` ; `maintenant` : horloge (ms), remplaçable en test. */
  constructor(scenarios: ScenarioEnregistre[], maintenant: () => number = () => Date.now()) {
    this.scenarios = scenarios
    this.maintenant = maintenant
  }

  /** Ajoute l'espace figé d'un scénario : tout est posé, jugé, et la conversation est finie. */
  ajouterFige(sc: ScenarioEnregistre): Projet {
    const conclusion = sc.noeuds.find((n) => n.id === sc.demonstration.noeud_id)!
    const espace = this.nouvelEspace(sc, `${conclusion.nom} (Lean ✓)`)
    for (const n of sc.noeuds) espace.poses.add(n.id)
    espace.phase = 'jugee'
    const c = this.nouvelleConversation(espace, sc.conversation.titre)
    c.questions.push(this.message(c, sc.conversation.question))
    c.t0 = this.maintenant() - (sc.conversation.duree + 60) * 1000
    return espace.projet
  }

  get actif(): boolean {
    return this.original !== null
  }

  /** Branche le serveur simulé à la place de `api` (rien ne part plus sur le réseau). */
  installer(): void {
    if (this.original) return
    this.original = { ...api }
    simulation.active = true
    const remplacements: Partial<Api> = {
      site: async () => ({ video: null, affiche: null, demo: null }),
      graphe: async (projetId) => {
        const e = this.espace(projetId)
        return grapheDuScenario(e.scenario, e.projet.id, e.poses, this.phase(e), e.texte)
      },
      vue: async (projetId) => {
        const e = this.espace(projetId)
        return vueDuScenario(e.scenario, e.poses)
      },
      organiserVue: async (projetId) => {
        this.espace(projetId)
        return { ok: true }
      },
      creerNoeud: async (projetId, noeud) => {
        const e = this.espace(projetId)
        if (!e.scenario.noeuds.some((n) => n.id === noeud.id)) throw new RefusVue(`Nœud hors du scénario enregistré : ${noeud.id}.`)
        if (e.poses.has(noeud.id)) throw new RefusVue(`Le nœud ${noeud.id} existe déjà.`)
        e.poses.add(noeud.id)
        return { id: noeud.id }
      },
      ajouterDemonstration: async (projetId, d) => {
        const e = this.espace(projetId)
        if (d.noeud_id !== e.scenario.demonstration.noeud_id || !e.poses.has(d.noeud_id)) {
          throw new RefusVue('Démonstration hors du scénario enregistré.')
        }
        e.phase = 'soumise'
        e.texte = d.demonstration
        return { ok: true }
      },
      imageFigure: async () => { throw new Error(INDISPONIBLE) },
      sceneFigure: async () => { throw new Error(INDISPONIBLE) },
      projets: async () => ({ utilisateur: 'camille', projets: this.espaces.map((e) => e.projet) }),
      creerProjet: async (nom) => {
        const sc = this.scenarios[0]
        if (!sc) throw new Error(INDISPONIBLE)
        return this.nouvelEspace(sc, nom).projet
      },
      supprimerProjet: async (projetId) => {
        this.espaces = this.espaces.filter((e) => e.projet.id !== projetId)
      },
      conversations: async (projetId) => this.espace(projetId).conversations.map((c) => this.resume(c)).reverse(),
      creerConversation: async (projetId) => this.resume(this.nouvelleConversation(this.espace(projetId), 'Nouvelle session')),
      fichiers: async (projetId) => ({ nom: this.espace(projetId).projet.dossier, chemin: '', type: 'dossier' as const, enfants: [] }),
      fichier: async () => { throw new Error(INDISPONIBLE) },
      conversation: async (id) => this.etat(this.conversation(id)),
      messages: async (id, apresId, agent) => this.messages(this.conversation(id), apresId, agent ?? null),
      agents: async (id) => {
        const c = this.conversation(id)
        const ecoule = this.ecoule(c)
        return ecoule === null ? [] : instantConversation(this.espaceDe(c).scenario, ecoule, c.t0! / 1000).agents
      },
      envoyer: async (id, contenu) => {
        const c = this.conversation(id)
        if (c.t0 !== null) throw new Error('La version enregistrée ne rejoue qu’un échange par session.')
        c.questions.push(this.message(c, contenu))
        c.t0 = this.maintenant()
        c.titre = this.espaceDe(c).scenario.conversation.titre
        return this.execution(c)
      },
      modeles: async () => ({
        modele_defaut: 'gpt-6-astra',
        effort_defaut: 'high',
        modeles: [{ id: 'gpt-6-astra', nom: 'gpt-6-astra', description: 'Version enregistrée', par_defaut: true, effort_defaut: 'high', efforts: ['high'] }],
      }),
      verifierCle: async () => { throw new Error(INDISPONIBLE) },
      oublierCle: async () => ({ ok: true }),
      preparerVoix: async () => ({ etat: 'indisponible' }),
      arreter: async (id) => {
        const c = this.conversation(id)
        const ecoule = this.ecoule(c)
        if (ecoule !== null && c.arretA === null) c.arretA = ecoule
        return { ok: true }
      },
    }
    Object.assign(api, remplacements)
  }

  /** Rend à `api` ses vrais appels. */
  retirer(): void {
    if (!this.original) return
    Object.assign(api, this.original)
    this.original = null
    simulation.active = false
  }

  // ─── interne ───

  private nouvelEspace(sc: ScenarioEnregistre, nom: string): EspaceSimule {
    const id = `enregistre-${sc.id}-${++this.compteur}`
    const projet: Projet = { id, nom, description: sc.projet.description, dossier: id, modifie_le: new Date(this.maintenant()).toISOString() }
    const espace: EspaceSimule = { projet, scenario: sc, poses: new Set(), phase: 'absente', conversations: [] }
    this.espaces.unshift(espace)
    return espace
  }

  private nouvelleConversation(e: EspaceSimule, titre: string): ConversationSimulee {
    const c: ConversationSimulee = {
      id: `${e.projet.id}-session-${++this.compteur}`, projetId: e.projet.id, titre,
      cree: new Date(this.maintenant()).toISOString(), questions: [], t0: null, arretA: null,
    }
    e.conversations.push(c)
    return c
  }

  private espace(projetId: string | null): EspaceSimule {
    const e = this.espaces.find((x) => x.projet.id === projetId) ?? (projetId === null ? this.espaces[0] : undefined)
    if (!e) throw new Error(`Espace inconnu de la version enregistrée : ${projetId}`)
    return e
  }

  private conversation(id: string): ConversationSimulee {
    for (const e of this.espaces) {
      const c = e.conversations.find((x) => x.id === id)
      if (c) return c
    }
    throw new Error(`Session inconnue de la version enregistrée : ${id}`)
  }

  private espaceDe(c: ConversationSimulee): EspaceSimule {
    return this.espace(c.projetId)
  }

  /** Secondes depuis l'envoi (bornées par un arrêt), null avant l'envoi. */
  private ecoule(c: ConversationSimulee): number | null {
    if (c.t0 === null) return null
    const t = (this.maintenant() - c.t0) / 1000
    return c.arretA === null ? t : Math.min(t, c.arretA)
  }

  /** La démonstration n'est jugée qu'au moment du verdict de la réponse rejouée. */
  private phase(e: EspaceSimule): PhaseDemonstration {
    if (e.phase !== 'soumise') return e.phase
    const c = e.conversations.find((x) => x.t0 !== null)
    const ecoule = c ? this.ecoule(c) : null
    if (ecoule !== null && instantConversation(e.scenario, ecoule, 0).jugee) e.phase = 'jugee'
    return e.phase
  }

  private message(c: ConversationSimulee, contenu: string): Message {
    return { id: c.questions.length + 1, execution_id: `${c.id}-tour`, role: 'utilisateur', contenu, donnees: null, agent: null, cree_le: new Date(this.maintenant()).toISOString() }
  }

  private execution(c: ConversationSimulee): Execution {
    const ecoule = this.ecoule(c)
    const sc = this.espaceDe(c).scenario
    const statut = c.arretA !== null && c.arretA < sc.conversation.duree ? 'arretee'
      : ecoule !== null && ecoule >= sc.conversation.duree ? 'terminee' : 'en_cours'
    return { id: `${c.id}-tour`, statut, erreur: null, usage: { total: { totalTokens: statut === 'terminee' ? 25400 : 0 } } }
  }

  private resume(c: ConversationSimulee): Conversation {
    return { id: c.id, titre: c.titre, session_agent: null, projet_id: c.projetId, modifie_le: c.cree }
  }

  private etat(c: ConversationSimulee): EtatConversation {
    const execution = c.t0 === null ? null : this.execution(c)
    const enCours = execution?.statut === 'en_cours'
    return { ...this.resume(c), en_cours: enCours, actif: enCours, brouillons: {}, derniere_execution: execution, appel_en_cours: false }
  }

  private messages(c: ConversationSimulee, apresId: number | undefined, agent: string | null): Message[] {
    const sc = this.espaceDe(c).scenario
    const ecoule = this.ecoule(c)
    const base = c.questions.length
    const t0 = c.t0 ?? this.maintenant()
    const rejoues: Message[] = ecoule === null ? [] : instantConversation(sc, ecoule, 0).messages.map((i) => {
      const m = sc.conversation.messages[i]!
      return {
        id: base + i + 1, execution_id: `${c.id}-tour`, role: m.role, contenu: m.contenu, donnees: m.donnees ?? null,
        agent: m.agent ?? null, cree_le: new Date(t0 + m.t * 1000).toISOString(),
      }
    })
    const voulu = agent === '/root' ? null : agent
    return [...(voulu === null ? c.questions : []), ...rejoues]
      .filter((m) => (m.agent ?? null) === voulu && (apresId === undefined || m.id > apresId))
  }
}
