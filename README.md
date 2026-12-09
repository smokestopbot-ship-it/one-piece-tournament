# Toxic Gauntlet

Toxic Slabs Wednesday locals. Swiss pairings run the way Bandai does, plus a store credit book that survives the next event. The shop name, event name, and site live in `js/config.js`, so another card shop can change that file without touching the pairings.

## Tournament

1. Name the event and add player names. Regulars in the credit book show up under the name field.
2. Hit **Randomize seating** if you want a shuffled player order.
3. Set placement prizes or per-win credit if this event pays out. Amounts can wait until the final table.
4. Start the event. Round 1 is paired at random. Later Swiss rounds pair players with the same (or closest) record, randomly inside that bracket, with no rematches when possible.
5. Report wins, draws, byes, and drops. Copy pairings if you need to paste them into a chat.
6. The moment only one player still has a clean record (no losses, no draws), Swiss ends and final standings are shown.
7. Tap **Award** to post those dollars into the book. Undo voids that payout.

Standings use **3 points for a win (including a bye), 1 for a draw, 0 for a loss**, then **OMW%**.

## Store credit

The book is separate from the tournament. Starting a new event clears pairings and results. Balances, history, and past events stay.

- **Award** and **Spend** are manual. A spend cannot take a balance below zero. **Void** strikes a line off the history. Voided lines stay in the log.
- The **Credit log** lists every award, spend, and void: who, how much, why, and when.
- Demo names stay out of the book until someone adds that name for real or posts credit to them.
- On the live desk, the log is saved on the shop server. Clearing the browser does not erase it. **Save book file** and **Load book file** are the backup copy.

## Shop app

The desk is live at https://one-piece-tournament-production.up.railway.app

Players open https://one-piece-tournament-production.up.railway.app/ (the same page as /signup.html) from any wifi or cell service. They type their name, phone, and email. The specials box is optional. Only players who tick it go on the specials list. Other players never see phone numbers or email. The staff desk is at /desk. The desk key still locks the roster, the round, and store credit. A no-show can be removed before round 1. The desk taps **Add**. Signup does not touch store credit.

The shop join button on toxicslabstcg.com still points at /signup.html. That link keeps working.

The desk shows a QR code for that same signup link. Hold the phone up and players scan it. A printed card on the counter can use the same code later.

The open round is saved on the shop server too. Another counter phone, with the desk key, shows the same tables. A newer result for a table wins if two phones save at once.

Players mark their own table from that signup link. The winner taps the result, and it counts only after the other player taps Accept. If they disagree, the score stays empty until the counter sets it. The counter can change any table.

Open that desk on a phone, tap Share, then Add to Home Screen. It opens like an app. Paste the desk key once on each phone or laptop that runs the tournament. Players never get that key.

If the internet is down, `python3 server/clipboard.py` still runs the same desk on shop wifi at http://127.0.0.1:8787. That copy is separate from the live book.
