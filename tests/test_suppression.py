from datetime import datetime

import pytest

from atlas import ecriture
from atlas.modeles import Demonstration, LigneNoeud

T = datetime(2026, 12, 10)


def _noeud(id: str, type: str | None = None, details=None) -> LigneNoeud:
    return LigneNoeud(
        projet_id="p", id=id, nom=id, enonce="", admis=False, type=type, details=details, cree_le=T, modifie_le=T
    )


def _demo(noeud_id: str, premisses: list[str], nom: str = "d") -> Demonstration:
    return Demonstration(
        projet_id="p", noeud_id=noeud_id, nom_demonstration=nom, justifie_par=premisses, demonstration="",
        validite="valide", auteur="ia", cree_le=T, modifie_le=T,
    )


def test_cascade_sur_les_demonstrations_qui_citent_les_noeuds_supprimes():
    noeuds = [_noeud("a"), _noeud("b"), _noeud("c"), _noeud("d")]
    demos = [_demo("b", ["a"]), _demo("c", ["b", "d"]), _demo("c", ["d"], "autre"), _demo("a", ["d"])]
    dependantes, decisions = ecriture.planifier_suppression(["a", "b"], noeuds, demos)
    # b/d part avec b ; a/d part avec a ; c/d cite b : il tombe ; c/autre reste.
    assert [(d.noeud_id, d.nom_demonstration) for d in dependantes] == [("c", "d")]
    assert decisions == {}


def test_decision_perd_les_noeuds_supprimes():
    details = {
        "question": "Q ?",
        "alternatives": [
            {"libelle": "A", "retenue": True, "noeuds": ["x", "y"]},
            {"libelle": "B", "retenue": False, "raison": "r", "groupes": ["g"]},
        ],
    }
    noeuds = [_noeud("x"), _noeud("y"), _noeud("dec", "decision", details)]
    _, decisions = ecriture.planifier_suppression(["x"], noeuds, [])
    assert decisions["dec"]["alternatives"][0]["noeuds"] == ["y"]
    assert decisions["dec"]["alternatives"][1] == details["alternatives"][1]
    assert details["alternatives"][0]["noeuds"] == ["x", "y"]  # l'original n'est pas modifié


def test_noeud_inconnu_refuse():
    with pytest.raises(ecriture.ErreurGraphe, match="zz"):
        ecriture.planifier_suppression(["zz"], [_noeud("a")], [])


def test_noeuds_et_sous_cadres_d_un_cadre():
    from atlas import vue

    etat = vue.EtatVue(
        groupes={
            "sp": vue.Groupe("sp", "SP"),
            "et": vue.Groupe("et", "Étape", parent_id="sp"),
            "autre": vue.Groupe("autre", "Autre"),
        },
        placements={
            "a": vue.Placement("a", 0, 0, "sp"),
            "b": vue.Placement("b", 1, 0, "et"),
            "fig:f": vue.Placement("fig:f", 2, 0, "sp"),
            "c": vue.Placement("c", 5, 0, "autre"),
            "d": vue.Placement("d", 6, 0),
        },
    )
    assert ecriture.sous_cadres(etat, "sp") == ["et", "sp"]
    assert ecriture.noeuds_du_cadre(etat, "sp") == ["a", "b"]
    with pytest.raises(ecriture.ErreurGraphe):
        ecriture.noeuds_du_cadre(etat, "zz")
