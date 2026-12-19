# Overtake

De auto (BMW M4 DTM), de physics (Jolt), de render engine (three.js WebGPU, terugval op WebGL2),
de camera, besturing en het motorgeluid, met een laadscherm en een HUD. Er staat één circuit in:
Yas Marina, 2021-layout, op ware grootte (`public/models/circuits/yas-marina.gltf`, 5,28 km, baan
14 m breed). Gemaakt in Blender uit `Yas Marina game-model_ORIGINEEL.blend` (objecten `Circuit`,
`Uitloop`, `Pitlane`, elk een lichte kooimesh met Subdivision): T5 rechtdoor de haarspeld in, nieuwe
T9 met 5° kanteling, hoogte uit het bronmodel (o.a. de klim over de pit-uitrittunnel), lichte
kanteling in de overige bochten, 10 m uitloop aan beide kanten, pitstraat met tunnel onder T1 en
een naadloze asfalttextuur (4 × 4 m per tegel, `Source/textures/asfalt_*.jpg`). Het model bevat
alle objecten uit de collectie `Circuit` (met `Sponsor` en `Boarding`): `Wegdek` (met `overtake_path` / `overtake_width` in de
extras, start/finish 333 m vóór T1), `Pitstraat`, `Randlijn` (wit 0,15 / blauw 0,70 / wit 0,15 m
langs beide baanranden), `Uitloop` (drie stroken van 3 m naast de Randlijn, tot 10 m van de baan;
per face een eigen materiaal mogelijk, bv. grind of gras), `Curbs` (rood/wit, 3 cm hoog; per bocht
een apex-curb binnen en entry/exit-curbs buiten, precies in de blauwe strook: baan | wit | curb | wit;
alleen de exit-curbs van T5 en T9 zijn breder (2,2–2,3 m), met een eigen
witte lijn aan de buitenkant; plaats per bocht
vergeleken met satellietfoto's (Esri World Imagery; die tonen bij T5 en T9 nog de layout van vóór 2021).
Gegenereerd met `tools/curbs/curbs.cjs`, uitzonderingen per bocht in `tools/curbs/special.json`) en
de losse stukken uitloop, borden en muren; alles is ook de botsvorm. Bij een 3D-circuit is er geen zichtbare
grondplaat, alleen een onzichtbare vangvloer op `STAGE.catchFloorY` (R = terug naar de start).
De witte koplampen en de dagrijverlichting gloeien altijd (en het remlicht bij remmen); 's nachts
branden ook de achterlichten. De koplampen gloeien alleen zelf: ze verlichten de weg niet. Camera: achter de auto.
Rolweerstand (`BRAKES.rollingResistance`) houdt de auto stil op flauwe
hellingen (tot ~1,5%).
Ideale lijn (track/racingLine.ts, rekenwerk in track/racingLineSolver.ts, waarden in RACING_LINE in config.ts):
transparante 3D-pijlen, alleen een stuk vóór de auto (vervagend; op snelheid verder vooruit). De lijn begint
als minimale kromming binnen de baan (buitenwiel tot op de witte lijn bij apex en uitkomen) en wordt daarna in
een Web Worker geoptimaliseerd op rondetijd (late apex in langzame bochten) en in elke bocht tot op ~0,15 m van de binnenrand getrokken (apex raken); de uitkomst wordt per baan in
localStorage bewaard (`overtake.line.*`), dus alleen de eerste start rekent een paar seconden. Snelheden uit
een model van de auto: grip met downforce en lastgevoeligheid (geijkt op de skidpad-metingen), remmen tot de
grip of het remkoppel (wat eerst op is), grip-cirkel (remmen loopt af tot in de bocht), kom/heuveltop.
Groen = gas, geel = gas los / vasthouden, rood = remmen; rood hangt af van je eigen snelheid (sneller dan de
doelsnelheid bij die pijl, met 0,12 s voor het opbouwen van de remdruk = nu remmen). L wisselt: overal →
alleen in de bochten → uit. Het profiel rijdt Yas Marina in ~1:44,4 (snelle rijders: 1:45-1:50).
Rondetijden: de klok start als je over start/finish rijdt en stopt bij de volgende keer (alleen
geldig als je de hele baan hebt gereden). De beste tijd en de laatste 20 rondes worden per baan
bewaard (localStorage `overtake.laps.<circuit>`). De ronde is verdeeld in 3 sectoren (`sectors` per
circuit in config.ts, in meters langs de middenlijn; Yas Marina: S1 t/m de haarspeld T5, S2 de lange
rechte stukken t/m T9, S3 het hotelgedeelte). Linksboven staat een paneel met rondenummer, de lopende tijd, de drie sectoren (balkje loopt mee in de huidige sector) en vorige / beste / ideale ronde; paars = snelste ooit,
groen = sneller dan in je beste ronde, geel = langzamer; bij elke split verschijnt het verschil met je beste ronde. Track limits: sta je met alle vier de banden helemaal voorbij de witte lijn langs de baan, dan wordt de ronde ongeldig (rode melding, tijd doorgestreept): geen beste tijd, geen sectorrecords, geen ghost.
Ghost car (vehicle/ghost.ts, aan/uit met H of menu → Spel): elke ronde wordt opgenomen (20 samples/s: carrosserie,
wielen met vering, sturen en rollen, DRS); is een geldige ronde sneller dan de bewaarde ghost, dan wordt die de nieuwe
(localStorage `overtake.ghost.<circuit>`, ~0,4 MB). In de volgende rondes rijdt hij in de kleuren van de auto, doorzichtig,
mee op dezelfde rondetijd, zonder physics of botsing; dicht bij je eigen auto vervaagt hij. Dezelfde weergave
(een auto die alleen uit samples wordt getekend) is later de basis voor andere spelers in multiplayer.
Een circuit toevoegen: model (met toegepaste modifiers) als .gltf in public/models/circuits/ (zie Modellen) en een regel in
CIRCUITS in config.ts.

