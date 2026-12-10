/**
 * Scénario de démo « Lean » joué en un clic (bouton « Démo » de l'en-tête du graphe) : un chercheur pose
 * l'inégalité arithmético-géométrique dans l'espace « Démo · Scénario Lean », écrit sa démonstration dans la fenêtre
 * (remplie sous les yeux), la soumet à l'IA ; l'orchestrateur la fait vérifier, Lean la prouve, la flèche devient
 * verte et la fiche s'ouvre sur la preuve.
 *
 * Deux modes, même déroulé et mêmes fenêtres : « en direct » (le serveur et l'IA, écrit en base) et « enregistré »
 * (serveur simulé dans la page, `scenario-serveur.ts`, rien n'est écrit). Un échec en direct propose de basculer sur la
 * version enregistrée.
 */

import './scenario.css'
import { api, type Demonstration } from './api'
import type { PanneauConversation } from './conversations'
import type { VueGraphe } from './graphe'
import scenarioLean from './demo/scenario-lean.json'
import { ETAPES, lireScenario, type IdEtape, type ScenarioEnregistre } from './scenario-donnees'
import { ServeurSimule } from './scenario-serveur'
import { echapper } from './rendu'

export type ModeScenario = 'direct' | 'enregistre'

export interface HoteScenario {
  vueGraphe: VueGraphe
  conversation: PanneauConversation
  montrer: (onglet: 'raisonnement' | 'agents') => void
  chargerGraphe: () => Promise<void>
  /** Coquille hors ligne : son serveur simulé, installé pour toute la page. */
  coquille: ServeurSimule | null
}

/** Délais (ms) : assez lents pour être suivis par un public, assez courts pour ne pas l'ennuyer. */
const DELAIS = {
  entreNoeuds: 700,
  parCaractereNom: 28,
  parCaractereTexte: 9,
  avantClic: 900,
  fenetre: 60_000,
  sondage: 1500,
  /** Vérification en direct : Codex, puis Lean (20 à 60 s par compilation). */
  verification: 10 * 60_000,
  /** Tour fini sans verdict : on attend encore un peu l'écriture du verdict. */
  apresTour: 15_000,
}

class Arret extends Error {}
class EchecEtape extends Error {}

/** Le scénario enregistré du dépôt, validé (une erreur de données se voit dès le chargement de la page). */
export const SCENARIO_LEAN: ScenarioEnregistre = lireScenario(scenarioLean)

export class ScenarioLean {
  private hote: HoteScenario
  private bandeau: HTMLElement | null = null
  private enCours = false
  private arret = false
  private mode: ModeScenario = 'direct'
  /** Serveur simulé du mode enregistré (hors coquille), à retirer à la fermeture. */
  private serveur: ServeurSimule | null = null
  /** Conversation où la démonstration a été soumise, tant que son verdict n'est pas venu. */
  private soumise: string | null = null

  constructor(hote: HoteScenario) {
    this.hote = hote
  }

