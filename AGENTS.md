# Zodiac AI Agent Instructions

A Vite + TypeScript frontend for Google Gemini and OpenRouter APIs with local-first IndexedDB storage (Dexie) and optional encrypted Cloud Storage in Supabase.

Github repo: zozo-ai-inc/zodiac. Backend (migrations, edge functions): `../zozo-edge`, which has its own `AGENTS.md`.

Read before working on these areas:

- Releases, version bumps, changelogs, promotion to `production`: [docs/RELEASING.md](docs/RELEASING.md)
- Image models or LoRAs: [docs/LORA_SUPPORT.md](docs/LORA_SUPPORT.md)
- Styles: [src/styles/README.md](src/styles/README.md)

## Development

```bash
npm install
npm run dev            # Local dev server with SSL
npm run build          # Type-check + production build
npm test               # Type-check + Vitest
npm run test:e2e       # Playwright
npm run sync-db-types  # Regenerate src/types/database.types.ts after schema changes
npm run sync-backend-contract  # Regenerate src/backend-contract/ from a zozo-edge checkout
```

- `src/main.ts` runs the domain migration, then [src/app.ts](src/app.ts) initializes services in dependency order and eager-loads `components/static/*`.
- `components/static/*.component.ts` are DOM-bound singletons that query elements at module load and throw if missing. `components/dynamic/*.ts` are template factories returning HTMLElements.
- Use `npm run create-worktree -- <branch> [worktree-path] [options]` (`create-worktree:win` on Windows) to create a sibling worktree; `--help` lists the flags.
- Branch prefixes: `feature/*`, `release/*`, `bugfix/*`, `chore/*`, `hotfix/*`, `codex/*`. Issue branches use `prefix/issue-number-semantic-name`. Prefer `bugfix/*` for defects and `chore/*` for changes with no user-facing effect.
- After every code or file change, end the final response with a short `Should we commit this?` section that considers the full current worktree and answers yes or no with a brief reason.

## Release And Merge Rules

These apply even outside release work. The full process is in [docs/RELEASING.md](docs/RELEASING.md).

- Never merge or close a pull request targeting `production`, or one from a `release/*` branch into `main`, and never enable auto-merge on them. Prepare it, monitor its checks, then stop and give the user its URL, exact changes, and check status.
- Never create or publish a tagged GitHub Release, create its tag manually, or publish a draft until the user has explicitly approved the exact final title, tag, target, notes, and every change. Approval of code, an earlier draft, or the plan does not count.
- Feature and fix pull requests merge into `main`. Do not commit feature work directly to `production`.
- Do not turn on "Require branches to be up to date before merging" for `production` or add history-sync pull requests. Promotion merges existing only on `production` are expected.
- Every pull request targeting `main` needs exactly one classification label, enforced by the merge gate. Use `feature`, `enhancement`, or `bug` for user-facing changes, and write those titles as release-note candidates. Use `code improvement`, `documentation`, or `skip-changelog` otherwise.
- `PRO_REQUEST_FUNCTION_NAME` in [src/services/Supabase.service.ts](src/services/Supabase.service.ts) selects the premium edge function slot. Change the committed value only as part of a release workflow, and never promote a release pointing at `handle-pro-request-test`.

## Conventions