Nacht (standaard, menu: Nacht aan/uit): zelfgemaakte sterrenhemel (render/nightSky.ts) en de
lichtmasten uit het circuit-model (objecten `LAMPS` en `EMISSION` in Blender): de lampkoppen gloeien en
de koppen het dichtst bij de auto schijnen echt op de baan, als schijnwerpers met een eigen
lichtverdeling (IES: opzij feller, zodat de baan egaal verlicht is in plaats van een vlek onder elke
mast; render/trackLights.ts, waarden in TRACK_LIGHTS in config.ts). Overdag zijn ze uit. Masten en koppen in
het model zetten: `tools/lamps/add-lamps.cjs` (met een dump uit Blender).
Dag: een HDRI-foto (public/hdri/, Poly Haven, CC0) als achtergrond en omgevingslicht; de zon
wordt uit de foto gehaald (richting en sterkte). In het menu: fotolucht aan/uit
(uit = berekende lucht met instelbare zonhoogte) en de zonrichting (draait de foto mee). Geen
camera-effecten (TRAA, AO, vignet zijn eruit): één scene-pass met MSAA 4× en optioneel bloom, daarna
een kleurcorrectie (render/postfx.ts). Overdag werpt alleen de eigen auto
zonneschaduw: één schaduwkaart strak om de auto (render/stage.ts) van een vereenvoudigde schaduwvorm
(addShadowMesh in render/carModel.ts), met een filter dat alleen op de schaduwrand extra leest
(render/shadowFilter.ts). Het hele circuit heeft één vaste schaduwkaart (render/circuitShadow.ts) die bij het
laden uit het model wordt getekend, en opnieuw als je de zon verzet: een nieuwe export uit Blender klopt dus
vanzelf. 's Nachts (render/lampShadows.ts) heeft elke lampkop een
vast vakje in één kaart (ook bij het laden getekend) en krijgt de auto schaduw van de 4 felste lampen, elk beeld
opnieuw. Alleen met WebGPU. Alles wat later in beeld kan komen (ook de ghost) wordt achter het
laadscherm één keer getekend (render/warmUp.ts), zodat er tijdens het rijden geen shaders gebouwd worden.
Camera: achter de auto zoals in racegames (vaste kijkhoek, rechte horizon, heel klein beetje beweging bij
gas, remmen en sturen); rechtermuisknop slepen (of rechter stick) = om de auto heen kijken, na loslaten zacht
terug naar achter de auto; achteruitkijken met C. Vrije camera met P: het spel staat stil, vliegen met WASD + E/Q
(Shift sneller), kijken door met de muis te slepen, muiswiel = vliegsnelheid. Luchtperspectief (render/haze.ts): verre dingen lossen op in de
horizonkleur van de fotolucht of 's nachts in het donker.
Schermsnelheid (render/frameRate.ts): het spel meet hoe vaak het scherm ververst (dat is het maximum; de FPS-teller
toont bv. `98 / 100 FPS`) en verlaagt de renderschaal in stapjes, tot 70%, als de videokaart dat niet haalt. Helpt dat
niet, dan gaat de resolutie terug naar vol. Uitzetten: menu → Kwaliteit → "Schermsnelheid aanhouden".
Menu (Esc) met tabbladen: Spel (circuit, dag/nacht, trillen, rijhulp), Kwaliteit (presets, resolutie:
bepaalt de FPS), Licht (zon, omgevingslicht, contactschaduw, lichtmasten), Lucht (fotolucht,
haze, reflecties op de auto), Stijl (tone mapping, belichting, contrast, verzadiging, warmte en
bloom) en Besturing. Stijl en lichtniveaus hebben een eigen waarde voor dag en nacht en
werken live (uniforms, geen shaders opnieuw). "Standaard" zet alleen het open tabblad terug. De
standaardtoon per dag/nacht staat in LOOK in config.ts.

