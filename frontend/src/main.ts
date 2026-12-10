// Atlas : sessions à gauche, conversation au centre (avec l'arbre des agents au-dessus de la saisie),
// et à droite le graphe de raisonnement ou l'agent graph.
import './style.css'
import './espaces.css'
import { AgentGraph } from './agentgraph'
import { api, DEMO, type Graphe, type Noeud, type RolePremisse, type Statut, type Vue } from './api'
import { PanneauConversation } from './conversations'
import { VueDocuments } from './documents'
import { cheminProjet, ressembleAUnChemin } from './liens-fichiers'
import { enLigne, formulesAffichees, latexExplicite, nombre, rendreTex } from './formules'
import { VueGraphe } from './graphe'
import { lireDecision, type DetailsDecision } from './graphe-decision'
import { jeuSynthetique, sceneSynthetique } from './graphe-synthetique'
import { AdaptateurVue } from './pilotage/adaptateurVue'
import { nouvelId, Pilote } from './pilotage/pilote'
import type { CommandeBas } from './pilotage/protocole'
import { installerPoignees } from './redimension'
import { echapper, rendre } from './rendu'
import scenarioSyllogisme from './demo/scenario-syllogisme.json'
import { SCENARIO_LEAN, ScenarioLean } from './scenario'
import { lireScenario } from './scenario-donnees'
import { ServeurSimule } from './scenario-serveur'

const INTERVALLE_GRAPHE_MS = 4000
const CLE_VUE = 'atlas.vue'

type Onglet = 'raisonnement' | 'agents' | 'documents'

const LIBELLES_STATUT: Record<Statut, string> = {
  etabli: 'établi',
  suspendu: 'suspendu',
  a_verifier: 'à vérifier',
  invalide: 'invalide',
  ouvert: 'ouvert',
}
const LIBELLES_VALIDITE = { valide: 'vérifiée', a_verifier: 'à vérifier', invalide: 'refusée' } as const

// Développement : `?synthetique=1000` remplace le graphe par un jeu synthétique (lecture seule) pour éprouver la vue.
const SYNTHETIQUE = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('synthetique')) || 0 : 0
document.body.classList.toggle('page-demo', DEMO)

// Coquille hors ligne (`/coquille`, ou `?coquille` sur /app) : l'application sans serveur, sans IA ni Supabase, sur
// des données figées dans le dépôt (scénarios enregistrés, preuves Lean comprises) ; le scénario enregistré s'y joue.
const COQUILLE = /^\/coquille\/?$/.test(location.pathname) || new URLSearchParams(location.search).has('coquille')
const coquille = COQUILLE ? creerCoquille() : null

function creerCoquille(): ServeurSimule {
  const syllogisme = lireScenario(scenarioSyllogisme)
  const serveur = new ServeurSimule([SCENARIO_LEAN, syllogisme])
  serveur.ajouterFige(syllogisme)
  serveur.ajouterFige(SCENARIO_LEAN)
  serveur.installer()
  const bandeau = document.createElement('div')
  bandeau.className = 'bandeau-hors-ligne'
  bandeau.textContent = 'Version de démonstration hors ligne : données figées, sans serveur ni IA'
  document.body.append(bandeau)
  return serveur
}

document.querySelector<HTMLElement>('#app')!.innerHTML = `
  <aside class="panneau-sessions"></aside>
  <main class="panneau-conversation"></main>
  <section class="panneau-droit">
    <header class="droit-tete">
      <button type="button" class="icone deplier-conversation" title="Afficher la conversation" aria-label="Afficher la conversation">
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="3" width="13" height="12" rx="2"/><path d="M7 3v12"/></svg>
      </button>
      <div class="onglets" role="tablist">
        <button type="button" role="tab" data-vue="raisonnement">Graphe de raisonnement</button>
        <button type="button" role="tab" data-vue="agents">Agent graph</button>
        <button type="button" role="tab" data-vue="documents">Documents</button>
      </div>
      <div class="outils-raisonnement">
        <label><input type="checkbox" class="filtre" /> Cette conversation</label>
        <span class="compteur"></span>
        <button type="button" class="recentrer" title="Cadrer tout le graphe (Origine)">Recentrer</button>
        <button type="button" class="recharger">Recharger</button>
        <button type="button" class="aide-graphe" title="Commandes de la vue" aria-label="Commandes de la vue">?</button>
      </div>
    </header>
    <div class="vue vue-raisonnement">
      <div class="graphe"></div>
      <article class="detail" hidden></article>
    </div>
    <div class="vue vue-agents" hidden><div class="scene-agents"></div></div>
    <div class="vue vue-documents" hidden></div>
  </section>`

const detail = document.querySelector<HTMLElement>('.detail')!
const filtre = document.querySelector<HTMLInputElement>('.filtre')!
const compteur = document.querySelector<HTMLElement>('.compteur')!

