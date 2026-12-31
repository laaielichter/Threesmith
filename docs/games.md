# Games: does it feel right, run right, look right?

A game can load without an error, score 100/100 in the review and still be bad to play. Three measurements find what
the code does not show. [examples/game-mistakes](../examples/game-mistakes) has all three mistakes,
[examples/game-mistakes-fixed](../examples/game-mistakes-fixed) is the same game without them; every output here is
from those two (`npm ci && npm run build`, then `node dist/cli.js` for `threesmith`).

## Feel: what one input does (`three_feel`, `threesmith feel`)

```sh
threesmith feel examples/game-mistakes Space --root . --expect "response <= 100ms" "sound"
```

The page runs twice on the deterministic clock with the same seed: once with the input, once without. What differs
is the reaction, also in a scene that moves by itself.

| | game-mistakes | game-mistakes-fixed |
| --- | --- | --- |
| first visible change | 250 ms | 17 ms |
| peak, share of the picture | 0.1% | 3.4% |
| sound | none | one, 0 ms after the input |
| claims | both fail | both pass |

- The input is a key, the mouse, a finger (`{"type":"swipe","from":[60,300],"to":[260,300]}`) or a gamepad
  (`{"type":"gamepad","buttons":["A"]}`): [all touch and gamepad steps](cli.md#touch-and-gamepad).
- `steps` bring the page to where the input matters (a menu, a jump first). `watch` is how long to look after it.
- Claims: `response <= 100ms`, `peak >= 2%`, `settles <= 600ms`, `sound`, `shake`, `flash`, each with `not`.
- `.threesmith/feel.png` shows the frame before, the first change, the peak, the way back and the end.
- The times are on the page's clock: they say when the game reacts, not how long a slow machine takes to draw it.

## Frame rate: does it run the same everywhere (`three_play` with `sweep`)

```sh
threesmith play examples/game-mistakes --root . --sweep 30,60,120 \
  --step '{"type":"hold","key":"KeyD","ms":1000}' --watch "$('Runner').position.x"
```

The same second of play at each rate. In `game-mistakes` the runner ends at -2.2, -0.4 and 3.2, because it moves a
fixed amount per frame. In the fixed game it ends in the same place at every rate. Claims are judged at each rate.

## Look: how close is it to the picture (`three_reference`, `threesmith reference`)

```sh
threesmith reference examples/game-mistakes examples/game-mistakes/reference.jpg --root .
```

Give it concept art, a photo or a screenshot. It scores light, colour, layout and detail and lists the differences,
largest first, each with the fix: here 27/100, starting with a camera that is too far away and light that is too weak.
Fix the first, run again, keep what raises the score; the fixed game, from which this picture was made, gets 100.

It compares statistics and shapes, not meaning: a high score says that the light, palette, framing and detail are
close, not that the right things are in the picture. Look at the sheet in `.threesmith/reference/`, too.
