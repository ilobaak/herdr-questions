# Herdr Questions

Answer Codex CLI questions in Herdr for Windows. The panel opens alongside your terminal while Codex works or when its latest reply is a list of questions. Choose options, edit them, or write a different answer under each question. Submit the group together with an optional note.

![Two questions in the native Herdr tray](preview.png)

## Install on Windows

### Requirements

- [Herdr desktop](https://herdr.dev/) with `herdr-app.exe` and `hc.exe` on PATH. Start Herdr once to create its layouts.
- A native Windows Codex CLI with app-server support and a configured account.
- Windows Python 3.11 or newer available as `python.exe`, with `websockets` 13.1 or newer and below 17.

Tested with Herdr 0.1.21, Herdr Core 0.1.23, Python 3.13 and CLI builds 0.177.4, 0.178.0 and 0.179.0. The app-server protocol is experimental.

### Set up the panel

1. [Download the standalone repository](https://github.com/ilobaak/herdr-questions/archive/refs/heads/main.zip), extract it and review the files. Open PowerShell in `mods\questions`.
2. Run the commands below. Use the same Python installation that Herdr sees on PATH.

```powershell
python.exe -m pip install -r .\requirements.txt
python.exe -B .\install.py check
python.exe -B .\install.py apply
```

3. Select **main-questions** in Herdr. The panel takes no space until a conversation has questions.

To start from another layout, add `--layout NAME` to both installer commands and select **NAME-questions**. The layout must have exactly one active tab block. Use `--home PATH` for a different Herdr profile or `--name NAME` for a different clone name.

The installer checks the package and local programs before writing. It copies the mod and creates a layout with a resizable panel around the active tab. Copying the mod folder alone leaves out that panel. The original layout, keybindings and Codex configuration stay intact. Separate saved layout clicks do not transfer to the clone.

## Use it

1. Start Codex as usual in a local Herdr terminal, or select a tab already running Codex. The panel checks for questions automatically. It shows the conversation title and short ID while answering.
2. On compatible builds, **Answer in the conversation** keeps the live terminal on screen. Check the choices or table rows, then type in the field below the last option. **Write an answer** and **Add details** use the same space, so the checkboxes stay visible while you type. The counter at the bottom lets you jump to a question. Use the layout icons to switch views without losing answers.
3. The compact tray, right panel and expanded list also work on older builds. Select or edit a choice. For a table, check the rows you want or use **Select all**, then uncheck any exceptions. Use **Add details** to include text with or without selected rows. For open questions, click **Write an answer**. **Confirm** or **Ctrl+Enter** saves your text. Enter in the editor adds a line. **Skip** and **Undo skip** retain the draft.
4. Click **Submit answers** or press Enter in the optional note field. If any questions are blank or have unfinished drafts, review them before sending. The panel omits skipped and blank entries. Closing an empty reply sends nothing.

Submitting sends your answers and note to the active turn. If Codex has finished, the same action starts a new turn in the original conversation. Selecting an answer alone never sends it. **Copy drafts** lets you keep the text of a finished turn's answers, including skipped drafts. If a newer turn replaces the questions or delivery is uncertain, you can still edit and copy the answers. Sending is disabled.

The panel follows the current theme. It adjusts hard-to-read text and controls against the backgrounds of the bar, questions, selected rows, and inputs. It leaves the terminal palette unchanged.

While Herdr is visible, the panel keeps checking working sessions after you switch tabs. Click a **questions ready** notification to return to the original terminal. Notifications omit the questions and stay silent when more than one tab could match.

In a split workspace on builds with per-terminal panels, Questions stays with the terminal that received the question. Each terminal keeps its own placement and drafts. You can submit from one panel while another terminal has focus. On hosts with a single active-tab block, the panel follows focus.

The helper checks the terminal's foreground folder and uses its full conversation title to distinguish conversations in the same project. When the destination is clear, the reply goes straight to the originating conversation. If several candidates still match, check the title and short ID before sending. Switching to another conversation in the same terminal can invalidate an old draft.

**Dismiss** hides this group and discards its drafts. To keep a draft for later, collapse the form and use **Open answers** to resume. The panel never moves answers to another conversation. If the original conversation changes, copy your drafts before dismissing them.

## Behavior and limits

- Conversation mode uses the terminal’s own scrollback, colors, wrapping and prompt. The controls follow matching rows in the visible grid. If a row has scrolled away, scroll back or use **Find questions**. The tray also works when text has been cleared, rendered differently, or has no room for a control.
- A completed reply can include a numbered or bulleted list of at least two questions. Numbered questions can appear between introductory and closing paragraphs. Put each question on its own line. To add context on the same line, put the question in bold and follow it with the explanation.
- Numbers can appear inside or outside bold text. When a reply adds questions, the panel keeps your drafts and adds the new questions below the earlier ones. Inline answer fields scroll with the conversation. The prompt stays at the bottom of the terminal.
- A numbered list can ask about other people. For example, "Should visitors sign in?" can follow a topic label. The panel skips sample questions and lists that describe what someone else should be able to answer.
- During a long turn, the panel looks back to your latest message for unanswered questions. A new message closes the previous group.
- A single question can open a text field without lettered choices. Put a direct question such as "Would you like a preview?" on the last line. If a status note follows, put the whole question in bold on the line above it.
- A single question on its own line also works when followed by choices labeled A., B. and so on. Each choice needs its own line. The panel accepts bulleted choices with bold labels such as `- **A.** Left`. Surrounding explanations and recommendations stay out of the form.
- For a series of questions, use numbered Markdown headings such as `### 1. Which layout do you prefer?`. Each question can include explanations, tables or quoted examples before its lettered choices. Headings followed by their own answers and data tables need a clear request for a choice to open the form.
- The panel shows the first Markdown table under each numbered question heading. If there are lettered choices, the table is for reference. Otherwise you can select multiple rows. The reply includes all cells in each selected row, in table order, followed by your text.
- The helper ignores quoted lists, code blocks and partial replies. It can keep an open group of structured questions after a turn ends. Approvals, blocking dialogs and remote sessions stay in the CLI.
- Before sending, the helper verifies the terminal process, thread, latest turn and question set. A newer message or a changed question set invalidates the previous group. Live replies require the matching active turn ID. Before starting a new turn, the helper checks again that the same completed turn is still the latest. The server has no atomic check for that last condition. Avoid typing another message during submission. If delivery is uncertain, check the conversation before retrying.
- Drafts live in the running mod. Switching tabs retains them while the terminal and mod remain open. Dismissing, closing the terminal or reloading the layout can discard them. Each answer or note allows 16 KiB of UTF-8 text, with 64 KiB for the combined reply.
- The helper reads local terminal metadata and matching conversations on the shared Codex app server. It can also follow existing dedicated sessions created by older versions of this mod. Standalone sessions started with `--no-daemon`, remote terminals and other private servers without an accessible local control socket stay in the CLI. The helper reads questions from the [Codex app server](https://developers.openai.com/codex/app-server/), never from terminal text. Replies pass through a temporary JSON file under the Herdr profile’s data folder. The helper removes it on read. A crash could leave a file there. No extra network listener or telemetry service is installed. Codex uses its configured provider normally.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| The runtime check fails | Run `Get-Command python.exe, hc.exe, herdr-app.exe` in PowerShell. Install the missing program or fix PATH, restart Herdr after PATH changes, and repeat the check. The check does not sign in to Codex. |
| Python cannot import websockets | Run `python.exe -B -E -P -c "import websockets; print(websockets.__version__)"`. Install requirements with that interpreter. |
| The package is incomplete | Extract the full download into a fresh directory. Keep the launcher, helper and SVG files together. |
| A layout or mod already exists | Use `--name` for a layout collision. A different mod named `questions` needs a separate profile. Keep existing files and avoid overwriting local edits. |
| The panel is missing | It stays hidden while idle. Select the cloned layout and run `herdr-app check` on the installed mod folder. |
| No questions appear | Check that the local CLI uses the shared app server. Restore the window if hidden or minimized. Ask for a numbered list of questions. Questions in ordinary prose stay in the CLI. |
| A reply is too large | Shorten the indicated answer or note and submit again. The total includes the question titles. |
| Delivery is unconfirmed | Check the original conversation and copy the drafts. The mod does not resend automatically. |

## Update or remove

Copy any unfinished drafts before updating. Apply a newer package with the same arguments. The installer rejects conflicting files and preserves customizations to the cloned layout. Switch back to the original layout before running `python -B .\install.py restore` with the same layout and profile options. This archives the clone under `data\questions-installer` and retains mod files other clones may use.