let graphe: Graphe = { noeuds: [], aretes: [] }
let vue: Vue = { groupes: [], placements: [], etiquettes: [], marques: [] }
let conversationId: string | null = null
// Espace ouvert : chaque espace a son graphe.
let projetId: string | null = null
let dernierChargement = 0
// Nœud dont la fiche est ouverte (pilotage : P4 `fiche`).
let ficheId: string | null = null
// Adaptateur du pilotage (défini plus bas).
let adaptateur: AdaptateurVue | undefined

const vueGraphe = new VueGraphe(document.querySelector<HTMLElement>('.graphe')!, {
  surOuvrir: afficherDetail,
  // Un document du graphe s'ouvre dans la vue Documents, sur son aperçu.
  surDocument: (chemin) => {
    montrer('documents')
    void documents.ouvrir(chemin)
  },
  recharger: () => chargerGraphe(),
  surChangement: () => adaptateur?.apresImage(),
  chargerScene: SYNTHETIQUE ? sceneSynthetique : undefined,
  // Clic droit sur le graphe : message à l'agent sélectionné dans le chat, avec ce qui est sous le clic.
  surDemander: (message) => conversation.transmettre(message),
  destinataire: () => conversation.destinataire(),
})
// Développement : accès depuis la console (tests à la main, mesures d'images).
if (import.meta.env.DEV) (window as unknown as { atlasGraphe: VueGraphe }).atlasGraphe = vueGraphe

/** « Lemme 7 » : la référence du nœud dans la vue (son id en infobulle). */
function reference(id: string): string {
  const r = vueGraphe.reference(id)
  return r ? `${r.libelle} ${r.numero}` : id
}

/** Fiche d'une décision : la question, chaque option (✓ retenue, × écartée) avec sa raison et ce vers quoi elle pointe
 * (nœuds, cadres), puis la raison du choix. */
function ficheDecision(d: DetailsDecision, liens: (ids: string[]) => string): string {
  const cadres = (ids: string[]) => ids.map((id) => {
    const c = vueGraphe.cadre(id)
    return `<span class="fiche-cadre" title="${echapper(id)}">${c ? `${echapper(c.numero)} ${enLigne(c.nom)}` : echapper(id)}</span>`
  }).join(' ')
  const options = d.alternatives.map((a) => {
    const vers = [a.noeuds.length ? liens(a.noeuds) : '', cadres(a.groupes)].filter(Boolean).join(' ')
    return `<li class="${a.retenue ? 'retenue' : 'ecartee'}"><span class="puce">${a.retenue ? '✓' : '×'}</span>`
      + `<div>${a.retenue ? enLigne(a.libelle) : `<s>${enLigne(a.libelle)}</s>`}`
      + (a.raison ? ` — <i>${enLigne(a.raison)}</i>` : '')
      + (vers ? `<div class="meta">→ ${vers}</div>` : '') + '</div></li>'
  }).join('')
  return `<p class="fiche-question"><i>${enLigne(d.question)}</i></p><ul class="fiche-options">${options}</ul>`
    + (d.raison ? `<p><strong>Raison du choix :</strong> ${enLigne(d.raison)}</p>` : '')
}