- **Replies from models:** everything the app asks a model goes through `generate()` in `src/services/Generate.service.ts`, described in our own format (`src/types/Generate.ts`). Only the adapters in `src/services/generate/` know a provider's format. A test of a feature fakes `generate()`; a test of an adapter fakes the network.
- **Abstractions:** do not add getters or helpers around simple exported arrays, constants, or property access. Write `IMAGE_MODELS.find((model) => model.id === selectedModel)?.maxInputImages` at the call site. Add service getters only for real complexity such as async state, caching, persistence, authorization, or shared normalization.
- **Model catalog:** which models the app offers is decided in zozo-edge and fetched from its `get-model-catalog` function, so models are added, changed and retired there, not here. `ModelCatalog.service.ts` starts the app on the cached catalog or the bundled one in `src/backend-contract/`, then applies the fetched one and dispatches `model-catalog-updated`. `CHAT_MODELS` and the `DEFAULT_*` models are live exports: read them where they are used, never into a module-level constant, and rebuild anything rendered from them on that event. A saved pick the catalog does not list is replaced only once `isCatalogFresh()`, which `Settings.service.ts` takes care of. Refresh the bundled copy with `npm run sync-backend-contract` as part of a release.
- **Cross-component communication:** use `CustomEvent` on `window` or `document`, which also avoids circular imports. To open settings, dispatch `open-settings` (optionally with a `page`) instead of clicking its DOM controls.
- **Settings state:** `Settings.service.ts` holds the settings, premium mode and selected models. Read them with `getSettings()`, follow them with `onSettingsChange(keys, render)`, and change them with `updateSettings(changes, push?)`, where `push` sets when they are uploaded. Components render their controls from it, and nothing reads a setting back from a control. They stay in `localStorage` and are synced on top of that, in `CloudSettings.service.ts`. Code that writes a settings key to `localStorage` itself calls `loadSettings()` afterwards.
- **App state:** each area has one store made with `createStateStore()`, and the page only shows it. `Chats.service.ts` holds the list of chats, the open one and the one being loaded; `Replies.service.ts` which chats are sending or generating; `Composer.service.ts` web search, image mode and attachments; `Personality.service.ts` the selected persona. Services read and change state there and never ask the page. Components follow it with the store's `on…Change(keys, render)`. Whether a menu, sheet or panel is open can stay in the page.
- **Messages:** a message is a `ChatMessage` (`src/types/ChatMessage.ts`), stored in a row of its own under an id that never changes. Refer to messages by id, never by index. Save through `appendMessages()` and `changeChat()` in `Chats.service.ts`, which write only the messages named, and return a changed copy instead of modifying a message: the cloud recognizes the version it read by the object. Every older shape is read through `src/utils/legacyMessage.ts` and nowhere else.
- **Where the library is:** a user's chats, messages and personas are either on this device or, encrypted, in the cloud, never in both. Read and write them through `getStorage()` in `Storage.service.ts`, which is the only place that decides which it is. `LibraryStorage` (`src/types/LibraryStorage.ts`) describes what both versions do: `DeviceStorage.service.ts` and `CloudStorage.service.ts`. Don't check whether the cloud is on to decide how to store something; add to the interface instead. Nothing of a library in the cloud may be written to this device unencrypted.
- **A library that moves elsewhere:** another tab or device can move or delete the library at any time. Every change in the cloud goes through a database function with `p_library`, the setup this tab has open (`getOpenLibrary()`), and is refused with a `LibraryMovedError` when that is not in use any more. Don't check it beforehand and don't write to the tables directly: only the database can check and save in one step. `Storage.service.ts` then waits for a move that is still running and makes the change where the library is now.
- **Moving the library:** only `LibraryMove.service.ts` works with both places at once. A move copies first, and deletes or switches only once the copy is complete. It handles several chats at a time and goes by one list of the cloud's chats, so it reads that list again before it deletes: another device can have changed or deleted a chat since. Before it deletes anything on this device it asks the server whether the library is still in the cloud and encrypted with the same key, because another tab or device can have changed that. An empty answer is not an empty library: row level security leaves rows out instead of failing, so an account whose subscription ended reads nothing once the cloud is off.
- **Changes that fail to upload:** a chat or persona change made by the user is saved with `keepIfFailed`, which keeps it encrypted in `PendingSaves.service.ts` until it can be uploaded. Everything that reads the cloud's chats or personas has to go through `CloudChats.service.ts` or `CloudPersonas.service.ts`, which put those changes on top. Deletes and imports are not retried.
- **Dexie migrations:** schema versions in `Db.service.ts` are additive. Use `.upgrade()` for data migrations. An open tab of an older version keeps using the database after an upgrade, so never drop an index it declares, and convert chats in `LocalChats.service.ts` rather than in `.upgrade()`.
- **Subscription entitlements:** Stripe decides what a plan includes, and the backend's `plans` table mirrors it. Never type an amount into the app: `Plans.service.ts` fetches them and dispatches `plans-updated`, and `getPlan(id)` can be undefined before the first fetch. A changed amount applies from a subscriber's next paid invoice, unless the user explicitly requests otherwise; plan credits are released monthly, also on a yearly plan. Read the tier from the subscription's `plan_id` and "unlimited" from the balance (`unlimited`), not from the tier. The app only reads balances and never triggers a grant. A plan that is not `forSale` is hidden, except from its subscribers.
- **Styling:** no Tailwind utility classes. Tailwind is imported for its reset only, and HTML uses semantic class names. Themes are CSS custom properties in `src/styles/themes/`.

### Overlays, Surfaces, And Dropdowns

