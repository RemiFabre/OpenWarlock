# Notes for Remi (OpenWarlock & the open web MOBA)

*Round 24.15, 2026-08-23 (24.13/24.14 are archived at
`docs/history/2026-08-19-remi-notes-rounds-2413-2414.md`): your three voice
calls: the charge design ruling recorded, anger's invisible size bug found
and fixed with a charged look, and the vampire bot dive is EARNED now.*

## 24.15: The charge design stays; the ruling is on record

Your call on the napkin: cooldown-spent-at-press stays, and the principle is
now written down (AGENTS.md): **no upgrade may ever make you play worse for
a while**. The old Midas-malus pattern is banned as a design tool.

## 24.15: You were right about the size: the +40% NEVER rendered

The charged ball's growth existed only in the sim (the hitbox really grew);
the snapshot never shipped the projectile's radius and the client redrew
every fireball at base size × terra. You could not have seen it. Fixed:

- A charged ball ships its true grown radius and its charge fraction
  (`ac` 0..1) on the wire (a few bytes, only on held casts).
- The client draws that radius, and a charged ball now reads as the special
  thing it is: a pulsing gold corona plus a hard gold ring at the hitbox
  edge, both scaling with the charge. Decoration sits OUTSIDE the true
  radius, so the hitbox is never misrepresented.
- Screenshot-verified in the live client (tap ball vs charged ball are now
  unmistakable; your own hold preview and the five-segment bar unchanged).

Also true and worth knowing: with zero marks, a full charge already pays
+40% size at zero DPS cost (the napkin), so first-round anger is "bigger
balls for free", which is now actually visible.

## 24.15: The vampire dive is earned, never free (your spec)

The 24.5 blanket dive (vampire or Hat owners diving to point-blank half the
time on Hard+) is gone. New rule, your calculation: a bot may roll the dive
ONLY when the feast math on its current target already pays at least
**`DIVE_MIN_HEAL` 10 hp**: marks banked on that target × markHeal × its
LIVE low-hp multiplier (so a wounded vampire dives on a smaller pile, a
full-hp one needs 5 lv1 marks). Hat-only builds never dive at all now; the
Hat still cooks whenever a fight naturally closes. The moment a feast
empties the pile the bot returns to normal standoff. One knob to tune the
oppression: `BOT_TARGETING.DIVE_MIN_HEAL`.

Elo note: the 24.5 dive measured about -100 elo on vampire rows (bots
cannot time a dive), so gating it should read neutral-to-up on Hard tables;
the point of this change is the HUMAN experience, which no table prices.
Standard elo run: see BALANCE.md / the history doc if you want the numbers
re-run; say the word.

## 24.15: Verified

533 vitest green (the dive-gate contract rewritten from the 24.5 blanket
test: pile worth 10 dives-and-backs-off, one mark short never dives, the
same short pile dives when wounded, Hat-only and markless never; plus the
charge test now locks radius+ac riding the wire). Arena 4p/8p, harness
bots, client-robustness chromium+webkit, solo-static, and the screenshot
pass above.

## Still waiting on you

Held-charge feel at 1.5 s / 5 tiers, +40% size ceiling (NOW that you can
see it), fizzle sound, anger [27,20,15] feel, the ⬇ log download after the
next laggy RTC game, coin melt feel, midas per-cast question, the 21.9
leftovers, Normal/Hard standoff, demo Faker, lava 16 + treads feel, crater
sizes + portal cross, Blood Debt feel, A4/B4 floor. New: does the earned
dive feel right, or should DIVE_MIN_HEAL move (higher = rarer dives)?
