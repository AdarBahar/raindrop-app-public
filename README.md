# Raindrop App

I built this web app to organize my Raindrop.io bookmarks with AI-assisted folders and tags.

It provides a single place to search, manage, and organize bookmarks, with support for multiple users and separate Raindrop accounts.

I use this product and I maintain it. I designed it, wrote the frontend and the backend, connected it to Raindrop and to a language model, and deployed it on my own server.

![The bookmark list, with the folders, the filters and the tags of each bookmark](docs/screenshots/bookmark-list.jpg)

The screenshot is from the app in use. The bookmarks and the account in it are sample text.

## Key features

- **Search, filter and sort.** Search the title, the excerpt, the note, the link, the tags and the folder name. Filter by folder, tag, time and status. Sort by date, title, folder or number of visits. With an embeddings token (`embed_token`), a text search also finds bookmarks that are near the search text in meaning. Each result shows if it is an exact match or a related bookmark, with the level of the relation.
- **AI suggestions for folders and tags.** Ask a language model for a folder and tags, for one bookmark or for a selection. Each suggestion comes with a reason. You review it before anything is saved.
- **Notes.** Add free text to a bookmark in the editor. The note is the note of the bookmark in Raindrop, so the Raindrop apps show the same text. The card shows it as plain text with its line breaks.
- **Bulk actions.** Move, tag, remove tags or archive many bookmarks in one action, with progress and cancel.
- **Duplicates.** Find links that point to the same page. Keep the most recent one and archive the others, or keep all of them.
- **Bookmarks that need work.** Find the bookmarks that have no folder, no tags, or neither.
- **Personal context ("My context").** Keep a list of your projects and interests. See "AI and personal context" below for its status.
- **One Raindrop account for each user.** Each user connects an account with OAuth and sees only their own data.
- **Control of your data.** Disconnect Raindrop at any time. "Delete my data" removes all that the app keeps about you. The bookmarks stay in Raindrop.

The full behavior of each element of the page is in [docs/ui-elements.md](docs/ui-elements.md).

### AI and personal context

There are three parts, and they do not have the same status.

1. **Folder and tag suggestions.** Available. The model gets the folder names, the known tags, and the title, the URL, the note, the current folder and tags, and the start of the excerpt of each bookmark.
2. **"My context".** Available. You add, edit and remove the entries yourself: projects, interests, and a short text about you. The app never writes an entry for you.
3. **The context in the suggestions.** In the code, off by default. With `PROFILE_IN_PROMPT=on`, your active entries go to the model with each suggestion request, and the model can propose the tag of an entry. Such a tag is not selected at first: you select it, or it is not added. The measurement of these tags passed on 2026-12-10 after a review of the disputed labels, but it failed the blind check on a new set of 100 bookmarks on the same day (precision 63%, recall 46%). For this reason the setting is off. The privacy texts name OpenRouter (decision P3). The status is in [docs/profile-plan.md](docs/profile-plan.md). A user with no entries gets the same suggestions as before.

An import of projects from GitHub is planned. It is not built.

### Models

