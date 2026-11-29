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

Menus show up between you and the screen whenever the game would show its HTML menus (title, power-up drafts, pause). A pinch that presses a menu button is never also passed into the game as fire or jump.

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
- Power-up drafts are read from `#choose-grid`, so research, cancel, randomize and entanglement work, and so will any choices added later.
- When you leave VR, your fps cap setting is restored and a run in progress is paused.

The level editor and the experiment build screen need a mouse and keyboard, so in VR they show a note asking you to exit.
