/**
 * Le chercheur écrit dans le graphe : un nouveau nœud, ou une démonstration d'un nœud à partir d'autres nœuds, qu'il
 * peut soumettre à l'IA (l'orchestrateur la fait vérifier, Lean 4 compris, et lui répond dans la conversation).
 *
 * Fenêtres posées par-dessus la vue du graphe ; l'écriture elle-même est faite par l'appelant (`enregistrer`), qui
 * renvoie le message de refus du serveur à afficher, ou null si c'est écrit.
 */

import type { NouveauNoeud, NouvelleDemonstration, TypeNoeud } from './api'
import { echapper } from './rendu'

/** Un nœud proposé comme prémisse : son id et son libellé dans la vue (« Lemme 3 · Borne »). */
export interface Candidat {
  id: string
  libelle: string
}

const TYPES: [TypeNoeud | '', string, string][] = [
  ['', 'Énoncé', 'prop'],
  ['hypothese', 'Hypothèse', 'hyp'],
  ['definition', 'Définition', 'def'],
  ['axiome', 'Axiome', 'ax'],
  ['lemme', 'Lemme', 'lemme'],
  ['proposition', 'Proposition', 'prop'],
  ['theoreme', 'Théorème', 'thm'],
  ['assertion', 'Assertion', 'fait'],
  ['calcul', 'Calcul', 'calc'],
  ['observation', 'Observation', 'obs'],
  ['resultat', 'Résultat', 'res'],
  ['conjecture', 'Conjecture', 'conj'],
  ['choix_modelisation', 'Choix de modélisation', 'ch'],
  ['experience', 'Expérience', 'exp'],
]

/** Id d'un nœud tiré de son nom : préfixe du type, minuscules sans accents, chiffres et _, unique dans le graphe. */
export function idDepuisNom(nom: string, type: TypeNoeud | '', existants: ReadonlySet<string>): string {
  const prefixe = TYPES.find(([t]) => t === type)?.[2] ?? 'prop'
  const corps = nom
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .split('_')
    .slice(0, 5)
    .join('_')
  const base = corps ? `${prefixe}_${corps}` : prefixe
  let id = base
  for (let k = 2; existants.has(id); k++) id = `${base}_${k}`
  return id
}

function dialogue(parent: HTMLElement, titre: string): { boite: HTMLFormElement; fermer: () => void; erreur: HTMLElement } {
  const voile = document.createElement('div')
  voile.className = 'gr-dialogue-voile'
  const boite = document.createElement('form')
  boite.className = 'gr-dialogue'
  boite.setAttribute('role', 'dialog')
  boite.setAttribute('aria-label', titre)
  boite.innerHTML = `<h3>${echapper(titre)}</h3>`
  voile.append(boite)
  parent.append(voile)
  const erreur = document.createElement('p')
  erreur.className = 'gr-dialogue-erreur'
  erreur.hidden = true
  const echap = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    fermer()
  }
  const fermer = () => {
    voile.remove()
    document.removeEventListener('keydown', echap, true)
  }
  document.addEventListener('keydown', echap, true)
  // La fenêtre est dans la scène du graphe, qui écoute souris et clavier : rien ne doit lui parvenir d'ici (sinon un
  // clic dans la fenêtre sélectionnerait ou déplacerait les nœuds dessous).
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick', 'contextmenu', 'wheel', 'keydown']) {
    voile.addEventListener(type, (e) => e.stopPropagation())
  }
  voile.addEventListener('pointerdown', (e) => {
    if (e.target === voile) fermer()
  })
  return { boite, fermer, erreur }
}

function champ(boite: HTMLElement, libelle: string, html: string, aide = ''): HTMLElement {
  const l = document.createElement('label')
  l.className = 'gr-champ'
  l.innerHTML = `<span>${echapper(libelle)}</span>${html}${aide ? `<small>${echapper(aide)}</small>` : ''}`
  boite.append(l)
  return l
}

