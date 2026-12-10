import { beforeAll, describe, expect, it, vi } from 'vitest'
import scenarioLean from './demo/scenario-lean.json'
import scenarioSyllogisme from './demo/scenario-syllogisme.json'
import { ETAPES, etapeSuivante, grapheDuScenario, instantConversation, lireScenario, vueDuScenario } from './scenario-donnees'

const copie = () => JSON.parse(JSON.stringify(scenarioLean)) as Record<string, unknown> & typeof scenarioLean

describe('scénarios enregistrés du dépôt', () => {
  it('se lisent et sont cohérents', () => {
    for (const brut of [scenarioLean, scenarioSyllogisme]) {
      const sc = lireScenario(brut)
      expect(sc.verdict.validite).toBe('valide')
      expect(sc.verdict.lean).toMatch(/^import Mathlib/)
      expect(sc.verdict.lean).toMatch(/theorem \w+/)
      // Chaque prémisse devient une hypothèse nommée h_<id>, comme le demande le prompt du vérificateur.
      for (const p of sc.demonstration.justifie_par) expect(sc.verdict.lean).toContain(`h_${p}`)
    }
  })

  it('refuse un scénario mal formé, en disant pourquoi', () => {
    const sansSorry = copie()
    sansSorry.verdict = { ...sansSorry.verdict, lean: 'import Mathlib\ntheorem t : False := by sorry' }
    expect(() => lireScenario(sansSorry)).toThrow(/sorry/)
    const premisse = copie()
    premisse.demonstration = { ...premisse.demonstration, justifie_par: ['inconnu'] }
    expect(() => lireScenario(premisse)).toThrow(/prémisse inconnue/)
    const memeCase = copie()
    memeCase.noeuds = memeCase.noeuds.map((n) => ({ ...n, colonne: 0, ligne: 0 }))
    expect(() => lireScenario(memeCase)).toThrow(/case/)
    const desordre = copie()
    desordre.conversation = { ...desordre.conversation, messages: [...desordre.conversation.messages].reverse() }
    expect(() => lireScenario(desordre)).toThrow(/désordre/)
    expect(() => lireScenario({ version: 2 })).toThrow(/version/)
  })
})

describe('étapes', () => {
  it('se suivent dans l’ordre de l’histoire', () => {
    expect(ETAPES.map((e) => e.id)).toEqual(['espace', 'noeuds', 'fenetre', 'soumission', 'verification', 'verdict'])
    expect(etapeSuivante('fenetre')).toBe('soumission')
    expect(etapeSuivante('verdict')).toBeNull()
  })
})

describe('état du scénario', () => {
  const sc = lireScenario(scenarioLean)
  const tous = new Set(sc.noeuds.map((n) => n.id))
  const conclusion = sc.demonstration.noeud_id

  it('les nœuds apparaissent un par un, à leur case', () => {
    const un = new Set([sc.noeuds[0]!.id])
    expect(grapheDuScenario(sc, 'p', un, 'absente').noeuds.map((n) => n.id)).toEqual([sc.noeuds[0]!.id])
    expect(vueDuScenario(sc, tous).placements.map((p) => [p.colonne, p.ligne])).toEqual(sc.noeuds.map((n) => [n.colonne, n.ligne]))
  })

  it('statuts et flèches suivent la démonstration : ouverte, à vérifier, puis établie et verte', () => {
    const statut = (phase: 'absente' | 'soumise' | 'jugee') =>
      grapheDuScenario(sc, 'p', tous, phase).noeuds.find((n) => n.id === conclusion)!.statut
    expect(statut('absente')).toBe('ouvert')
    expect(statut('soumise')).toBe('a_verifier')
    expect(statut('jugee')).toBe('etabli')
    expect(grapheDuScenario(sc, 'p', tous, 'soumise').aretes.every((a) => !a.lean && a.validite === 'a_verifier')).toBe(true)
    const final = grapheDuScenario(sc, 'p', tous, 'jugee', 'texte envoyé')
    expect(final.aretes.map((a) => [a.source, a.cible, a.lean])).toEqual(sc.demonstration.justifie_par.map((p) => [p, conclusion, true]))
    const demo = final.noeuds.find((n) => n.id === conclusion)!.demonstrations[0]!
    expect(demo.lean).toBe(sc.verdict.lean)
    expect(demo.demonstration).toBe('texte envoyé')
    expect(final.noeuds.find((n) => n.id === sc.demonstration.justifie_par[0])!.enfants).toEqual([conclusion])
  })

  it('la conversation se rejoue dans le temps', () => {
    const debut = instantConversation(sc, 0.1, 1000)
    expect(debut.messages).toEqual([])
    expect(debut.agents[0]!.debut).toBe(1000)
    expect(debut.jugee).toBe(false)
    const fin = instantConversation(sc, sc.conversation.duree, 1000)
    expect(fin.messages).toHaveLength(sc.conversation.messages.length)
    expect(fin.jugee && fin.finie).toBe(true)
    expect(fin.agents.find((a) => a.verdict)?.verdict?.validite).toBe('valide')
  })
})

