# ID check before a creator is paid

Built and switched off. While it is off nothing is different: nobody is asked, nothing is shown and Stripe Identity is never called.

When it is on, a creator who asks for a payout for the first time goes to Stripe, takes a photo of a government ID and a selfie, and comes back. Only then can the request be made. They are asked once. A creator you paid before the switch was on is asked once too, at their next payout, because nobody has checked them yet.

## What it costs

- Stripe charges $1.50 for each finished check. The first 50 are free. Check the price in your Stripe Dashboard before you switch it on.
- A check that fails is finished too. So one person can use up to 3.
- At most 25 people are sent to Stripe in a month (counted in UTC). With 3 tries each, that is at most 75 checks, or $112.50, once the free ones are gone. To start smaller, set the monthly number to 10.
- Going back halfway or saying no to Stripe does not use a try.
- If Stripe refuses to open checks at all, for example because Identity is not approved yet, nobody's place in the month is used up.

## Switch it on

Do these in order. The last step is the switch.

1. **Apply for Stripe Identity.** In the Stripe Dashboard open Identity and fill in the application. Wait until it says you can use it in live mode.
2. **Add the webhook events.** In the Dashboard open Developers, then Webhooks, then the endpoint the app already uses. Do not make a new one. Add these five events:
   - `identity.verification_session.verified`
   - `identity.verification_session.requires_input`
   - `identity.verification_session.processing`
   - `identity.verification_session.canceled`
   - `identity.verification_session.redacted` (Stripe only sends this one if you pick it by name)
3. **Make a key that can read the age (recommended).** In the Dashboard open API keys and choose Create restricted key. Set **Identity Verification Results** and **Recent Detailed Verification Results** to **Read**. Leave everything else on None. In Render, open the API service, then Environment, and add it as `STRIPE_IDENTITY_KEY`. It starts with `rk_live_`. Never put it in the code: this repository is public.
   - With it, we read the age on the ID once, compare it with 18 and forget the date.
   - Without it, we rely on Stripe, which turns away people under the age of majority. Admin then says "Age checked by Stripe only".
4. **Read the Privacy page text.** It shows by itself while the switch is on. Have someone who knows the law look at it, above all if you have creators in Illinois, Texas, the EU or the UK, where rules about face checks are strict.
5. **Set the limits** in Render if you want others: `PAYOUT_ID_CHECK_MONTHLY_MAX` (25 if you leave it out or empty) and `PAYOUT_ID_CHECK_MAX_TRIES` (3 if you leave it out or empty). `0` really means none.
6. **Switch it on:** add `PAYOUT_ID_CHECK_ENABLED` with the value `true` in Render and save. Render restarts the server.
7. **Try it once yourself on a real iPhone, in the app.** This has not been tested on a phone. Tap the payout button. The phone's browser should open Stripe, the camera should work, and when you go back to the app your Earnings page should show the result.

To switch it off, remove `PAYOUT_ID_CHECK_ENABLED` or set it to `false`. Results are kept for when it is on again. If someone deletes their account, Stripe is still asked to erase what it collected.

## Day to day

Everything is in Admin, Payouts.

- Every waiting payout says **ID checked**, **Checked by hand** or **ID not checked**. Payouts that were waiting when you switched it on say ID not checked. You can still pay them, after a warning.
- **Someone can't or won't use the face check.** They write to support@bewithme.live. Look at their ID another way, for example on a video call. Do not save a copy in the app. Then type their username under "Check someone's ID by hand", and make sure the name it shows is the right person. Your name and the date are kept. It can't be undone in Admin.
- **The ID says under 18.** The payout is refused and you get an alert. Nothing else about the account changes: an ID check never closes an account. What happens next is your decision. If you are sure the birthday they gave is wrong, correct it in Admin, Users. A birthday under 18 closes the account.
- **The account is closed.** Closing it stops an ID check that isn't finished. Results and tries are kept. You can't mark a closed account as checked by hand. Correct the birthday first. A payout that was already waiting stays in the list, marked **Account closed**, and you decide whether to pay it.
- **Stripe turned them away because of their age.** Same thing, but we don't know the age. Stripe refuses anyone who is not an adult where they live, and in a few places that is older than 18.
- **You marked someone by hand while Stripe was still looking.** If Stripe then says they are too young, new payouts stop again and you get an alert. A payout that is already waiting shows it in red.
- **Someone ran out of tries, or the month is full.** They are told it may not be their fault and to write to support. Check them by hand, or raise the number in Render.

## What we keep

The result, Stripe's reference numbers for the check and its last report, a short code for what went wrong, how many tries, when, who marked it by hand, and when you were alerted about a refusal. Never the name, birth date, address, document number or pictures. The code is in `server/src/services/payoutIdCheck.ts`.