function boutons(
  boite: HTMLFormElement, erreur: HTMLElement, fermer: () => void, actions: { libelle: string; principal?: boolean; inactif?: string; agir: () => Promise<string | null> }[],
): void {
  boite.append(erreur)
  const pied = document.createElement('div')
  pied.className = 'gr-dialogue-pied'
  const annuler = document.createElement('button')
  annuler.type = 'button'
  annuler.textContent = 'Annuler'
  annuler.addEventListener('click', fermer)
  pied.append(annuler)
  const tous: HTMLButtonElement[] = []
  for (const a of actions) {
    const b = document.createElement('button')
    b.type = a.principal ? 'submit' : 'button'
    b.textContent = a.libelle
    if (a.principal) b.className = 'principal'
    if (a.inactif) {
      b.disabled = true
      b.title = a.inactif
    }
    const lancer = async () => {
      if (!boite.reportValidity()) return
      tous.forEach((x) => (x.disabled = true))
      erreur.hidden = true
      const refus = await a.agir()
      if (refus === null) {
        fermer()
        return
      }
      erreur.textContent = refus
      erreur.hidden = false
      tous.forEach((x, i) => (x.disabled = !!actions[i]!.inactif))
    }
    if (a.principal) {
      boite.addEventListener('submit', (e) => {
        e.preventDefault()
        if (!a.inactif) void lancer()
      })
    } else b.addEventListener('click', () => void lancer())
    tous.push(b)
    pied.append(b)
  }
  boite.append(pied)
}

/** Fenêtre « Nouveau nœud » ; `cadre` : nom du cadre où il sera rangé, pour l'en-tête. Renvoie son formulaire (le
 * scénario de démo le remplit). */
export function ouvrirNouveauNoeud(
  parent: HTMLElement,
  options: { existants: ReadonlySet<string>; cadre: string | null; enregistrer: (n: NouveauNoeud) => Promise<string | null> },
): HTMLFormElement {
  const { boite, fermer, erreur } = dialogue(parent, options.cadre ? `Nouveau nœud dans « ${options.cadre} »` : 'Nouveau nœud')
  const type = champ(boite, 'Type', `<select name="type">${TYPES.map(([t, l]) => `<option value="${t}">${echapper(l)}</option>`).join('')}</select>`)
    .querySelector('select')!
  const nom = champ(boite, 'Nom', '<input name="nom" required maxlength="200" placeholder="Borne de la suite">').querySelector('input')!
  const id = champ(boite, 'Id', '<input name="id" required maxlength="80" pattern="[a-z0-9_]+">', 'Minuscules, chiffres et _ ; il ne change plus ensuite.')
    .querySelector('input')!
  const enonce = champ(boite, 'Énoncé', '<textarea name="enonce" required rows="4" placeholder="Pour tout $n$, $u_n \\le 2$."></textarea>', 'Assertion précise et autonome ; Markdown et LaTeX ($…$).')
    .querySelector('textarea')!
  const admisLigne = champ(boite, '', '<span class="gr-case"><input type="checkbox" name="admis"> Admis (définition, axiome, résultat connu : établi sans démonstration)</span>')
  const admis = admisLigne.querySelector('input')!
  const raison = champ(boite, 'Source ou raison', '<input name="raison" maxlength="500" placeholder="Rudin, th. 3.14">')
  raison.hidden = true
  admis.addEventListener('change', () => {
    raison.hidden = !admis.checked
    raison.querySelector('input')!.required = admis.checked
  })
  let idTouche = false
  id.addEventListener('input', () => (idTouche = true))
  const proposer = () => {
    if (!idTouche) id.value = idDepuisNom(nom.value, type.value as TypeNoeud | '', options.existants)
  }
  nom.addEventListener('input', proposer)
  type.addEventListener('change', proposer)
  boutons(boite, erreur, fermer, [{
    libelle: 'Créer le nœud',
    principal: true,
    agir: () => options.enregistrer({
      id: id.value.trim(),
      nom: nom.value.trim(),
      enonce: enonce.value.trim(),
      type: type.value as TypeNoeud | '',
      admis: admis.checked,
      raison_admis: admis.checked ? raison.querySelector('input')!.value.trim() : '',
    }),
  }])
  nom.focus()
  return boite
}

