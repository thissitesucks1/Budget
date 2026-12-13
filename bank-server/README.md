# Bank connection setup

The website talks to Plaid through a small free Cloudflare Worker, so the Plaid keys never sit in the website. Nothing here costs money on the free plans. Test with Plaid's fake bank first so you don't use up any of the 10 free real connections.

## 1. Plaid
1. Make an account at dashboard.plaid.com and pick the free Trial plan.
2. Open Developers > Keys. Keep this page open: you need the client_id and the Sandbox secret.

## 2. Cloudflare Worker
1. Make a free account at dash.cloudflare.com.
2. Go to Workers & Pages, create a Worker named `budget-bank`, and deploy the starter.
3. Press Edit code, delete what's there, paste everything from `worker.js` in this folder, and press Deploy.
4. Go to Storage & Databases > KV and create a namespace named `budget-bank-tokens`.
5. Back on the Worker, open Settings > Bindings, add a KV namespace binding named `TOKENS` and pick `budget-bank-tokens`.
6. Open Settings > Variables and Secrets and add:
   - `PLAID_CLIENT_ID` (Secret): your client_id
   - `PLAID_SECRET` (Secret): your Sandbox secret for now
   - `PLAID_ENV` (Text): `sandbox`
   - `FIREBASE_PROJECT` (Text): `budgetapp-68a57`
   - `ALLOWED_ORIGIN` (Text): `https://thissitesucks1.github.io`
   - `ALLOWED_UIDS` (Text): your user ID from the app (step 3.2)
7. Copy the Worker's address. It ends in `workers.dev`.

## 3. The app
1. Settings > Developer > Copy the rules, paste them in Firebase under Firestore Database > Rules, and press Publish.
2. In Developer, under Bank connection, copy your user ID (for `ALLOWED_UIDS`), paste the Worker address, and press Save.
3. Settings > Connect your bank. In Plaid's window pick any bank and sign in with `user_good` and password `pass_good`. Fake purchases show up in Spending.
4. When it all works, tap Disconnect on the test bank. Its fake purchases are taken out.

## 4. Go live
1. In Cloudflare, change `PLAID_SECRET` to your Production secret and `PLAID_ENV` to `production`.
2. In the app, Connect your bank and sign in to RBC in Plaid's window.
