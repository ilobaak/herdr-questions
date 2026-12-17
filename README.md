# Herdr Questions

Answer Codex CLI questions in Herdr for Windows. The panel opens alongside your terminal while Codex works or when its latest reply is a list of questions. Choose options, edit them, or write a different answer under each question. Submit the group together with an optional note.

![Two questions in the native Herdr tray](preview.png)

## Install on Windows

### Requirements

- [Herdr desktop](https://herdr.dev/) with `herdr-app.exe` and `hc.exe` on PATH. Start Herdr once to create its layouts.
- A native Windows Codex CLI with app-server support and a configured account.
- Windows Python 3.11 or newer available as `python.exe`, with `websockets` 13.1 or newer and below 17.

Tested with Herdr 0.1.21, Herdr Core 0.1.23, Python 3.13 and CLI builds 0.177.4 and 0.178.0. The app-server protocol is experimental.

### Set up the panel

1. [Download the standalone repository](https://github.com/ilobaak/herdr-questions/archive/refs/heads/main.zip), extract it and review the files. Open PowerShell in `mods\questions`.
2. Run the commands below. Use the same Python installation that Herdr sees on PATH.

```powershell
python.exe -m pip install -r .\requirements.txt
python.exe -B .\install.py check
python.exe -B .\install.py apply
```

3. Switch to **main-questions** in Herdr. Focus a local terminal and look for the Questions bar at the bottom.

To start from another layout, add `--layout NAME` to both installer commands and select **NAME-questions**. The layout must have exactly one active tab block. Use `--home PATH` for a different Herdr profile or `--name NAME` for a different clone name.

The installer checks the package and local programs before writing. It copies the mod and creates a layout with a resizable panel around the active tab. Copying the mod folder alone leaves out that panel. The original layout, keybindings and Codex configuration stay intact. Separate saved layout clicks do not transfer to the clone.

## Use it

1. Focus a local terminal and click **New Codex** on the Questions bar. This opens a new tab in that folder. The CLI and its app server share a local socket dedicated to this tab. Check the Codex account and model in the new tab before entering a prompt. A shell-specific environment override may not carry into a new Herdr terminal.
2. The panel opens when Codex asks structured questions while it works or finishes with a list of questions. Switch between the compact tray, the scrollable right panel and the expanded list below the terminal. The two sets of arrows in the tray share one position. Click the range to jump.
3. Select or edit a choice. For open questions, click **Write an answer**. **Confirm** or **Ctrl+Enter** marks it selected. Enter in the editor adds a line. **Skip** and **Undo skip** retain the draft.
4. During an active turn, click **Submit answers** or press Enter in the panel's optional note field. Review any remaining blanks or confirm unfinished drafts together. The mod sends a single ordinary follow-up to the active Codex turn. Skipped and blank entries are omitted. Closing an empty reply sends nothing.

If the questions came from a completed reply or Codex finishes while you are answering, you can keep editing. **Review & send** or Enter in the note opens a confirmation. **Send new message** starts another turn in the same conversation. **Review questions** returns to the form. **Copy drafts** copies the draft text, including any skipped answers you may want to recover. If a newer turn replaces the original questions or delivery is uncertain, you can still edit and copy the answers. Sending is disabled.

The panel follows the current theme. It adjusts hard-to-read text and controls against the backgrounds of the bar, questions, selected rows, and inputs. It leaves the terminal palette unchanged.

If you switch tabs while a linked session is working, Herdr keeps checking for questions. Click the **questions ready** notification to return to that terminal. The notification shows the count and terminal ID. Your current tab stays selected until you click. Checks pause when Herdr is hidden or minimized. Switching tabs does not extend the time Codex keeps the turn open.

**Link Codex** is for an existing CLI connected to the local shared app server. Pick the correct thread using its title and ID. Same-folder matches require a deliberate choice. If a tab is running standalone with `--no-daemon`, use **New Codex** instead. After changing conversations, use **Switch** when available or collapse the panel and use **Unlink**, then **Link Codex**.

If the CLI keeps multiple conversations loaded after `/new` or `/resume`, or you use a shared server, check the title and short ID on the destination screen. **Send to** sends only to the original conversation named on that screen. **Back to answers** keeps the draft. To use a different conversation, copy any answers you need before dismissing or unlinking. The panel never moves them to a new conversation automatically.

## Behavior and limits

- The panel sits beside or below the active terminal area. Its own note field is the submission prompt. Herdr mods cannot insert controls into terminal scrollback or intercept the CLI's native composer. Text already typed in the terminal stays there.
- The latest completed reply can open the panel if it contains a numbered or bulleted list of at least two questions. Put each question on its own line with a question mark. An introductory line ending in a colon is optional. Choices labeled A. and B. on separate lines become buttons. **Dismiss** hides that list for the current link.
- The helper skips prose, quoted lists, code blocks and partial replies. It can keep an open group of structured questions after a turn ends. Approvals, blocking dialogs and remote sessions stay in the CLI.
- Before sending, the helper verifies the terminal process, thread, latest turn and question set. A newer message or a changed question set invalidates the previous group. Live replies require the matching active turn ID. A new message requires a separate confirmation and a final check that the same completed turn is still the latest. The server has no atomic check for that last condition. Avoid typing another message during submission. If delivery is uncertain, check the conversation before retrying.
- Drafts live in the running mod. Switching tabs retains them while the terminal and mod remain open. Unlinking, closing the terminal or reloading the layout can discard them. Each answer or note allows 16 KiB of UTF-8 text, with 64 KiB for the combined reply.
- The helper runs local programs and reads terminal metadata and Codex thread data. The picker reads loaded session metadata. It only displays compatible sessions in the selected folder. It reads question items and the latest turn summary through the [Codex app server](https://developers.openai.com/codex/app-server/). Replies pass through a temporary JSON file under the Herdr profile's data folder. The helper removes it on read. A crash could leave a file there. No extra network listener or telemetry service is installed. Codex uses its configured provider normally.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| The runtime check fails | Run `Get-Command python.exe, hc.exe, herdr-app.exe` in PowerShell. Install the missing program or fix PATH, restart Herdr after PATH changes, and repeat the check. The check does not sign in to Codex. |
| Python cannot import websockets | Run `python.exe -B -E -P -c "import websockets; print(websockets.__version__)"`. Install requirements with that interpreter. |
| The package is incomplete | Extract the full download into a fresh directory. Keep the launcher, helper and SVG files together. |
| A layout or mod already exists | Use `--name` for a layout collision. A different mod named `questions` needs a separate profile. Keep existing files and avoid overwriting local edits. |
| The bar is missing | Select the cloned layout. Check the installer output and run `herdr-app check` on the installed mod folder. |
| No questions appear | Check the linked session and the list format above. Resume a hidden or minimized window. Use the CLI for questions embedded in prose. |
| A reply is too large | Shorten the indicated answer or note and submit again. The total includes the question titles. |
| Delivery is unconfirmed | Check the original conversation and copy the drafts. The mod does not resend automatically. |

## Update or remove

Copy any unfinished drafts before updating. Apply a newer package with the same arguments. The installer rejects conflicting files and preserves customizations to the cloned layout. Switch back to the original layout before running `python -B .\install.py restore` with the same layout and profile options. This archives the clone under `data\questions-installer` and retains mod files other clones may use.
