"""Regenerate models/manifest.json from the files present in models/ (run after adding/removing models).
The app only requests files listed here, so missing optional models never produce 404 errors."""
import json, pathlib
d = pathlib.Path(__file__).parent / "models"
opt = ["portal_vein.meshopt.glb", "calot_dissection_layer.meshopt.glb", "context_organs.meshopt.glb", "operative_field.glb", "instruments_all.meshopt.glb"]
js = ["rig.json", "instruments.json", "calot_dissection_manifest.json", "variants/variants.json", "pathology/pathology.json"]
m = {
    "main": "lapchole_rigged.meshopt.glb",
    "models": [n for n in opt if (d / n).exists()],
    "json": [n for n in js if (d / n).exists()],
    "variants": sorted(p.relative_to(d).as_posix() for p in (d / "variants").glob("*.meshopt.glb")),
    "pathology": sorted(p.relative_to(d).as_posix() for p in (d / "pathology").glob("*.meshopt.glb")),
}
(d / "manifest.json").write_text(json.dumps(m, ensure_ascii=False, indent=2))
print(json.dumps(m, ensure_ascii=False, indent=1))