/** Fiche d'un nœud (double-clic), composée comme un énoncé d'article (R41). */
function afficherDetail(n: Noeud | null) {
  ficheId = n?.id ?? null
  detail.hidden = !n
  // Les cadrages du pilotage évitent la fiche, posée par-dessus la droite du graphe.
  vueGraphe.margeDroite = n ? detail.offsetWidth + 12 : 0
  if (!n) return
  const lien = (id: string, role?: RolePremisse) =>
    `<button type="button" class="lien" data-id="${echapper(id)}" title="${echapper(id)}">${echapper(reference(id))}</button>`
    + (role && role !== 'principale' ? ` <span class="role">${role}</span>` : '')
  const liens = (ids: string[], roles?: Record<string, RolePremisse>) =>
    ids.length ? ids.map((id) => lien(id, roles?.[id])).join(' ') : '—'
  const ref = vueGraphe.reference(n.id)
  // Un énoncé en LaTeX explicite montre lui-même ses formules (centrées en mode aéré) : pas de doublon en tête.
  const tex = latexExplicite(n.enonce) === null ? formulesAffichees(n.enonce) : ''
  const texte = (v: unknown) => echapper(typeof v === 'string' ? v : JSON.stringify(v))
  const decision = n.type === 'decision' ? lireDecision(n.details) : null
  const champs = decision ? '' : n.details && typeof n.details === 'object'
    ? Object.entries(n.details)
      .filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length))
      .map(([k, v]) => `<dt>${echapper(k)}</dt><dd>${Array.isArray(v) ? v.map(texte).join(' ; ') : texte(v)}</dd>`)
      .join('')
    : ''
  detail.innerHTML = `
    <button type="button" class="fermer" aria-label="Fermer">×</button>
    <h2 class="fiche-titre"><b>${echapper(ref ? `${ref.libelle} ${ref.numero}` : 'Énoncé')}</b> (${enLigne(n.nom)}).</h2>
    <p class="meta"><em>${LIBELLES_STATUT[n.statut]}</em> · <code>${echapper(n.id)}</code>${n.admis ? ' · admis' : ''}</p>
    ${decision ? ficheDecision(decision, liens) : `${tex ? `<div class="fiche-formule">${rendreTex(tex, n.enonce, true)}</div>` : ''}
    <div class="enonce texte-article">${rendre(n.enonce, true)}</div>
    ${champs ? `<dl class="fiche-details">${champs}</dl>` : ''}
    <dl class="fiche-liens">
      <dt>Prémisses</dt><dd>${liens(n.parents)}</dd>
      <dt>Utilisé par</dt><dd>${liens(n.enfants)}</dd>
    </dl>`}
    ${n.demonstrations
      .map(
        (d) => `<details class="demo" open>
          <summary>${echapper(d.nom_demonstration)} · <em>${LIBELLES_VALIDITE[d.validite]}</em>${d.lean ? ' <span class="badge-lean" title="Vérifiée par Lean 4">Lean ✓</span>' : ''}${
            d.confiance !== null ? ` · ${rendreTex(`c = ${nombre(d.confiance)}`, String(d.confiance))}` : ''} · ${echapper(d.auteur)}</summary>
          <p class="meta">Justifié par : ${liens(d.justifie_par, d.roles)}</p>
          <div class="preuve texte-article"><p class="preuve-titre"><em>Démonstration.</em></p>${rendre(d.demonstration, true)}</div>
          ${d.lean ? `<details class="preuve-lean"><summary><span class="badge-lean">✓ Lean 4</span> preuve formelle vérifiée</summary>
            <pre><code>${echapper(d.lean)}</code></pre></details>` : ''}
        </details>`,
      )
      .join('')}`
  detail.querySelector('.fermer')!.addEventListener('click', () => vueGraphe.montrer(null))
  detail.querySelectorAll<HTMLButtonElement>('.lien').forEach((b) =>
    b.addEventListener('click', () => vueGraphe.montrer(b.dataset.id!)),
  )
}

function redessiner() {
  const visibles = vueGraphe.afficher(graphe, vue, filtre.checked ? conversationId : null)
  const nonPlaces = vueGraphe.nonPlaces
  compteur.textContent = `${visibles} nœuds${nonPlaces ? ` · ${nonPlaces} non placés` : ''}`
}

/** Relit le graphe et sa vue (cases, cadres) : ce que l'IA déplace apparaît à la lecture suivante. */
async function chargerGraphe() {
  dernierChargement = Date.now()
  const projet = projetId
  if (SYNTHETIQUE) {
    if (!graphe.noeuds.length) ({ graphe, vue } = jeuSynthetique(SYNTHETIQUE))
    vueGraphe.definirProjet(null, `Jeu synthétique de ${SYNTHETIQUE} nœuds : vue en lecture seule.`)
    redessiner()
    return
  }
  // Une lecture qui échoue (erreur réseau passagère du serveur vers Supabase) est retentée une fois.
  const lire = () => Promise.all([api.graphe(projet), api.vue(projet)])
  try {
    const [lu, luVue] = await lire().catch(async () => {
      await new Promise((r) => setTimeout(r, 400))
      return lire()
    })
    if (projet !== projetId) return // l'espace a changé pendant la lecture
    graphe = lu
    vue = luVue
    redessiner()
  } catch (e) {
    compteur.textContent = `Graphe indisponible : ${e instanceof Error ? e.message : String(e)}`
  }
}

filtre.addEventListener('change', redessiner)
document.querySelector('.recentrer')!.addEventListener('click', () => vueGraphe.recentrer())
document.querySelector('.recharger')!.addEventListener('click', () => void chargerGraphe())
document.querySelector('.aide-graphe')!.addEventListener('click', () => vueGraphe.basculerAide())

// ─── Onglets du panneau de droite ───

const documents = new VueDocuments(document.querySelector<HTMLElement>('.vue-documents')!)
const agentGraph = new AgentGraph(document.querySelector<HTMLElement>('.scene-agents')!, () => conversation.focaliser())