## Mappen

```
src/
  main.ts         opstarten + game loop (vaste physics-step 240 Hz, interpolatie voor de render)
  config.ts       alle auto-parameters (massa, motor, banden, vering, aero, rijhulpen…)
  physics/        Jolt-wereld, voertuig, banden, versnellingsbak, motormodel
  vehicle/        Car (input → physics, interpolatie → visuals), wiel-lay-out
  track/          circuit laden, startpositie, rondetimer, ideale lijn (solver in een Web Worker)
  render/         renderer, post (kleur, bloom), automodel, lichten (auto, lichtmasten), auto- en circuitschaduw,
                  lucht (HDRI, berekend, nachthemel), haze, grafische instellingen
  ui/             laadscherm, HUD, rondetijden, menu (tabbladen), FPS-teller, touchbediening
  camera/         achtervolgcamera en vrije camera (P)
  input/          toetsenbord/controller, trillingen
  audio/          motorgeluid (AudioWorklet)
  net/            multiplayer: verbinding met de lobbyserver, andere spelers als auto's
server/           lobbyserver (Cloudflare Worker + Durable Object), eigen package.json
public/
  models/         Car, Wheel (.gltf + .bin), circuits/*.gltf + .bin
    textures/     alle texturen van alle modellen (gedeeld, elk bestand maar één keer)
  hdri/           fotolucht (dag) en studio-HDRI voor de autoreflecties
  _headers        cache-regels (Cloudflare Pages / Netlify)
tools/
  lamps/          add-lamps.cjs: lichtmasten + lampkoppen in het circuit-model zetten
  gltf/           split.cjs: .glb omzetten naar .gltf + .bin + texturen in models/textures
  curbs/          curb-generator voor het circuit (node tools/curbs/curbs.cjs <in.gltf> <uit.gltf>)
deploy/           ← GEGENEREERD door `npm run build`; deze map zet je online
```

## Homescherm en multiplayer

