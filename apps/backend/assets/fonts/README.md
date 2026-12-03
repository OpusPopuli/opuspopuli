# Fonts for the county share cards

The region service draws each county's share image (#1113) itself, so it does
not depend on whatever fonts the container happens to have. These are the
site's two families, as TrueType, because the renderer (`@resvg/resvg-js`)
reads TTF/OTF and not the `.woff2` the frontend serves.

| File                    | Family                                  | Source                                                                        | Licence                             |
| ----------------------- | --------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- |
| `Inter-Regular.ttf`     | Inter 4.1, 400                          | [rsms/inter](https://github.com/rsms/inter/releases/tag/v4.1), `extras/ttf`   | OFL-1.1 — `OFL-Inter.txt`           |
| `Inter-SemiBold.ttf`    | Inter 4.1, 600                          | same                                                                          | same                                |
| `Inter-Bold.ttf`        | Inter 4.1, 700                          | same                                                                          | same                                |
| `PlayfairDisplay.ttf`   | Playfair Display (variable, drawn at 400) | [google/fonts](https://github.com/google/fonts/tree/main/ofl/playfairdisplay) | OFL-1.1 — `OFL-PlayfairDisplay.txt` |

OFL-1.1 permits redistribution and embedding and **requires the licence to
ship with the files**: keep the two `OFL-*.txt` files beside them. OFL is not a
GPL-family licence.

The Dockerfiles for `region` and `region-worker` copy this directory into the
image; the renderer finds it by walking up from its own file. Without it, the
shapes still publish and the cards are skipped, with an error in the log.
