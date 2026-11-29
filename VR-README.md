# n-gon VR (WebXR)

Plays n-gon on a curved screen inside a WebXR session. Built for the Meta Quest 3 browser: hand tracking and Touch controllers both work, and you can switch between them at any time.

## Running it

WebXR only runs on **https** or `localhost`. Pick one:

- push this folder to GitHub Pages (or any https host) and open it in the Quest browser
- or run a local server on your PC (`npx serve .` / `python -m http.server`) and use `adb reverse tcp:8000 tcp:8000` so the Quest can open `http://localhost:8000`

Then press **enter VR** (or **passthrough** to float the screen in your room) in the bottom right corner of the title page.

## Hand tracking

| action | gesture |
|---|---|
| aim | point your right hand at the screen |
| fire | right thumb + index pinch |
| field | right thumb + middle pinch (pinch both fingers at once to fire and field together) |
| move / jump / crouch | left index pinch, then drag left/right, up to jump, down to crouch. A ring shows the stick |
| next / previous gun | left middle pinch / left ring pinch (or right ring pinch for next) |
| wrist menu | turn your left palm toward your face, poke the buttons with your right index finger: pause, next gun, settings, recenter |
| menus | poke buttons directly, or point and pinch |

Menus show up between you and the screen whenever the game would show its HTML menus. A pinch that presses a menu button is never also passed into the game as fire or jump.

Everything you need for a run works without leaving VR:

- **title**: start, continue, community levels (the training picker and the level pool), game settings, VR settings
- **difficulty**: every option shows as a checkbox, greyed out options say what they need, and the selected count updates as you pick
- **power-up drafts**: tech, gun and field cards with their descriptions, plus research, cancel, randomize and entanglement
- **pop-ups**: constraints, the console commands list and warp show their text as well as their buttons
- **pause**: resume, tech details (your field, guns and every tech with its description), eject tech when you have paradigm shift, game settings, VR settings
- **game settings**: performance mode, damage numbers, line of sight and the level pool, the same settings as the title page checkboxes

## Controllers

Right trigger fire, right grip field, left stick move (up jumps, down crouches), A / X jump, right stick left/right switches gun, B next gun, Y pause. The left trigger and grip also work as field. Haptics pulse on damage, menu presses and firing.

## VR settings

Open them from the title menu, the pause menu or the wrist menu. They are saved in local storage.

- refresh rate (72 / 90 / 120 Hz, whatever the headset reports)
- game resolution (1280x720 / 1600x900 / 1920x1080). Lower it if a busy run starts to stutter
- curved or flat screen, distance, size and height
- left handed (swaps every hand and controller role)
- aim smoothing (off / low / high one-euro filter), aim ray, show hands
- recenter (holding the Meta button to recenter works too)

The settings panel shows the headset fps and how long a game tick takes.

## How it works

- `js/xr-shim.js` loads before everything else. During a session it routes `requestAnimationFrame` into a queue, and the XR frame loop drains it at exactly 60 game ticks per second whatever the headset refresh rate is. It also reports a virtual `innerWidth/innerHeight` so the game lays itself out for the VR screen.
- `js/xr.js` is the WebXR layer: a small WebGL2 renderer (curved screen, panels, instanced hand joints and rays), input mapping, and VR versions of the HTML HUD and menus. The game code is unchanged. Input goes in as synthetic keyboard and mouse events, so remapped keys, jump buffering and the title page player all keep working.
- The health/energy/guns/field/console HUD and the tech list are redrawn from the game's HTML next to the screen. The damage flash and fade-out overlays are blended onto the screen.
- Every menu in `#choose-grid` (drafts, difficulty, constraints, the training picker, pop-ups) and the level pool popover is read from the page as it is. Buttons, `onclick` elements, checkboxes and ARIA roles become VR buttons, the text between them becomes paragraphs, selected options get a tick, disabled options are greyed out and orb icons are named. A mutation observer redraws the VR menu when the game changes the HTML, so new menus and choices added later work without changes here.
- Links that open a new page and text fields are left out, there is no keyboard in VR. Importing a checkpoint code, typing a seed and loading a level file still need the flat screen.
- When you leave VR, your fps cap setting is restored and a run in progress is paused.

The level editor and the experiment build screen need a mouse and keyboard, so in VR they show a note asking you to exit.