Bij het openen verschijnt eerst het homescherm; circuit en auto worden pas geladen als je kiest:
- **Practice**: alleen rijden (rondetijden, sectoren, ghost).
- **Multiplayer**: naam invullen, een lobby maken (code van 5 tekens) of meedoen met een code. In het
  lobbyscherm zie je wie erin zit en kun je de link kopiëren (`?lobby=CODE`: wie hem opent komt meteen
  op "meedoen"). **Rijden** laadt het spel. Max. 20 spelers per lobby (een volle grid): iedereen start in
  een eigen geschilderd startvak, op volgorde van binnenkomst (de eerste staat op pole). Practice start op pole.
- **Dag / nacht** en **Instellingen** (het volledige menu) staan ook op het homescherm.
Tijdens het rijden brengt ⌂ rechtsboven je terug; in een lobby staat daarnaast een chip met code en aantal
spelers. Verander je daar dag/nacht, dan laadt het circuit opnieuw zodra je weer gaat rijden (zonder
homescherm, in dezelfde lobby).

**Sessies in een lobby.** Wie de lobby maakt is beheerder (gaat die weg, dan de volgende). Eerst rijdt
iedereen vrij. De beheerder start met de knop middenboven de **kwalificatie**: 15 minuten voor iedereen
tegelijk, de snelste geldige ronde telt (rondes die vóór de start begonnen tellen niet), met live standen
rechts. Is de tijd om of drukt de beheerder op *Beëindigen*, dan komt de **uitslag** in beeld. Daar kiest
de beheerder het aantal ronden en start de **race**: iedereen wordt in zijn startvak gezet op
kwalificatievolgorde (zonder tijd achteraan), staat stil tot de vijf rode lichten uitgaan, en rijdt dan.
Tijdens de race: ronde en live positie in beeld; *reset* zet je terug op de baan waar je bent (niet naar
de grid). Na de winnaar heeft de rest nog 2 minuten; dan volgt de **einduitslag** (met DNF), en kan de
beheerder een nieuwe race of kwalificatie starten of terug naar vrij rijden. De server houdt de sessie
bij (server/src/index.ts), de game volgt hem (src/net/raceControl.ts, src/ui/sessionHud.ts).

Andere spelers rijden als gewone auto's mee (met remlichten en DRS-klep), ~0,085 s vertraagd en
geïnterpoleerd (src/net/remoteCars.ts). Je kunt elkaar raken: elke andere auto is in jouw physics een
auto met dezelfde vorm en massa (src/physics/remoteBodies.ts) die zijn online stand volgt met een zachte
veer. Bij een botsing deel je de klap zoals twee even zware auto's; de ander rekent zijn deel zelf uit.
Door de vertraging raak je de auto zoals je hem ziet, niet precies waar hij bij de ander op dat moment is.
De ghost rijdt alleen in practice. Elke speler stuurt 30× per seconde de stand van zijn auto (zelfde
formaat als een ghost-sample); de server rekent niets uit aan de auto's en stuurt alleen door. Wie de tab
wegklikt, verdwijnt na 3 s.

