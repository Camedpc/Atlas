import { describe, expect, it } from 'vitest'
import { idDepuisNom } from './graphe-edition'

describe('idDepuisNom', () => {
  it('préfixe du type, sans accents, unique', () => {
    expect(idDepuisNom('Borne supérieure de la suite', 'lemme', new Set())).toBe('lemme_borne_superieure_de_la_suite')
    expect(idDepuisNom('Énergie', 'definition', new Set(['def_energie']))).toBe('def_energie_2')
    expect(idDepuisNom('!!!', '', new Set())).toBe('prop')
  })
})
