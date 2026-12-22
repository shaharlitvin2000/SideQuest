# Art credits

Game art that was not drawn in code comes from these packs. Each entry says where it came from and its license.

| Used in | Pack | Author | Source | License |
|---|---|---|---|---|
| Roof Run (`art/roof.png`): building walls, windows, roof edges, chimneys, awnings, signs, fence, weather vane | Platformer Assets Buildings | Kenney (kenney.nl) | https://kenney.nl/assets (mirror used: github.com/shorepine/kenney @ 3694c68, folder `2d/Platformer Assets Buildings`) | CC0 1.0 (public domain) |
| Roof Run: moon, clouds, far town (houses, towers, castle, pine) | Background Elements Remastered | Kenney | as above, `2d/Background Elements Remastered` | CC0 1.0 |
| Roof Run: fish | Fish Pack | Kenney | as above, `2d/Fish Pack` | CC0 1.0 |
| Dodge Run (`art/dodge.png`): sea floor, seaweed, rocks, far seaweed, pufferfish, red fish, fish skeletons, bubbles, dirt walls | Fish Pack | Kenney | as above, `2d/Fish Pack/Double` | CC0 1.0 |
| Sky Hop (`art/tower.png`): platforms, coins, sun, hills/trees/cloud bank in the background | Jumper Pack | Kenney | as above, `2d/Jumper Pack` | CC0 1.0 |
| Sky Hop: moon, clouds | Background Elements Remastered | Kenney | as above | CC0 1.0 |
| Dodge Run fast fish (swordfish, in `art/dodge.png`) | our own drawing (`tools/art/draw_swordfish.py`) | Side Mission | - | ours |
| Box Stack (`art/stack.png`): cardboard boxes | our own drawing (`tools/art/draw_boxes.py`) | Side Mission | - | ours |
| Box Stack: hills, ground, trees, houses, fence, bushes, clouds, moon (hills/ground recoloured green) | Background Elements Remastered | Kenney | as above | CC0 1.0 |
| Chopper Strike (`art/heli.png`): crates, ground texture, moon, mountains, town silhouettes (night recolour) | Tank Pack, Platformer Pack Industrial, Background Elements Remastered | Kenney | as above | CC0 1.0 |
| Wizard Duel (`art/wiz.png`): floor tiles, rocks, bushes, stumps, tree canopies (softened grass, warmer stone) | Topdown Tanks Remastered, RTS Medieval | Kenney | as above | CC0 1.0 |
| Hoops (`art/bball.png`): hills (recoloured per map), clouds, sun, moon, platform textures | Jumper Pack, Background Elements Remastered, RTS Medieval | Kenney | as above | CC0 1.0 |
| Game covers and the Rooms picture (`previews/cover-*.jpg`, `tools/covers/covers.js`): cats, props and scenes | our own drawing | Side Mission | - | ours |
| Hoops cover: basketball | Sports Pack | Kenney | as above, `2d/Sports Pack/Equipment` | CC0 1.0 |

CC0 needs no attribution and allows commercial use; we credit Kenney anyway. The atlases are rebuilt with
`tools/art/build_roof_atlas.py` `tools/art/build_dodge_atlas.py` `tools/art/build_tower_atlas.py` `tools/art/build_stack_atlas.py` `tools/art/build_heli_atlas.py` `tools/art/build_wiz_atlas.py` and `tools/art/build_bball_atlas.py` (recolours for the dusk look: tinted walls, lit/dark window glass, two wall colours made from the beige set).
The cat (all 6 skins) is still drawn in code.

## Game cover drawings (v294)

Some game cover drawings use emoji graphics from Twemoji (basketball, rock, hand, wand), copyright Twitter, Inc and other contributors (jdecked/twemoji, `@twemoji/svg` 15.0.0), licensed CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/). We added outlines; nothing else was recoloured. Box Stack and Drawing covers use Scribble Platformer by Kenney (kenney.nl), CC0 1.0. Generator: `tools/covers/final.py`.
