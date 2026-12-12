# Budget website

Files for the budget app with Google sign-in. Upload everything in this folder (including the `ocr` and `icons` folders) to your website host.

1. Firebase console: add a project.
2. Authentication > Sign-in method: turn on Google.
3. Firestore Database: create a database in production mode, then paste `firestore.rules` into its Rules tab and publish.
4. Project settings > Your apps > Web app: copy the config values into `firebase-config.js`.
5. Host the folder (for example GitHub Pages), then add the site's domain under Authentication > Settings > Authorized domains.
