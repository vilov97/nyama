# The sound for a new order

Three short rising notes, about one second, when a new order reaches a staff
screen that is open. A phone that can vibrate also buzzes.

## Where and when

| Screen | Plays when | Heard within |
| --- | --- | --- |
| Kitchen queue (`/kitchen`) | an order enters the queue, or the manager sends one back | 20 seconds |
| Dispatch board (Manager → Dispatch) | a delivery order appears on the board | 20 seconds |
| Rider's page (`/ride`) | the manager assigns the rider a delivery | 5 seconds |

- It plays once per check, however many orders arrived together.
- Orders already on the screen when it opens are not news: no sound.
- No sound when an order moves on or leaves (cooked, picked up, delivered).
- Counter pickups never reach the Dispatch board, so they are silent there.
  The kitchen hears them.

## The button

Each of the three screens has a small button next to "Updates by itself":

- **Sound on**: a new order will be heard. Tap to turn it off.
- **Sound: tap to turn on** (amber): the browser has not allowed sound yet.
  Tap anywhere on the page, or the button, which also plays the sound once.
- **Sound off**: silent. Tap to turn it on; it plays once so you hear it.

The choice is kept on the device (`localStorage` key `kwamaiko.orderSound`),
not on the account: the kitchen tablet and a manager's own phone can differ.
It is on until someone turns it off.

## What the browser allows

- **No sound before a tap.** Browsers refuse sound from a page nobody has
  touched. Signing in counts. Opening the page already signed in, or
  reloading it, does not: the button turns amber until the first tap. The
  page does not ask the browser for sound before that, so nothing is logged.
- **In the background.** With the sound on and allowed, the screen keeps
  checking while its tab is in the background, which other screens do not
  (see `auto-refresh.md`). Browsers slow a background tab down, so the sound
  can come up to a minute late there. With the sound off the tab goes back
  to asking nothing while hidden.
- **Phones.** A phone with the screen locked, or the browser closed or put
  away for a while, stops the page: no sound. An iPhone on silent plays
  nothing, and iPhones do not vibrate from a web page. This is a sound on an
  open page, not a push notification.
- The volume is the device's media volume.

## How it is made

`src/lib/orderSound.ts` makes the notes in the browser (Web Audio: 880, 1175
and 1568 Hz, triangle wave). There is no sound file, so there is nothing to
download and the content policy in `vercel.json` needs no change.
`arrivals()` compares the ids on screen with those at the last look; the
first look only takes note. `src/components/SoundToggle.tsx` is the button.

Not covered: the manager's other tabs (Orders, Inventory and so on) and the
admin overview are silent, because the Dispatch board is not open there. The
customer's pages have no sound.

## Checked

- Tests: `src/lib/orderSound.test.tsx`, and the sections "a sound for a new
  order/delivery" in the kitchen, dispatch and rider tests. They use a
  stand-in for the browser's sound (`src/lib/orderSound.testkit.ts`) that
  counts notes.
- A headless Chromium run of the built site under the live content policy,
  with the browser's no-sound-before-a-tap rule on, for all three screens:
  silent and nothing asked before a tap; after one tap, three notes at the
  right pitches reached the output for each new order; nothing for checks
  that found nothing new; still heard with the tab hidden; silent when off,
  and off survives a reload. No policy blocks, no page errors.
- Not checked: real speakers, a real phone or tablet, an iPhone.