The app uses two kinds of model. By default, both go through [OpenRouter](https://openrouter.ai) with one key, `embed_token`.

| Action | Default model | Setting | Why this model |
|--------|---------------|---------|----------------|
| Suggestion for one bookmark (the editor) | `qwen/qwen4-35b-a3b` | `llm_model` | The cheapest model that gives usable JSON for this task. It is the next version of the model that the prompt was tuned for. |
| Batch suggestion (up to 10 bookmarks in one request) | `qwen/qwen4-35b-a3b` | `llm_model_batch` | The same task with more bookmarks. A stronger model costs 5 to 30 times more and gave no reason to pay for it. |
| Search by meaning (embeddings) | `baai/bge-m3` | `embed_model` | Multilingual (Hebrew and English). The search limits were measured for this model. A different model makes all stored vectors unusable. |

- **Cost.** On 2026-12-09, `qwen/qwen4-35b-a3b` cost USD 0.024 for each million input tokens and USD 0.144 for each million output tokens. One bookmark uses about 1,300 to 2,900 input tokens and 130 to 170 output tokens, which is less than USD 0.0001.
- **Reasoning.** The request turns off the reasoning step of the model. Reasoning costs output tokens, and the reply must be short JSON.
- **Pacing.** The app keeps 1 second between two model requests for all users together. A 429 answer adds a pause of 15 seconds.
- **Reply shapes.** The prompt asks for a JSON array. For one bookmark, the model sometimes sends one object, an object in a Markdown code block, or the entry under its bookmark ID as a key. The app reads these shapes. A batch reply that is not an array is refused and retried.
- **Measurement.** `app/backend/scripts/suggest-eval.mjs` compares the answers with a private labelled set. On 2026-12-10, with 96 bookmarks, the suggestions put 92 bookmarks in the labelled folder, and no request failed without "My context". With "My context", the context tags reached precision 94% and recall 82% (targets 90% and 50%), after a review of the labels where the model and the label disagreed. That review saw the answers of the model, so it is not a blind measurement.
- **Another endpoint.** Set `API_Endpoint` and `token` to use any OpenAI-compatible chat endpoint. That endpoint never gets `embed_token`.

Until 2026-12-09, the suggestions used Hetzner inference (`Qwen/Qwen3.6-35B-A3B-FP8`, 10 requests a minute). That service stopped accepting the key, and the app moved to OpenRouter.

## How it works

1. **Connect.** Approve the app in Raindrop (OAuth). The app stores the tokens encrypted.
2. **Browse and organize.** The app loads your bookmarks from Raindrop. Search and filter them, edit one bookmark, or select many.
3. **Ask for suggestions.** The app sends the selected bookmarks to the model and shows a suggestion for each one.
4. **Review.** Apply, edit or clear each suggestion. "Apply all" saves only the suggestions that need no decision. A bookmark that is already in a folder stays there unless you select the suggested folder. A new folder is created only when you select it.
5. **Save.** Each change that you apply goes to Raindrop. Nothing is saved before you apply or save it.

The app looks for new bookmarks when the page loads, and on request. During a session, a quick check shows how many bookmarks are new, and the list changes only when you ask.

## Getting started

### Requirements

- Node.js 22.13 or later. Tests pass on Node 22.23 and Node 26.
- PostgreSQL 17. Create the database `raindrop` with two roles: `raindrop_admin` (owns the database) and `raindrop_app` (the runtime role).
- A Raindrop app. Create it in the App Management Console. Note the Client ID and the Client Secret. Add the redirect URL (the default is `http://127.0.0.1:8100/oauth/callback`).
- An OpenRouter key (`embed_token`), for the suggestions and the search by meaning. This is optional. Without it, the other functions work. See "Models".
- A sign-in header. The app has no sign-in page of its own (see below).

### Setup

1. Change to the backend folder: `cd app/backend`
2. Copy the example file: `cp .env.example .env`
3. Open `.env`. Enter the values. Git ignores the file.
4. Create the tables with the admin role: `npm run migrate`
5. Run the tests: `npm test`. Set `TEST_DATABASE_URL` and `TEST_DATABASE_ADMIN_URL` first, or the database tests are skipped.
6. Start the server: `npm start`
7. Open `http://127.0.0.1:8100` in a browser.

The app does not create tables when it starts. The runtime role has no rights to create them. Run `npm run migrate` again after each new migration file in `app/backend/migrations/`.

**Sign-in.** In production, a gateway signs the person in and sends the email in the `X-Admintools-Email` header. The app reads no other sign-in data. For a local run, add this header with your email to each request, for example with a local reverse proxy or a browser extension that sets request headers. Without the header, the page shows "Sign in required".

### Environment variables

| Variable | Purpose |
|----------|---------|
| `RAINDROP_CLIENT_ID` | Client ID of the Raindrop app. |
| `RAINDROP_CLIENT_SECRET` | Client Secret of the Raindrop app. |
| `RAINDROP_REDIRECT_URI` | Optional. The redirect URL. It must match the URL in the Raindrop app. |
| `API_Endpoint` | Optional. The base URL of the OpenAI-compatible chat endpoint for the folder and tag suggestions, with its version path. The default is `https://openrouter.ai/api/v1`. The app adds `/chat/completions`. |
| `token` | Optional. The token for the chat endpoint. Without it, the app uses `embed_token` when the chat endpoint is the embeddings endpoint. A different endpoint never gets `embed_token`. |
| `llm_model` | Optional. The model for the suggestion of one bookmark. The default is `qwen/qwen4-35b-a3b`. |
| `llm_model_batch` | Optional. The model for a batch suggestion (up to 10 bookmarks in one request). The default is `llm_model`, then `qwen/qwen4-35b-a3b`. |
| `embed_token` | Optional. The token for the embeddings endpoint. Without it, the embeddings are off. With it, the app sends the text of all bookmarks of each connected user to the endpoint and stores one vector for each bookmark. Each text search then also sends the search text. See "Data and security". |
| `embed_endpoint` | Optional. The base URL of the OpenAI-compatible embeddings endpoint. The default is `https://openrouter.ai/api/v1`. The app adds `/embeddings`. |
| `embed_model` | Optional. The embeddings model. The default is `baai/bge-m3`. |
| `PORT` | Optional. The port. The default is 8100. |
| `DATABASE_URL` | PostgreSQL connection string of the runtime role `raindrop_app`. |
| `DATABASE_ADMIN_URL` | PostgreSQL connection string of the admin role `raindrop_admin`. Used by `npm run migrate` only. |
| `DATA_KEY_FILE` | Optional. The file with the encryption key. The default is `app/backend/data/.key`. |
| `RAINDROP_ENV_FILE` | Optional. Another env file to read. |
| `BOOKMARK_STORE` | Optional. `on` or `off`. The default is `off`. With `on`, the app reads a copy of the bookmarks from PostgreSQL, and a full sync fills it. See `docs/bookmark-store-plan.md`. Do not turn it on in production before decision D6 is resolved. |

## Technology and architecture

- **Backend:** Node.js, with no framework. Its one npm package is `pg`.
- **Frontend:** plain HTML, CSS and JavaScript. The backend serves the files. The page makes no request to another site.
- **Database:** PostgreSQL, with one role for migrations and one role for the app.
- **Raindrop.io:** the REST API, with OAuth for each user.
- **Models:** OpenRouter by default, for the suggestions (chat) and the search by meaning (embeddings). You can select another OpenAI-compatible endpoint and other models. See "Models".

The app runs as one process behind a reverse proxy. The modules and the rules of the data are in [docs/architecture.md](docs/architecture.md).

## Data and security

- Each user connects their own Raindrop account. Each query for user data is limited to the signed-in user.
- Raindrop is the source of truth. Each change goes to Raindrop first.
- The Raindrop tokens are stored encrypted (AES-256-GCM). The key is in a file with mode 600, apart from the database. Keep a backup of this file, separate from the database.
- The database holds the settings, the visits, the "New" labels, "My context", and a log of saved changes. The log keeps bookmark titles for 90 days. For a save that changes a note, it also keeps the note before and after the change.
- A copy of the bookmarks in PostgreSQL is built, behind the flag `BOOKMARK_STORE`. The flag is off by default. Without it, the bookmarks are in memory for 5 minutes. See [docs/bookmark-store-plan.md](docs/bookmark-store-plan.md) before you turn it on.
- A suggestion request sends bookmark data, and the active "My context" entries, to the chat endpoint (by default OpenRouter, which sends it on to the provider of the model).
- With `embed_token`, an index job sends the title, excerpt, note, tags, folder name and domain of each bookmark of each connected user to the embeddings endpoint. No user action starts it: it runs after the list loads. The database keeps one vector for each bookmark. Tell the users before you set the token.
- With `embed_token`, each text search sends the search text of the user to the embeddings endpoint. If the endpoint fails, the search uses the words only.
- "Disconnect Raindrop" removes the tokens, the stored copy and the vectors, and keeps "My context". "Delete my data" removes all the rows of the user.
- The app trusts the sign-in header. It listens on `127.0.0.1` only, and the gateway must remove any `X-Admintools-*` header that a client sends.

These are the main rules, not the full list. The full list is in [docs/architecture.md](docs/architecture.md).

## Documentation

- [docs/ui-elements.md](docs/ui-elements.md): each UI element, its text, its rules and the accessibility requirements. The backend and the frontend follow this file.
- [docs/ui-samples/](docs/ui-samples/): the chosen design sample, `a-ledger.html`, with its sample data in `data.js`. Open it as a file in a browser. `BRIEF.md` describes the five samples that were built; the other four were removed after the choice. `FLOWS.md` lists every flow and how to reach it in the sample.
- [docs/architecture.md](docs/architecture.md): the modules, the design notes and the rules of the data.
- [docs/profile-plan.md](docs/profile-plan.md): the plan and the status of "My context" and its use in the suggestions.
- [docs/bookmark-store-plan.md](docs/bookmark-store-plan.md): the plan, the status and the rules of the stored copy of the bookmarks.

## Development and testing

Run `npm test` in `app/backend`. The tests use a fake Raindrop server. They do not call the real Raindrop API. The database tests need `TEST_DATABASE_URL` (role `raindrop_app`) and `TEST_DATABASE_ADMIN_URL` (a role that can create a schema). Each run creates its own schema and removes it at the end. Without the two variables, these tests skip.

`app/backend/scripts/live-api-check.mjs` is not part of `npm test`. It checks the real Raindrop API with a test account. Its comment lists the variables and the safety rules.

## Additional tool: CSV sync script

`sync.py` is a separate command-line script. It reads a CSV file and moves each bookmark to the folder in its row, with the suggested tags. I wrote it before the web app, to apply the folders and tags of a categorized CSV export.

It makes a dry run by default and changes nothing. It writes to Raindrop only with `--apply`. The instructions are in [docs/sync-script.md](docs/sync-script.md).
