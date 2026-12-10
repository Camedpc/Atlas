// Appels au serveur Atlas. Types calqués sur atlas/modeles.py.
//
// Le graphe (un par espace de travail) est servi partout (Vercel ou atlas.serveur) ; les conversations seulement
// par atlas.serveur
// (en local via le proxy Vite, ou sur la VM via VITE_API_URL).

const BASE = import.meta.env.VITE_API_URL ?? ''

/** Page de démo (/demo) : l'application ouverte sur l'espace de démo choisi dans la page admin. */
export const DEMO = /^\/demo\/?$/.test(location.pathname)

/** Les appels sont servis par un serveur simulé dans la page (scénario enregistré, coquille hors ligne :
 * `scenario-serveur.ts`) : rien n'est lu ni écrit en base, et ses ids ne doivent pas être retenus. */
export const simulation = { active: false }

// Jeton d'accès du serveur de l'orchestrateur (ATLAS_JETON_ACCES), saisi une fois et gardé dans ce navigateur.
const CLE_JETON = 'atlas.jeton'

export function lireJeton(): string | null {
  try {
    return localStorage.getItem(CLE_JETON)
  } catch {
    return null
  }
}

export function enregistrerJeton(jeton: string) {
  try {
    localStorage.setItem(CLE_JETON, jeton)
  } catch {
    // navigation privée : le jeton ne tiendra que le temps de la page
  }
  jetonEnMemoire = jeton
}

let jetonEnMemoire = lireJeton()

// Clé OpenAI de l'utilisateur (facultative), gardée dans ce navigateur seulement : ses tours de l'orchestrateur
// passent alors par ses crédits. Envoyée seulement aux routes qui font travailler Codex (en-tête X-Atlas-Cle-OpenAI).
const CLE_OPENAI = 'atlas.cle-openai'

let cleEnMemoire: string | null = (() => {
  try {
    return localStorage.getItem(CLE_OPENAI)
  } catch {
    return null
  }
})()

export function cleOpenAI(): string | null {
  return cleEnMemoire
}

/** Enregistre (ou efface, avec null) la clé OpenAI de ce navigateur. */
export function enregistrerCleOpenAI(cle: string | null) {
  cleEnMemoire = cle
  try {
    if (cle) localStorage.setItem(CLE_OPENAI, cle)
    else localStorage.removeItem(CLE_OPENAI)
  } catch {
    // navigation privée : la clé ne tiendra que le temps de la page
  }
}

/** « sk-proj-…abcd » : de quoi reconnaître sa clé sans l'afficher. */
export function cleMasquee(cle: string): string {
  return `${cle.slice(0, cle.startsWith('sk-proj-') ? 8 : 3)}…${cle.slice(-4)}`
}

/** Réglages publics du site (GET /api/site) : vidéo de l'accueil et son affiche, espace de démo. */
export interface ReglagesSite {
  video: string | null
  affiche: string | null
  /** Id de l'espace de démo (la copie de travail), null si l'admin n'en a pas choisi. */
  demo: string | null
}

/** État de la page admin (GET /api/admin). */
export interface EtatAdmin {
  projets: Projet[]
  demo: { modele?: string; copie?: string } | null
  site: ReglagesSite
  video: { chemin: string; type: string; nom: string } | null
}

/** Mot de passe admin refusé (401) ou page admin désactivée (503) : le message est à montrer tel quel. */
export class AdminRefuse extends Error {}

/** Appel d'une route admin (mot de passe en en-tête X-Atlas-Admin) ; l'erreur porte le message du serveur. */
async function appelAdmin<T>(motDePasse: string, chemin: string, init: RequestInit = {}): Promise<T> {
  const entetes: Record<string, string> = { 'X-Atlas-Admin': motDePasse, ...(init.headers as Record<string, string>) }
  const r = await fetch(BASE + chemin, { ...init, headers: entetes })
  const corps = await r.json().catch(() => null) as { detail?: unknown } | null
  const message = typeof corps?.detail === 'string' ? corps.detail : `Erreur ${r.status}`
  if (r.status === 401 || r.status === 503) throw new AdminRefuse(message)
  if (!r.ok) throw new Error(message)
  return corps as T
}