De lobbyserver (`server/`) draait op Cloudflare Workers met een Durable Object per lobby (ook op het
gratis abonnement):
```
cd server
npm install
npm run dev          # lokaal: ws://localhost:8787 (de game gebruikt dat vanzelf in npm run dev)
npx wrangler login   # eenmalig
npm run deploy       # online: geeft een adres als https://overtake-lobby.<naam>.workers.dev
```
Bouw de game daarna met dat adres (wss://): `VITE_MP_URL=wss://overtake-lobby.<naam>.workers.dev npm run build`
(of zet `VITE_MP_URL=…` in een bestand `.env.production`). Zonder dat adres staat Multiplayer uit in de
gebouwde versie.

## Als app installeren

De game is een installeerbare web-app (public/manifest.webmanifest, public/sw.js, iconen in public/icons).
Op Android in Chrome: knop **App installeren** op het homescherm (of menu ⋮ → *App installeren*). Hij
komt dan als gewone app in de app-lijst, start liggend en schermvullend, en een tweede keer starten gaat
sneller (de service worker bewaart de code; modellen komen altijd vers van de server).
Game Booster / Game Launcher (Samsung) herkent alleen apps uit de Play Store vanzelf als game; een vanuit
Chrome geïnstalleerde app voeg je toe via Game Launcher → *Bibliotheek* → ⋮ → *Apps toevoegen*. Voor een
echte Play Store-versie: maak met PWABuilder (pwabuilder.com, URL van de site invullen → Android) een
app-pakket, zet in de Play Console de categorie op *Game*, en zet het `assetlinks.json` dat PWABuilder
geeft in `public/.well-known/` (anders toont de app een adresbalk).

## Live zetten

`npm run build` maakt `deploy/` (index.html, gebundelde JS in assets/, modellen, HDRI's en `_headers`).
Upload de inhoud van `deploy/` naar een statische host, bv. Cloudflare Pages of Netlify (map slepen
in het dashboard, of `npx wrangler pages deploy deploy`). Lokaal testen: `npm run preview`.
Voor multiplayer: eerst de lobbyserver online zetten (zie hierboven).

## Werken

```
npm install
npm run dev        # http://localhost:5173
npm run build      # maakt deploy/
```

## Besturing

| Actie | Toetsenbord | Controller |
|---|---|---|
| Gas / remmen | W / S of ↑ / ↓ | RT / LT |
| Sturen | A / D of ← / → | linker stick |
| Handrem | spatie | B / rondje |
| Op- / terugschakelen | E / Q | RB / LB |
| Automaat ↔ handmatig | G | D-pad omhoog |
| DRS (dicht bij remmen) | X | A / kruisje |
| ABS / tractiecontrole | B / T | D-pad links / rechts |
| Reset | R | Y / driehoek |
| Om de auto heen kijken | rechtermuisknop slepen | rechter stick |
| Achteruitkijken | C | R3 |
| Vrije camera (spel staat stil) | P (WASD, E/Q, Shift, muis slepen, wiel) | – |
| Geluid | M | D-pad omlaag |
| Ghost car aan/uit | H | – |
| FPS-teller | F | View / Share |
| Menu (instellingen + dit overzicht) | Esc | Start / Options |
| Circuit wisselen | 1 / 2 | – |

Telefoon/tablet (liggend): schermknoppen ◀ ▶ linksonder, REM / GAS rechtsonder met − / + en DRS
erboven, RESET / AUTO-MAN linksboven, ⛶ rechtsboven = volledig
scherm (iPhone: via 'Zet op beginscherm', zie `public/manifest.webmanifest`). Op een touchscreen start
het beeld op de preset Laag zonder FPS-teller (src/ui/touchControls.ts).
Trillen (controller en Android): menu → Trillen (Uit/Zacht/Normaal/Sterk); de effecten staan in
src/input/haptics.ts (wegdek/curbs, hobbels, klappen, onder-/overstuur, blokkeren, wielspin, ABS, TC,
schakelen, begrenzer; op Xbox-controllers ook in de triggers).

In de automaat schakelt de bak zelf; gas geven in neutraal zet hem in de 1e. Achteruit: Q (of LB)
tot R. De HUD toont AUTO of MAN naast ABS, TC en DRS. Bron van dit overzicht: `CONTROLS` in
src/input/input.ts (het menu leest daaruit).

## Modellen

Elk model staat als `.gltf` (beschrijving) + `.bin` (geometrie) in `public/models/`; alle texturen staan
los in `public/models/textures/`. Zo blijft elk bestand onder de 25 MB van Cloudflare Pages, en
texturen die in meerdere modellen zitten (carbon, AO) worden maar één keer gedownload.

Een nieuwe export uit Blender: exporteer als `.glb` en zet hem om:

```
node tools/gltf/split.cjs public/models/textures public/models/Car.glb
```

De auto is de collectie `Auto` (met `Body` en `Interior` erin), geëxporteerd met *Full Collection Hierarchy* aan: de game
herkent het interieur aan de collectie `Interior`. De wielen zijn de collectie `Wheel`.

Dat maakt `Car.gltf` + `Car.bin` naast het `.glb`-bestand en zet nieuwe texturen in de texturenmap
(texturen die er al staan worden hergebruikt). Gooi daarna het `.glb`-bestand weg.