/**
 * Fenêtre « Démonstration » d'un nœud : nom, prémisses (choisies parmi les nœuds du graphe, celles de la sélection
 * déjà mises), texte. « Enregistrer et soumettre » l'écrit puis l'envoie à l'IA (`soumettre`, absent sans agent).
 * Renvoie son formulaire (le scénario de démo le remplit).
 */
export function ouvrirNouvelleDemonstration(
  parent: HTMLElement,
  options: {
    conclusion: Candidat
    premisses: string[]
    candidats: Candidat[]
    nomsPris: ReadonlySet<string>
    enregistrer: (d: NouvelleDemonstration) => Promise<string | null>
    soumettre: ((d: NouvelleDemonstration) => Promise<string | null>) | null
  },
): HTMLFormElement {
  const { boite, fermer, erreur } = dialogue(parent, `Démonstration de ${options.conclusion.libelle}`)
  const nomParDefaut = ['Démonstration', 'Seconde démonstration', 'Autre démonstration'].find((n) => !options.nomsPris.has(n))
    ?? `Démonstration ${options.nomsPris.size + 1}`
  const nom = champ(boite, 'Nom', `<input name="nom" required maxlength="200" value="${echapper(nomParDefaut)}">`).querySelector('input')!

  const libelles = new Map(options.candidats.map((c) => [c.id, c.libelle]))
  const choisies: string[] = options.premisses.filter((p) => libelles.has(p) && p !== options.conclusion.id)
  const zone = champ(boite, 'Prémisses', '<div class="gr-puces"></div><input list="gr-candidats" placeholder="Ajouter une prémisse (nom, numéro ou id)…">'
    + `<datalist id="gr-candidats">${options.candidats.filter((c) => c.id !== options.conclusion.id)
      .map((c) => `<option value="${echapper(c.libelle)} — ${echapper(c.id)}"></option>`).join('')}</datalist>`,
  'Les nœuds dont la démonstration part ; sélectionnés avant le clic droit, ils y sont déjà.')
  const puces = zone.querySelector<HTMLElement>('.gr-puces')!
  const recherche = zone.querySelector('input')!
  const dessinerPuces = () => {
    puces.innerHTML = choisies.length
      ? choisies.map((p) => `<span class="gr-puce">${echapper(libelles.get(p) ?? p)}<button type="button" data-id="${echapper(p)}" aria-label="Retirer">×</button></span>`).join('')
      : '<em>aucune (démonstration directe)</em>'
    puces.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => {
      choisies.splice(choisies.indexOf(b.dataset.id!), 1)
      dessinerPuces()
    }))
  }
  const ajouter = () => {
    const v = recherche.value.trim()
    if (!v) return
    const id = v.includes(' — ') ? v.split(' — ').pop()! : v
    const trouve = libelles.has(id) ? id : options.candidats.find((c) => c.libelle.toLowerCase() === v.toLowerCase())?.id
    if (!trouve || trouve === options.conclusion.id) {
      recherche.setCustomValidity('Nœud introuvable : choisis-le dans la liste.')
      recherche.reportValidity()
      return
    }
    recherche.setCustomValidity('')
    if (!choisies.includes(trouve)) choisies.push(trouve)
    recherche.value = ''
    dessinerPuces()
  }
  recherche.addEventListener('change', ajouter)
  recherche.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      ajouter()
    }
  })
  dessinerPuces()

  const texte = champ(boite, 'Démonstration', '<textarea name="texte" required rows="8" placeholder="Par récurrence sur $n$ : …"></textarea>',
    'Argument complet ; tout résultat utilisé doit être une prémisse. Markdown et LaTeX ($…$).').querySelector('textarea')!
  const lire = (): NouvelleDemonstration => ({
    noeud_id: options.conclusion.id,
    nom_demonstration: nom.value.trim(),
    justifie_par: [...choisies],
    demonstration: texte.value.trim(),
  })
  boutons(boite, erreur, fermer, [
    { libelle: 'Enregistrer', agir: () => options.enregistrer(lire()) },
    {
      libelle: 'Enregistrer et soumettre à l’IA',
      principal: true,
      inactif: options.soumettre ? undefined : 'Aucun agent ne peut la recevoir : ouvre une conversation.',
      agir: () => options.soumettre!(lire()),
    },
  ])
  texte.focus()
  return boite
}