describe('serveur simulé', () => {
  let modules: {
    api: typeof import('./api')['api']
    simulation: typeof import('./api')['simulation']
    ServeurSimule: typeof import('./scenario-serveur')['ServeurSimule']
  }
  beforeAll(async () => {
    vi.stubGlobal('location', { pathname: '/app', search: '', origin: 'http://localhost' })
    const a = await import('./api')
    const s = await import('./scenario-serveur')
    modules = { api: a.api, simulation: a.simulation, ServeurSimule: s.ServeurSimule }
  })

  it('rejoue l’histoire sans réseau, puis rend les vrais appels', async () => {
    const { api, simulation, ServeurSimule } = modules
    const sc = lireScenario(scenarioLean)
    let horloge = 1_000_000
    const serveur = new ServeurSimule([sc], () => horloge)
    const vraiGraphe = api.graphe
    serveur.installer()
    expect(simulation.active).toBe(true)
    try {
      const projet = await api.creerProjet('Démo · Scénario Lean')
      for (const n of sc.noeuds) await api.creerNoeud(projet.id, { id: n.id, nom: n.nom, enonce: n.enonce })
      await expect(api.creerNoeud(projet.id, { id: 'autre', nom: 'x', enonce: 'x' })).rejects.toThrow(/hors du scénario/)
      await api.ajouterDemonstration(projet.id, sc.demonstration)
      const conv = await api.creerConversation(projet.id)
      await api.envoyer(conv.id, 'ma démonstration')
      expect((await api.conversation(conv.id)).en_cours).toBe(true)
      const demo = async () => (await api.graphe(projet.id)).noeuds.find((n) => n.id === sc.demonstration.noeud_id)!.demonstrations[0]!
      expect((await demo()).validite).toBe('a_verifier')
      horloge += sc.conversation.verdict_a * 1000
      expect((await demo()).lean).toBe(sc.verdict.lean)
      horloge += 60_000
      expect((await api.conversation(conv.id)).derniere_execution?.statut).toBe('terminee')
      const messages = await api.messages(conv.id)
      expect(messages[0]!.contenu).toBe('ma démonstration')
      expect(messages.every((m) => m.agent === null)).toBe(true)
      expect((await api.messages(conv.id, undefined, '/root/verification')).length).toBe(1)
      expect((await api.messages(conv.id, messages[messages.length - 1]!.id)).length).toBe(0)
    } finally {
      serveur.retirer()
    }
    expect(simulation.active).toBe(false)
    expect(api.graphe).toBe(vraiGraphe)
  })

  it('un espace figé montre le scénario fini', async () => {
    const { api, ServeurSimule } = modules
    const serveur = new ServeurSimule([lireScenario(scenarioSyllogisme)])
    const projet = serveur.ajouterFige(lireScenario(scenarioSyllogisme))
    serveur.installer()
    try {
      expect(projet.nom).toContain('Lean ✓')
      const g = await api.graphe(projet.id)
      expect(g.aretes.every((a) => a.lean)).toBe(true)
      const [conv] = await api.conversations(projet.id)
      expect((await api.conversation(conv!.id)).en_cours).toBe(false)
    } finally {
      serveur.retirer()
    }
  })
})
