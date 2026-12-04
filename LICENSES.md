# Лицензии сторонних ресурсов

| Ресурс | Где в проекте | Правообладатель | Лицензия | Условия |
|---|---|---|---|---|
| three.js r170 | `vendor/three/` (локальная копия; раньше грузился с CDN) | three.js authors | MIT (`vendor/three/LICENSE`) | сохранять уведомление об авторских правах |
| three-mesh-bvh 0.9.18 | `vendor/three-mesh-bvh/` | Garrett Johnson | MIT (`vendor/three-mesh-bvh/LICENSE`) | то же |
| meshoptimizer decoder | `vendor/three/examples/jsm/libs/meshopt_decoder.module.js` | Arseny Kapoulkine | MIT | то же |
| BodyParts3D | печень, ДПК, желудок, поперечная ободочная кишка, правая почка, диафрагма в `models/*.glb` (анатомия v6) | The Database Center for Life Science (DBCLS) | CC BY-SA 2.1 Japan — https://dbarchive.biosciencedbc.jp/en/bodyparts3d/ | указывать автора; производные модели распространяются на тех же условиях (CC BY-SA) |
| TotalSegmentator dataset v2.0.1 (подмножество small) | исходные данные анатомии v7 (`blender/anatomy_v7/`, в тренажёр пока не входит) | Wasserthal et al., 2023, University Hospital Basel | CC BY 4.0 — https://zenodo.org/records/10047263 | указывать источник и автора |
| WebXR Input Profiles (модели контроллеров) | загружаются во время работы VR с CDN (`XRControllerModelFactory`) | Immersive Web Community Group | MIT | без интернета в VR показываются простые контроллеры |

Только справочно, в проект не входят:
- **Cholec80** (CAMMA, Страсбург): визуальный ориентир цвета тканей и света. Видео не копировались.
- **3D-IRCADb-01**: лицензия CC BY-NC-ND 4.0 запрещает производные, поэтому не используется.

Собственные модели и код (жёлчный пузырь со скелетом, протоки, артерии, слой Кало, инструменты v7, шейдеры тканей, логика тренажёра): лицензия проекта **не выбрана**. Её должен определить владелец репозитория. Модели, производные от BodyParts3D, в любом случае подчиняются CC BY-SA.