export const admin = {
  etat: (mdp: string) => appelAdmin<EtatAdmin>(mdp, '/api/admin'),
  /** L'espace devient le modèle de la démo, et la démo repart de lui. */
  choisirDemo: (mdp: string, modeleId: string) =>
    appelAdmin<{ ok: boolean; copie: Projet }>(mdp, '/api/admin/demo', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modele_id: modeleId }),
    }),
  reinitialiserDemo: (mdp: string) =>
    appelAdmin<{ ok: boolean; copie: Projet }>(mdp, '/api/admin/demo/reinitialiser', { method: 'POST' }),
  /** Téléverse la vidéo (ou l'affiche) de la page d'accueil ; `progression` reçoit la part envoyée (0 à 1). */
  televerser: (mdp: string, genre: 'video' | 'affiche', fichier: File, progression: (part: number) => void) =>
    new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${BASE}/api/admin/media/${genre}?nom=${encodeURIComponent(fichier.name)}`)
      xhr.setRequestHeader('X-Atlas-Admin', mdp)
      xhr.setRequestHeader('Content-Type', fichier.type)
      xhr.upload.onprogress = (e) => e.lengthComputable && progression(e.loaded / e.total)
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve()
        let message = `Erreur ${xhr.status}`
        try {
          const detail = JSON.parse(xhr.responseText).detail
          if (typeof detail === 'string') message = detail
        } catch {
          // réponse sans JSON
        }
        reject(xhr.status === 401 ? new AdminRefuse(message) : new Error(message))
      }
      xhr.onerror = () => reject(new Error('Serveur injoignable.'))
      xhr.send(fichier)
    }),
}

/** Le serveur a refusé le jeton (401) : l'interface doit en demander un. */
export class JetonRequis extends Error {}

export type Statut = 'etabli' | 'suspendu' | 'a_verifier' | 'invalide' | 'ouvert'
export type Validite = 'a_verifier' | 'valide' | 'invalide'
export type TypeNoeud =
  | 'hypothese' | 'definition' | 'axiome' | 'choix_modelisation' | 'decision' | 'lemme' | 'proposition'
  | 'theoreme' | 'assertion' | 'experience' | 'calcul' | 'observation' | 'resultat' | 'conjecture'
/** Rôle d'une prémisse dans une démonstration ; une prémisse absente de `roles` est principale. */
export type RolePremisse = 'principale' | 'auxiliaire' | 'technique' | 'contexte'

export interface Demonstration {
  projet_id: string
  noeud_id: string
  nom_demonstration: string
  justifie_par: string[]
  /** Rôle des prémisses non principales. */
  roles: Record<string, RolePremisse>
  demonstration: string
  validite: Validite
  /** Note du vérificateur (0 à 1), null tant qu'elle n'est pas jugée. */
  confiance: number | null
  /** Preuve Lean 4 (Mathlib) qui a compilé sans `sorry` ; null tant que Lean ne l'a pas vérifiée. */
  lean?: string | null
  auteur: string
}

export interface Noeud {
  projet_id: string
  id: string
  nom: string
  enonce: string
  admis: boolean
  type: TypeNoeud | null
  /** Décision : {question, alternatives, raison} ; choix de modélisation : {hypothese, portee, alternatives}. */
  details: Record<string, unknown> | null
  parents: string[]
  enfants: string[]
  conversation_id: string | null
  statut: Statut
  demonstrations: Demonstration[]
}

export interface Arete {
  source: string
  cible: string
  nom_demonstration: string
  validite: Validite
  /** Vérifiée par Lean 4. */
  lean?: boolean
}

export interface Graphe {
  noeuds: Noeud[]
  aretes: Arete[]
}

/** Vue du graphe d'un espace (atlas/vue.py) : cadres imbriqués et nœuds placés en cases de grille. */
export interface GroupeVue {
  id: string
  nom: string
  parent_id: string | null
  genre: 'sous_probleme' | 'etape' | 'piste_abandonnee' | 'libre'
  couleur: string | null
  replie: boolean
  ordre: number
  /** [colonne_min, ligne_min, colonne_max, ligne_max], bornes incluses ; null si le cadre est vide. */
  rectangle: [number, number, number, number] | null
}

export interface PlacementVue {
  noeud_id: string
  groupe_id: string | null
  colonne: number
  ligne: number
  largeur: number
  hauteur: number
  fixe: boolean
}

export interface EtiquetteVue {
  id: string
  nom: string
  couleur: string | null
}

export interface Vue {
  groupes: GroupeVue[]
  /** Nœuds et figures placés ; une figure y figure sous l'id « fig:<id> ». */
  placements: PlacementVue[]
  etiquettes: EtiquetteVue[]
  /** [noeud_id, etiquette_id]. */
  marques: [string, string][]
  /** Figures (graphiques et images) rattachées aux nœuds ; absent d'un serveur plus ancien. */
  figures?: FigureVue[]
  /** Fichiers et dossiers du projet mis dans le graphe (« doc:<id> ») ; absent d'un serveur plus ancien. */
  documents?: DocumentVue[]
  /** Liens nommés entre un document et un nœud, une figure ou un autre document. */
  liens_documents?: LienDocumentVue[]
}

/** Aperçu d'un document, calculé par le serveur à l'écriture (atlas/documents.py). */
export interface ApercuDocument {
  nature?: 'script' | 'donnees' | 'document' | 'image' | 'fichier' | 'dossier'
  taille?: number
  lignes?: number
  /** Premières lignes utiles (script, texte). */
  extrait?: string[]
  /** CSV : en-tête. */
  colonnes?: string[]
  /** JSON : clés du premier niveau. */
  cles?: string[]
  pages?: number
  titre_pdf?: string
  /** Dossier : premier niveau (« resultats/ » pour un sous-dossier), le reste compté dans `autres`. */
  entrees?: string[]
  autres?: number
  fichiers?: number
  dossiers?: number
}

/** Un fichier ou un dossier du projet, avec sa case dans la grille (« doc:<id> »). */
export interface DocumentVue {
  id: string
  /** Relatif au dossier du projet : « scripts_projet/double-pendule/simulation.py ». */
  chemin: string
  genre: 'fichier' | 'dossier'
  titre: string
  description: string | null
  apercu: ApercuDocument
  /** Vu sur le disque à la dernière vérification. */
  present: boolean
  modifie_le: string
}

export type RelationDocument = 'source' | 'implemente' | 'produit' | 'ecrit_dans' | 'entree' | 'redige_dans'

export interface LienDocumentVue {
  /** Id de nœud, « fig:<id> » ou « doc:<id> ». */
  de: string
  vers: string
  relation: RelationDocument
}

/** Axe d'un tracé (atlas/figures.py). */
export interface Axe {
  /** Markdown + LaTeX court (« $t$ »). */
  titre: string
  unite?: string
  echelle: 'lin' | 'log'
  min?: number
  max?: number
}

/** Paramètre d'une loi : valeur, incertitude, et le nœud qui la fournit. */
export interface ParametreLoi {
  valeur: number
  incertitude?: number
  noeud?: string
}

export type Serie =
  /** Points [x, y], [x, y, σy] ou [x, y, σy, σx]. */
  | { genre: 'mesures'; nom: string; source?: string; points: number[][] }
  /** Points [x, y], tracés en ligne. */
  | { genre: 'courbe'; nom: string; source?: string; points: number[][] }
  /** Loi échantillonnée par le serveur : points [x, y] et bande ±1σ [x, ymin, ymax]. */
  | {
    genre: 'loi'; nom: string; expression: string; variable: string; parametres: Record<string, ParametreLoi>
    de?: number; a?: number; points?: number[][]; bande?: number[][]
  }

export interface Trace {
  x: Axe
  y: Axe
  series: Serie[]
}

/** Une figure : tracé vectoriel, image et / ou scène 3D, qui illustre un nœud et a sa place dans la grille
 * (« fig:<id> »). */
export interface FigureVue {
  id: string
  noeud_id: string
  titre: string
  /** Markdown + LaTeX. */
  legende: string | null
  trace: Trace | null
  /** Vrai : une image est servie par GET /api/figures/{id}/image. */
  image: boolean
  image_largeur: number | null
  image_hauteur: number | null
  /** Vrai : une scène 3D animée est servie par GET /api/figures/{id}/scene (absent d'un serveur plus ancien). */
  scene?: boolean
  source: string | null
  /** Fichier d'origine de l'image, relatif au dossier du projet. */
  fichier?: string | null
  modifie_le: string
}

/** Scène 3D d'une figure (atlas/figures3d.py) : figure Plotly vérifiée, jouée en boucle à `fps` images par seconde. */
export interface SceneFigure {
  atlas: { version: number; fps: number }
  figure: {
    data: Record<string, unknown>[]
    layout: Record<string, unknown>
    frames: { name?: string; data?: Record<string, unknown>[]; traces?: number[]; layout?: Record<string, unknown> }[]
  }
}

/** Une opération de vue (voir organiser_vue dans atlas/orchestrateur/mcp_atlas.py). */
export type OperationVue = { op: string } & Record<string, unknown>

/** Refus du serveur (422) : le message est à montrer tel quel. */
export class RefusVue extends Error {}

export interface Conversation {
  id: string
  titre: string
  session_agent: string | null
  projet_id: string | null
  modifie_le: string
}

/** Un espace de travail : ses sessions, et son dossier dans le bunker. */
export interface Projet {
  id: string
  nom: string
  description: string
  dossier: string
  modifie_le: string
}

export interface ListeProjets {
  utilisateur: string
  projets: Projet[]
}

/** Un nœud de l'arborescence d'un projet du bunker (atlas/orchestrateur/fichiers.py). */
export interface NoeudFichier {
  nom: string
  chemin: string
  type: 'dossier' | 'fichier'
  taille?: number
  modifie?: number
  enfants?: NoeudFichier[]
  tronque?: boolean
}

export interface Execution {
  id: string
  statut: 'en_cours' | 'terminee' | 'erreur' | 'arretee'
  erreur: string | null
  usage: { total?: { totalTokens?: number } } | null
}

/** Un modèle proposé par Codex pour l'orchestrateur, avec les efforts qu'il accepte. */
export interface ModeleCodex {
  id: string
  nom: string
  description: string
  par_defaut: boolean
  effort_defaut: string
  efforts: string[]
}

export interface Modeles {
  modele_defaut: string | null
  effort_defaut: string
  modeles: ModeleCodex[]
}

export type EtatAgent = 'actif' | 'attend' | 'termine' | 'echec' | 'interrompu'

/** Un agent de la conversation (atlas/orchestrateur/suivi_agents.py) : l'orchestrateur (/root) ou un sous-agent. */
export interface Agent {
  chemin: string
  thread_id: string
  parent: string | null
  role: string
  surnom: string | null
  modele: string | null
  etat: EtatAgent
  activite: string
  outil: string | null
  tokens: number
  nb_outils: number
  debut: number
  fin: number | null
  resultat: string | null
  /** Début de l'étape en cours (secondes), null si l'agent ne travaille pas. */
  depuis?: number | null
  /** Nom affiché à la place de celui tiré du chemin (démonstration jugée : « Lemme 7 · récurrence »). */
  titre?: string | null
  /** Verdict d'un juge du vérificateur. */
  verdict?: { validite: 'valide' | 'invalide'; confiance: number } | null
}

export interface EtatConversation extends Conversation {
  /** L'orchestrateur a un tour en cours. */
  en_cours: boolean
  /** L'orchestrateur ou un sous-agent travaille (les sous-agents continuent après le tour). */
  actif: boolean
  /** Messages en cours d'écriture, par chemin d'agent. */
  brouillons: Record<string, string>
  derniere_execution: Execution | null
  /** Un appel vocal avec Atlas voix est ouvert (atlas/voix). */
  appel_en_cours: boolean
}

/** WebSocket de l'appel vocal d'une conversation. Le jeton n'y figure pas : il part dans le premier message. */
export function urlAppel(conversationId: string): string {
  const url = new URL(`/api/conversations/${conversationId}/voix`, BASE || location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export function jetonAcces(): string | null {
  return jetonEnMemoire
}

export interface Message {
  id: number
  execution_id: string | null
  role: 'utilisateur' | 'assistant' | 'outil' | 'systeme'
  contenu: string
  donnees: Record<string, unknown> | null
  agent: string | null
  cree_le: string
}

/** `cle` : clé OpenAI à joindre (routes qui font travailler Codex) ; undefined : celle de ce navigateur, s'il en a une. */
export interface NouveauNoeud {
  id: string
  nom: string
  enonce: string
  admis?: boolean
  raison_admis?: string
  type?: TypeNoeud | ''
  groupe?: string
}

export interface NouvelleDemonstration {
  noeud_id: string
  nom_demonstration: string
  justifie_par: string[]
  demonstration: string
}

/** POST d'une écriture du graphe au nom de l'utilisateur ; un refus métier (422) devient RefusVue. */
async function ecrireGraphe(chemin: string, corps: unknown): Promise<Record<string, unknown>> {
  const entetes: Record<string, string> = { 'Content-Type': 'application/json' }
  if (jetonEnMemoire) entetes.Authorization = `Bearer ${jetonEnMemoire}`
  const r = await fetch(`${BASE}${chemin}`, { method: 'POST', headers: entetes, body: JSON.stringify(corps) })
  if (r.status === 401) throw new JetonRequis()
  if (r.status === 422) {
    const detail = ((await r.json().catch(() => null)) as { detail?: unknown } | null)?.detail
    const texte = typeof detail === 'string'
      ? detail
      : Array.isArray(detail) ? 'Champs manquants ou trop longs.' : 'Écriture refusée par le serveur.'
    throw new RefusVue(texte)
  }
  if (!r.ok) throw new Error(`${chemin} : ${r.status} ${await r.text()}`)
  return (await r.json()) as Record<string, unknown>
}

async function requete(chemin: string, init?: RequestInit, avecCle = false, cle?: string | null): Promise<Response> {
  const entetes: Record<string, string> = {}
  if (init?.body) entetes['Content-Type'] = 'application/json'
  if (jetonEnMemoire) entetes.Authorization = `Bearer ${jetonEnMemoire}`
  const cleJointe = cle === undefined ? cleEnMemoire : cle
  if (avecCle && cleJointe) entetes['X-Atlas-Cle-OpenAI'] = cleJointe
  const r = await fetch(BASE + chemin, { ...init, headers: entetes })
  if (r.status === 401) throw new JetonRequis()
  if (!r.ok) throw new Error(`${chemin} : ${r.status} ${await r.text()}`)
  return r
}

async function appel<T>(chemin: string, init?: RequestInit, avecCle = false, cle?: string | null): Promise<T> {
  return (await requete(chemin, init, avecCle, cle)).json() as Promise<T>
}

export const api = {
  /** Lu sur l'origine de la page (Vercel en production) : l'accueil s'affiche même si le serveur est arrêté. */
  site: async (): Promise<ReglagesSite> => {
    const r = await fetch('/api/site')
    if (!r.ok) throw new Error(`/api/site : ${r.status}`)
    return r.json()
  },
  // Sans espace : le graphe du projet « defaut ».
  graphe: (projetId: string | null) =>
    appel<Graphe>(`/api/graphe${projetId ? `?projet_id=${encodeURIComponent(projetId)}` : ''}`),
  vue: (projetId: string | null) =>
    appel<Vue>(`/api/vue${projetId ? `?projet_id=${encodeURIComponent(projetId)}` : ''}`),
  /** Opérations de vue, tout ou rien ; RefusVue (422) avec le message du serveur si elles sont refusées. */
  organiserVue: async (projetId: string, operations: OperationVue[]) => {
    const entetes: Record<string, string> = { 'Content-Type': 'application/json' }
    if (jetonEnMemoire) entetes.Authorization = `Bearer ${jetonEnMemoire}`
    const r = await fetch(`${BASE}/api/projets/${encodeURIComponent(projetId)}/vue`, {
      method: 'POST',
      headers: entetes,
      body: JSON.stringify({ operations }),
    })
    if (r.status === 401) throw new JetonRequis()
    if (r.status === 422) {
      const corps = (await r.json().catch(() => null)) as { detail?: unknown } | null
      throw new RefusVue(typeof corps?.detail === 'string' ? corps.detail : 'Opération refusée par le serveur.')
    }
    if (!r.ok) throw new Error(`/vue : ${r.status} ${await r.text()}`)
    return (await r.json()) as Record<string, unknown>
  },
  /** Le chercheur crée un nœud (refus métier : RefusVue, avec le message du serveur). */
  creerNoeud: (projetId: string, noeud: NouveauNoeud) =>
    ecrireGraphe(`/api/projets/${encodeURIComponent(projetId)}/noeuds`, noeud),
  /** Le chercheur écrit une démonstration ; elle démarre « à vérifier », signée de son nom. */
  ajouterDemonstration: (projetId: string, demonstration: NouvelleDemonstration) =>
    ecrireGraphe(`/api/projets/${encodeURIComponent(projetId)}/demonstrations`, demonstration),
  /** Image d'une figure (fetch : le jeton d'accès est un en-tête) ; `v` ne sert qu'à contourner le cache. */
  imageFigure: async (projetId: string, figureId: string, v: string) =>
    (await requete(`/api/figures/${encodeURIComponent(figureId)}/image?projet_id=${encodeURIComponent(projetId)}&v=${encodeURIComponent(v)}`)).blob(),
  /** Scène 3D d'une figure ; `v` ne sert qu'à contourner le cache. */
  sceneFigure: async (projetId: string, figureId: string, v: string): Promise<SceneFigure> =>
    (await requete(`/api/figures/${encodeURIComponent(figureId)}/scene?projet_id=${encodeURIComponent(projetId)}&v=${encodeURIComponent(v)}`)).json(),
  projets: () => appel<ListeProjets>('/api/projets'),
  creerProjet: (nom: string) =>
    appel<Projet>('/api/projets', { method: 'POST', body: JSON.stringify({ nom }) }),
  /** Retire l'espace des listes (rien n'est effacé) ; l'erreur porte le message du serveur (409). */
  supprimerProjet: async (projetId: string) => {
    const entetes: Record<string, string> = {}
    if (jetonEnMemoire) entetes.Authorization = `Bearer ${jetonEnMemoire}`
    const r = await fetch(`${BASE}/api/projets/${encodeURIComponent(projetId)}`, { method: 'DELETE', headers: entetes })
    if (r.status === 401) throw new JetonRequis()
    if (!r.ok) {
      const corps = await r.json().catch(() => null)
      throw new Error(typeof corps?.detail === 'string' ? corps.detail : `Suppression refusée (${r.status})`)
    }
  },
  conversations: (projetId: string) =>
    appel<Conversation[]>(`/api/conversations?projet_id=${encodeURIComponent(projetId)}`),
  creerConversation: (projetId: string) =>
    appel<Conversation>('/api/conversations', { method: 'POST', body: JSON.stringify({ projet_id: projetId }) }),
  fichiers: (projetId: string) => appel<NoeudFichier>(`/api/projets/${projetId}/fichiers`),
  // Le fichier passe par fetch (le jeton d'accès est un en-tête) : l'aperçu en fait une URL blob.
  fichier: async (projetId: string, chemin: string) =>
    (await requete(`/api/projets/${projetId}/fichier?chemin=${encodeURIComponent(chemin)}`)).blob(),
  conversation: (id: string) => appel<EtatConversation>(`/api/conversations/${id}`),
  messages: (id: string, apresId?: number, agent?: string | null) => {
    const params = new URLSearchParams()
    if (apresId !== undefined) params.set('apres_id', String(apresId))
    if (agent) params.set('agent', agent)
    const requete = params.toString()
    return appel<Message[]>(`/api/conversations/${id}/messages${requete ? `?${requete}` : ''}`)
  },
  agents: (id: string) => appel<Agent[]>(`/api/conversations/${id}/agents`),
  envoyer: (id: string, contenu: string, agent?: string | null, reglages: { modele?: string; effort?: string } = {}) =>
    appel<Execution>(`/api/conversations/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ contenu, ...(agent ? { agent } : {}), ...reglages }),
    }, true),
  modeles: () => appel<Modeles>('/api/orchestrateur/modeles', undefined, true),
  /** Connecte la clé sur le serveur (processus Codex à elle) ; lève avec la raison si elle est refusée. */
  verifierCle: (cle: string) =>
    appel<{ ok: boolean; modeles: string[]; manquants: Record<string, string> }>(
      '/api/orchestrateur/compte', { method: 'POST' }, true, cle,
    ),
  /** Supprime du serveur la connexion et les threads de la clé. */
  oublierCle: (cle: string) => appel<{ ok: boolean }>('/api/orchestrateur/compte', { method: 'DELETE' }, true, cle),
  /** Tout arrêter, ou seulement le sous-agent `agent`. */
  /** Prépare Atlas voix pour le prochain appel dans cette conversation (le clic n'attend plus que le son). */
  preparerVoix: (id: string) => appel<{ etat: string }>(`/api/conversations/${id}/voix/preparer`, { method: 'POST' }),
  arreter: (id: string, agent?: string | null) =>
    appel<unknown>(`/api/conversations/${id}/arreter`, {
      method: 'POST',
      body: JSON.stringify(agent ? { agent } : {}),
    }),
}