function montrer(vue: Onglet) {
  document.querySelectorAll<HTMLButtonElement>('.onglets [data-vue]').forEach((b) => {
    b.classList.toggle('actif', b.dataset.vue === vue)
    b.setAttribute('aria-selected', String(b.dataset.vue === vue))
  })
  document.querySelector<HTMLElement>('.vue-raisonnement')!.hidden = vue !== 'raisonnement'
  document.querySelector<HTMLElement>('.vue-agents')!.hidden = vue !== 'agents'
  document.querySelector<HTMLElement>('.vue-documents')!.hidden = vue !== 'documents'
  documents.afficher(vue === 'documents')
  document.querySelector<HTMLElement>('.outils-raisonnement')!.hidden = vue !== 'raisonnement'
  agentGraph.afficher(vue === 'agents')
  try {
    localStorage.setItem(CLE_VUE, vue)
  } catch {
    // sans importance
  }
}

document.querySelector('.onglets')!.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-vue]')
  if (b) montrer(b.dataset.vue as Onglet)
})

const conversation = new PanneauConversation(
  document.querySelector<HTMLElement>('.panneau-conversation')!,
  document.querySelector<HTMLElement>('.panneau-sessions')!,
  (id) => {
    if (id !== conversationId) agentGraph.reinitialiser()
    conversationId = id
    documents.revelerSession(id)
    redessiner()
  },
  // Pendant une exécution, le graphe est relu au plus toutes les INTERVALLE_GRAPHE_MS.
  () => {
    if (Date.now() - dernierChargement > INTERVALLE_GRAPHE_MS) void chargerGraphe()
  },
  () => montrer('agents'),
  (projet, conversations) => {
    documents.definirProjet(projet, conversations)
    if ((projet?.id ?? null) === projetId) return
    projetId = projet?.id ?? null
    vueGraphe.definirProjet(projetId)
    graphe = { noeuds: [], aretes: [] }
    vue = { groupes: [], placements: [], etiquettes: [], marques: [] }
    redessiner()
    void chargerGraphe()
  },
)

// Bouton « Démo » : le scénario Lean, en direct ou enregistré (scenario.ts).
new ScenarioLean({
  vueGraphe,
  conversation,
  montrer: (onglet) => montrer(onglet),
  chargerGraphe: () => chargerGraphe(),
  coquille,
}).installerBouton(document.querySelector<HTMLElement>('.outils-raisonnement')!)

const panneau = installerPoignees((replie) => conversation.replierSessions(replie))

// Liens vers des fichiers du projet dans les messages (et chemins écrits en code) : ouverts dans la vue Documents
// plutôt que suivis par le navigateur, qui ne mènerait nulle part.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return
  const cible = e.target as HTMLElement
  const lien = cible.closest<HTMLAnchorElement>('a[href]')
  const code = lien ? null : cible.closest<HTMLElement>('.msg code, .md code')
  const texte = lien ? lien.getAttribute('href')! : code && ressembleAUnChemin(code.textContent ?? '') ? code.textContent! : null
  const chemin = texte ? cheminProjet(texte, conversationId) : null
  if (!chemin) return
  e.preventDefault()
  montrer('documents')
  void documents.ouvrir(chemin)
})

// ─── Pilotage de l'écran (P3/P4) : Atlas voix, pendant un appel (voix.ts, atlas/voix/ecran.py) ───

adaptateur = new AdaptateurVue(vueGraphe, {
  fiche: () => ficheId,
  definirFiche: (id) => afficherDetail(id === null ? null : (graphe.noeuds.find((n) => n.id === id) ?? null)),
  panneauOuvert: () => panneau.ouvert(),
  definirPanneau: (ouvert) => panneau.ouvrir(ouvert),
  conversationAffichee: () => conversationId,
  recharger: () => chargerGraphe(),
}, `ecran_${nouvelId().slice(0, 8)}`, 'local')
const pilote = new Pilote(adaptateur)
async function montrerGraphe() {
  // Un cadrage sur une vue masquée ne fait rien : l'onglet du graphe s'ouvre, et on attend qu'il ait sa taille.
  if (!document.querySelector<HTMLElement>('.vue-raisonnement')!.hidden) return
  montrer('raisonnement')
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
}
conversation.brancherEcran(pilote, montrerGraphe)
// Développement : pilotage à la main depuis la console, ex. atlasAffichage.commander({ op: 'zoomer', facteur: 2 }).
if (import.meta.env.DEV) {
  const atlasAffichage = {
    etat: () => pilote.etat(),
    commander: (...c: CommandeBas[]) => pilote.commander(...c),
    pilote,
  }
  Object.assign(window, { atlasAffichage })
}

let vueInitiale: Onglet = 'raisonnement'
try {
  const garde = localStorage.getItem(CLE_VUE)
  if (garde === 'agents' || garde === 'documents') vueInitiale = garde
} catch {
  // stockage indisponible
}
montrer(vueInitiale)

// Le graphe suit l'espace ouvert ; sans espace (serveur de l'orchestrateur injoignable), celui du projet « defaut ».
void conversation.charger().then(() => {
  if (!projetId) void chargerGraphe()
})