- Use `Overlay.service.ts` for full-screen flows that intentionally blur the app and use the back button, such as auth, onboarding, changelog, and persona forms.
- Use `surfaceService.show()` / `close()` from `Surface.service.ts` for transient floating surfaces that should not inherit overlay blur or the back button. Adaptive sheets belong here, on `#surface-plane`, with the `adaptive-sheet` class.
- `#surface-plane` is always mounted. Do not hide it with `display: none`; it is click-through by default and hosted surfaces opt back into pointer handling.
- Keep feature state resets in the feature component, using the `surface-closed` event dispatched after the close animation.
- Prefer `openDropdownPortal(menu, anchor)` from `src/utils/dropdownPortal.ts` for `.dropdown-menu` elements inside the sidebar or other blurred surfaces. Nested `backdrop-filter`s blur the parent's flattened backdrop and look foggy. Keep open state in the owning component and reset it in the `onClose` callback.

## Bug Fixes And Tests

- Surface every bug through a failing test before fixing it, and confirm it fails because of the bug. A fix without a test that would have caught the bug is not complete.
- Before creating or materially expanding a test, get the user's approval on the behavior it protects, its layer, and why it is valuable.
- Reproduce bugs with tests, not by manipulating a live browser. The exception is a concrete reason to judge something visually, such as spacing or alignment. State that reason.

Test layers:

- **Type 1:** pure logic and unit tests. Mock freely, and make no UI behavior claims.
- **Type 2:** service and state integration tests in Vitest, for app-owned invariants such as message index correctness, regenerate pruning, persistence, and sync payload construction.
- **Type 3:** feature and user-story tests in Playwright, with the real component, DOM wiring, and user entrypoint. This is the default for feature tests, live behavior, and reported UI bugs, and is required when focus, selection, drag/drop, scrolling, async DOM timing, or reload behavior matters.
- JSDOM is for narrow render-contract checks only, such as `messageElement(message)` rendering an edit button. Do not present those as proof a live flow works, and switch to Playwright if the test needs a rebuilt app shell.

Writing tests:

- Do not mock the layer whose behavior is under test. Mock only for a concrete reason, and say what a test does not cover.
- Playwright specs import `test` from `tests/e2e/helpers/test.ts`, never from `@playwright/test`. It answers what a signed-out visitor reads and fails a test that sends the live backend anything else, so answer those requests with `page.route()`. A route handler passes on what it doesn't answer with `route.fallback()`, never `route.continue()`.
- Reproduce the actual user timeline rather than seeding an end state that resembles it.
- For stateful UI bugs, assert both backing state and visible DOM state so the test catches them diverging.
- Make the first failing assertion describe the user-visible symptom, and name tests after their primary failure reason.
- Assert persisted state, in-memory state, and coarse DOM outcomes. Put selector or subtree expectations in a dedicated rendering test rather than coupling CRUD tests to them.

Backwards compatibility:

- Anything persisted or exported and read back by a later version (takeout files, legacy chat and persona imports, Dexie schemas, synced settings) must keep working with data written by every released version.
- Keep frozen samples of that data, written by the real code of the version that produced them, under `tests/fixtures/<feature>/`, named after that version (for example `tests/fixtures/takeout/v1.8.12-local-with-thinking-budget.json`). Never regenerate or edit one; add a new file instead. List each fixture folder in `.prettierignore` so formatting never rewrites them.
- When a change removes, renames or reshapes a persisted field, setting key or category, first add a sample from the current release, then make the change and keep that sample passing.
- Removed fields and settings are ignored on read, renamed ones are migrated, and a validation check rejects only inconsistent or unsafe data, never data the current version no longer uses.

Cloud Storage:

- Feature behavior may depend on Supabase-backed state. When adding a test, assess whether the cloud path differs enough to cover, and ask the user if that is unclear.
- Keep two questions separate. Cloud-aware feature tests ask whether the app uses the library correctly, and should usually fake the library with `createFakeStorage()` (`tests/helpers/fakeStorage.ts`). Implementation tests ask whether the cloud services do the correct remote work, against `tests/helpers/fakeCloudBackend.ts`. What both versions of `LibraryStorage` have to do is tested once for each in `tests/integration/storage/library-storage.test.ts`.
- A cloud-storage variant does not automatically mean a live backend test. Use live Supabase only when testing the cloud implementation itself: remote persistence, encryption, RLS, migrations, queries, or real cross-device flow.
- When you add or revise a test, state in your final response whether a cloud-storage variant is worth adding and why.
