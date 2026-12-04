"""Regenerate models/manifest.json from the files present in models/ (run after adding/removing models).
The app only requests files listed here, so missing optional models never produce 404 errors."""
import json, pathlib
d = pathlib.Path(__file__).parent / "models"
def pick(base):
    # v6 anatomy (Blender export, BodyParts3D) is plain .glb; older builds were *.meshopt.glb
    for n in (base + ".glb", base + ".meshopt.glb"):
        if (d / n).exists(): return n
    return None
# instruments: v7 (detailed, Blender scripts_v7) when present, else the older set
opt = [pick(b) for b in ("portal_vein", "calot_dissection_layer", "context_organs", "operative_field")] + [pick("instruments_v7") or pick("instruments_all")]
js = ["rig.json", "instruments.json", "calot_dissection_manifest.json", "variants/variants.json", "pathology/pathology.json", "warp_v6.json"]
m = {
    "main": pick("lapchole_rigged") or "lapchole_rigged.meshopt.glb",
    "models": [n for n in opt if n],
    "json": [n for n in js if (d / n).exists()],
    "variants": sorted(p.relative_to(d).as_posix() for p in (d / "variants").glob("*.meshopt.glb")),
    "pathology": sorted(p.relative_to(d).as_posix() for p in (d / "pathology").glob("*.meshopt.glb")),
}
(d / "manifest.json").write_text(json.dumps(m, ensure_ascii=False, indent=2))
print(json.dumps(m, ensure_ascii=False, indent=1))
