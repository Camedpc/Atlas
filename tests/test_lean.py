from atlas.orchestrateur import lean


def test_sans_commentaires_retire_lignes_et_blocs_imbriques():
    code = "theorem t : True := trivial -- sorry\n/- un /- sorry -/ imbriqué -/ #check t"
    assert "sorry" not in lean.sans_commentaires(code)
    assert "#check t" in lean.sans_commentaires(code)


def test_refus_des_echappatoires():
    assert "sorry" in lean.refus("theorem t : 1 = 2 := by sorry")
    assert "axiom" in lean.refus("axiom faux : False\ntheorem t : 1 = 2 := faux.elim")
    assert "native_decide" in lean.refus("theorem t : 2 ^ 10 = 1024 := by native_decide")
    assert "Mathlib" in lean.refus("import Std\ntheorem t : True := trivial")
    assert "theorem" in lean.refus("example : True := trivial")
    assert lean.refus("") == "Aucun code Lean."


def test_preuve_recevable():
    code = "import Mathlib\n\n-- on évite sorry\ntheorem t (x : ℝ) (h : 0 < x) : 0 < x ^ 2 := by positivity"
    assert lean.refus(code) is None
    # Un mot interdit dans un identifiant ne compte pas.
    assert lean.refus("theorem sorry_free : True := trivial") is None


def test_lire_sortie():
    assert lean.lire_sortie(0, "").ok
    assert not lean.lire_sortie(1, "Preuve.lean:3:2: error: unsolved goals").ok
    assert lean.lire_sortie(0, "warning: declaration uses 'sorry'").sortie == "La preuve contient un `sorry`."
    assert not lean.lire_sortie(0, "Preuve.lean:1:0: error: unknown identifier").ok


def test_indisponible_sans_projet(monkeypatch, tmp_path):
    monkeypatch.setenv("ATLAS_LEAN_PROJET", str(tmp_path))
    assert not lean.disponible()
