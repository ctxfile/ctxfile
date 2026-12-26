# ctxfile for Mac

A native SwiftUI workspace for keeping a conversation across AI agents. Choose a lead, invite specific reviewers and follow project threads shared with MCP clients. The source is licensed under [Apache 2.0](LICENSE). It is free, like the rest of ctxfile.

## Install

The current 0.3.0 preview is a local build. Public distribution is pending. For a published release, use the disk image linked from the official ctxfile site, compare its SHA-256 with the release checksum and drag **ctxfile** into **Applications**. Use macOS 14 or newer on Apple silicon. Keep the app in that location if another client uses the MCP configuration it generates.

The app bundles Node and the ctxfile server. Install provider clients separately. Open **Connections**, choose your provider and follow the sign-in flow in Terminal. ctxfile automatically checks the account when Terminal finishes. Use **Refresh** to check again. Check coverage and usage limits with the provider. API keys are optional.

## Try a handoff

1. Choose **Lead**, select ChatGPT and allow Gemini as an assistant.
2. Ask ChatGPT to delegate a calculation to Gemini and include a two-word checkpoint in the final answer.
3. Review the recipients, start the turn and expand **Team replies**.
4. Change the lead to Gemini in the same thread. Choose ChatGPT as an assistant and ask for a revised calculation using the original checkpoint. Review the context before sending.

For a project question, use **Project** to choose the repository root. The folder name stays beside your draft. **Review & send** refreshes local Git history and changed paths, including cached branch history when available. The folder menu lets you add a file brief or remove the project. Git details include names and commit subjects, so review them before sending.

Use **Check GitHub** in the review for recent merged pull requests on the default branch. It uses your signed-in GitHub CLI for a GitHub.com origin. Each check reads up to 100 recently updated closed pull requests and shows up to eight merges. Asking the voice about pull requests makes the same check. You can send with local history alone. A ChatGPT sign-in doesn’t connect GitHub to the app.

Use **Tag** to ask specific assistants to collaborate on one turn. Follow an MCP thread in **Shared context** to refresh it before sending. Saving replies to that thread is optional and creates a separate copy outside encrypted Mac history. Web chat tabs have independent sessions.

Use **Open** in Connections or the menu beside a provider to launch its installed Mac app, visit its website, or start a private web session in ctxfile. These shortcuts never send your thread. On recognized conversation pages you can also open the current web chat in a browser signed in to the same account. Workspace runs use separate clients, so check results and **Team replies** in ctxfile. Turn on encrypted local history before quitting if you want to keep the conversation.

## Continue in ChatGPT or Claude on this Mac

With a draft or existing thread, choose **Continue in** in the workspace toolbar. Review the handoff, then choose **Send and open**. This makes one subscription request and creates a saved local ChatGPT (Codex) or Claude Code desktop session in a dedicated folder. The initial handoff is a text snapshot, not a replay of independent chat bubbles. Direct and Lead remain private to the workspace by default.

Continue in that exact desktop chat. While the ctxfile thread is open, new completed questions and answers are checked on return to the app and every 15 seconds. Open **Linked chats** to reopen a session, sync now or stop syncing. Enable encrypted local history to resume the link after quitting. Disconnecting removes the link and preserves both copies. To transfer newer workspace changes, stop syncing and send a fresh reviewed handoff.

Only text from the linked local session returns. Browser histories, other chats, tools, private reasoning, attachments and file changes stay separate. Imported text is redacted and participates in the next context review. Syncing does not run another model request. A linked session has its own lifetime and may remain on disk even with session-only workspace history.

## Talk to your agents

Press **⌘J** for voice mode. Choose a voice service in its settings and paste your own key, which stays in your Keychain. The service bills you for the conversation. **Practice** needs no key and answers typed requests on this Mac.

Agents run through the clients you signed in to. Two switches are off until you turn them on: letting agents change files, and letting them use this Mac. On macOS 26 ctxfile can also listen for the name you give it. The Mac recognizes the name by itself, and nothing is sent before it hears it.

## The phone app

`mobile/` is an app for iOS and Android 12 or later that talks to your agents through your Mac. It has no account and no server in between: turn on **Use from your phone** in the voice settings and scan the code. Both need to be on the same Wi-Fi or Tailscale network. Anyone with the code can use your agents, so replace it if someone else saw it.

The app isn't in the app stores. Build it with Xcode or Android Studio installed:

```sh
cd mobile
npm ci
npm run ios      # or: npm run android
```

If CocoaPods stops with a Unicode error, run `LANG=en_US.UTF-8 npm run ios`. The iOS Simulator can't open the microphone, so test voice on a real phone.

## Build from source

Use Xcode 26 or newer, which has the macOS 26 SDK, and an Apple silicon Node.js 24 distribution. An older SDK can’t build the app, which itself runs on macOS 14 and newer. Run these commands in `clients/mac`. The first one builds the ctxfile core of this repository, which goes into the app.

```sh
(cd ../.. && npm ci && npm run build)
npm ci
npm run lint
npm run typecheck
npm test
npm run build
open dist/ctxfile.app
```

The build creates an ad hoc signed app and `dist/ctxfile.dmg` for local testing. It does not upload a build, sign with Developer ID or request Apple notarization. Do not distribute that image as a public release.

`scripts/sign-mac.sh` signs a release with your own Developer ID. Set `CTXFILE_SIGN_IDENTITY` (the certificate fingerprint), `CTXFILE_TEAM_ID` and `CTXFILE_PUBLISHER` (the exact name on the certificate, which everyone who opens the app can see). Notarize the image before publishing it. Tag Mac releases `mac-v1.2.3` and create them with `--latest=false`, because the Claude Desktop extension is downloaded from the latest release.

The app, its tests and `npm run station` use the core in `packages/core`, so build it again after changing it. `CTXFILE_CORE_DIR` names another built core. With `CTXFILE_PUBLISHED_CORE=1` they use the package from npm that the lockfile pins, which can be older and miss fixes that keep private threads private.

The packaged smoke test verifies the complete list of MCP tools, that the app brings its own keychain module, the local dashboard, handoffs and redaction with isolated test accounts. It turns down an app with an older core.

See the [provider contracts](bridge/providers/PROVIDERS.md) for the CLI commands, model overrides, supported authentication methods, API formats and compatibility tests.