  /** Bouton « Démo » et son menu, dans l'en-tête de la vue du graphe. */
  installerBouton(outils: HTMLElement): void {
    const groupe = document.createElement('div')
    groupe.className = 'groupe-demo'
    groupe.innerHTML = `<button type="button" class="bouton-demo" aria-haspopup="menu" aria-expanded="false"
        title="Scénarios de démonstration">Démo ▾</button>
      <div class="menu-demo" role="menu" hidden>
        <button type="button" role="menuitem" data-mode="direct">Scénario Lean · en direct
          <small>serveur et IA ; écrit dans l’espace « Démo · Scénario Lean »</small></button>
        <button type="button" role="menuitem" data-mode="enregistre">Scénario Lean · version enregistrée
          <small>sans réseau ni IA ; rien n’est écrit</small></button>
      </div>`
    const bouton = groupe.querySelector<HTMLButtonElement>('.bouton-demo')!
    const menu = groupe.querySelector<HTMLElement>('.menu-demo')!
    const direct = menu.querySelector<HTMLButtonElement>('[data-mode="direct"]')!
    if (this.hote.coquille) {
      direct.disabled = true
      direct.title = 'La version hors ligne n’a ni serveur ni IA.'
    }
    const basculer = (ouvrir: boolean) => {
      menu.hidden = !ouvrir
      bouton.setAttribute('aria-expanded', String(ouvrir))
    }
    bouton.addEventListener('click', () => basculer(menu.hidden === true))
    menu.addEventListener('click', (e) => {
      const choix = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-mode]')
      if (!choix || choix.disabled) return
      basculer(false)
      void this.lancer(choix.dataset.mode as ModeScenario)
    })
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !groupe.contains(e.target as Node)) basculer(false)
    })
    outils.prepend(groupe)
  }

  /** Lance le scénario (un seul à la fois). */
  async lancer(mode: ModeScenario): Promise<void> {
    if (this.enCours) return
    this.enCours = true
    this.arret = false
    this.mode = mode
    this.soumise = null
    this.afficherBandeau()
    let etape: IdEtape = 'espace'
    try {
      if (mode === 'enregistre' && !this.hote.coquille) {
        this.serveur ??= new ServeurSimule([SCENARIO_LEAN])
        this.serveur.installer()
      }
      const sc = SCENARIO_LEAN
      const projetId = await this.etape(etape, () => this.preparerEspace(sc))
      etape = 'noeuds'
      await this.etape(etape, () => this.poserNoeuds(sc))
      etape = 'fenetre'
      const formulaire = await this.etape(etape, () => this.remplirDemonstration(sc))
      etape = 'soumission'
      await this.etape(etape, () => this.soumettre(formulaire))
      etape = 'verification'
      const demo = await this.etape(etape, () => this.attendreVerdict(sc, projetId))
      etape = 'verdict'
      await this.etape(etape, () => this.montrerVerdict(sc, demo))
      this.finir('reussi', 'Lean a prouvé l’inégalité : la flèche est verte, la preuve formelle est dans la fiche.')
    } catch (e) {
      if (e instanceof Arret) {
        this.finir('arrete', 'Scénario arrêté.')
      } else {
        const message = e instanceof Error ? e.message : String(e)
        this.marquer(etape, 'echec')
        this.finir('echec', message)
      }
    } finally {
      this.enCours = false
    }
  }

  /** Arrête le scénario ; en direct, une vérification en cours est arrêtée aussi (quota Codex). */
  arreter(): void {
    if (!this.enCours) return
    this.arret = true
    this.fermerFenetres()
    if (this.soumise) void api.arreter(this.soumise).catch(() => {})
  }

  // ─── Étapes ───

  private async etape<T>(id: IdEtape, faire: () => Promise<T>): Promise<T> {
    this.marquer(id, 'en-cours')
    const r = await faire()
    this.verifierArret()
    this.marquer(id, 'faite')
    return r
  }

  /** Espace « Démo · Scénario Lean » neuf : l'ancien (même nom) est retiré des listes, rien d'autre n'est touché. */
  private async preparerEspace(sc: ScenarioEnregistre): Promise<string> {
    const nom = sc.projet.nom
    this.dire(`Préparation de l’espace « ${nom} »…`)
    let liste
    try {
      liste = await api.projets()
    } catch (e) {
      throw new EchecEtape(`Serveur injoignable (${e instanceof Error ? e.message : String(e)}).`)
    }
    for (const ancien of liste.projets.filter((p) => p.nom === nom)) {
      try {
        await api.supprimerProjet(ancien.id)
      } catch (e) {
        throw new EchecEtape(`L’ancien espace « ${nom} » ne se retire pas : ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const projet = await api.creerProjet(nom)
    this.verifierArret()
    await this.hote.conversation.ouvrirProjet(projet.id)
    this.hote.montrer('raisonnement')
    await this.hote.chargerGraphe()
    if (this.hote.vueGraphe.projet !== projet.id) throw new EchecEtape('L’espace de démo ne s’est pas ouvert.')
    return projet.id
  }

  private async poserNoeuds(sc: ScenarioEnregistre): Promise<void> {
    for (const [i, n] of sc.noeuds.entries()) {
      this.dire(`Nœud ${i + 1}/${sc.noeuds.length} : ${n.nom}`)
      const f = this.hote.vueGraphe.ouvrirCreationNoeud(n.colonne, n.ligne)
      if (!f) throw new EchecEtape('La vue refuse l’écriture : la fenêtre « Nouveau nœud » ne s’ouvre pas.')
      await this.attendre(300)
      const type = f.querySelector<HTMLSelectElement>('select[name="type"]')!
      type.value = n.type
      type.dispatchEvent(new Event('change'))
      await this.taper(f.querySelector<HTMLInputElement>('input[name="nom"]')!, n.nom, DELAIS.parCaractereNom)
      const id = f.querySelector<HTMLInputElement>('input[name="id"]')!
      id.value = n.id
      id.dispatchEvent(new Event('input'))
      await this.taper(f.querySelector<HTMLTextAreaElement>('textarea[name="enonce"]')!, n.enonce, DELAIS.parCaractereTexte * 2)
      if (n.admis) {
        const admis = f.querySelector<HTMLInputElement>('input[name="admis"]')!
        admis.checked = true
        admis.dispatchEvent(new Event('change'))
        await this.taper(f.querySelector<HTMLInputElement>('input[name="raison"]')!, n.raison_admis, DELAIS.parCaractereTexte * 2)
      }
      await this.cliquer(f, f.querySelector<HTMLButtonElement>('button.principal')!)
      await this.attendreFermeture(f, `Le nœud « ${n.nom} »`)
      await this.hote.vueGraphe.cadrerGraphe()
      await this.attendre(DELAIS.entreNoeuds)
    }
  }

  private async remplirDemonstration(sc: ScenarioEnregistre): Promise<HTMLFormElement> {
    const d = sc.demonstration
    this.dire('Fenêtre « Écrire une démonstration »')
    const f = this.hote.vueGraphe.ouvrirDemonstration(d.noeud_id)
    if (!f) throw new EchecEtape('La fenêtre « Écrire une démonstration » ne s’ouvre pas.')
    await this.attendre(500)
    f.querySelector<HTMLInputElement>('input[name="nom"]')!.value = d.nom_demonstration
    const recherche = f.querySelector<HTMLInputElement>('input[list]')!
    const options = [...f.querySelectorAll<HTMLOptionElement>('datalist option')].map((o) => o.value)
    for (const p of d.justifie_par) {
      const valeur = options.find((v) => v.endsWith(` — ${p}`))
      if (!valeur) throw new EchecEtape(`Prémisse introuvable dans la fenêtre : ${p}`)
      this.dire(`Prémisse : ${valeur.split(' — ')[0]}`)
      await this.taper(recherche, valeur.split(' — ')[0]!, DELAIS.parCaractereNom / 2)
      recherche.value = valeur
      recherche.dispatchEvent(new Event('change'))
      await this.attendre(500)
    }
    this.dire('Le chercheur rédige sa démonstration…')
    await this.taper(f.querySelector<HTMLTextAreaElement>('textarea[name="texte"]')!, d.demonstration, DELAIS.parCaractereTexte)
    return f
  }

  private async soumettre(f: HTMLFormElement): Promise<void> {
    const bouton = f.querySelector<HTMLButtonElement>('button.principal')!
    if (bouton.disabled) throw new EchecEtape(bouton.title || 'Aucun agent ne peut recevoir la démonstration.')
    this.dire('« Enregistrer et soumettre à l’IA »')
    await this.cliquer(f, bouton)
    await this.attendreFermeture(f, 'La démonstration')
    const conversation = this.hote.conversation.conversationCourante
    if (!conversation) throw new EchecEtape('La démonstration est enregistrée, mais aucune session ne l’a reçue.')
    this.soumise = conversation
  }

  /** Attend le verdict écrit dans le graphe ; l'agent graph est montré dès que le vérificateur travaille. */
  private async attendreVerdict(sc: ScenarioEnregistre, projetId: string): Promise<Demonstration> {
    const d = sc.demonstration
    const conversation = this.soumise!
    const debut = Date.now()
    let agentGraph = false
    let finTour: number | null = null
    let echecs = 0
    this.dire('L’orchestrateur lit la démonstration…')
    for (;;) {
      await this.attendre(DELAIS.sondage)
      try {
        const [graphe, etat, agents] = await Promise.all([api.graphe(projetId), api.conversation(conversation), api.agents(conversation)])
        echecs = 0
        const demo = graphe.noeuds.find((n) => n.id === d.noeud_id)?.demonstrations
          .find((x) => x.nom_demonstration === d.nom_demonstration)
        if (demo && demo.validite !== 'a_verifier') return demo
        // Un juge : `…/verification/1` (le nœud du vérificateur lui-même est `…/verification`).
        const juge = agents.find((a) => a.role === 'verificateur' && /\/verification(_\d+)?\/\d+$/.test(a.chemin))
        if (juge) {
          if (!agentGraph) {
            agentGraph = true
            this.hote.montrer('agents')
          }
          this.dire(`Vérificateur : ${juge.activite}${juge.outil === 'Lean 4' ? ' (Lean 4)' : ''}`)
        } else if (agents.some((a) => a.role === 'verificateur')) this.dire('Le vérificateur démarre…')
        const ex = etat.derniere_execution
        if (ex?.statut === 'erreur') throw new EchecEtape(`L’orchestrateur a échoué : ${ex.erreur ?? 'erreur inconnue'}`)
        if (ex?.statut === 'arretee') throw new EchecEtape('Le tour de l’orchestrateur a été arrêté avant le verdict.')
        if (!etat.en_cours && !etat.actif) {
          finTour ??= Date.now()
          if (Date.now() - finTour > DELAIS.apresTour) {
            throw new EchecEtape('L’orchestrateur a fini son tour sans faire juger la démonstration : voir la conversation.')
          }
        } else finTour = null
      } catch (e) {
        if (e instanceof EchecEtape || e instanceof Arret) throw e
        if (++echecs >= 5) throw new EchecEtape(`Serveur injoignable pendant la vérification (${e instanceof Error ? e.message : String(e)}).`)
      }
      if (Date.now() - debut > DELAIS.verification) {
        throw new EchecEtape(`Pas de verdict au bout de ${DELAIS.verification / 60_000} min.`)
      }
    }
  }

  private async montrerVerdict(sc: ScenarioEnregistre, demo: Demonstration): Promise<void> {
    this.soumise = null
    this.hote.montrer('raisonnement')
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
    await this.hote.chargerGraphe()
    await this.hote.vueGraphe.cadrerGraphe()
    await this.attendre(600)
    this.hote.vueGraphe.montrer(sc.demonstration.noeud_id)
    // La fiche reste ouverte, mais le nœud n'est plus sélectionné : ses flèches gardent leur vert (la sélection
    // les colorerait en bleu).
    this.hote.vueGraphe.selectionner(null)
    await this.attendre(400)
    const lean = document.querySelector<HTMLDetailsElement>('.detail details.preuve-lean')
    if (lean) {
      lean.open = true
      lean.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    if (demo.validite !== 'valide') throw new EchecEtape('Le vérificateur a refusé la démonstration : voir la fiche et la conversation.')
    if (!demo.lean) throw new EchecEtape('Démonstration jugée valide, mais Lean ne l’a pas prouvée (pas de flèche verte).')
  }

  // ─── Outils ───

  private verifierArret(): void {
    if (this.arret) throw new Arret()
  }

  private async attendre(ms: number): Promise<void> {
    this.verifierArret()
    await new Promise((r) => setTimeout(r, ms))
    this.verifierArret()
  }

  /** Tape `texte` dans le champ, vite mais visiblement (plusieurs caractères par image si besoin). */
  private async taper(champ: HTMLInputElement | HTMLTextAreaElement, texte: string, msParCaractere: number): Promise<void> {
    champ.focus()
    const parImage = Math.max(1, Math.round(16 / msParCaractere))
    for (let i = 0; i < texte.length;) {
      i = Math.min(texte.length, i + parImage)
      champ.value = texte.slice(0, i)
      champ.dispatchEvent(new Event('input'))
      if (champ instanceof HTMLTextAreaElement) champ.scrollTop = champ.scrollHeight
      await this.attendre(Math.max(16, msParCaractere))
    }
  }

  /** Le bouton s'allume, puis il est « cliqué » (soumission du formulaire comme par la souris). */
  private async cliquer(f: HTMLFormElement, bouton: HTMLButtonElement): Promise<void> {
    bouton.classList.add('scenario-pointe')
    await this.attendre(DELAIS.avantClic)
    bouton.classList.remove('scenario-pointe')
    if (bouton.type === 'submit') f.requestSubmit(bouton)
    else bouton.click()
  }

  private async attendreFermeture(f: HTMLFormElement, quoi: string): Promise<void> {
    const erreur = f.querySelector<HTMLElement>('.gr-dialogue-erreur')
    const fin = Date.now() + DELAIS.fenetre
    while (f.isConnected) {
      if (erreur && !erreur.hidden) {
        const texte = erreur.textContent ?? ''
        this.fermerFenetres()
        throw new EchecEtape(`${quoi} est refusé${quoi.startsWith('La') ? 'e' : ''} : ${texte}`)
      }
      if (Date.now() > fin) {
        this.fermerFenetres()
        throw new EchecEtape(`${quoi} : le serveur ne répond pas.`)
      }
      await this.attendre(150)
    }
  }

  /** Ferme les fenêtres d'écriture ouvertes (comme Échap). */
  private fermerFenetres(): void {
    for (let i = 0; i < 3 && document.querySelector('.gr-dialogue-voile'); i++) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    }
  }

  // ─── Bandeau ───

  private afficherBandeau(): void {
    this.bandeau?.remove()
    const b = document.createElement('section')
    b.className = 'scenario-bandeau'
    b.setAttribute('role', 'status')
    b.innerHTML = `<header><b>Scénario Lean</b>
        <span class="scenario-mode">${this.mode === 'direct' ? 'en direct' : 'version enregistrée'}</span></header>
      <ol class="scenario-etapes">${ETAPES.map((e) => `<li data-etape="${e.id}">${echapper(e.libelle)}</li>`).join('')}</ol>
      <p class="scenario-message"></p>
      <div class="scenario-actions">
        <button type="button" class="scenario-secours" hidden>Jouer la version enregistrée</button>
        <button type="button" class="scenario-fermer" hidden>Fermer</button>
        <button type="button" class="scenario-arreter">Arrêter</button>
      </div>`
    b.querySelector('.scenario-arreter')!.addEventListener('click', () => this.arreter())
    b.querySelector('.scenario-fermer')!.addEventListener('click', () => void this.fermer())
    b.querySelector('.scenario-secours')!.addEventListener('click', () => {
      // Une vérification encore en cours en direct est arrêtée (quota Codex).
      if (this.soumise) void api.arreter(this.soumise).catch(() => {})
      b.remove()
      void this.lancer('enregistre')
    })
    document.querySelector('.panneau-droit')!.append(b)
    this.bandeau = b
  }

  private marquer(id: IdEtape, etat: 'en-cours' | 'faite' | 'echec'): void {
    const li = this.bandeau?.querySelector<HTMLElement>(`[data-etape="${id}"]`)
    if (li) li.className = etat
  }

  private dire(texte: string, erreur = false): void {
    const p = this.bandeau?.querySelector<HTMLElement>('.scenario-message')
    if (!p) return
    p.textContent = texte
    p.classList.toggle('erreur', erreur)
  }

  private finir(issue: 'reussi' | 'arrete' | 'echec', message: string): void {
    const b = this.bandeau
    if (!b) return
    b.dataset.issue = issue
    // Réussi : le bandeau se réduit à son message, pour laisser voir la fiche et sa preuve.
    b.classList.toggle('replie', issue === 'reussi')
    b.querySelector<HTMLElement>('.scenario-arreter')!.hidden = true
    b.querySelector<HTMLElement>('.scenario-fermer')!.hidden = false
    b.querySelector<HTMLElement>('.scenario-secours')!.hidden = this.mode !== 'direct' || issue === 'reussi'
    this.dire(issue === 'echec' && this.mode === 'direct' ? `${message} La version enregistrée rejoue la même histoire sans réseau ni IA.` : message,
      issue === 'echec')
    if (issue !== 'reussi') b.querySelector<HTMLElement>('li.en-cours')?.classList.replace('en-cours', 'echec')
  }

  /** Ferme le bandeau ; après la version enregistrée (hors coquille), l'application revient au vrai serveur. */
  private async fermer(): Promise<void> {
    if (this.enCours) this.arreter()
    this.bandeau?.remove()
    this.bandeau = null
    if (this.serveur?.actif) {
      this.serveur.retirer()
      this.serveur = null
      await this.hote.conversation.recharger()
    }
  }
}
